import { db } from "./db/index";
import {
  dailyBriefs,
  analyses,
  threads,
  events,
  predictions,
  predictionUpdates,
  actors,
  architectures,
} from "./db/schema";
import { and, desc, eq, gte, lt } from "drizzle-orm";
import { generateDailyBriefLLM, type DailyBriefItem, type DailyBriefResult } from "./deepseek";
import type { DailyBriefPromptInput } from "./prompts";
import { hasForeignLanguage } from "./lang";

/*
 * brief.ts — RESUMEN DIARIO (briefing con Análisis de Hipótesis Competidoras).
 *
 * Se ejecuta al final del job diario, después de los análisis y del
 * seguimiento de predicciones. Reglas:
 *   - Sin análisis hoy → no se genera (no se gasta una llamada).
 *   - Un brief por día local (briefDate YYYY-MM-DD en hora local). Si ya
 *     existe, no se regenera salvo { force: true }.
 *   - Formato fijo ACH por movimiento: title, whyNow, hypotheses (H1..Hn),
 *     decidedBy, threat/prediction links (threadId, eventIds, predictionIds).
 *   - Validación: JSON + claves + idioma (≤8% CJK/cirílico). Reintento una
 *     vez con instrucción reforzada. Si falla otra vez, se descarta.
 */

export function localDateISO(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function briefHasForeignLanguage(r: DailyBriefResult): boolean {
  const text = [
    r.headline,
    r.overview,
    r.watchNext,
    ...r.items.flatMap((i) => [i.title, i.whyNow, i.decidedBy, ...i.hypotheses.map((h) => h.text)]),
  ].join(" ");
  return hasForeignLanguage(text);
}

function safeParseArray<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? (p as T[]) : [];
  } catch {
    return [];
  }
}

