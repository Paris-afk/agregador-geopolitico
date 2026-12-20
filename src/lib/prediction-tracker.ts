import { db } from "./db/index";
import { predictions, predictionUpdates, events, articles, articleThreads, sources, threads, metaAnalyses } from "./db/schema";
import { and, asc, desc, eq, gt, inArray, isNotNull } from "drizzle-orm";
import { trackPredictionLLM, normalizeIndicators } from "./deepseek";
import type { PredictionIndicator } from "./deepseek";
import { byIso } from "country-code-lookup";

/*
 * prediction-tracker.ts — SEGUIMIENTO CONTINUO DE PREDICCIONES ABIERTAS.
 *
 * Cambio de filosofía (predicciones v2): antes una predicción se evaluaba
 * SOLO al llegar reviewDate. Ahora, cada día, las predicciones abiertas con
 * probabilidad declarada se revisan contra la EVIDENCIA NUEVA de su teatro:
 *
 *   1. Evidencia nueva = eventos creados o artículos capturados desde
 *      `lastCheckedAt` (centinela; si nunca se revisó, desde createdAt).
 *   2. Si no hay evidencia nueva → se salta sin llamar al modelo.
 *   3. PREFILTRO EN CÓDIGO: la evidencia debe mencionar algún país o actor
 *      del teatro (incluye nombre del país, no solo el código ISO). Si no
 *      hay coincidencia → se salta sin gastar tokens.
 *   4. Solo entonces se llama a MODEL_FAST con PREDICTION_TRACKER_PROMPT:
 *      devuelve direction (sube/baja/igual), probabilityAfter (0-100, con
 *      tope ±35 por revisión) y rationale con el indicador disparado.
 *   5. Se guarda una fila en prediction_updates (probabilidad antes/después,
 *      motivo, evidencia) y se actualizan predictions.probability y
 *      lastCheckedAt.
 *
 * Topes duros: DEFAULT_LIMIT=15 predicciones por corrida (máx 40) y 12
 * eventos + 12 artículos por predicción. Best-effort: un fallo no aborta.
 */

