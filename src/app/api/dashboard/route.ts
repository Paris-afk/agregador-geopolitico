import { NextResponse } from "next/server";
import { db } from "@/lib/db/index";
import { threads, analyses, articles, articleThreads, threadLinks } from "@/lib/db/schema";
import { eq, desc, sql, and, isNotNull } from "drizzle-orm";
import { getThreadPerspectiveCoverage } from "@/lib/threads";
import {
  getInterestProfile,
  affinityForThread,
  domainLabel,
  FOLLOW_BOOST,
  AFFINITY_MAX_BOOST,
  DISMISS_PENALTY,
  EXPLORE_BOOST,
} from "@/lib/recommendation";

/*
 * GET /api/dashboard
 *
 * Devuelve los datos para la portada del boletín geopolítico.
 * NO llama a DeepSeek — solo LEE de la BD.
 *
 * Por cada thread activo que tenga al menos un análisis, calculamos:
 *
 * SCORE DE RELEVANCIA (los "calientes" primero):
 *   score = (newArticlesToday × 3)  — actividad reciente es la señal más fuerte
 *         + (perspectivas × 2)      — más perspectivas = mejor triangulación
 *         + (hasDeviation ? 10 : 0) — desviación es señal de inteligencia premium
 *         + (!read ? 5 : 0)         — no leído merece atención
 *
 * La fórmula prioriza lo ACCIONABLE: una desviación detectada (un actor
 * rompiendo su patrón) es la señal más valiosa y recibe el mayor peso (10).
 * Los artículos nuevos hoy son el segundo factor (3×), porque indican que
 * el teatro está activo AHORA. Las perspectivas (2×) premian la calidad de
 * la cobertura. No leído (5) asegura que lo pendiente suba en el ranking.
 */

function scoreRow(item: DashboardRow): number {
  const dev = hasDeviation(item.latestAnalysis.deviation);
  const unread = !item.latestAnalysis.read;
  return (
    item.newArticlesToday * 3 +
    item.perspectiveCoverage.perspectives.length * 2 +
    (dev ? 10 : 0) +
    (unread ? 5 : 0)
  );
}

function hasDeviation(deviation: string | null): boolean {
  if (!deviation) return false;
  const d = deviation.toLowerCase();
  return !(
    d.includes("no aplica") ||
    d.includes("primer análisis") ||
    d.includes("sin desviaciones") ||
    d.includes("no hay desviación")
  );
}

type DashboardRow = {
  thread: { id: number; title: string; description: string | null; state: string | null; domains: string[]; countries: string[] };
  latestAnalysis: typeof analyses.$inferSelect;
  perspectiveCoverage: ReturnType<typeof getThreadPerspectiveCoverage>;
  newArticlesToday: number;
  heroImage: string | null;
};

