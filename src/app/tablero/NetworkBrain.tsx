"use client";

import { useEffect, useRef } from "react";
import { forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide } from "d3-force";
import {
  DOMAIN_COLORS,
  LINK_STYLE,
  abbrevTitle,
  edgeEndpoint,
  edgeKey,
  type NetworkNode,
  type NetworkEdge,
  type PropagationResult,
} from "./graph-utils";

/*
 * NetworkBrain — la red como "cerebro" 3D en un <canvas> 2D (sin WebGL ni
 * dependencias nuevas).
 *
 *   GEOMETRÍA: layout d3-force en el plano (x,y) + capa z por macro-dominio
 *   (energía / rutas / economía / recursos / poder). Proyección en
 *   perspectiva propia, auto-rotación lenta, arrastrar = orbitar,
 *   rueda/pinza = zoom.
 *
 *   NEURONAS: color por dominio; radio por artículos; halo (glow) si hubo
 *   análisis en las 24 h (fresh); anillo rojo si hay desviación; anillo
 *   azul en la ruta seleccionada o en la propagación.
 *
 *   SINAPSIS: grosor por fuerza, opacidad por estabilidad; niebla por
 *   profundidad. Pulsos viajando por las aristas cuyos extremos están
 *   activos (un "cerebro encendido" las noches con novedad).
 *
 *   PROPAGACIÓN: si se pasa `propagation`, solo se ilumina el árbol de
 *   transmisión (grado de exposición) y el resto cae a la penumbra.
 *
 *   Respeta prefers-reduced-motion: sin auto-rotación ni pulsos.
 */

type BrainEdgeInput = {
  source: number | NetworkNode;
  target: number | NetworkNode;
  linkType: string;
  strength: number;
  rationale: string;
  timesConfirmed: number;
  stable: boolean;
};

type Props = {
  nodes: NetworkNode[];
  edges: BrainEdgeInput[];
  theme: "light" | "dark";
  selectedNodeId: number | null;
  selectedEdgeKey: string | null;
  activeDomain: string | null;
  activeLinkType: string | null;
  /** Secuencia de ids de la ruta (para resaltar cadena de transmisión) */
  path: number[] | null;
  propagation: PropagationResult | null;
  onSelectNode: (id: number) => void;
  onSelectEdge: (edge: NetworkEdge & { source: number; target: number }) => void;
};

type LNode = NetworkNode & { x: number; y: number; z: number };
type LEdge = {
  a: number;
  b: number;
  key: string;
  linkType: string;
  strength: number;
  rationale: string;
  timesConfirmed: number;
  stable: boolean;
};

/*
 * Capas z por macro-dominio: el cerebro queda "por planos" (energía arriba,
 * rutas, recursos, economía, poder abajo) y los vínculos atraviesan capas.
 */
