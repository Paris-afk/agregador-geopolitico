import { db } from "./db/index";
import { articleThreads, articles, sources, threads, analyses, threadLinks } from "./db/schema";
import { eq, sql, desc } from "drizzle-orm";
import type { ConnectedThread } from "./deepseek";

/*
 * getThreadPerspectiveCoverage — Analiza cuántas perspectivas distintas
 * cubre un hilo y cuántos artículos hay de cada una.
 *
 * Devuelve un objeto con:
 *   - totalArticles: número total de artículos vinculados al hilo
 *   - perspectives: array de { bias, count } — desglose por perspectiva
 *   - isTriangulable: true si hay >= 2 perspectivas distintas (condición
 *     mínima para triangular narrativas). Un hilo con una sola perspectiva
 *     está "cojo": no podemos contrastar narrativas porque todos los
 *     artículos vienen del mismo sesgo.
 *
 * La consulta hace:
 *   article_threads → articles (INNER JOIN) → sources (INNER JOIN)
 *   Filtra por threadId, agrupa por bias, cuenta artículos.
 *
 * Usamos sql<string> para castear sources.bias y que Drizzle infiera el
 * tipo correctamente en el GROUP BY.
 */
export function getThreadPerspectiveCoverage(threadId: number): {
  totalArticles: number;
  perspectives: Array<{ bias: string; count: number }>;
  isTriangulable: boolean;
} {
  const rows = db
    .select({
      bias: sql<string>`${sources.bias}`,
      count: sql<number>`COUNT(${articles.id})`.mapWith(Number),
    })
    .from(articleThreads)
    .innerJoin(articles, eq(articleThreads.articleId, articles.id))
    .innerJoin(sources, eq(articles.sourceId, sources.id))
    .where(eq(articleThreads.threadId, threadId))
    .groupBy(sql`${sources.bias}`)
    .all();

  const totalArticles = rows.reduce((sum, r) => sum + r.count, 0);
  const isTriangulable = rows.length >= 2;

  return {
    totalArticles,
    perspectives: rows,
    isTriangulable,
  };
}

/*
 * getConnectedThreads — Teatros conectados al actual vía thread_links,
 * ordenados por strength descendente y limitados (por defecto 4).
 *
 * Cada elemento trae el otro extremo del link resuelto: título, state
 * resumido, veredicto del último análisis, y el tipo + rationale de la
 * conexión. Es el mismo contexto que el chat recibe, reutilizado para
 * el análisis de teatro (el analista debe ver los patrones transversales
 * que el meta-análisis detecta pero el aislamiento le oculta).
 */
export function getConnectedThreads(threadId: number, limit = 4): ConnectedThread[] {
  const links = db
    .select({
      threadA: threadLinks.threadA,
      threadB: threadLinks.threadB,
      linkType: threadLinks.linkType,
      rationale: threadLinks.rationale,
      strength: threadLinks.strength,
    })
    .from(threadLinks)
    .where(sql`${threadLinks.threadA} = ${threadId} OR ${threadLinks.threadB} = ${threadId}`)
    .all()
    .sort((a, b) => b.strength - a.strength)
    .slice(0, limit);

  const connected: ConnectedThread[] = [];
  for (const link of links) {
    const otherId = link.threadA === threadId ? link.threadB : link.threadA;
    const other = db.select().from(threads).where(eq(threads.id, otherId)).get();
    if (!other) continue;

    const otherLatest = db
      .select({ verdict: analyses.verdict, analysisDate: analyses.analysisDate })
      .from(analyses)
      .where(eq(analyses.threadId, otherId))
      .orderBy(desc(analyses.analysisDate))
      .limit(1)
      .get();

    connected.push({
      id: other.id,
      title: other.title,
      state: other.state ?? null,
      verdict: otherLatest?.verdict ?? null,
      linkType: link.linkType,
      rationale: link.rationale,
      strength: link.strength,
    });
  }

  return connected;
}