function parseJsonList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function GET() {
  /*
   * Cargar todos los threads activos.
   */
  const allThreads = db
    .select()
    .from(threads)
    .where(eq(threads.active, true))
    .all();

  if (allThreads.length === 0) {
    return NextResponse.json({ rows: [], unreadCount: 0, personalized: false, followedThreadIds: [] });
  }

  // Perfil de interés del lector (señales con decaimiento + ★ seguidos)
  const profile = getInterestProfile();

  const todayPrefix = new Date().toISOString().slice(0, 10);

  const rows: DashboardRow[] = [];
  const affinityById = new Map<number, { raw: number; topDomain: string | null }>();

  for (const thread of allThreads) {
    /*
     * Último análisis del thread (más reciente por analysisDate).
     */
    const latest = db
      .select()
      .from(analyses)
      .where(eq(analyses.threadId, thread.id))
      .orderBy(desc(analyses.analysisDate))
      .limit(1)
      .get();

    if (!latest) continue;

    const coverage = getThreadPerspectiveCoverage(thread.id);

    /*
     * Artículos publicados hoy para este thread.
     * publishedAt es ISO 8601, así que LIKE 'YYYY-MM-DD%' captura el día.
     */
    const todayCount = db
      .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
      .from(articleThreads)
      .innerJoin(articles, eq(articleThreads.articleId, articles.id))
      .where(
        sql`${eq(articleThreads.threadId, thread.id)} AND ${articles.publishedAt} LIKE ${todayPrefix + "%"}`
      )
      .get()?.count ?? 0;

    /*
     * Imagen destacada del hilo: la del artículo más reciente que tenga
     * imageUrl. Usada como miniatura en la tarjeta del dashboard.
     */
    const hero = db
      .select({ imageUrl: articles.imageUrl })
      .from(articleThreads)
      .innerJoin(articles, eq(articleThreads.articleId, articles.id))
      .where(and(eq(articleThreads.threadId, thread.id), isNotNull(articles.imageUrl)))
      .orderBy(desc(articles.fetchedAt))
      .limit(1)
      .get();

    rows.push({
      thread: {
        id: thread.id,
        title: thread.title,
        description: thread.description,
        state: thread.state,
        domains: parseJsonList(thread.domains),
        countries: parseJsonList(thread.countries),
      },
      latestAnalysis: latest,
      perspectiveCoverage: coverage,
      newArticlesToday: todayCount,
      heroImage: hero?.imageUrl ?? null,
    });

    affinityById.set(
      thread.id,
      affinityForThread(
        { id: thread.id, domains: thread.domains, countries: thread.countries, actors: thread.actors },
        profile
      )
    );
  }

  /*
   * ── SCORE PERSONALIZADO ────────────────────────────────────────────────
   *   score = score_base (scoreRow)
   *         + 25 si ★ seguido
   *         + 20 × afinidad_normalizada  (afinidad del teatro / máxima afinidad)
   *         − 30 si descartado con «no me interesa» (vigente)
   *         + 10 si es la fila de EXPLORACIÓN
   *
   * Exploración: un solo tema de alto score base (≥ percentil 75) al que el
   * lector no ha dado NINGUNA señal (afinidad 0). Mezcla ~15-20 % fuera de
   * su huella para evitar la cámara de eco. Solo hay exploración si ya hay
   * historial de señales.
   */
  const baseById = new Map<number, number>();
  for (const r of rows) baseById.set(r.thread.id, scoreRow(r));
  const sortedBase = [...baseById.values()].sort((a, b) => a - b);
  const p75 = sortedBase.length ? sortedBase[Math.floor(sortedBase.length * 0.75)] : 0;

  let maxAffinity = 0;
  for (const v of affinityById.values()) if (v.raw > maxAffinity) maxAffinity = v.raw;

  let exploreThreadId: number | null = null;
  if (profile.hasHistory && maxAffinity > 0) {
    let bestBase = -1;
    for (const r of rows) {
      const tid = r.thread.id;
      if (profile.follows.has(tid) || profile.dismissed.has(tid)) continue;
      const aff = affinityById.get(tid)?.raw ?? 0;
      const base = baseById.get(tid) ?? 0;
      if (aff === 0 && base >= p75 && base > bestBase) {
        bestBase = base;
        exploreThreadId = tid;
      }
    }
  }

  /*
   * CONEXIONES ("unir noticias"): hasta 3 teatros conectados por cadena
   * material (thread_links, ambos activos), los de mayor fuerza/confirmación.
   * Se adjuntan a cada fila para mostrarlas en la tarjeta expandida.
   */
  const activeSet = new Set(allThreads.map((t) => t.id));
  const titleById = new Map(allThreads.map((t) => [t.id, t.title]));
  const connAcc = new Map<number, Array<{ threadId: number; title: string; linkType: string; strength: number; stable: boolean; timesConfirmed: number }>>();
  for (const l of db.select().from(threadLinks).all()) {
    if (!activeSet.has(l.threadA) || !activeSet.has(l.threadB)) continue;
    const push = (from: number, to: number) => {
      const list = connAcc.get(from) ?? [];
      list.push({
        threadId: to,
        title: titleById.get(to) ?? `Teatro ${to}`,
        linkType: l.linkType,
        strength: l.strength,
        stable: l.timesConfirmed >= 2,
        timesConfirmed: l.timesConfirmed,
      });
      connAcc.set(from, list);
    };
    push(l.threadA, l.threadB);
    push(l.threadB, l.threadA);
  }
  const connectionsById = new Map<number, Array<{ threadId: number; title: string; linkType: string; strength: number; stable: boolean }>>();
  for (const [tid, list] of connAcc) {
    connectionsById.set(
      tid,
      list
        .sort((a, b) => b.strength - a.strength || b.timesConfirmed - a.timesConfirmed)
        .slice(0, 3)
        .map(({ threadId, title, linkType, strength, stable }) => ({ threadId, title, linkType, strength, stable }))
    );
  }

  const scored = rows.map((r) => {
    const tid = r.thread.id;
    const aff = affinityById.get(tid) ?? { raw: 0, topDomain: null as string | null };
    const base = baseById.get(tid) ?? 0;
    const affNorm = maxAffinity > 0 ? Math.max(0, aff.raw) / maxAffinity : 0;
    const personalBoost = Math.round(AFFINITY_MAX_BOOST * affNorm);
    const followed = profile.follows.has(tid);
    const dismissed = profile.dismissed.has(tid);
    const explore = exploreThreadId === tid;
    const score =
      base +
      (followed ? FOLLOW_BOOST : 0) +
      personalBoost -
      (dismissed ? DISMISS_PENALTY : 0) +
      (explore ? EXPLORE_BOOST : 0);

    // "¿Por qué veo esto?" — explicabilidad del orden
    const why: string[] = [];
    if (hasDeviation(r.latestAnalysis.deviation)) why.push("desviación detectada (+10)");
    if (followed) why.push(`★ sigues este teatro (+${FOLLOW_BOOST})`);
    if (personalBoost > 0) {
      const label = aff.topDomain ? domainLabel(aff.topDomain) : "países y actores que sigues";
      why.push(`tu interés en ${label} (+${personalBoost})`);
    }
    if (r.newArticlesToday > 0) why.push(`+${r.newArticlesToday} artículos hoy (+${r.newArticlesToday * 3})`);
    const np = r.perspectiveCoverage.perspectives.length;
    if (np > 0) why.push(`${np} perspectivas (+${np * 2})`);
    if (explore) why.push(`exploración: tema fuera de tu huella reciente (+${EXPLORE_BOOST})`);
    if (dismissed) why.push(`descartado con «no me interesa» (−${DISMISS_PENALTY})`);
    if (!r.latestAnalysis.read) why.push("sin leer (+5)");

    return {
      ...r,
      score,
      baseScore: base,
      affinity: Math.round(affNorm * 100) / 100,
      followed,
      explore,
      dismissed,
      why,
      connections: connectionsById.get(tid) ?? [],
    };
  });

  // Ordenar por score final descendente
  scored.sort((a, b) => b.score - a.score);

  const unreadCount = scored.filter((r) => !r.latestAnalysis.read).length;

  return NextResponse.json({
    rows: scored,
    unreadCount,
    personalized: profile.hasHistory,
    signalCount: profile.signalCount,
    followedThreadIds: [...profile.follows],
  });
}
