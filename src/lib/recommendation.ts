import { db } from "./db/index";
import { threads, userSignals, threadFollows } from "./db/schema";

/*
 * recommendation.ts — MOTOR DE RECOMENDACIÓN PERSONALIZADA (explicable).
 *
 * Sin localStorage ni LLM: todo es aritmética sobre SQLite.
 *
 * 1. SEÑALES: el lector deja señales implícitas en `user_signals`
 *    (expandido=3, visto=2, leido=1.5) y explícitas con `thread_follows`
 *    (★ seguir) o `no_me_interesa` (penaliza el teatro).
 * 2. PERFIL DE INTERÉS: afinidad por dominio, país y actor = suma de pesos
 *    de las señales de los teatros que los contienen, con DECAIMIENTO
 *    temporal (half-life 14 días: lo que te interesó hace un mes pesa menos).
 *    Un teatro seguido aporta además su peso como tema.
 * 3. SCORE FINAL (en /api/dashboard):
 *      score_base + 25·seguido + 20·afinidad_normalizada − 30·descartado
 *      + 10·exploración
 *    donde afinidad_normalizada está en [0,1] respecto al teatro con más
 *    afinidad. "Exploración" marca un tema de alto score base al que el
 *    lector NO ha dado señal alguna (≈15-20 % de mezcla para evitar cámara
 *    de eco).
 * 4. EXPLICABILIDAD: cada fila devuelve `why` (por qué está ordenada ahí).
 */

export const HALF_LIFE_DAYS = 14;
export const FOLLOW_BOOST = 25;
export const AFFINITY_MAX_BOOST = 20;
export const DISMISS_PENALTY = 30;
export const EXPLORE_BOOST = 10;
const DISMISS_WINDOW_DAYS = 45;
const FOLLOW_TOPIC_WEIGHT = 6;

export const DOMAIN_LABELS: Record<string, string> = {
  energia_fosil: "Energía fósil",
  energia_nuclear: "Energía nuclear",
  energia_renovable: "Energía renovable",
  rutas_maritimas: "Rutas marítimas",
  rutas_terrestres: "Rutas terrestres",
  minerales_criticos: "Minerales críticos",
  semiconductores: "Semiconductores",
  armas_convencionales: "Armas convencionales",
  armas_estrategicas: "Armas estratégicas",
  agua_alimentos: "Agua y alimentos",
  finanzas: "Finanzas",
  datos_infraestructura: "Datos e infraestructura",
  migracion: "Migración",
  industria_manufactura: "Industria y manufactura",
  territorio: "Territorio",
  influencia_politica: "Influencia política",
};

export function domainLabel(domain: string): string {
  return DOMAIN_LABELS[domain] ?? domain.replace(/_/g, " ");
}

function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Decaimiento temporal: 1 hoy → 0.5 a los 14 días → 0.25 a los 28… */
function decay(createdAt: string, now: Date): number {
  const t = Date.parse(createdAt);
  if (!Number.isFinite(t)) return 1;
  const days = Math.max(0, (now.getTime() - t) / 86_400_000);
  return Math.pow(0.5, days / HALF_LIFE_DAYS);
}

export type InterestProfile = {
  /** Afinidad acumulada (con decaimiento) por dominio / país / actor */
  domains: Map<string, number>;
  countries: Map<string, number>;
  actors: Map<string, number>;
  /** Teatros seguidos (★) */
  follows: Set<number>;
  /** Teatros descartados con "no me interesa" vigente */
  dismissed: Set<number>;
  /** ¿Hay alguna señal registrada? (si no, no hay personalización) */
  hasHistory: boolean;
  signalCount: number;
};

export function getInterestProfile(now: Date = new Date()): InterestProfile {
  const domains = new Map<string, number>();
  const countries = new Map<string, number>();
  const actors = new Map<string, number>();
  const follows = new Set<number>();
  const dismissed = new Set<number>();

  const allThreads = db
    .select({
      id: threads.id,
      domains: threads.domains,
      countries: threads.countries,
      actors: threads.actors,
    })
    .from(threads)
    .all();
  const tmap = new Map(allThreads.map((t) => [t.id, t]));

  const add = (map: Map<string, number>, key: string, w: number) => {
    if (!key || w === 0) return;
    map.set(key, (map.get(key) ?? 0) + w);
  };
  const addTopics = (t: { domains: string | null; countries: string | null; actors: string | null }, w: number) => {
    for (const d of parseList(t.domains)) add(domains, d, w);
    for (const c of parseList(t.countries)) add(countries, c, w);
    for (const a of parseList(t.actors)) add(actors, a, w);
  };

  const signals = db.select().from(userSignals).all();
  let signalCount = 0;
  const positiveAfterDismiss = new Map<number, string>();
  const lastDismiss = new Map<number, string>();

  for (const s of signals) {
    if (!s.threadId) continue;
    if (s.signalType === "no_me_interesa") {
      const prev = lastDismiss.get(s.threadId);
      if (!prev || prev < s.createdAt) lastDismiss.set(s.threadId, s.createdAt);
      signalCount++;
      continue;
    }
    const t = tmap.get(s.threadId);
    if (!t) continue;
    const w = s.signalType === "expandido" ? 3 : s.signalType === "visto" ? 2 : 1.5;
    addTopics(t, w * decay(s.createdAt, now));
    signalCount++;
    const prevPos = positiveAfterDismiss.get(s.threadId);
    if (!prevPos || prevPos < s.createdAt) positiveAfterDismiss.set(s.threadId, s.createdAt);
  }

  // ★ Seguimientos explícitos: cuentan como señal fuerte (decae más despacio)
  for (const f of db.select().from(threadFollows).all()) {
    follows.add(f.threadId);
    const t = tmap.get(f.threadId);
    if (t) addTopics(t, FOLLOW_TOPIC_WEIGHT * Math.max(0.35, decay(f.createdAt, now)));
    signalCount++;
  }

  // Descartados: "no me interesa" vigente si no ha habido señal positiva después
  for (const [tid, ts] of lastDismiss) {
    const days = (now.getTime() - Date.parse(ts)) / 86_400_000;
    if (days > DISMISS_WINDOW_DAYS) continue;
    const revived = positiveAfterDismiss.get(tid);
    if (!revived || revived < ts) dismissed.add(tid);
  }

  return { domains, countries, actors, follows, dismissed, hasHistory: signalCount > 0, signalCount };
}

export type TopicThread = {
  id: number;
  domains: string | null;
  countries: string | null;
  actors: string | null;
};

/** Afinidad cruda del teatro = sus dominios + países + actores ponderados. */
export function affinityForThread(
  t: TopicThread,
  profile: InterestProfile
): { raw: number; topDomain: string | null } {
  let raw = 0;
  let topDomain: string | null = null;
  let topVal = 0;
  for (const d of parseList(t.domains)) {
    const v = profile.domains.get(d) ?? 0;
    raw += v;
    if (v > topVal) {
      topVal = v;
      topDomain = d;
    }
  }
  for (const c of parseList(t.countries)) raw += (profile.countries.get(c) ?? 0) * 0.35;
  for (const a of parseList(t.actors)) raw += (profile.actors.get(a) ?? 0) * 0.35;
  return { raw, topDomain };
}
