/*
 * graph-utils.ts — Tipos, colores y algoritmos del tablero de red.
 * Compartido entre page.tsx (controles/panel) y NetworkBrain.tsx (canvas 3D).
 */

export type NetworkNode = {
  id: number;
  title: string;
  verdict: string | null;
  domains: string[];
  primaryDomain: string | null;
  tensionLevel: number | null;
  articleCount: number;
  /** Actividad reciente: análisis en las últimas 24 h */
  fresh?: boolean;
  /** El último análisis tiene una desviación activa */
  hasDeviation?: boolean;
};

export type NetworkEdge = {
  source: number | NetworkNode;
  target: number | NetworkNode;
  linkType: string;
  strength: number;
  rationale: string;
  timesConfirmed: number;
  stable: boolean;
};

export type NetworkData = { nodes: NetworkNode[]; edges: NetworkEdge[] };

// Dominio → color (leyenda de la red y neuronas)
export const DOMAIN_COLORS: Record<string, string> = {
  energia_fosil: "oklch(0.68 0.12 55)",
  energia_nuclear: "oklch(0.68 0.12 85)",
  energia_renovable: "oklch(0.6 0.1 140)",
  rutas_maritimas: "oklch(0.62 0.1 220)",
  rutas_terrestres: "oklch(0.62 0.1 240)",
  minerales_criticos: "oklch(0.66 0.12 30)",
  semiconductores: "oklch(0.6 0.1 300)",
  armas_convencionales: "oklch(0.66 0.12 20)",
  armas_estrategicas: "oklch(0.66 0.12 350)",
  agua_alimentos: "oklch(0.62 0.1 160)",
  finanzas: "oklch(0.6 0.1 260)",
  datos_infraestructura: "oklch(0.6 0.1 200)",
  migracion: "oklch(0.62 0.1 90)",
  industria_manufactura: "oklch(0.62 0.1 70)",
  territorio: "oklch(0.64 0.1 40)",
  influencia_politica: "oklch(0.6 0.02 82)",
  other: "oklch(0.5 0.01 82)",
};

// linkType → estilo de línea
export const LINK_STYLE: Record<string, string> = {
  cadena_material: "solid",
  mismo_bloque: "solid",
  presion_coordinada: "dashed",
  competencia_recurso: "dashed",
  distraccion: "dotted",
  motor_interno: "dotted",
};

// Abrevia el título de un teatro para etiquetas.
export function abbrevTitle(title: string, max = 32): string {
  const cleaned = title.replace(/\s*[-—–|]\s*/g, " · ");
  return cleaned.length > max ? cleaned.slice(0, max - 1) + "…" : cleaned;
}

// Clave de par no dirigido (identifica aristas de forma estable).
export function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

export function edgeEndpoint(v: number | NetworkNode): number {
  return typeof v === "object" ? (v as NetworkNode).id : v;
}

/*
 * shortestPath — BFS sobre la red (no dirigida). Devuelve los ids de la
 * cadena de teatros entre `from` y `to` y las claves de las aristas.
 */
export function shortestPath(
  net: NetworkData | null,
  from: number,
  to: number
): { nodes: number[]; edges: Set<string> } | null {
  if (!net || from === to) return null;
  const adj = new Map<number, number[]>();
  for (const e of net.edges) {
    const s = edgeEndpoint(e.source);
    const t = edgeEndpoint(e.target);
    if (!adj.has(s)) adj.set(s, []);
    if (!adj.has(t)) adj.set(t, []);
    adj.get(s)!.push(t);
    adj.get(t)!.push(s);
  }
  const prev = new Map<number, number>();
  const seen = new Set<number>([from]);
  const queue: number[] = [from];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === to) break;
    for (const nb of adj.get(cur) ?? []) {
      if (!seen.has(nb)) {
        seen.add(nb);
        prev.set(nb, cur);
        queue.push(nb);
      }
    }
  }
  if (!seen.has(to)) return null;
  const path: number[] = [to];
  let cur = to;
  while (cur !== from) {
    const p = prev.get(cur);
    if (p === undefined) return null;
    cur = p;
    path.unshift(cur);
  }
  const edges = new Set<string>();
  for (let i = 0; i < path.length - 1; i++) edges.add(edgeKey(path[i], path[i + 1]));
  return { nodes: path, edges };
}

