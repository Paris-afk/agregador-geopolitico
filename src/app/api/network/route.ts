import { NextResponse } from "next/server";
import { db } from "@/lib/db/index";
import { threads, threadLinks, analyses, articleThreads, articles } from "@/lib/db/schema";
import { eq, desc, sql } from "drizzle-orm";

/*
 * GET /api/network
 *
 * Devuelve nodos y aristas del grafo de teatros, ya preparados para d3-force.
 *
 * NODOS: teatros activos con al menos una conexión. Tamaño según nº de
 * artículos; color según el dominio PRINCIPAL (el primero de su lista de
 * dominios, vocabulario cerrado).
 *
 * ARISTAS: los thread_links. Grosor según strength (1-3). Estilo según
 * linkType. timesConfirmed >= 2 → conexión ESTABLE (más opaca).
 *
 * Respuesta:
 * {
 *   "nodes": [ { id, title, verdict, domains[], tensionLevel, articleCount, primaryDomain } ],
 *   "edges": [ { source, target, linkType, strength, rationale, timesConfirmed, stable } ]
 * }
 */

function parseDomains(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function GET() {
  // Teatros activos con sus artículos (para tamaño) y veredicto
  const allThreads = db
    .select()
    .from(threads)
    .where(eq(threads.active, true))
    .all();

  const threadIds = allThreads.map((t) => t.id);

  // Conteo de artículos por teatro
  const articleCounts = new Map<number, number>();
  if (threadIds.length > 0) {
    const rows = db
      .select({
        threadId: articleThreads.threadId,
        count: sql<number>`COUNT(*)`.mapWith(Number),
      })
      .from(articleThreads)
      .where(sql`${articleThreads.threadId} IN (${sql.join(threadIds.map((id) => sql`${id}`), sql`, `)})`)
      .groupBy(articleThreads.threadId)
      .all();
    for (const r of rows) articleCounts.set(r.threadId, r.count);
  }

  // Último veredicto por teatro + actividad reciente (24 h) + desviación
  const verdictMap = new Map<number, string>();
  const freshSet = new Set<number>();
  const devMap = new Map<number, boolean>();
  const cutoff24 = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const hasDev = (deviation: string | null): boolean => {
    if (!deviation) return false;
    const d = deviation.toLowerCase();
    return !(d.includes("no aplica") || d.includes("primer análisis") || d.includes("sin desviaciones") || d.includes("no hay desviación"));
  };
  for (const t of allThreads) {
    const latest = db
      .select({ verdict: analyses.verdict, deviation: analyses.deviation, analysisDate: analyses.analysisDate })
      .from(analyses)
      .where(eq(analyses.threadId, t.id))
      .orderBy(desc(analyses.analysisDate))
      .limit(1)
      .get();
    if (latest) {
      verdictMap.set(t.id, latest.verdict);
      if (latest.analysisDate >= cutoff24) freshSet.add(t.id);
      devMap.set(t.id, hasDev(latest.deviation));
    }
  }

  // Todos los links
  const allLinks = db.select().from(threadLinks).all();

  /*
   * FIX DEL BUG DE LA RED: los links pueden apuntar a teatros inactivos
   * (consolidación/poda semanal los desactiva). d3-force revienta con
   * "node not found" si una arista referencia un nodo ausente, así que:
   *   1) solo se conservan aristas con AMBOS extremos entre los nodos activos;
   *   2) se normaliza el par (min,max) y se fusionan duplicados invertidos
   *      (sumando confirmaciones y quedándose con la fuerza máxima).
   */
  const activeIds = new Set(allThreads.map((t) => t.id));
  const merged = new Map<string, {
    source: number;
    target: number;
    linkType: string;
    strength: number;
    rationale: string;
    timesConfirmed: number;
  }>();

  for (const l of allLinks) {
    if (!activeIds.has(l.threadA) || !activeIds.has(l.threadB)) continue;
    if (l.threadA === l.threadB) continue;
    const a = Math.min(l.threadA, l.threadB);
    const b = Math.max(l.threadA, l.threadB);
    const key = `${a}-${b}`;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, {
        source: a,
        target: b,
        linkType: l.linkType,
        strength: l.strength,
        rationale: l.rationale,
        timesConfirmed: l.timesConfirmed ?? 1,
      });
    } else {
      prev.timesConfirmed += l.timesConfirmed ?? 1;
      if (l.strength > prev.strength) {
        prev.strength = l.strength;
        prev.linkType = l.linkType;
        prev.rationale = l.rationale;
      }
    }
  }

  const edges = [...merged.values()].map((e) => ({
    source: e.source,
    target: e.target,
    linkType: e.linkType,
    strength: e.strength,
    rationale: e.rationale,
    timesConfirmed: e.timesConfirmed,
    stable: e.timesConfirmed >= 2,
  }));

  const linkSet = new Set<number>();
  for (const e of edges) {
    linkSet.add(e.source);
    linkSet.add(e.target);
  }

  const nodes = allThreads
    .filter((t) => linkSet.has(t.id))
    .map((t) => {
      const domains = parseDomains(t.domains);
      return {
        id: t.id,
        title: t.title,
        verdict: verdictMap.get(t.id) ?? null,
        domains,
        primaryDomain: domains[0] ?? null,
        tensionLevel: t.tensionLevel ?? null,
        articleCount: articleCounts.get(t.id) ?? 0,
        fresh: freshSet.has(t.id),
        hasDeviation: devMap.get(t.id) ?? false,
      };
    });

  return NextResponse.json({ nodes, edges });
}