const MACRO_LAYERS: Record<string, number> = {
  energia_fosil: -2,
  energia_nuclear: -2,
  energia_renovable: -2,
  rutas_maritimas: -1,
  rutas_terrestres: -1,
  territorio: -1,
  agua_alimentos: 0,
  finanzas: 1,
  semiconductores: 1,
  minerales_criticos: 1,
  industria_manufactura: 1,
  datos_infraestructura: 1,
  armas_convencionales: 2,
  armas_estrategicas: 2,
  influencia_politica: 2,
  migracion: 2,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export default function NetworkBrain({
  nodes,
  edges,
  theme,
  selectedNodeId,
  selectedEdgeKey,
  activeDomain,
  activeLinkType,
  path,
  propagation,
  onSelectNode,
  onSelectEdge,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef({ w: 1000, h: 600, dpr: 1 });
  const layoutRef = useRef<{ nodes: LNode[]; edges: LEdge[] }>({ nodes: [], edges: [] });
  // Posiciones proyectadas del último frame (hit-testing)
  const projRef = useRef(new Map<number, { X: number; Y: number; r: number }>());
  const yawRef = useRef(-0.45);
  const pitchRef = useRef(0.28);
  const zoomRef = useRef(1.08);
  const hoverRef = useRef<number | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const dragRef = useRef<{ moved: boolean; startX: number; startY: number; lastX: number; lastY: number } | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const timeRef = useRef(0);
  const reducedRef = useRef(false);

  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;
  const onSelectEdgeRef = useRef(onSelectEdge);
  onSelectEdgeRef.current = onSelectEdge;

  // Props siempre frescas para el bucle de dibujo
  const propsRef = useRef({ theme, selectedNodeId, selectedEdgeKey, activeDomain, activeLinkType, path, propagation });
  propsRef.current = { theme, selectedNodeId, selectedEdgeKey, activeDomain, activeLinkType, path, propagation };
  const drawRef = useRef<() => void>(() => {});

  /* ---------- 1. LAYOUT (d3-force 2D + capa z por macro-dominio) ---------- */
  useEffect(() => {
    if (nodes.length === 0) {
      layoutRef.current = { nodes: [], edges: [] };
      return;
    }
    const W = 1000;
    const H = 640;
    const simNodes = nodes.map((n) => ({ ...n }));
    const links = edges
      .map((e) => ({ source: edgeEndpoint(e.source), target: edgeEndpoint(e.target), strength: e.strength }))
      .filter((l) => l.source !== l.target);
    const sim = forceSimulation(simNodes as never[])
      .force("link", forceLink(links as never[]).id((d: any) => d.id).distance(150).strength((l: any) => 0.4 + l.strength / 8))
      .force("charge", forceManyBody().strength(-250))
      .force("center", forceCenter(W / 2, H / 2).strength(0.06))
      .force("collide", forceCollide((d: any) => 18 + Math.sqrt(d.articleCount || 1) * 2))
      .stop();
    sim.tick(280);

    const lNodes: LNode[] = (simNodes as Array<NetworkNode & { x?: number; y?: number }>).map((n) => {
      const layer = MACRO_LAYERS[n.primaryDomain ?? ""] ?? 0;
      return {
        ...n,
        x: (n.x ?? W / 2) - W / 2,
        y: (n.y ?? H / 2) - H / 2,
        z: layer * 95 + Math.sin(n.id * 12.9898) * 24,
      };
    });
    const lEdges: LEdge[] = edges.map((e) => {
      const a = edgeEndpoint(e.source);
      const b = edgeEndpoint(e.target);
      return {
        a,
        b,
        key: edgeKey(a, b),
        linkType: e.linkType,
        strength: e.strength,
        rationale: e.rationale,
        timesConfirmed: e.timesConfirmed,
        stable: e.stable,
      };
    });
    layoutRef.current = { nodes: lNodes, edges: lEdges };
    drawRef.current();
  }, [nodes, edges]);

  /* ---------- 2. DIBUJO ---------- */
  const draw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { w, h, dpr } = sizeRef.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const { nodes: lnodes, edges: ledges } = layoutRef.current;
    if (lnodes.length === 0) {
      projRef.current = new Map();
      return;
    }
    const p = propsRef.current;
    const dark = p.theme === "dark";
    const reduced = reducedRef.current;
    const tSec = timeRef.current;

    const baseTriple = dark ? "0.9 0.02 88" : "0.25 0.01 85";
    const fgStrong = dark ? "oklch(0.94 0.02 88)" : "oklch(0.12 0.01 85)";
    const accentTriple = dark ? "0.72 0.1 250" : "0.5 0.12 250";
    const alarmTriple = dark ? "0.65 0.19 26" : "0.55 0.18 22";
    const textTriple = dark ? "0.9 0.018 88" : "0.16 0.01 85";
    const labelBg = dark ? "0.148 0.006 74" : "0.98 0.002 95";
    const pulseTriple = dark ? "0.86 0.14 80" : "0.55 0.16 44";

    const cx = w / 2;
    const cy = h / 2;
    const yaw = yawRef.current;
    const pitch = pitchRef.current;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const focal = 1200;
    const baseScale = Math.min(w / 1150, h / 720) * zoomRef.current;

    // Proyección 3D → 2D (perspectiva)
    const proj = new Map<number, { X: number; Y: number; s: number; z2: number }>();
    let zMin = Infinity;
    let zMax = -Infinity;
    for (const n of lnodes) {
      const x1 = n.x * cosY + n.z * sinY;
      const z1 = -n.x * sinY + n.z * cosY;
      const y2 = n.y * cosP - z1 * sinP;
      const z2 = n.y * sinP + z1 * cosP;
      const s = focal / (focal + z2);
      const X = cx + x1 * s * baseScale;
      const Y = cy + y2 * s * baseScale;
      proj.set(n.id, { X, Y, s, z2 });
      if (z2 < zMin) zMin = z2;
      if (z2 > zMax) zMax = z2;
    }
    const zRange = Math.max(1, zMax - zMin);
    const fogOf = (z2: number) => clamp(1.08 - ((z2 - zMin) / zRange) * 0.72, 0.28, 1);

    const nodeMap = new Map(lnodes.map((n) => [n.id, n]));

    // Conjuntos de énfasis
    const pathSet = p.path ? new Set(p.path) : null;
    let pathEdges: Set<string> | null = null;
    if (p.path && p.path.length > 1) {
      pathEdges = new Set<string>();
      for (let i = 0; i < p.path.length - 1; i++) pathEdges.add(edgeKey(p.path[i], p.path[i + 1]));
    }
    const prop = p.propagation;
    const selectedId = p.selectedNodeId;
    const neighborSet: Set<number> | null = (() => {
      if (selectedId === null || pathSet || prop) return null;
      const s = new Set<number>([selectedId]);
      for (const e of ledges) {
        if (e.a === selectedId) s.add(e.b);
        if (e.b === selectedId) s.add(e.a);
      }
      return s;
    })();

    const nodeAlpha = (n: NetworkNode): number => {
      if (prop) {
        const ex = prop.exposure.get(n.id);
        if (ex === undefined) return 0.07;
        return n.id === prop.source ? 1 : 0.5 + 0.5 * Math.min(1, ex);
      }
      if (pathSet) return pathSet.has(n.id) ? 1 : 0.07;
      if (neighborSet) return neighborSet.has(n.id) ? 1 : 0.1;
      if (p.activeDomain && !(n.domains ?? []).includes(p.activeDomain)) return 0.1;
      return 1;
    };

    const edgeAlpha = (e: LEdge): number => {
      const base = e.stable ? 0.5 : 0.22;
      if (prop) return prop.edges.has(e.key) ? 0.95 : base * 0.12;
      if (pathEdges) return pathEdges.has(e.key) ? 1 : base * 0.12;
      if (selectedId !== null && neighborSet) return e.a === selectedId || e.b === selectedId ? 0.85 : base * 0.12;
      if (p.activeDomain) {
        const a = nodeMap.get(e.a);
        const b = nodeMap.get(e.b);
        const match =
          (a?.domains ?? []).includes(p.activeDomain) || (b?.domains ?? []).includes(p.activeDomain);
        return match ? Math.min(0.85, base * 1.5) : base * 0.12;
      }
      if (p.activeLinkType) return e.linkType === p.activeLinkType ? Math.min(0.85, base * 1.7) : base * 0.12;
      return base;
    };

    // ---- ARISTAS: de atrás hacia delante ----
    const edgeDraw = ledges
      .map((e) => {
        const pa = proj.get(e.a);
        const pb = proj.get(e.b);
        if (!pa || !pb) return null;
        return { e, pa, pb, depth: (pa.z2 + pb.z2) / 2 };
      })
      .filter((x): x is { e: LEdge; pa: { X: number; Y: number; s: number; z2: number }; pb: { X: number; Y: number; s: number; z2: number }; depth: number } => x !== null)
      .sort((a, b) => b.depth - a.depth);

    ctx.lineCap = "round";
    for (const { e, pa, pb } of edgeDraw) {
      const fog = fogOf((pa.z2 + pb.z2) / 2);
      const alpha = edgeAlpha(e) * fog;
      if (alpha < 0.012) continue;
      const highlight = !!prop?.edges.has(e.key) || !!pathEdges?.has(e.key);
      const isSel = p.selectedEdgeKey === e.key;
      const triple = highlight || isSel ? accentTriple : baseTriple;
      const scaleAvg = (pa.s + pb.s) / 2;
      const wBase = (0.55 + e.strength * 0.45) * clamp(scaleAvg * baseScale * 1.5, 0.55, 2.2);
      ctx.strokeStyle = `oklch(${triple} / ${clamp(alpha, 0, 1)})`;
      ctx.lineWidth = isSel ? wBase + 1.8 : highlight ? wBase + 1.1 : wBase;
      const style = LINK_STYLE[e.linkType] ?? "solid";
      ctx.setLineDash(style === "dashed" ? [6, 4] : style === "dotted" ? [1.6, 4] : []);
      ctx.beginPath();
      ctx.moveTo(pa.X, pa.Y);
      ctx.lineTo(pb.X, pb.Y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // ---- PULSOS SINÁPTICOS (solo si hay animación y ningún foco activo) ----
    if (!reduced && !prop && !pathEdges && selectedId === null && !p.activeDomain && !p.activeLinkType) {
      let pulsesDrawn = 0;
      for (let i = 0; i < edgeDraw.length && pulsesDrawn < 70; i++) {
        const { e, pa, pb } = edgeDraw[i];
        const a = nodeMap.get(e.a);
        const b = nodeMap.get(e.b);
        if (!a || !b || (!a.fresh && !b.fresh)) continue;
        if (edgeAlpha(e) < 0.18) continue;
        pulsesDrawn++;
        const speed = 0.14 + e.strength * 0.055;
        const phase = (((tSec * speed + i * 0.371) % 1) + 1) % 1;
        const X = pa.X + (pb.X - pa.X) * phase;
        const Y = pa.Y + (pb.Y - pa.Y) * phase;
        const s = pa.s + (pb.s - pa.s) * phase;
        const R = Math.max(1.1, 2.1 * clamp(s * baseScale * 1.25, 0.6, 1.9));
        const fog = fogOf((pa.z2 + pb.z2) / 2);
        ctx.fillStyle = `oklch(${pulseTriple} / ${0.85 * fog})`;
        ctx.beginPath();
        ctx.arc(X, Y, R, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // ---- NEURONAS: de atrás hacia delante ----
    const nodeDraw = lnodes
      .map((n) => ({ n, pr: proj.get(n.id)! }))
      .sort((a, b) => b.pr.z2 - a.pr.z2);

    const newProjCache = new Map<number, { X: number; Y: number; r: number }>();
    const labelTargets: Array<{ n: LNode; X: number; Y: number; r: number; alpha: number; emphasis: boolean }> = [];

    for (const { n, pr } of nodeDraw) {
      const fog = fogOf(pr.z2);
      const alpha = nodeAlpha(n) * fog;
      // Radio por raíz cúbica de artículos (comprime los teatros gigantes) y tope duro
      const rWorld = 4.2 + Math.cbrt(Math.max(1, n.articleCount)) * 2.0;
      const r = Math.min(34, Math.max(2.4, rWorld * clamp(pr.s * baseScale * 1.2, 0.5, 1.7)));
      newProjCache.set(n.id, { X: pr.X, Y: pr.Y, r });
      const color = DOMAIN_COLORS[n.primaryDomain ?? "other"] ?? DOMAIN_COLORS.other;
      const isSel = selectedId === n.id;
      const isHover = hoverRef.current === n.id;
      const fresh = !!n.fresh;
      const dimmed = nodeAlpha(n) <= 0.12;

      // Halo / glow de neurona activa
      ctx.save();
      if (fresh && !dimmed) {
        const breath = reduced ? 0 : Math.sin(tSec * 1.5 + n.id * 0.7) * 3;
        ctx.shadowColor = color;
        ctx.shadowBlur = Math.max(0, (dark ? 18 : 10) + 5 * breath) * clamp(pr.s, 0.7, 1.3);
      }
      ctx.globalAlpha = clamp(alpha, 0.05, 1);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(pr.X, pr.Y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Núcleo más claro
      if (alpha > 0.35) {
        ctx.globalAlpha = clamp(alpha * 0.55, 0, 1);
        ctx.fillStyle = `oklch(${textTriple} / 1)`;
        ctx.beginPath();
        ctx.arc(pr.X - r * 0.25, pr.Y - r * 0.25, Math.max(0.8, r * 0.3), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      const ring = (radius: number, triple: string, width: number, ringAlpha: number) => {
        ctx.strokeStyle = `oklch(${triple} / ${clamp(ringAlpha, 0, 1)})`;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.arc(pr.X, pr.Y, radius, 0, Math.PI * 2);
        ctx.stroke();
      };

      if (dimmed) {
        // sin anillos para nodos en penumbra
      } else if (prop) {
        const ex = prop.exposure.get(n.id);
        if (n.id === prop.source) {
          ring(r + 5.5, accentTriple, 2.4, fog);
          ring(r + 10, accentTriple, 1, 0.5 * fog);
        } else if (ex !== undefined) {
          ring(r + 4 + 2 * Math.min(1, ex), accentTriple, 1.4, Math.max(0.35, ex) * fog);
        }
      } else if (pathSet) {
        if (pathSet.has(n.id)) ring(r + 4.2, accentTriple, 1.8, fog);
      } else {
        // Anillo rojo solo en neuronas ACTIVAS (24 h) con desviación: casi
        // todos los análisis reportan alguna desviación, así que marcarlas
        // todas sería ruido visual. El rojo señala "activa y en desviación".
        if (n.hasDeviation && fresh) ring(r + 3.4, alarmTriple, 1.7, 0.95 * fog);
        if (isSel || isHover) ring(r + 4.4, dark ? fgStrong : fgStrong, isSel ? 2.1 : 1.2, fog);
      }

      // Candidatos a etiqueta
      const emphasis = isSel || isHover;
      if (!dimmed && (emphasis || (pathSet?.has(n.id) ?? false) || (!pathSet && !prop && neighborSet?.has(n.id)) || (prop && (n.id === prop.source || (prop.hops.get(n.id) ?? 9) <= 1)))) {
        labelTargets.push({ n, X: pr.X, Y: pr.Y, r, alpha: Math.max(alpha, fog * 0.8), emphasis });
      }
    }
    projRef.current = newProjCache;

    // ---- ETIQUETAS (encima de todo; primero las enfáticas) ----
    labelTargets.sort((a, b) => Number(b.emphasis) - Number(a.emphasis));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const lt of labelTargets) {
      const fs = lt.emphasis ? 11.5 : 10.5;
      ctx.font = `${fs}px "IBM Plex Mono", ui-monospace, Menlo, monospace`;
      const text = abbrevTitle(lt.n.title, lt.emphasis ? 40 : 26);
      const tw = ctx.measureText(text).width;
      let ty = lt.Y - lt.r - 8;
      if (ty < 10) ty = lt.Y + lt.r + 10;
      const tx = clamp(lt.X, tw / 2 + 4, w - tw / 2 - 4);
      ctx.fillStyle = `oklch(${labelBg} / ${0.72 * clamp(lt.alpha, 0, 1)})`;
      ctx.fillRect(tx - tw / 2 - 3, ty - fs * 0.65, tw + 6, fs * 1.3);
      ctx.fillStyle = `oklch(${textTriple} / ${clamp(lt.alpha, 0, 1)})`;
      ctx.fillText(text, tx, ty);
    }
  };
  drawRef.current = draw;

  /* ---------- 3. TAMAÑO DEL CANVAS (ResizeObserver + devicePixelRatio) ---------- */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(200, rect.width);
      const h = Math.max(200, rect.height);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      sizeRef.current = { w, h, dpr };
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      drawRef.current();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  /* ---------- 4. INTERACCIÓN (orbitar, zoom, pinch, click) ---------- */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    reducedRef.current = reduced;

    const hitNode = (mx: number, my: number): number | null => {
      let best: number | null = null;
      let bestD = Infinity;
      for (const [id, pr] of projRef.current) {
        const d = Math.hypot(mx - pr.X, my - pr.Y);
        if (d <= pr.r + 5 && d < bestD) {
          bestD = d;
          best = id;
        }
      }
      return best;
    };
    const hitEdge = (mx: number, my: number): LEdge | null => {
      let best: LEdge | null = null;
      let bestD = 7; // px de tolerancia
      for (const e of layoutRef.current.edges) {
        const pa = projRef.current.get(e.a);
        const pb = projRef.current.get(e.b);
        if (!pa || !pb) continue;
        const dx = pb.X - pa.X;
        const dy = pb.Y - pa.Y;
        const len2 = dx * dx + dy * dy || 1;
        const t = clamp(((mx - pa.X) * dx + (my - pa.Y) * dy) / len2, 0, 1);
        const px = pa.X + dx * t;
        const py = pa.Y + dy * t;
        const d = Math.hypot(mx - px, my - py);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
      }
      return best;
    };

    const onPointerDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointersRef.current.size === 1) {
        dragRef.current = { moved: false, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY };
        canvas.style.cursor = "grabbing";
      } else if (pointersRef.current.size === 2) {
        const pts = [...pointersRef.current.values()];
        pinchRef.current = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), zoom: zoomRef.current };
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      if (pointersRef.current.has(e.pointerId)) pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointersRef.current.size === 2 && pinchRef.current) {
        const pts = [...pointersRef.current.values()];
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (pinchRef.current.dist > 0) {
          zoomRef.current = clamp((pinchRef.current.zoom * d) / pinchRef.current.dist, 0.5, 2.8);
        }
        return;
      }
      if (pointersRef.current.size === 1 && dragRef.current) {
        const drag = dragRef.current;
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) drag.moved = true;
        if (drag.moved) {
          yawRef.current += (e.clientX - drag.lastX) * 0.006;
          pitchRef.current = clamp(pitchRef.current + (e.clientY - drag.lastY) * 0.005, -1.1, 1.1);
        }
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
      } else if (pointersRef.current.size === 0) {
        const rect = canvas.getBoundingClientRect();
        hoverRef.current = hitNode(e.clientX - rect.left, e.clientY - rect.top);
        canvas.style.cursor = hoverRef.current !== null ? "pointer" : "grab";
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      const wasSingle = pointersRef.current.size === 1;
      pointersRef.current.delete(e.pointerId);
      if (pointersRef.current.size < 2) pinchRef.current = null;
      const drag = dragRef.current;
      if (wasSingle && drag && !drag.moved) {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const nid = hitNode(mx, my);
        if (nid !== null) {
          onSelectNodeRef.current(nid);
        } else {
          const ed = hitEdge(mx, my);
          if (ed) {
            onSelectEdgeRef.current({
              source: ed.a,
              target: ed.b,
              linkType: ed.linkType,
              strength: ed.strength,
              rationale: ed.rationale,
              timesConfirmed: ed.timesConfirmed,
              stable: ed.stable,
            } as NetworkEdge & { source: number; target: number });
          }
        }
      }
      if (pointersRef.current.size === 0) {
        dragRef.current = null;
        canvas.style.cursor = "grab";
      }
    };
    const onPointerLeave = () => {
      hoverRef.current = null;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomRef.current = clamp(zoomRef.current * (e.deltaY > 0 ? 0.92 : 1.08), 0.5, 2.8);
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.style.cursor = "grab";
    return () => {
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
    };
  }, []);

  /* ---------- 5. BUCLE DE ANIMACIÓN ---------- */
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    reducedRef.current = reduced;
    if (reduced) {
      drawRef.current();
      return;
    }
    let raf = 0;
    let last = performance.now();
    const loop = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      timeRef.current += dt;
      const dragging = pointersRef.current.size > 0;
      if (!dragging) yawRef.current += dt * 0.07; // auto-rotación lenta
      drawRef.current();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Redibujado inmediato si cambian las props con animación desactivada
  useEffect(() => {
    if (reducedRef.current) drawRef.current();
  });

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="Red de teatros como cerebro 3D: arrastra para rotar, rueda o pinza para zoom, pulsa una neurona o una sinapsis"
      style={{ width: "100%", height: "100%", display: "block", touchAction: "none" }}
    />
  );
}