export type PropagationResult = {
  source: number;
  /** grado de exposición (0-1): fuente = 1 */
  exposure: Map<number, number>;
  /** saltos desde la fuente */
  hops: Map<number, number>;
  /** resto de teatros expuestos, ordenados por exposición descendente */
  order: number[];
  /** aristas que transmiten la señal */
  edges: Set<string>;
};

const PROPAGATION_MAX_HOPS = 3;
const PROPAGATION_MIN_EXPOSURE = 0.15;
/** Atenuación por salto base (se modula por fuerza y estabilidad). */
const PROPAGATION_HOP_BASE = 0.58;

/*
 * computePropagation — Simulación de propagación ("¿si estalla aquí, qué
 * toca?"). Relajación de exposición máxima:
 *
 *   exponente(destino) = max(exponente(destino), exponente(origen) × fuerza)
 *   fuerza(arista) = (strength/3) × (stable ? 0.8 : 0.55) × 0.58
 *
 * Máximo 3 saltos. Los nodos con exposición < 15 % no se consideran
 * afectados. `edges` son las aristas del árbol de mejor propagación.
 */
export function computePropagation(net: NetworkData | null, fromId: number): PropagationResult | null {
  if (!net) return null;
  const ids = new Set(net.nodes.map((n) => n.id));
  if (!ids.has(fromId)) return null;

  type AdjEdge = { to: number; pass: number; key: string };
  const adj = new Map<number, AdjEdge[]>();
  for (const e of net.edges) {
    const s = edgeEndpoint(e.source);
    const t = edgeEndpoint(e.target);
    if (!ids.has(s) || !ids.has(t) || s === t) continue;
    const pass = (Math.min(3, Math.max(1, e.strength)) / 3) * (e.stable ? 0.8 : 0.55) * PROPAGATION_HOP_BASE;
    if (!adj.has(s)) adj.set(s, []);
    if (!adj.has(t)) adj.set(t, []);
    const key = edgeKey(s, t);
    adj.get(s)!.push({ to: t, pass, key });
    adj.get(t)!.push({ to: s, pass, key });
  }

  const exposure = new Map<number, number>([[fromId, 1]]);
  const hops = new Map<number, number>([[fromId, 0]]);
  const parentEdge = new Map<number, string>();
  const queue: number[] = [fromId];

  while (queue.length > 0) {
    // pop del de mayor exposición
    queue.sort((a, b) => (exposure.get(b) ?? 0) - (exposure.get(a) ?? 0));
    const cur = queue.shift()!;
    const curExp = exposure.get(cur) ?? 0;
    const curHop = hops.get(cur) ?? 0;
    if (curHop >= PROPAGATION_MAX_HOPS) continue;
    for (const { to, pass, key } of adj.get(cur) ?? []) {
      const cand = curExp * pass;
      if (cand < PROPAGATION_MIN_EXPOSURE) continue;
      if (cand > (exposure.get(to) ?? 0) + 1e-9) {
        exposure.set(to, cand);
        hops.set(to, curHop + 1);
        parentEdge.set(to, key);
        if (!queue.includes(to)) queue.push(to);
      }
    }
  }

  const edges = new Set<string>();
  for (const key of parentEdge.values()) edges.add(key);

  const order = [...exposure.keys()]
    .filter((id) => id !== fromId)
    .sort((a, b) => (exposure.get(b) ?? 0) - (exposure.get(a) ?? 0));

  return { source: fromId, exposure, hops, order, edges };
}