export async function generateDailyBrief(opts?: { force?: boolean; now?: Date }): Promise<{
  created: boolean;
  id?: number;
  itemsCount?: number;
  reason?: string;
}> {
  const now = opts?.now ?? new Date();
  const briefDate = localDateISO(now);

  const existing = db.select().from(dailyBriefs).where(eq(dailyBriefs.briefDate, briefDate)).get();
  if (existing && !opts?.force) {
    console.log(`   🗞 Ya existe resumen diario para ${briefDate} (id ${existing.id}) — no se regenera.`);
    return { created: false, reason: "ya existe" };
  }

  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
  const startISO = startOfDay.toISOString();
  const endISO = endOfDay.toISOString();

  /*
   * 1. Análisis de hoy (deduplicado por teatro: el más reciente de cada uno).
   */
  const analysisRows = db
    .select({
      threadId: analyses.threadId,
      threadTitle: threads.title,
      summary: analyses.summary,
      verdict: analyses.verdict,
      deviation: analyses.deviation,
      strategicIntent: analyses.strategicIntent,
      tensionLevel: threads.tensionLevel,
      analysisDate: analyses.analysisDate,
    })
    .from(analyses)
    .innerJoin(threads, eq(analyses.threadId, threads.id))
    .where(and(gte(analyses.analysisDate, startISO), lt(analyses.analysisDate, endISO)))
    .orderBy(desc(analyses.analysisDate))
    .all();

  const seenThreads = new Set<number>();
  const todays = analysisRows.filter((r) => {
    if (r.threadId === null || seenThreads.has(r.threadId)) return false;
    seenThreads.add(r.threadId);
    return true;
  });

  if (todays.length === 0) {
    console.log(`   🗞 Sin análisis hoy (${briefDate}) — no se genera resumen diario.`);
    return { created: false, reason: "sin análisis hoy" };
  }

  /*
   * 2. Eventos discretos extraídos hoy.
   */
  const todayEvents = db
    .select({
      id: events.id,
      threadId: events.threadId,
      eventType: events.eventType,
      actor: events.actor,
      counterpart: events.counterpart,
      description: events.description,
      eventDate: events.eventDate,
      breaksPattern: events.breaksPattern,
    })
    .from(events)
    .where(and(gte(events.createdAt, startISO), lt(events.createdAt, endISO)))
    .orderBy(desc(events.id))
    .limit(40)
    .all();

  /*
   * 3. Predicciones abiertas: primero las de los teatros analizados hoy,
   * luego por fecha de revisión más próxima. Máximo 25.
   */
  const pendingAll = db
    .select({
      id: predictions.id,
      threadId: predictions.threadId,
      statement: predictions.statement,
      probability: predictions.probability,
      reviewDate: predictions.reviewDate,
    })
    .from(predictions)
    .where(eq(predictions.status, "pending"))
    .all();

  const openPredictions = pendingAll
    .sort((a, b) => {
      const at = a.threadId !== null && seenThreads.has(a.threadId) ? 0 : 1;
      const bt = b.threadId !== null && seenThreads.has(b.threadId) ? 0 : 1;
      if (at !== bt) return at - bt;
      return (a.reviewDate ?? "9999").localeCompare(b.reviewDate ?? "9999");
    })
    .slice(0, 25);

  const recentUpdates = db
    .select({
      predictionId: predictionUpdates.predictionId,
      direction: predictionUpdates.direction,
      probabilityBefore: predictionUpdates.probabilityBefore,
      probabilityAfter: predictionUpdates.probabilityAfter,
      rationale: predictionUpdates.rationale,
    })
    .from(predictionUpdates)
    .where(and(gte(predictionUpdates.updateDate, startISO), lt(predictionUpdates.updateDate, endISO)))
    .orderBy(desc(predictionUpdates.id))
    .limit(15)
    .all();

  /*
   * 4. Briefing de ayer (delta) — el más reciente con fecha anterior a hoy.
   */
  const prev = db
    .select()
    .from(dailyBriefs)
    .where(lt(dailyBriefs.briefDate, briefDate))
    .orderBy(desc(dailyBriefs.briefDate))
    .limit(1)
    .get();
  let yesterday: DailyBriefPromptInput["yesterday"] = null;
  if (prev) {
    const prevItems = safeParseArray<DailyBriefItem>(prev.items);
    yesterday = {
      briefDate: prev.briefDate,
      headline: prev.headline,
      overview: prev.overview,
      itemTitles: prevItems.map((i) => i.title),
    };
  }

  /*
   * 5. Actores y arquitecturas actualizados hoy (o los últimos si hoy no hay).
   */
  let actorRows = db.select().from(actors).where(and(gte(actors.updatedAt, startISO), lt(actors.updatedAt, endISO))).limit(15).all();
  if (actorRows.length === 0) {
    actorRows = db.select().from(actors).orderBy(desc(actors.updatedAt)).limit(8).all();
  }
  let archRows = db.select().from(architectures).where(and(gte(architectures.updatedAt, startISO), lt(architectures.updatedAt, endISO))).limit(15).all();
  if (archRows.length === 0) {
    archRows = db.select().from(architectures).orderBy(desc(architectures.updatedAt)).limit(8).all();
  }

  const input: DailyBriefPromptInput = {
    briefDate,
    analyses: todays.map((a) => ({
      threadId: a.threadId as number,
      threadTitle: a.threadTitle,
      summary: a.summary,
      verdict: a.verdict,
      deviation: a.deviation,
      strategicIntent: a.strategicIntent,
      tensionLevel: a.tensionLevel,
    })),
    events: todayEvents,
    openPredictions,
    recentUpdates,
    yesterday,
    actors: actorRows.map((a) => ({ name: a.name, type: a.type, strategy: a.strategy, government: a.government })),
    architectures: archRows.map((a) => ({ name: a.name, status: a.status, purpose: a.purpose, statusNote: a.statusNote })),
  };

  console.log(
    `   🗞 Generando resumen diario ${briefDate}: ${input.analyses.length} análisis, ${input.events.length} eventos, ${input.openPredictions.length} predicciones abiertas` +
      (yesterday ? `, delta sobre ${yesterday.briefDate}` : " (primer brief)")
  );

  /*
   * Validación + reintento una vez (idioma o JSON/claves). Si vuelve a
   * fallar, se descarta y se propaga el error (el job lo loguea).
   */
  let result: DailyBriefResult;
  try {
    result = await generateDailyBriefLLM(input);
    if (briefHasForeignLanguage(result)) {
      console.log("   ⚠️ Brief en idioma incorrecto — reintentando con instrucción reforzada...");
      result = await generateDailyBriefLLM(input, { retry: true });
      if (briefHasForeignLanguage(result)) {
        throw new Error("Brief en idioma incorrecto tras reintento — descartado");
      }
    }
  } catch (firstErr) {
    const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (msg.includes("idioma incorrecto tras reintento")) throw firstErr;
    console.log(`   ⚠️ Brief falló en el primer intento (${msg.slice(0, 100)}) — reintentando...`);
    result = await generateDailyBriefLLM(input, { retry: true });
    if (briefHasForeignLanguage(result)) {
      throw new Error("Brief en idioma incorrecto tras reintento — descartado");
    }
  }

  /*
   * 6. Depurar referencias y guardar.
   */
  const threadIds = Array.from(
    new Set([
      ...todays.map((a) => a.threadId as number),
      ...result.items.map((i) => i.threadId).filter((x): x is number => typeof x === "number"),
    ])
  );
  const eventIds = Array.from(new Set(result.items.flatMap((i) => i.eventIds)));
  const predictionIds = Array.from(new Set(result.items.flatMap((i) => i.predictionIds)));
  const nowISO = now.toISOString();

  const values = {
    briefDate,
    headline: result.headline,
    overview: result.overview,
    items: JSON.stringify(result.items),
    watchNext: result.watchNext,
    threadIds: JSON.stringify(threadIds),
    eventIds: JSON.stringify(eventIds),
    predictionIds: JSON.stringify(predictionIds),
    createdAt: nowISO,
    read: false,
  };

  let id: number;
  if (existing) {
    db.update(dailyBriefs).set(values).where(eq(dailyBriefs.id, existing.id)).run();
    id = existing.id;
    console.log(`   ✅ Resumen diario ${briefDate} actualizado (id ${id}, ${result.items.length} movimientos)`);
  } else {
    const inserted = db.insert(dailyBriefs).values(values).returning({ id: dailyBriefs.id }).get();
    id = inserted.id;
    console.log(`   ✅ Resumen diario ${briefDate} guardado (id ${id}, ${result.items.length} movimientos)`);
  }

  return { created: true, id, itemsCount: result.items.length };
}

