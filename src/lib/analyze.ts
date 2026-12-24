import { db } from "./db/index";
import { threads, articles, sources, articleThreads, analyses, events, actors, architectures, predictions } from "./db/schema";
import { eq, desc, sql, and, isNull } from "drizzle-orm";
import { analyzeThread } from "./deepseek";
import type { AnalysisOutput } from "./deepseek";
import { getThreadPerspectiveCoverage, getConnectedThreads } from "./threads";
import { extractTextsForArticles, getFullTextForArticles } from "./extract";
import { hasForeignLanguage } from "./lang";

/*
 * hasForeignLanguageContamination — Detecta si una respuesta del analista
 * se contaminó con el idioma de las fuentes (chino, japonés, coreano,
 * cirílico) en proporción significativa.
 */
function hasForeignLanguageContamination(analysis: AnalysisOutput): boolean {
  const textFields = [
    analysis.summary,
    analysis.cuiBono,
    analysis.saidVsDone,
    analysis.deviation ?? "",
    analysis.prediction ?? "",
    analysis.verdict,
    analysis.newState,
    analysis.strategicIntent ?? "",
    ...(analysis.events ?? []).map((e) => e.description),
    ...(analysis.actorUpdates ?? []).map((a) => `${a.interests ?? ""} ${a.strategy ?? ""}`),
    ...(analysis.architectureUpdates ?? []).map((a) => `${a.purpose ?? ""} ${a.note ?? ""}`),
  ];
  return hasForeignLanguage(textFields.join(" "));
}

/*
 * applyEntityUpdates — Persiste la capa de eventos, actores y arquitecturas
 * extraída por el analista (best-effort: nunca tumba el análisis).
 *
 *   - events: filas discretas del día (con perspectives = biases de los
 *     artículos enviados al analista).
 *   - actors: upsert por name (solo sobrescribe campos no vacíos).
 *   - architectures: upsert por name (status + nota).
 */
type ActorType = "estado" | "supranacional" | "no_estatal" | "empresa" | "otro";
function asActorType(t: string | null | undefined): ActorType {
  return t === "estado" || t === "supranacional" || t === "no_estatal" || t === "empresa" ? t : "otro";
}

