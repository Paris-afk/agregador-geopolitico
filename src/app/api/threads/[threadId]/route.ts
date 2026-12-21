import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db/index";
import { threads, analyses, articles, articleThreads, sources, predictions, events, architectures, threadFollows, threadLinks } from "@/lib/db/schema";
import { eq, and, desc, asc } from "drizzle-orm";
import { getThreadPerspectiveCoverage } from "@/lib/threads";
import { byIso } from "country-code-lookup";

function parseJsonArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/*
 * GET /api/threads/[threadId]
 *
 * Devuelve los datos completos de un teatro para la página de lectura:
 *   - thread: id, title, description, state
 *   - latestAnalysis: el análisis más reciente con todos sus campos
 *   - perspectiveCoverage: desglose de perspectivas con conteo
 *   - articleCount: total de artículos del hilo
 *
 * Responde 404 si el thread no existe o no tiene análisis.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ threadId: string }> }
) {
  const { threadId } = await params;
  const id = Number(threadId);
  if (isNaN(id)) return NextResponse.json({ error: "id inválido" }, { status: 400 });

  const thread = db.select().from(threads).where(eq(threads.id, id)).get();
  if (!thread) return NextResponse.json({ error: "Teatro no encontrado" }, { status: 404 });

  const latest = db
    .select()
    .from(analyses)
    .where(eq(analyses.threadId, id))
    .orderBy(desc(analyses.analysisDate))
    .limit(1)
    .get();

  if (!latest) return NextResponse.json({ error: "Sin análisis" }, { status: 404 });

  /*
   * Confianza real de la predicción: la fila de `predictions` que apunta a este
   * análisis (source_type='thread', source_id=latest.id). Si el red-team la
   * refutó no hay fila, y confidence será null.
   */
  const latestPrediction = db
    .select({ confidence: predictions.confidence, statement: predictions.statement })
    .from(predictions)
    .where(and(eq(predictions.sourceType, "thread"), eq(predictions.sourceId, latest.id)))
    .get();

  const coverage = getThreadPerspectiveCoverage(id);

  /*
   * Artículos del hilo (con imagen y fuente) para la sección de fuentes
   * y la imagen destacada. Hasta 20, más recientes primero.
   */
  const threadArticles = db
    .select({
      id: articles.id,
      title: articles.title,
      url: articles.url,
      imageUrl: articles.imageUrl,
      sourceName: sources.name,
      bias: sources.bias,
    })
    .from(articleThreads)
    .innerJoin(articles, eq(articleThreads.articleId, articles.id))
    .innerJoin(sources, eq(articles.sourceId, sources.id))
    .where(eq(articleThreads.threadId, id))
    .orderBy(desc(articles.fetchedAt))
    .limit(20)
    .all();

  /*
   * CAPA v2 — eventos discretos del teatro (últimos 20), preguntas clave
   * abiertas (predicciones pending con su probabilidad) y arquitecturas
   * regionales relacionadas (cuyos miembros incluyen algún país/actor del
   * teatro; se compara nombre de país, no solo código ISO).
   */
  const threadEvents = db
    .select()
    .from(events)
    .where(eq(events.threadId, id))
    .orderBy(desc(events.createdAt))
    .limit(20)
    .all();

  const openPredictions = db
    .select({
      id: predictions.id,
      statement: predictions.statement,
      probability: predictions.probability,
      probabilityInitial: predictions.probabilityInitial,
      reviewDate: predictions.reviewDate,
      lastCheckedAt: predictions.lastCheckedAt,
      indicators: predictions.indicators,
    })
    .from(predictions)
    .where(and(eq(predictions.threadId, id), eq(predictions.status, "pending")))
    .orderBy(asc(predictions.reviewDate))
    .limit(10)
    .all();

  const countryTerms = parseJsonArray(thread.countries).flatMap((code) => {
    const terms = [code];
    try {
      const info = byIso(code);
      if (info?.country) terms.push(info.country);
    } catch {
      /* código no reconocido */
    }
    return terms;
  });
  const entityTerms = [...countryTerms, ...parseJsonArray(thread.actors)].map((t) => t.toLowerCase().trim()).filter(Boolean);
  const relatedArchitectures = db
    .select()
    .from(architectures)
    .orderBy(desc(architectures.updatedAt))
    .all()
    .filter((arch) => {
      const members = parseJsonArray(arch.members).map((m) => m.toLowerCase().trim());
      return members.some((m) => entityTerms.includes(m));
    })
    .slice(0, 8);

  /*
   * ¿El lector sigue este teatro? (★ thread_follows) y sus conexiones con
   * otros teatros (thread_links): la narrativa que "une" noticias — cada
   * conexión lleva su linkType, fuerza y racional material.
   */
  const followed = !!db.select().from(threadFollows).where(eq(threadFollows.threadId, id)).get();

  const allLinks = db.select().from(threadLinks).all();
  const connectedIds = new Set<number>();
  const myLinks = allLinks
    .filter((l) => l.threadA === id || l.threadB === id)
    .sort((a, b) => b.strength - a.strength || b.timesConfirmed - a.timesConfirmed);
  for (const l of myLinks) connectedIds.add(l.threadA === id ? l.threadB : l.threadA);
  const connectedRows = connectedIds.size > 0 ? db.select().from(threads).all() : [];
  const connTitle = new Map(connectedRows.map((t) => [t.id, t.title]));
  const connections = myLinks.slice(0, 12).map((l) => {
    const otherId = l.threadA === id ? l.threadB : l.threadA;
    return {
      threadId: otherId,
      title: connTitle.get(otherId) ?? `Teatro ${otherId}`,
      linkType: l.linkType,
      strength: l.strength,
      rationale: l.rationale,
      timesConfirmed: l.timesConfirmed,
      stable: l.timesConfirmed >= 2,
      active: connectedRows.find((t) => t.id === otherId)?.active ?? null,
    };
  });

  return NextResponse.json({
    thread: {
      id: thread.id,
      title: thread.title,
      description: thread.description,
      state: thread.state,
      countries: thread.countries,
      actors: thread.actors,
      domains: thread.domains,
      tensionLevel: thread.tensionLevel,
    },
    latestAnalysis: {
      ...latest,
      predictionConfidence: latestPrediction?.confidence ?? null,
      registeredStatement: latestPrediction?.statement ?? null,
    },
    perspectiveCoverage: coverage,
    articleCount: coverage.totalArticles,
    articles: threadArticles,
    events: threadEvents,
    openPredictions,
    architectures: relatedArchitectures,
    followed,
    connections,
  });
}