/*
 * getBrief — Lectura del brief para la API/UI. Si no se indica fecha,
 * devuelve el más reciente. También las últimas fechas disponibles.
 */
export function getBrief(date?: string): {
  brief: {
    id: number;
    briefDate: string;
    headline: string;
    overview: string;
    items: DailyBriefItem[];
    watchNext: string;
    threadIds: number[];
    eventIds: number[];
    predictionIds: number[];
    createdAt: string;
    read: boolean;
  } | null;
  dates: string[];
  threadTitles: Record<number, string>;
} {
  const dates = db
    .select({ d: dailyBriefs.briefDate })
    .from(dailyBriefs)
    .orderBy(desc(dailyBriefs.briefDate))
    .limit(30)
    .all()
    .map((r) => r.d);

  const row = date
    ? db.select().from(dailyBriefs).where(eq(dailyBriefs.briefDate, date)).get()
    : db.select().from(dailyBriefs).orderBy(desc(dailyBriefs.briefDate)).limit(1).get();

  if (!row) return { brief: null, dates, threadTitles: {} };

  const items = safeParseArray<DailyBriefItem>(row.items);
  const rowThreadIds = safeParseArray<number>(row.threadIds);

  // Títulos de los teatros citados (para que /hoy muestre "Teatro: título").
  const wanted = new Set<number>([
    ...rowThreadIds,
    ...items.map((i) => i.threadId).filter((x): x is number => typeof x === "number"),
  ]);
  const threadTitles: Record<number, string> = {};
  if (wanted.size > 0) {
    const rows = db.select({ id: threads.id, title: threads.title }).from(threads).all();
    for (const t of rows) {
      if (wanted.has(t.id)) threadTitles[t.id] = t.title;
    }
  }

  return {
    brief: {
      id: row.id,
      briefDate: row.briefDate,
      headline: row.headline,
      overview: row.overview,
      items,
      watchNext: row.watchNext,
      threadIds: rowThreadIds,
      eventIds: safeParseArray<number>(row.eventIds),
      predictionIds: safeParseArray<number>(row.predictionIds),
      createdAt: row.createdAt,
      read: row.read,
    },
    dates,
    threadTitles,
  };
}