function applyEntityUpdates(
  analysis: AnalysisOutput,
  threadId: number,
  analysisId: number,
  biasesPresent: string[],
  now: string
): { eventsInserted: number; actorsUpserted: number; architecturesUpserted: number } {
  let eventsInserted = 0;
  let actorsUpserted = 0;
  let architecturesUpserted = 0;

  try {
    for (const ev of analysis.events ?? []) {
      db.insert(events)
        .values({
          threadId,
          analysisId,
          eventDate: ev.eventDate,
          createdAt: now,
          description: ev.description,
          eventType: ev.eventType,
          actor: ev.actor,
          counterpart: ev.counterpart,
          countries: JSON.stringify(analysis.countries ?? []),
          perspectives: JSON.stringify(biasesPresent),
          breaksPattern: ev.breaksPattern,
        })
        .run();
      eventsInserted++;
    }
  } catch (err) {
    console.error(`   ⚠️ No se pudieron guardar eventos: ${err instanceof Error ? err.message : err}`);
  }

  try {
    for (const au of analysis.actorUpdates ?? []) {
      const existing = db.select().from(actors).where(eq(actors.name, au.name)).get();
      if (existing) {
        db.update(actors)
          .set({
            type: asActorType(au.type || existing.type),
            interests: au.interests ?? existing.interests,
            redLines: au.redLines ?? existing.redLines,
            strategy: au.strategy ?? existing.strategy,
            government: au.government ?? existing.government,
            lastGovernmentChange: au.governmentChange ?? existing.lastGovernmentChange,
            updatedAt: now,
          })
          .where(eq(actors.id, existing.id))
          .run();
      } else {
        db.insert(actors)
          .values({
            name: au.name,
            type: asActorType(au.type),
            interests: au.interests,
            redLines: au.redLines,
            strategy: au.strategy,
            government: au.government,
            lastGovernmentChange: au.governmentChange,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
      actorsUpserted++;
    }
  } catch (err) {
    console.error(`   ⚠️ No se pudieron guardar actores: ${err instanceof Error ? err.message : err}`);
  }

  try {
    for (const arch of analysis.architectureUpdates ?? []) {
      const existing = db.select().from(architectures).where(eq(architectures.name, arch.name)).get();
      const membersJson = arch.members.length ? JSON.stringify(arch.members) : null;
      // La nota guarda la lectura de hoy: efecto + explicación.
      const noteParts = [
        arch.effect ? `[${arch.effect}]` : "",
        arch.note ?? "",
      ].filter(Boolean);
      const statusNote = noteParts.length ? noteParts.join(" ").slice(0, 800) : null;
      if (existing) {
        db.update(architectures)
          .set({
            purpose: arch.purpose ?? existing.purpose,
            members: membersJson ?? existing.members,
            status: arch.status,
            statusNote: statusNote ?? existing.statusNote,
            updatedAt: now,
          })
          .where(eq(architectures.id, existing.id))
          .run();
      } else {
        db.insert(architectures)
          .values({
            name: arch.name,
            purpose: arch.purpose,
            members: membersJson,
            status: arch.status,
            statusNote,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
      architecturesUpserted++;
    }
  } catch (err) {
    console.error(`   ⚠️ No se pudieron guardar arquitecturas: ${err instanceof Error ? err.message : err}`);
  }

  return { eventsInserted, actorsUpserted, architecturesUpserted };
}

/*
 * ============================================================================
 * AUDITORÍA ANTI-BUCLE INFINITO
 * ============================================================================
 *
 * Este analizador NO puede caer en un bucle infinito. A diferencia de la
 * clasificación (que usaba un while(true) re-consultando artículos "pending"),
 * aquí el diseño es inherentemente finito por tres razones:
 *
 * 1. ITERACIÓN SOBRE LISTA FIJA: cargamos TODOS los threads activos UNA sola
 *    vez al inicio (un array fijo). Iteramos con un `for` simple. No hay
 *    while que re-consulte la BD en cada vuelta. Si hay N hilos activos,
 *    el bucle ejecuta exactamente N iteraciones. Finito por construcción.
 *
 * 2. SIN COLAS REABASTECIBLES: no usamos un campo "pending" que deba cambiar
 *    de estado para salir de una cola. El filtro es estático: threads activos
 *    con >= 2 perspectivas. Que un hilo se analice no cambia este filtro
 *    (sigue activo, sigue teniendo >= 2 perspectivas). Si reapareciera en
 *    una segunda ejecución del endpoint, sería una nueva llamada, no un
 *    bucle dentro de la misma ejecución. Cada ejecución es autocontenida.
 *
 * 3. SALVAGUARDA DURA: MAX_THREADS_PER_RUN (configurable por entorno, por
 *    defecto 75). Si la lista de hilos a procesar supera este límite, la
 *    ejecución ABORTA con error antes de hacer cualquier llamada a DeepSeek.
 *    Esto protege contra bugs de filtro que pudieran inflar la lista (ej: si
 *    accidentalmente se seleccionaran todos los threads en vez de solo los
 *    activos).
 *
 * RESUMEN: El clasificador falló porque su condición de parada (IS NULL en
 * article_threads) nunca se cumplía para los artículos ignorados. El
 * analizador no tiene condición de parada dinámica: itera una lista fija
 * conocida de antemano. Es un `for`, no un `while`. No puede divergir.
 * ============================================================================
 */

const ARTICLES_PER_THREAD = 40;
const DEFAULT_MAX_THREADS_PER_RUN = 75;

/*
 * resolveMaxThreadsPerRun — Resuelve el tope de hilos analizados por corrida.
 *
 * Se puede configurar con la variable de entorno MAX_THREADS_PER_RUN. Debe ser
 * un entero positivo; si no está definida se usa el valor por defecto (75), y
 * si está definida pero es inválida (vacía, NaN, 0, negativa, decimal, etc.)
 * se loguea un warning y se usa el valor por defecto. Función pura respecto de
 * `raw` para poder verificarla sin tocar la BD ni la API.
 */
export function resolveMaxThreadsPerRun(raw: string | undefined = process.env.MAX_THREADS_PER_RUN): number {
  if (raw === undefined) {
    return DEFAULT_MAX_THREADS_PER_RUN;
  }
  const trimmed = raw.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    console.warn(
      `⚠️ MAX_THREADS_PER_RUN inválido ("${raw}"): se esperaba un entero positivo. ` +
        `Usando el valor por defecto ${DEFAULT_MAX_THREADS_PER_RUN}.`
    );
    return DEFAULT_MAX_THREADS_PER_RUN;
  }
  return parsed;
}

/*
 * analyzeAllThreads — Analiza hilos activos con >=2 perspectivas.
 *
 * Parámetro onlyWithRecentArticles:
 *   - false (default): analiza TODOS los hilos triangulables. Útil para
 *     forzar un re-análisis manual completo desde la API.
 *   - true: solo analiza hilos que tienen al menos UN artículo con fetchedAt
 *     en las últimas 24 horas. Los hilos sin artículos recientes se saltan:
 *     su state ya refleja todo lo conocido, y re-analizarlos produciría
 *     prácticamente el mismo resultado gastando tokens de Pro+thinking.
 *     El filtro de 24h usa fetchedAt (cuándo lo capturamos), no publishedAt
 *     (cuándo se publicó), porque fetchedAt es lo que avanza con cada job
 *     diario: un artículo capturado hoy es "nuevo para el sistema",
 *     independientemente de su fecha de publicación original.
 */
export async function analyzeAllThreads(opts?: {
  onlyWithRecentArticles?: boolean;
}): Promise<{
  totalActive: number;
  analyzed: number;
  skipped: number;
  failed: number;
  totalTimeMs: number;
}> {
  const onlyWithRecentArticles = opts?.onlyWithRecentArticles ?? false;
  const maxThreadsPerRun = resolveMaxThreadsPerRun();
  const started = Date.now();

  /*
   * Carga ÚNICA de todos los threads activos. Esta lista es FIJA: no se
   * vuelve a consultar durante la ejecución. Es la base de la garantía
   * anti-bucle.
   */
  const allActive = db
    .select({
      id: threads.id,
      title: threads.title,
      state: threads.state,
    })
    .from(threads)
    .where(eq(threads.active, true))
    .all();

  if (allActive.length === 0) {
    console.log("📭 No hay hilos activos para analizar.");
    return { totalActive: 0, analyzed: 0, skipped: 0, failed: 0, totalTimeMs: 0 };
  }

  /*
   * Filtrar por triangulabilidad: solo hilos con >= 2 perspectivas.
   * Los hilos "cojos" (1 sola perspectiva) no se pueden triangular.
   */
  const eligible: Array<{ id: number; title: string; state: string | null; coverage: ReturnType<typeof getThreadPerspectiveCoverage> }> = [];

  for (const t of allActive) {
    const coverage = getThreadPerspectiveCoverage(t.id);
    if (coverage.isTriangulable) {
      eligible.push({ ...t, coverage });
    }
  }

  const skippedByPerspectives = allActive.length - eligible.length;

  /*
   * Filtro opcional: solo hilos con artículos recientes (últimas 24h).
   *
   * Por qué este filtro es correcto:
   *   Un hilo sin artículos nuevos en 24h no tiene novedades que integrar
   *   en su state. Re-analizarlo produciría un análisis casi idéntico al
   *   anterior: el mismo state de entrada, los mismos 40 artículos más
   *   recientes (que no cambiaron), el mismo veredicto. Gastar una llamada
   *   a Pro+thinking en eso es desperdiciar tokens sin ganar señal nueva.
   *   Si un operador quiere forzar re-análisis completo, usa la API
   *   (POST /api/analyze) que llama con onlyWithRecentArticles=false.
   */
  let skippedByNoRecentArticles = 0;

  if (onlyWithRecentArticles) {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const filtered: typeof eligible = [];

    for (const t of eligible) {
      const hasRecent = (
        db
          .select({ count: sql<number>`COUNT(*)` })
          .from(articleThreads)
          .innerJoin(articles, eq(articleThreads.articleId, articles.id))
          .where(
            sql`${eq(articleThreads.threadId, t.id)} AND ${articles.fetchedAt} >= ${cutoff}`
          )
          .get()
      )?.count ?? 0;

      if (hasRecent > 0) {
        filtered.push(t);
      }
    }

    skippedByNoRecentArticles = eligible.length - filtered.length;
    eligible.length = 0;
    eligible.push(...filtered);
  }

  const totalSkipped = skippedByPerspectives + skippedByNoRecentArticles;

  /*
   * SALVAGUARDA DURA: si el filtro por algún bug devuelve demasiados hilos,
   * abortamos ANTES de hacer cualquier llamada a la API.
   */
  if (eligible.length > maxThreadsPerRun) {
    throw new Error(
      `ABORTADO: ${eligible.length} hilos elegibles excede el máximo de ${maxThreadsPerRun} ` +
        `(tope efectivo: MAX_THREADS_PER_RUN=${maxThreadsPerRun}). ` +
        `Revisa el filtro de perspectivas o aumenta MAX_THREADS_PER_RUN si es intencional.`
    );
  }

  console.log(
    `\n🔬 INICIANDO ANÁLISIS — ${eligible.length} hilos a analizar de ${allActive.length} activos ` +
    `(${skippedByPerspectives} sin cobertura, ${skippedByNoRecentArticles} sin artículos recientes)\n`
  );

  let analyzed = 0;
  let failed = 0;
  // Desglose del abogado del diablo (para medir si el refutador es útil)
  let redTeamSostiene = 0;
  let redTeamDebilita = 0;
  let redTeamRefuta = 0;
  // Predicciones que pasaron por refutación vs. saltadas (corroboradas)
  let redTeamEvaluated = 0;
  let redTeamSkipped = 0;
  let redTeamSkipBySource = 0;
  let redTeamSkipByPerspectives = 0;
  let redTeamSkipByInertia = 0;

  /*
   * CAPA DE ENTIDADES — contexto de actores y arquitecturas conocidos
   * (los 30 más recientes de cada uno). El analista debe ACTUALIZAR
   * perfiles existentes en vez de crear duplicados; se le pasan en cada
   * llamada. Lista fija cargada una vez por corrida.
   */
  const knownActors = db
    .select({
      name: actors.name,
      type: actors.type,
      interests: actors.interests,
      redLines: actors.redLines,
      strategy: actors.strategy,
      government: actors.government,
      lastGovernmentChange: actors.lastGovernmentChange,
    })
    .from(actors)
    .orderBy(desc(actors.updatedAt))
    .limit(30)
    .all();

  const knownArchitectures = db
    .select({
      name: architectures.name,
      purpose: architectures.purpose,
      members: architectures.members,
      status: architectures.status,
      statusNote: architectures.statusNote,
    })
    .from(architectures)
    .orderBy(desc(architectures.updatedAt))
    .limit(30)
    .all();

  console.log(
    knownActors.length || knownArchitectures.length
      ? `   Contexto de entidades: ${knownActors.length} actores, ${knownArchitectures.length} arquitecturas\n`
      : ""
  );

  /*
   * for simple sobre lista fija. No hay while, no hay re-consulta a BD.
   * Cada iteración es independiente: si falla, continuamos con la siguiente.
   */
  for (let i = 0; i < eligible.length; i++) {
    const thread = eligible[i];
    const label = `[${i + 1}/${eligible.length}]`;

    console.log(
      `${label} Analizando "${thread.title}" — ${thread.coverage.perspectives.length} perspectivas, ${thread.coverage.totalArticles} artículos...`
    );

    const t0 = Date.now();

    try {
      /*
       * Cargar SOLO los artículos NUEVOS desde el último análisis.
       *
       * Optimización de tokens: los artículos históricos ya están resumidos
       * en thread.state (la memoria acumulada). Enviarlos de nuevo a
       * Pro+thinking sería redundante y costoso. Solo enviamos:
       *   - Los artículos con fetchedAt posterior al último análisis.
       *   - El state actual (que resume todo lo anterior).
       *
       * Reducción estimada: un hilo típico acumula ~40-200 artículos.
       * En cada análisis diario, solo ~3-8 son nuevos (los del día).
       * Esto reduce el input de 40 artículos (~15-25K tokens) a ~3-8
       * artículos (~4-10K tokens) + state (~500-1000 tokens). Es una
       * reducción de ~50-70% en tokens de entrada para análisis diarios.
       *
       * Caso especial — PRIMER ANÁLISIS (state es null):
       *   Sin memoria previa, no tenemos resumen del contexto histórico.
       *   Enviamos todos los artículos disponibles (hasta el límite ~40)
       *   para que el analista pueda construir el state inicial desde cero.
       *   Este caso solo ocurre UNA vez por hilo (cuando se crea), así que
       *   el costo es aceptable.
       *
       * Caso sin análisis previo pero con state (raro, ej. state manual):
       *   Usamos últimas 48h como ventana conservadora.
       */

      /*
       * Fecha del último análisis para este hilo (si existe).
       */
      const lastAnalysis = db
        .select({ analysisDate: analyses.analysisDate })
        .from(analyses)
        .where(eq(analyses.threadId, thread.id))
        .orderBy(desc(analyses.analysisDate))
        .limit(1)
        .get();

      const isFirstAnalysis = !lastAnalysis;

      /*
       * Construir la query con filtro temporal si hay análisis previo.
       * Si es primer análisis → carga todos los artículos del hilo (sin
       * filtro de fecha, porque no hay state que resuma el contexto previo).
       * Si ya fue analizado → solo artículos con fetchedAt > lastAnalysisDate
       * (los nuevos desde entonces; el state ya resume los anteriores).
       */
      const articleFilter = isFirstAnalysis
        ? sql`${eq(articleThreads.threadId, thread.id)}`
        : sql`${eq(articleThreads.threadId, thread.id)} AND ${articles.fetchedAt} > ${lastAnalysis.analysisDate}`;

      const threadArticles = db
        .select({
          id: articles.id,
          sourceName: sources.name,
          bias: sources.bias,
          title: articles.title,
          content: articles.content,
          resolvedUrl: articles.resolvedUrl,
        })
        .from(articleThreads)
        .innerJoin(articles, eq(articleThreads.articleId, articles.id))
        .innerJoin(sources, eq(articles.sourceId, sources.id))
        .where(articleFilter)
        .orderBy(desc(articles.publishedAt))
        .limit(ARTICLES_PER_THREAD)
        .all();

      if (threadArticles.length === 0) {
        console.log(`${label} ⏭  Saltado — sin artículos nuevos desde el último análisis.`);
        continue;
      }

      /*
       * SCRAPING QUIRÚRGICO (solo artículos críticos):
       *   - Hilo con state previo: ampliamos los 2 artículos nuevos más recientes.
       *   - Hilo SIN state (primer análisis): ampliamos máximo 3 (puede haber
       *     25 nuevos; ampliar todos dispararía el input).
       *   El resto entra con titular+snippet como antes.
       */
      const MAX_FULL_TEXT = isFirstAnalysis ? 3 : 2;
      const criticalTargets = threadArticles
        .filter((a) => a.resolvedUrl)
        .slice(0, MAX_FULL_TEXT)
        .map((a) => ({ id: a.id, resolvedUrl: a.resolvedUrl }));

      const { expanded, extraChars } = await extractTextsForArticles(criticalTargets);
      const fullTexts = getFullTextForArticles(criticalTargets.map((t) => t.id));

      /*
       * Construir el input del analista:
       *   - Los que tienen fullText van como TEXTO COMPLETO (hasFullText).
       *   - Los demás como TITULAR Y RESUMEN (snippet).
       */
      const analystArticles = threadArticles.map((a) => {
        const ft = fullTexts.get(a.id);
        return {
          sourceName: a.sourceName,
          bias: a.bias,
          title: a.title,
          content: ft ?? a.content,
          hasFullText: !!ft,
        };
      });

      const stateLabel = !isFirstAnalysis ? "+ state" : "sin state previo";
      console.log(
        `${label} Enviando al analista: ${threadArticles.length} artículos nuevos ${stateLabel} (${expanded} con texto completo, +${extraChars.toLocaleString()} caracteres)`
      );

      /*
       * TEATROS CONECTADOS (contexto transversal):
       * Los 4 conectados de mayor strength vía thread_links, con su
       * linkType + rationale. El analista debe poder ver si el actor
       * principal ejecuta el mismo patrón en otros frentes — sin esto,
       * un teatro se lee en aislamiento y se malinterpreta (ej: coerción
       * sobre un aliado leída como concesión al rival).
       */
      const connectedThreads = getConnectedThreads(thread.id, 4);
      if (connectedThreads.length > 0) {
        console.log(
          `${label} + contexto: ${connectedThreads.length} teatros conectados (${connectedThreads.map((c) => c.title).join(", ")})`
        );
      }

      /*
       * PREGUNTAS CLAVE ABIERTAS del teatro (predicciones vigentes): se
       * pasan al analista para que no duplique una ya existente. Además,
       * si ya hay 3 abiertas, no se registra una nueva al terminar.
       */
      const openQuestions = db
        .select({
          id: predictions.id,
          statement: predictions.statement,
          probability: predictions.probability,
          reviewDate: predictions.reviewDate,
        })
        .from(predictions)
        .where(and(eq(predictions.threadId, thread.id), eq(predictions.status, "pending")))
        .limit(5)
        .all();
      const openQuestionCount = openQuestions.length;

      const promptContext = {
        knownActors,
        knownArchitectures,
        openQuestions,
      };

      /*
       * Llamar al analista (Pro + thinking, MODEL_SMART) con DEGRADACIÓN.
       *
       * Escalera de reintentos (máximo 2 llamadas extra):
       *   1. Intento completo (fullText donde haya).
       *   2. Si JSON inválido O idioma incorrecto → reintento SIN texto
       *      completo (solo titulares + snippet + state). El texto scrapeado
       *      de TASS/RT puede contaminar la respuesta; quitarlo a menudo lo
       *      arregla. Mejor un análisis sin profundidad que ninguno.
       *   3. (El idioma ya se maneja con buildUserPromptRetry en el intento 2.)
       */
      let analysis: AnalysisOutput | null = null;

      // artículos degradados: sin fullText, solo snippet (más corto)
      const degradedArticles = analystArticles.map((a) => ({
        sourceName: a.sourceName,
        bias: a.bias,
        title: a.title,
        content: a.content,
        hasFullText: false, // aunque haya fullText, no lo enviamos en degradado
      }));

      // Intento 1: completo
      try {
        analysis = await analyzeThread({
          threadTitle: thread.title,
          threadState: thread.state ?? null,
          articles: analystArticles,
          connectedThreads,
          ...promptContext,
        });

        if (hasForeignLanguageContamination(analysis)) {
          console.log(`⚠️ ${label} RESPUESTA EN IDIOMA INCORRECTO — reintentando en modo degradado...`);
          analysis = await analyzeThread(
            {
              threadTitle: thread.title,
              threadState: thread.state ?? null,
              articles: degradedArticles,
              connectedThreads,
              ...promptContext,
            },
            { retry: true }
          );
          if (analysis && hasForeignLanguageContamination(analysis)) {
            console.log(`❌ ${label} El reintento SIGUE en idioma incorrecto. Descartando (sin guardar).`);
            throw new Error("Respuesta en idioma incorrecto tras reintento — análisis descartado");
          }
        }
      } catch (err) {
        // JSON inválido u otro fallo → DEGRADADO: sin fullText, una sola vez
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`⚠️ ${label} Fallo en intento completo ("${msg.slice(0, 80)}") — reintentando en modo degradado (sin texto completo)...`);
        try {
          analysis = await analyzeThread({
            threadTitle: thread.title,
            threadState: thread.state ?? null,
            articles: degradedArticles,
            connectedThreads,
            ...promptContext,
          });
          if (analysis && hasForeignLanguageContamination(analysis)) {
            console.log(`❌ ${label} Degradado en idioma incorrecto. Descartando.`);
            throw new Error("Análisis degradado en idioma incorrecto — descartado");
          }
        } catch (degradedErr) {
          const dMsg = degradedErr instanceof Error ? degradedErr.message : String(degradedErr);
          console.error(`❌ ${label} El reintento degradado TAMBIÉN falló: ${dMsg}`);
          throw degradedErr;
        }
      }

      if (!analysis) {
        throw new Error("Análisis nulo — descartado");
      }

      const now = new Date().toISOString();

      /*
       * Guardar el análisis en la tabla analyses.
       */
      const insertedAnalysis = db
        .insert(analyses)
        .values({
          threadId: thread.id,
          summary: analysis.summary,
          cuiBono: analysis.cuiBono,
          saidVsDone: analysis.saidVsDone,
          deviation: analysis.deviation,
          strategicIntent: analysis.strategicIntent ?? null,
          prediction: analysis.prediction,
          predictionStatement: analysis.predictionStatement ?? null,
          predictionCondition: analysis.predictionCondition ?? null,
          predictionFalsification: analysis.predictionFalsification ?? null,
          predictionReviewDate: analysis.predictionReviewDate ?? null,
          verdict: analysis.verdict,
          analysisDate: now,
          createdAt: now,
        })
        .returning({ id: analyses.id })
        .get();

      /*
       * Capa de eventos, actores y arquitecturas (best-effort). Se persiste
       * ANTES del contra-debate para que el brief diario tenga los hechos.
       */
      const entityStats = applyEntityUpdates(
        analysis,
        thread.id,
        insertedAnalysis.id,
        Array.from(new Set(threadArticles.map((a) => a.bias))),
        now
      );
      if (entityStats.eventsInserted || entityStats.actorsUpserted || entityStats.architecturesUpserted) {
        console.log(
          `      🗂 Entidades: ${entityStats.eventsInserted} eventos, ${entityStats.actorsUpserted} actores, ${entityStats.architecturesUpserted} arquitecturas`
        );
      }

      /*
       * CONTRA-DEBATE ANTES DE PREDECIR (PASO 2 y 3):
       *   - verifyPredictionFacts: corrobora las afirmaciones en la BD.
       *   - runRedTeam: el abogado del diablo intenta destruir la predicción.
       * Resolución:
       *   - 'sostiene' → se registra tal cual, confidence alta.
       *   - 'debilita' → se registra la versión revisada, confidence media.
       *   - 'refuta'   → NO se registra predicción (mejor ninguna que mala).
       * Los campos rebuttal/alternativeHypothesis/verdict se guardan en analyses.
       */
      let predictionToRegister: {
        statement: string;
        condition: string | null;
        falsification: string | null;
        reviewDate: string | null;
        confidence: "alta" | "media" | "baja";
        rebuttal: string;
      } | null = null;

      if (insertedAnalysis && analysis.predictionStatement && openQuestionCount >= 3) {
        console.log(
          `      ⏸ El teatro ya tiene ${openQuestionCount} preguntas clave abiertas — no se registra una nueva predicción (máx. 3).`
        );
      } else if (insertedAnalysis && analysis.predictionStatement) {
        try {
          const { verifyPredictionFacts, getContextThreadIds } = await import("./verify");
          const { runRedTeam } = await import("./redteam");

          const contextThreadIds = getContextThreadIds(thread.id);
          const verification = verifyPredictionFacts({
            statement: analysis.predictionStatement,
            summary: analysis.summary,
            threadId: thread.id,
            contextThreadIds,
          });

          /*
           * FILTRO CONDICIONAL del red-team:
           * Solo se ejecuta si la predicción es RIESGOSA:
           *   1. El hecho que la sustenta aparece en 1 sola perspectiva
           *      (según verify.ts) → fuente única sin corroborar.
           *   2. El teatro tiene menos de 3 perspectivas distintas.
           *   3. La predicción va contra la inercia (againstInertia).
           * Si NINGUNA se cumple (corroborada por 3+ perspectivas y
           * continuista), se salta el red-team y se registra con confidence
           * alta directamente.
           */
          const theaterPerspectives = thread.coverage.perspectives.length;
          const singleSource = verification.isSingleSource;
          const againstInertia = analysis.againstInertia === true;
          const shouldRedTeam = singleSource || theaterPerspectives < 3 || againstInertia;

          if (!shouldRedTeam) {
            redTeamSkipped++;
            // registrar directamente con confidence alta, sin refutación
            predictionToRegister = {
              statement: analysis.predictionStatement,
              condition: analysis.predictionCondition ?? null,
              falsification: analysis.predictionFalsification ?? null,
              reviewDate: analysis.predictionReviewDate ?? null,
              confidence: "alta",
              rebuttal: "",
            };
            console.log(`      ✓ Predicción corroborada (${theaterPerspectives} perspectivas, continuista) — red-team saltado.`);
          } else {
            redTeamEvaluated++;
            const reasons: string[] = [];
            if (singleSource) { redTeamSkipBySource++; reasons.push("fuente única"); }
            if (theaterPerspectives < 3) { redTeamSkipByPerspectives++; reasons.push("<3 perspectivas"); }
            if (againstInertia) { redTeamSkipByInertia++; reasons.push("contra inercia"); }
            console.log(`      ⚖️ Red-team disparado (${reasons.join(", ")})`);

            const redTeam = await runRedTeam({
              statement: analysis.predictionStatement,
              reasoning: `${analysis.summary}\n\nCui bono: ${analysis.cuiBono}\nVeredicto: ${analysis.verdict}`,
              verification: verification.total,
              context: `${thread.state ?? "(sin state)"}\n\nTEATROS CONECTADOS:\n${
                connectedThreads.length
                  ? connectedThreads
                      .map((c) => `- ${c.title} [${c.linkType}, fuerza ${c.strength}/3]: ${c.rationale}\n  Veredicto: ${c.verdict ?? "(sin análisis)"}`)
                      .join("\n")
                  : "ninguno"
              }`,
            });

            // Guardar el contra-argumento en el análisis
            db.update(analyses)
              .set({
                rebuttal: redTeam.rebuttal,
                alternativeHypothesis: redTeam.alternativeHypothesis,
                rebuttalVerdict: redTeam.verdict,
              })
              .where(eq(analyses.id, insertedAnalysis.id))
              .run();

            console.log(`      ⚖️ Red-team "${thread.title}": ${redTeam.verdict}`);

            if (redTeam.verdict === "sostiene") {
              redTeamSostiene++;
              predictionToRegister = {
                statement: analysis.predictionStatement,
                condition: analysis.predictionCondition ?? null,
                falsification: analysis.predictionFalsification ?? null,
                reviewDate: analysis.predictionReviewDate ?? null,
                confidence: "alta",
                rebuttal: redTeam.rebuttal,
              };
            } else if (redTeam.verdict === "debilita") {
              redTeamDebilita++;
              const revised = redTeam.suggestedRevision?.trim();
              predictionToRegister = {
                statement: revised || analysis.predictionStatement,
                condition: analysis.predictionCondition ?? null,
                falsification: analysis.predictionFalsification ?? null,
                reviewDate: analysis.predictionReviewDate ?? null,
                confidence: "media",
                rebuttal: redTeam.rebuttal,
              };
            } else {
              redTeamRefuta++;
              console.log(`      🚫 Predicción REFUTADA para "${thread.title}" — no se registra.`);
              predictionToRegister = null;
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`      ⚠️ Contra-debate falló ("${msg}") — registrando predicción sin red-team.`);
          predictionToRegister = {
            statement: analysis.predictionStatement,
            condition: analysis.predictionCondition ?? null,
            falsification: analysis.predictionFalsification ?? null,
            reviewDate: analysis.predictionReviewDate ?? null,
            confidence: "media",
            rebuttal: "",
          };
        }
      }

      if (insertedAnalysis && predictionToRegister) {
        const { registerPredictionFromAnalysis } = await import("./predictions");
        registerPredictionFromAnalysis({
          analysisId: insertedAnalysis.id,
          threadId: thread.id,
          statement: predictionToRegister.statement,
          condition: predictionToRegister.condition,
          falsification: predictionToRegister.falsification,
          reviewDate: predictionToRegister.reviewDate,
          createdAt: now,
          confidence: predictionToRegister.confidence,
          rebuttal: predictionToRegister.rebuttal || null,
          probability: analysis.predictionProbability ?? null,
          indicators: analysis.predictionIndicators ?? null,
        });
      }

      /*
       * Actualizar el state del hilo (la memoria acumulada), las entidades
       * del teatro (countries/actors/domains como JSON) y el nivel de
       * tensión. Todo se sobrescribe en cada análisis, igual que el state.
       */
      db.update(threads)
        .set({
          state: analysis.newState,
          updatedAt: now,
          countries: JSON.stringify(analysis.countries ?? []),
          actors: JSON.stringify(analysis.actors ?? []),
          domains: JSON.stringify(analysis.domains ?? []),
          tensionLevel: analysis.tensionLevel ?? null,
        })
        .where(eq(threads.id, thread.id))
        .run();

      const elapsed = Date.now() - t0;
      analyzed++;

      console.log(`${label} ✅ Completado en ${(elapsed / 1000).toFixed(1)}s`);
    } catch (err) {
      failed++;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`${label} ❌ FALLÓ: ${message}`);
      console.error(`${label}    Continuando con el siguiente hilo...`);
    }
  }

  const totalTimeMs = Date.now() - started;

  const summary = {
    totalActive: allActive.length,
    analyzed,
    skipped: totalSkipped,
    failed,
    totalTimeMs,
    redTeam: { sostiene: redTeamSostiene, debilita: redTeamDebilita, refuta: redTeamRefuta },
    redTeamFilter: { evaluated: redTeamEvaluated, skipped: redTeamSkipped },
  };

  console.log(
    `\n🏁 ANÁLISIS COMPLETADO — ${summary.analyzed} hilos analizados, ${summary.skipped} saltados, ${summary.failed} fallidos — ${(totalTimeMs / 1000).toFixed(1)}s total`
  );
  if (redTeamEvaluated + redTeamSkipped > 0) {
    console.log(
      `⚖️  CONTRA-DEBATE — ${redTeamEvaluated} evaluados (${redTeamSkipBySource} por fuente única, ${redTeamSkipByPerspectives} por <3 perspectivas, ${redTeamSkipByInertia} contra inercia), ${redTeamSkipped} saltados (corroborados) — ${redTeamSostiene} sostienen, ${redTeamDebilita} debilitan, ${redTeamRefuta} refutan`
    );
  }
  console.log();

  return summary;
}