const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 40;

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function parseIndicators(raw: string | null): PredictionIndicator[] {
  if (!raw) return [];
  try {
    return normalizeIndicators(JSON.parse(raw));
  } catch {
    return [];
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function updateOpenPredictions(opts?: { limit?: number }): Promise<{
  checked: number;
  updated: number;
  skipped: number;
  failed: number;
  up: number;
  down: number;
  same: number;
}> {
  const limit = Math.max(1, Math.min(opts?.limit ?? DEFAULT_LIMIT, MAX_LIMIT));
  const now = new Date();
  const nowISO = now.toISOString();
  const todayStr = now.toLocaleDateString("es-ES", { weekday: "long", year: "numeric", month: "long", day: "numeric" });

  // Abiertas con probabilidad declarada (v2). Las legacy sin probabilidad
  // quedan fuera del tracker (se evalúan al vencer como antes).
  // NULL en lastCheckedAt ordena primero en SQLite: nunca revisadas van antes.
  const open = db
    .select()
    .from(predictions)
    .where(and(eq(predictions.status, "pending"), isNotNull(predictions.probability)))
    .orderBy(asc(predictions.lastCheckedAt), asc(predictions.reviewDate))
    .limit(limit)
    .all();

  console.log(`\n📈 SEGUIMIENTO DE PREDICCIONES — ${open.length} abiertas con probabilidad (tope ${limit})\n`);

  let updated = 0;
  let skipped = 0;
  let failed = 0;
  let up = 0;
  let down = 0;
  let same = 0;

  for (const p of open) {
    const since = p.lastCheckedAt ?? p.createdAt;

    // Ámbito de teatros: el teatro propio o los teatros del meta-análisis.
    let scopeThreadIds: number[] = [];
    if (p.threadId) {
      scopeThreadIds = [p.threadId];
    } else if (p.sourceType === "meta") {
      const meta = db
        .select({ threadIds: metaAnalyses.threadIds })
        .from(metaAnalyses)
        .where(eq(metaAnalyses.id, p.sourceId))
        .get();
      try {
        const arr = meta?.threadIds ? JSON.parse(meta.threadIds) : [];
        if (Array.isArray(arr)) scopeThreadIds = arr.filter((x): x is number => typeof x === "number");
      } catch {
        scopeThreadIds = [];
      }
    }
    if (scopeThreadIds.length === 0) {
      skipped++;
      continue;
    }

    const newEvents = db
      .select({
        id: events.id,
        eventDate: events.eventDate,
        eventType: events.eventType,
        actor: events.actor,
        counterpart: events.counterpart,
        description: events.description,
        breaksPattern: events.breaksPattern,
      })
      .from(events)
      .where(and(inArray(events.threadId, scopeThreadIds), gt(events.createdAt, since)))
      .orderBy(desc(events.createdAt))
      .limit(12)
      .all();

    const newArticles = db
      .select({
        id: articles.id,
        bias: sources.bias,
        sourceName: sources.name,
        title: articles.title,
        fetchedAt: articles.fetchedAt,
      })
      .from(articleThreads)
      .innerJoin(articles, eq(articleThreads.articleId, articles.id))
      .innerJoin(sources, eq(articles.sourceId, sources.id))
      .where(and(inArray(articleThreads.threadId, scopeThreadIds), gt(articles.fetchedAt, since)))
      .orderBy(desc(articles.fetchedAt))
      .limit(12)
      .all();

    if (newEvents.length === 0 && newArticles.length === 0) {
      skipped++;
      continue;
    }

    /*
     * PREFILTRO EN CÓDIGO (barato): entidades en común. Se construye la
     * lista de países (código + nombre) y actores del teatro, y se exige
     * que la evidencia nueva mencione al menos una. Si no coincide, no se
     * llama al modelo.
     */
    const entityTerms: string[] = [];
    if (p.threadId) {
      const t = db
        .select({ countries: threads.countries, actors: threads.actors })
        .from(threads)
        .where(eq(threads.id, p.threadId))
        .get();
      for (const code of parseStringArray(t?.countries ?? null)) {
        entityTerms.push(code);
        try {
          const info = byIso(code);
          if (info?.country) entityTerms.push(info.country);
        } catch {
          /* código no reconocido: solo el código */
        }
      }
      for (const a of parseStringArray(t?.actors ?? null)) entityTerms.push(a);
    }

    if (entityTerms.length > 0) {
      const haystack = [
        ...newEvents.map((e) => `${e.actor ?? ""} ${e.counterpart ?? ""} ${e.description}`),
        ...newArticles.map((a) => a.title),
      ]
        .join(" ")
        .toLowerCase();
      const matched = entityTerms.some((term) => {
        const t = term.trim().toLowerCase();
        if (!t) return false;
        if (t.length <= 3) {
          return new RegExp(`(^|[^a-zà-ÿ0-9])${escapeRegex(t)}([^a-zà-ÿ0-9]|$)`).test(haystack);
        }
        return haystack.includes(t);
      });
      if (!matched) {
        skipped++;
        continue;
      }
    }

    console.log(`   [#${p.id}] ${p.probability}% — evidencia nueva: ${newEvents.length} eventos, ${newArticles.length} artículos`);

    try {
      const indicators = parseIndicators(p.indicators);
      const res = await trackPredictionLLM({
        statement: p.statement,
        condition: p.condition,
        falsificationCondition: p.falsificationCondition,
        reviewDate: p.reviewDate,
        probability: p.probability as number,
        indicators,
        newEvents: newEvents.map((e) => ({
          eventDate: e.eventDate,
          eventType: e.eventType,
          actor: e.actor,
          counterpart: e.counterpart,
          description: e.description,
          breaksPattern: e.breaksPattern,
        })),
        newArticles: newArticles.map((a) => ({
          bias: a.bias,
          sourceName: a.sourceName,
          title: a.title,
          fetchedAt: a.fetchedAt,
        })),
        today: todayStr,
      });

      const before = p.probability as number;
      const after = res.probabilityAfter;

      db.insert(predictionUpdates)
        .values({
          predictionId: p.id,
          updateDate: nowISO,
          probabilityBefore: before,
          probabilityAfter: after,
          direction: res.direction,
          rationale: res.rationale,
          evidenceArticleIds: JSON.stringify(newArticles.map((a) => a.id)),
          evidenceEventIds: JSON.stringify(newEvents.map((e) => e.id)),
          createdAt: nowISO,
        })
        .run();

      db.update(predictions)
        .set({ probability: after, lastCheckedAt: nowISO })
        .where(eq(predictions.id, p.id))
        .run();

      updated++;
      if (res.direction === "sube") up++;
      else if (res.direction === "baja") down++;
      else same++;

      console.log(`      ${before}% → ${after}% (${res.direction}) — ${res.rationale.slice(0, 110)}`);
      if (res.triggeredIndicators.length) {
        console.log(`      Indicadores: ${res.triggeredIndicators.join(" | ").slice(0, 160)}`);
      }
    } catch (err) {
      failed++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`      ❌ falló el seguimiento de #${p.id}: ${msg}`);
    }
  }

  console.log(
    `\n✅ SEGUIMIENTO COMPLETADO — ${updated} actualizadas, ${skipped} sin novedad, ${failed} fallidas (${up} sube, ${down} baja, ${same} igual)\n`
  );

  return { checked: open.length, updated, skipped, failed, up, down, same };
}
