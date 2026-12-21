"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { IBM_Plex_Mono, Playfair_Display } from "next/font/google";
import type { CSSProperties } from "react";
import type { BiasValue } from "@/lib/sources-types";
import Nav from "@/components/Nav";

/*
 * ============================================================================
 * DASHBOARD — Boletín jerárquico (v3).
 *
 * Objetivo: menos saturación y una lectura con principio y fin.
 *   - Dos zonas: HOY (teatros con análisis en las últimas 24 h: 1 destacado +
 *     hasta 4 secundarios) y SEGUIMIENTO (resto de teatros activos, agrupados
 *     por dominio y colapsables).
 *   - Por defecto solo no leídos ("Estás al día" cuando no queda nada).
 *   - El titular es el veredicto del analista. Al pulsarlo se EXPANDE in-line
 *     (resumen + desviación + predicción + CTA a la página del teatro) y se
 *     marca como leído.
 *   - SCROLL = LEÍDO: si el titular permanece visible ≥60 % del viewport
 *     durante 1,5 s (pestaña visible), se marca leído en background con
 *     optimistic update (PATCH /api/analyses/[id]/read). El destacado de
 *     portada NO se auto-marca: requiere clic.
 *   - Arriba, los movimientos del briefing diario ACH (/hoy).
 * ============================================================================
 */

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
});

const playfair = Playfair_Display({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-serif",
});

// --- Tipos ---

type Thread = { id: number; title: string; description: string | null; state: string | null; domains?: string[]; countries?: string[] };

type Analysis = {
  id: number;
  threadId: number | null;
  summary: string;
  cuiBono: string;
  saidVsDone: string;
  deviation: string | null;
  strategicIntent?: string | null;
  prediction: string | null;
  predictionStatement?: string | null;
  verdict: string;
  analysisDate: string;
  createdAt: string;
  read: boolean;
};

type Perspective = { bias: string; count: number };

type DashboardRow = {
  thread: Thread;
  latestAnalysis: Analysis;
  perspectiveCoverage: {
    totalArticles: number;
    perspectives: Perspective[];
    isTriangulable: boolean;
  };
  newArticlesToday: number;
  heroImage: string | null;
  // Motor de recomendación (opcionales: la API los añade siempre)
  score?: number;
  baseScore?: number;
  affinity?: number;
  followed?: boolean;
  explore?: boolean;
  dismissed?: boolean;
  why?: string[];
  connections?: Array<{ threadId: number; title: string; linkType: string; strength: number; stable: boolean }>;
};

const LINK_LABEL: Record<string, string> = {
  cadena_material: "Cadena material",
  mismo_bloque: "Mismo bloque",
  presion_coordinada: "Presión coordinada",
  competencia_recurso: "Competencia por recurso",
  distraccion: "Distracción",
  motor_interno: "Motor interno",
};

type DashboardData = {
  rows: DashboardRow[];
  unreadCount: number;
  personalized?: boolean;
  signalCount?: number;
  followedThreadIds?: number[];
};

/** Envía una señal implícita al motor de recomendación (fire-and-forget). */
function postSignal(threadId: number, signalType: "expandido" | "leido" | "visto" | "no_me_interesa", analysisId?: number | null) {
  fetch("/api/signals", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ threadId, analysisId: analysisId ?? null, signalType }),
  }).catch(() => {});
}

type BriefItem = { title: string; threadId: number | null; whyNow: string; hypotheses: Array<{ label: string; text: string }>; decidedBy: string; predictionIds: number[] };
type Brief = { briefDate: string; headline: string; overview: string; items: BriefItem[] };

// --- Colores por bias ---

const BIAS_INFO: Record<string, { color: string; label: string }> = {
  greek: { color: "oklch(0.65 0.14 240)", label: "Griega" },
  turkish: { color: "oklch(0.68 0.16 20)", label: "Turca" },
  russian: { color: "oklch(0.7 0.04 140)", label: "Rusa" },
  chinese: { color: "oklch(0.72 0.12 55)", label: "China" },
  european: { color: "oklch(0.68 0.1 265)", label: "Europea" },
  western_thinktank: { color: "oklch(0.66 0.1 160)", label: "Think Tank Occ." },
  middle_east: { color: "oklch(0.62 0.14 305)", label: "Medio Oriente" },
  anglo_liberal: { color: "oklch(0.68 0.1 195)", label: "Anglo-Liberal" },
  other: { color: "oklch(0.6 0.01 82)", label: "Otra" },
};

// Vocabulario cerrado de dominios → etiqueta legible para agrupar Seguimiento.
const DOMAIN_LABELS: Record<string, string> = {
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
  otros: "Otros temas",
};

// --- Tema ---

type ThemeMode = "auto" | "light" | "dark";

function themeCSS(effective: "light" | "dark"): string {
  if (effective === "light") {
    return `
      :root {
        --page-bg: oklch(0.98 0.002 95);
        --page-bg2: oklch(0.94 0.004 95);
        --fg: oklch(0.28 0.01 90);
        --fg-strong: oklch(0.12 0.01 85);
        --muted: oklch(0.48 0.01 82);
        --faint: oklch(0.6 0.008 85);
        --line: oklch(0 0 0 / .1);
        --line-strong: oklch(0 0 0 / .18);
        --rule: oklch(0 0 0 / .55);
        --alarm: oklch(0.55 0.18 22);
        --alarm-fg: oklch(0.45 0.14 22);
        --alarm-soft: oklch(0.55 0.18 22 / .08);
        --unread: oklch(0.58 0.16 44);
        --chip-fg: oklch(0.18 0.01 85);
      }
    `;
  }
  return `
    :root {
      --page-bg: oklch(0.148 0.006 74);
      --page-bg2: oklch(0.2 0.007 76);
      --fg: oklch(0.78 0.014 84);
      --fg-strong: oklch(0.94 0.02 88);
      --muted: oklch(0.55 0.012 82);
      --faint: oklch(0.46 0.01 82);
      --line: oklch(1 0 0 / .09);
      --line-strong: oklch(1 0 0 / .22);
      --rule: oklch(0.9 0.018 88 / .46);
      --alarm: oklch(0.65 0.19 26);
      --alarm-fg: oklch(0.82 0.1 28);
      --alarm-soft: oklch(0.65 0.19 26 / .08);
      --unread: oklch(0.82 0.12 80);
      --chip-fg: oklch(0.86 0.015 88);
    }
  `;
}

// --- Helpers ---

function hasDeviation(d: string | null): boolean {
  if (!d) return false;
  const lower = d.toLowerCase();
  return !(
    lower.includes("no aplica") ||
    lower.includes("primer análisis") ||
    lower.includes("sin desviaciones") ||
    lower.includes("no hay desviación")
  );
}

function formatTimeShort(iso: string) {
  return new Date(iso).toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function todayEs() {
  return new Date().toLocaleDateString("es-ES", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

function formatBriefDate(iso: string) {
  const d = new Date(`${iso}T12:00:00`);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("es-ES", { day: "numeric", month: "long" });
}

/** Un análisis es "de hoy" si se generó en las últimas 24 horas. */
function isFreshRow(row: DashboardRow): boolean {
  const t = new Date(row.latestAnalysis.analysisDate).getTime();
  return Number.isFinite(t) && Date.now() - t <= 24 * 60 * 60 * 1000;
}

function clampStyle(lines: number): CSSProperties {
  return {
    display: "-webkit-box",
    WebkitLineClamp: lines,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  };
}

// ============================================================================

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [loading, setLoading] = useState(true);
  // Por defecto solo no leídos: reduce la saturación. "Ver todos" muestra el resto.
  const [onlyUnread, setOnlyUnread] = useState(true);
  const [activeSource, setActiveSource] = useState<BiasValue | null>(null);
  const [themePref, setThemePref] = useState<ThemeMode>("auto");
  const [systemDark, setSystemDark] = useState(false);
  const [overduePredictions, setOverduePredictions] = useState(0);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  /*
   * ids con los que el usuario ya ha interactuado en esta sesión: si se marca
   * leído (por scroll o clic) con "solo no leídos" activo, la tarjeta NO
   * desaparece delante de sus ojos; se atenúa y se queda.
   */
  const [interacted, setInteracted] = useState<Set<number>>(new Set());
  // ★ Teatros seguidos (thread_follows) y descartes de esta sesión («no me interesa»)
  const [followed, setFollowed] = useState<Set<number>>(new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<number>>(new Set());

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  // Aviso discreto de predicciones vencidas sin evaluar
  useEffect(() => {
    fetch("/api/predictions")
      .then((r) => r.json())
      .then((j) => {
        const dueToday = j?.pending?.filter((p: { reviewDate: string }) => p.reviewDate && p.reviewDate <= j.todayISO)?.length ?? 0;
        setOverduePredictions(dueToday);
      })
      .catch(() => {});
  }, []);

  // Movimientos del briefing diario (ACH) para lo más alto de la portada
  useEffect(() => {
    fetch("/api/brief")
      .then((r) => r.json())
      .then((j) => {
        if (j?.brief) setBrief({ briefDate: j.brief.briefDate, headline: j.brief.headline, overview: j.brief.overview, items: j.brief.items ?? [] });
      })
      .catch(() => {});
  }, []);

  const effectiveTheme: "light" | "dark" = themePref === "auto" ? (systemDark ? "dark" : "light") : themePref;

  const loadDashboard = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/dashboard");
      const json = await res.json();
      setData(json);
      if (Array.isArray(json.followedThreadIds)) setFollowed(new Set<number>(json.followedThreadIds));
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadDashboard(); }, [loadDashboard]);

  /*
   * Ref con el estado actual: markRead necesita saber si la fila ya estaba
   * leída ANTES de actualizar. (Comprobar un flag dentro del updater de
   * setData no vale: React 18 ejecuta los updaters de forma diferida.)
   */
  const dataRef = useRef<DashboardData | null>(null);
  useEffect(() => { dataRef.current = data; }, [data]);

  /*
   * markRead — optimistic update del estado leído/no leído.
   * Se usa tanto con el botón manual como con el auto-read al hacer scroll
   * o al expandir una tarjeta. Si el PATCH falla, se revierte.
   */
  const markRead = useCallback(async (analysisId: number, read: boolean) => {
    const current = dataRef.current;
    const row = current?.rows.find((r) => r.latestAnalysis.id === analysisId);
    if (!row || row.latestAnalysis.read === read) return;

    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        unreadCount: Math.max(0, prev.unreadCount + (read ? -1 : 1)),
        rows: prev.rows.map((r) =>
          r.latestAnalysis.id === analysisId ? { ...r, latestAnalysis: { ...r.latestAnalysis, read } } : r
        ),
      };
    });
    setInteracted((prev) => {
      if (prev.has(analysisId)) return prev;
      const next = new Set(prev);
      next.add(analysisId);
      return next;
    });
    if (read) postSignal(row.thread.id, "leido", analysisId);
    try {
      const res = await fetch(`/api/analyses/${analysisId}/read`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ read }),
      });
      if (!res.ok) throw new Error("PATCH failed");
    } catch {
      setData((prev) =>
        prev
          ? {
              ...prev,
              unreadCount: Math.max(0, prev.unreadCount + (read ? 1 : -1)),
              rows: prev.rows.map((r) =>
                r.latestAnalysis.id === analysisId ? { ...r, latestAnalysis: { ...r.latestAnalysis, read: !read } } : r
              ),
            }
          : prev
      );
    }
  }, []);

  // Expandir una tarjeta cuenta como leerla (clic explícito) + señal de interés.
  function handleToggleExpand(row: DashboardRow) {
    const id = row.latestAnalysis.id;
    const opening = expandedId !== id;
    setExpandedId(opening ? id : null);
    if (opening) {
      void markRead(id, true);
      postSignal(row.thread.id, "expandido", id);
    }
  }

  // ★ Seguir / dejar de seguir un teatro (optimista)
  function toggleFollow(threadId: number) {
    const nowFollowing = !followed.has(threadId);
    setFollowed((prev) => {
      const next = new Set(prev);
      if (nowFollowing) next.add(threadId);
      else next.delete(threadId);
      return next;
    });
    fetch("/api/follows", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId, follow: nowFollowing }),
    }).catch(() => {});
  }

  // ✕ No me interesa: sale de la portada en esta sesión + señal negativa
  function dismissThread(threadId: number) {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      next.add(threadId);
      return next;
    });
    postSignal(threadId, "no_me_interesa", null);
  }

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", background: "var(--page-bg)" }} className="flex items-center justify-center">
        <p className={`${ibmPlexMono.className} text-xs tracking-[.18em] uppercase`} style={{ color: "var(--muted)" }}>Cargando briefing...</p>
      </div>
    );
  }

  if (!data || data.rows.length === 0) {
    return (
      <div style={{ minHeight: "100vh", background: "var(--page-bg)", color: "var(--fg)" }} className="flex flex-col items-center justify-center gap-3">
        <p className={`${playfair.className} text-lg`} style={{ color: "var(--muted)" }}>Sin análisis disponibles</p>
        <p className={`${ibmPlexMono.className} text-xs tracking-[.14em] uppercase`} style={{ color: "var(--faint)" }}>Ejecuta /api/analyze para generar el primer briefing</p>
      </div>
    );
  }

  // --- Filtro: solo no leídos (por defecto) + fuente. Las tarjetas ya tocadas se quedan.
  let rows = data.rows.filter((r) => !dismissedIds.has(r.thread.id));
  rows = rows.filter((r) => !onlyUnread || !r.latestAnalysis.read || interacted.has(r.latestAnalysis.id));
  if (activeSource) {
    rows = rows.filter((r) => r.perspectiveCoverage.perspectives.some((p) => p.bias === activeSource));
  }

  const todayRows = rows.filter(isFreshRow);
  const otherRows = rows.filter((r) => !isFreshRow(r));
  const lead = todayRows[0] ?? null;
  const secondary = todayRows.slice(1, 5);
  const remaining = [...todayRows.slice(5), ...otherRows];

  // Agrupar "Seguimiento" por dominio principal (primer dominio del teatro)
  const groupMap = new Map<string, DashboardRow[]>();
  for (const r of remaining) {
    const dom = r.thread.domains?.[0] ?? "otros";
    if (!groupMap.has(dom)) groupMap.set(dom, []);
    groupMap.get(dom)!.push(r);
  }
  const groups = [...groupMap.entries()]
    .map(([domain, list]) => ({ domain, rows: list }))
    .sort((a, b) => b.rows.length - a.rows.length);

  const deviationCount = rows.filter((r) => hasDeviation(r.latestAnalysis.deviation)).length;
  const allRead = data.unreadCount === 0;
  const empty = rows.length === 0;

  const allBiases = Object.keys(BIAS_INFO) as BiasValue[];
  const legendItems = allBiases.map((bias) => {
    const total = data.rows
      .filter((r) => r.perspectiveCoverage.perspectives.some((p) => p.bias === bias))
      .reduce((sum, r) => sum + (r.perspectiveCoverage.perspectives.find((p) => p.bias === bias)?.count ?? 0), 0);
    const info = BIAS_INFO[bias];
    return { bias, name: info.label, color: info.color, total, isActive: activeSource === bias };
  });

  const todayCount = data.rows.filter(isFreshRow).length;

  return (
    <>
      <style>{`
        @keyframes bgPulse { 0%,100% { opacity: 1 } 50% { opacity: 0.35 } }
        ${themeCSS(effectiveTheme)}
      `}</style>

      <div style={{
        minHeight: "100vh",
        background: effectiveTheme === "dark"
          ? "radial-gradient(120% 80% at 50% -10%, oklch(0.185 0.007 78) 0%, oklch(0.148 0.006 74) 55%)"
          : "var(--page-bg)",
        color: "var(--fg)", transition: "background .25s,color .25s",
        fontFamily: `${playfair.style.fontFamily}, Georgia, serif`,
      }}>
        {/* Masthead */}
        <header className="max-w-[1220px] mx-auto pt-8 md:pt-[36px] px-4 md:px-[44px]">
          <div className={`${ibmPlexMono.className} flex flex-col md:flex-row justify-between items-start md:items-center gap-1 md:gap-4 pb-[13px]`} style={{
            fontSize: 10, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--muted)",
          }}>
            <span>Briefing diario de inteligencia</span>
            <span style={{ letterSpacing: ".16em", color: "var(--faint)" }}>Vol. VII · Ed. {Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0).getTime()) / 86400000)}</span>
            <span style={{ color: "var(--alarm)", display: "inline-flex", alignItems: "center", gap: 7 }}>
              <span style={{ width: 6, height: 6, background: "var(--alarm)", transform: "rotate(45deg)" }}></span>
              Evaluación reservada
            </span>
          </div>
          <div style={{ borderTop: "2px solid var(--rule)", borderBottom: "1px solid var(--line)", padding: "22px 0 16px", textAlign: "center" }}>
            <h1 className="font-extrabold leading-[.94] tracking-[.005em]" style={{
              margin: 0, fontSize: "clamp(34px, 6.4vw, 64px)", color: "var(--fg-strong)",
            }}>BOLETÍN GEOPOLÍTICO</h1>
          </div>
          <div className={`${ibmPlexMono.className} flex flex-col md:flex-row justify-between items-start md:items-center gap-1 md:gap-4 flex-wrap`} style={{
            fontSize: 11, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--muted)",
            paddingTop: 10, paddingBottom: 12, borderBottom: "3px double var(--rule)",
          }}>
            <span>{todayEs()}</span>
            <span className="hidden md:inline" style={{ letterSpacing: ".24em", color: "var(--faint)" }}>Lectura estructural · sin concesiones</span>
            <span style={{ color: "var(--unread)" }}><b style={{ fontWeight: 600 }}>{data.unreadCount}</b> sin leer</span>
          </div>
        </header>

        {/* Navegación unificada + selector de temas */}
        <Nav themePref={themePref} onThemeChange={setThemePref} />

        {/* Barra de filtros */}
        <div className="max-w-[1220px] mx-auto pt-4 px-4 md:px-[44px]">
          <div className="flex items-center gap-[14px] flex-wrap pb-[15px]" style={{ borderBottom: "1px solid var(--line)" }}>
            <button onClick={() => setOnlyUnread(!onlyUnread)} className={ibmPlexMono.className} style={{
              display: "inline-flex", alignItems: "center", gap: 7, fontSize: 9.5, letterSpacing: ".16em",
              textTransform: "uppercase", border: "none", cursor: "pointer", borderRadius: 3, padding: "5px 12px", fontWeight: 500,
              background: onlyUnread ? "var(--line-strong)" : "transparent",
              color: onlyUnread ? "var(--unread)" : "var(--muted)",
            }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--unread)", flex: "none" }}></span>
              Solo no leídos
            </button>
            <button onClick={() => setOnlyUnread(!onlyUnread)} className={ibmPlexMono.className} style={{
              fontSize: 9.5, letterSpacing: ".16em", textTransform: "uppercase", border: "1px solid var(--line)",
              cursor: "pointer", borderRadius: 3, padding: "4px 10px", fontWeight: 500,
              background: !onlyUnread ? "var(--line-strong)" : "transparent",
              color: !onlyUnread ? "var(--fg-strong)" : "var(--muted)",
            }}>
              Todos ({data.rows.length})
            </button>
            <span style={{ width: 1, height: 20, background: "var(--line)" }}></span>
            <span className={ibmPlexMono.className} style={{ fontSize: 9.5, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--faint)" }}>Fuentes</span>
            {legendItems.map((item) => (
              <button key={item.bias} onClick={() => setActiveSource(activeSource === item.bias ? null : item.bias)} className={ibmPlexMono.className} style={{
                display: "inline-flex", alignItems: "center", gap: 6, fontSize: 9.5, letterSpacing: ".12em", textTransform: "uppercase",
                border: `1px solid ${item.isActive ? item.color : "var(--line)"}`, borderRadius: 3, padding: "4px 10px", cursor: "pointer",
                background: item.isActive ? `${item.color} / .12` : "transparent",
                color: item.isActive ? item.color : "var(--muted)", fontWeight: 500,
              }}>
                <span style={{ width: 8, height: 8, background: item.color, borderRadius: 1, flex: "none" }}></span>
                {item.name}<span style={{ opacity: .7, fontWeight: 600 }}>{item.total}</span>
              </button>
            ))}
            {activeSource && (
              <button onClick={() => setActiveSource(null)} className={ibmPlexMono.className} style={{
                background: "none", border: "none", cursor: "pointer", fontSize: 10, letterSpacing: ".1em",
                textTransform: "uppercase", color: "var(--alarm)", padding: "4px 6px",
              }}>✕ quitar filtro</button>
            )}
          </div>
        </div>

        {/* Contenido principal */}
        <main className="max-w-[1220px] mx-auto px-4 md:px-[44px] pb-[90px]">
          {overduePredictions > 0 && (
            <div className={`${ibmPlexMono.className} flex items-center justify-between gap-3 flex-wrap`} style={{
              padding: "10px 16px", marginTop: 16, fontSize: 10, letterSpacing: ".12em", textTransform: "uppercase",
              color: "var(--alarm)", background: "var(--alarm-soft)", borderLeft: "2px solid var(--alarm)", borderRadius: 2,
            }}>
              <span>⚠ {overduePredictions} predicción{overduePredictions > 1 ? "es" : ""} vencida{overduePredictions > 1 ? "s" : ""} sin evaluar</span>
              <Link href="/predicciones" style={{ color: "var(--alarm)", fontWeight: 600 }}>Evaluar →</Link>
            </div>
          )}

          {/* Índice compacto */}
          <div className={`${ibmPlexMono.className} flex items-center gap-4 flex-wrap`} style={{ padding: "12px 0 2px", fontSize: 10, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--muted)" }}>
            <span><b style={{ color: "var(--fg-strong)", fontSize: 13 }}>{data.rows.length}</b> señales</span>
            <span style={{ color: "var(--alarm)" }}>▲ <b style={{ fontSize: 13 }}>{deviationCount}</b> desviaciones</span>
            <span style={{ color: "var(--unread)" }}>● <b style={{ fontSize: 13 }}>{data.unreadCount}</b> sin leer</span>
            <span style={{ color: "var(--faint)" }}>{todayCount} con análisis en 24 h</span>
          </div>

          {/* Movimientos del briefing diario (ACH) */}
          {brief && brief.items.length > 0 && (
            <section style={{ marginTop: 18, borderTop: "2px solid var(--rule)", paddingTop: 14 }}>
              <div className="flex justify-between items-baseline gap-3 flex-wrap">
                <span className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--unread)", fontWeight: 600 }}>
                  ◆ Briefing del {formatBriefDate(brief.briefDate)}
                </span>
                <Link href="/hoy" className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--muted)" }}>
                  Ver briefing completo →
                </Link>
              </div>
              <h2 className="font-semibold" style={{ margin: "10px 0 0", fontSize: "clamp(19px, 2.2vw, 25px)", lineHeight: 1.28, color: "var(--fg-strong)", maxWidth: "56ch", textWrap: "pretty" }}>
                {brief.headline}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3" style={{ marginTop: 14 }}>
                {brief.items.slice(0, 3).map((it, i) => (
                  <div key={i} style={{ borderLeft: "2px solid var(--line-strong)", paddingLeft: 12 }}>
                    <div style={{ fontSize: 15.5, lineHeight: 1.38, fontWeight: 600, color: "var(--fg)", textWrap: "pretty" }}>{it.title}</div>
                    {it.threadId !== null && (
                      <Link href={`/dashboard/${it.threadId}`} className={`${ibmPlexMono.className}`} style={{ display: "inline-block", marginTop: 5, fontSize: 9.5, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--unread)" }}>
                        Ver teatro →
                      </Link>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Al día / vacío */}
          {empty && (
            <div style={{ padding: "56px 0 30px", textAlign: "center" }}>
              {onlyUnread && allRead ? (
                <>
                  <p className={`${playfair.className}`} style={{ margin: 0, fontSize: 26, color: "var(--fg-strong)", fontWeight: 600 }}>Estás al día</p>
                  <p className={`${ibmPlexMono.className}`} style={{ margin: "10px 0 0", fontSize: 10.5, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--faint)" }}>
                    No queda ningún análisis sin leer · <button onClick={() => setOnlyUnread(false)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--unread)", font: "inherit", letterSpacing: "inherit", textTransform: "inherit", textDecoration: "underline", padding: 0 }}>ver los leídos ({data.rows.length})</button>
                  </p>
                </>
              ) : (
                <p className={`${ibmPlexMono.className}`} style={{ margin: 0, fontSize: 11, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--faint)" }}>
                  {onlyUnread ? `Estás al día · ${data.rows.length} leídos` : "Sin análisis para el filtro activo"}
                </p>
              )}
            </div>
          )}

          {/* ZONA HOY */}
          {!empty && todayRows.length > 0 && (
            <section style={{ marginTop: 30 }}>
              <ZoneHeader title="Hoy" subtitle={`${todayRows.length} ${todayRows.length === 1 ? "teatro" : "teatros"} con análisis en las últimas 24 h`} />
              {lead && (
                <FeedCard
                  row={lead}
                  variant="lead"
                  expanded={expandedId === lead.latestAnalysis.id}
                  onToggle={() => handleToggleExpand(lead)}
                  onToggleRead={() => markRead(lead.latestAnalysis.id, !lead.latestAnalysis.read)}
                  onAutoRead={() => markRead(lead.latestAnalysis.id, true)}
                  autoRead={false}
                  followed={followed.has(lead.thread.id)}
                  onToggleFollow={() => toggleFollow(lead.thread.id)}
                  onDismiss={() => dismissThread(lead.thread.id)}
                />
              )}
              {secondary.map((row) => (
                <FeedCard
                  key={row.latestAnalysis.id}
                  row={row}
                  variant="list"
                  expanded={expandedId === row.latestAnalysis.id}
                  onToggle={() => handleToggleExpand(row)}
                  onToggleRead={() => markRead(row.latestAnalysis.id, !row.latestAnalysis.read)}
                  onAutoRead={() => markRead(row.latestAnalysis.id, true)}
                  autoRead
                  followed={followed.has(row.thread.id)}
                  onToggleFollow={() => toggleFollow(row.thread.id)}
                  onDismiss={() => dismissThread(row.thread.id)}
                />
              ))}
            </section>
          )}

          {/* ZONA SEGUIMIENTO — por dominio, colapsable */}
          {!empty && groups.length > 0 && (
            <section style={{ marginTop: 44 }}>
              <ZoneHeader title="Seguimiento" subtitle={`${remaining.length} teatros sin novedad en 24 h · agrupados por dominio`} />
              {groups.map((g) => {
                const open = !!openGroups[g.domain];
                return (
                  <div key={g.domain} style={{ borderTop: "1px solid var(--line)" }}>
                    <button
                      onClick={() => setOpenGroups((prev) => ({ ...prev, [g.domain]: !prev[g.domain] }))}
                      aria-expanded={open}
                      className={`${ibmPlexMono.className} w-full flex items-center justify-between gap-3`}
                      style={{ background: "transparent", border: "none", cursor: "pointer", padding: "13px 2px", color: "var(--muted)", fontSize: 10.5, letterSpacing: ".16em", textTransform: "uppercase" }}
                    >
                      <span style={{ color: "var(--fg-strong)", fontWeight: 600 }}>{DOMAIN_LABELS[g.domain] ?? g.domain.replace(/_/g, " ")}</span>
                      <span style={{ color: "var(--faint)" }}>{g.rows.length} {open ? "▴" : "▾"}</span>
                    </button>
                    {open && g.rows.map((row) => (
                      <FeedCard
                        key={row.latestAnalysis.id}
                        row={row}
                        variant="list"
                        expanded={expandedId === row.latestAnalysis.id}
                        onToggle={() => handleToggleExpand(row)}
                        onToggleRead={() => markRead(row.latestAnalysis.id, !row.latestAnalysis.read)}
                        onAutoRead={() => markRead(row.latestAnalysis.id, true)}
                        autoRead
                        followed={followed.has(row.thread.id)}
                        onToggleFollow={() => toggleFollow(row.thread.id)}
                        onDismiss={() => dismissThread(row.thread.id)}
                      />
                    ))}
                  </div>
                );
              })}
            </section>
          )}

          <footer className={`${ibmPlexMono.className} flex justify-between items-center flex-wrap gap-[10px]`} style={{
            marginTop: 40, paddingTop: 16, borderTop: "1px solid var(--line)", fontSize: 10, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--faint)",
          }}>
            <span className="flex items-center gap-4">
              <span>Fin del briefing</span>
              <Link href="/predicciones" style={{ color: "var(--muted)" }}>Predicciones →</Link>
              <Link href="/meta" style={{ color: "var(--muted)" }}>Editorial →</Link>
            </span>
            <span>Fuente única · no redistribuir</span>
          </footer>
        </main>
      </div>
    </>
  );
}

// --- Subcomponentes ---

function ZoneHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="flex items-center gap-[14px] flex-wrap" style={{ marginBottom: 6 }}>
      <span className={`${ibmPlexMono.className}`} style={{ fontSize: 11, letterSpacing: ".24em", textTransform: "uppercase", color: "var(--fg-strong)", fontWeight: 600 }}>{title}</span>
      <span className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--faint)" }}>{subtitle}</span>
      <span style={{ flex: 1, height: 1, background: "var(--line)" }}></span>
    </div>
  );
}

// --- Tarjeta de feed: titular expandible + auto-read al hacer scroll ---

function FeedCard({
  row,
  variant,
  expanded,
  onToggle,
  onToggleRead,
  onAutoRead,
  autoRead,
  followed,
  onToggleFollow,
  onDismiss,
}: {
  row: DashboardRow;
  variant: "lead" | "list";
  expanded: boolean;
  onToggle: () => void;
  onToggleRead: () => void;
  onAutoRead: () => void;
  autoRead: boolean;
  followed: boolean;
  onToggleFollow: () => void;
  onDismiss: () => void;
}) {
  const a = row.latestAnalysis;
  const dev = hasDeviation(a.deviation);
  const read = a.read;
  const isLead = variant === "lead";
  const ref = useRef<HTMLElement | null>(null);
  const autoReadRef = useRef(onAutoRead);
  autoReadRef.current = onAutoRead;

  /*
   * SCROLL = LEÍDO: si la tarjeta entra al ≥60 % del viewport y permanece
   * así 1,5 s con la pestaña visible → marca leído en background.
   */
  useEffect(() => {
    if (!autoRead || read) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            if (timer === null) {
              timer = setTimeout(() => {
                timer = null;
                if (document.visibilityState === "visible") autoReadRef.current();
              }, 1500);
            }
          } else {
            clear();
          }
        }
      },
      { threshold: [0, 0.6] }
    );
    obs.observe(el);
    return () => {
      obs.disconnect();
      clear();
    };
  }, [autoRead, read]);

  const badges = row.perspectiveCoverage.perspectives.map((p) => {
    const info = BIAS_INFO[p.bias] ?? BIAS_INFO.other;
    return { name: info.label, color: info.color, count: p.count, bias: p.bias };
  });
  const maxBadges = isLead ? 6 : 3;
  const summaryParagraphs = a.summary.split("\n").map((p) => p.trim()).filter(Boolean).slice(0, 3);

  return (
    <article
      ref={ref}
      style={{
        borderTop: isLead ? "none" : "1px solid var(--line)",
        borderBottom: isLead ? "1px solid var(--line)" : "none",
        padding: isLead ? "22px 0 26px" : "18px 0",
        transition: "opacity .3s",
      }}
    >
      <div style={{ opacity: read ? 0.55 : 1 }}>
        {/* Cabecera: teatro · desviación · hora · estado */}
        <div className={`${ibmPlexMono.className} flex items-center gap-x-[10px] gap-y-1 flex-wrap`} style={{ fontSize: isLead ? 10.5 : 10, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--muted)", marginBottom: isLead ? 12 : 8 }}>
          {isLead && <span style={{ color: "var(--unread)", fontWeight: 600 }}>Portada</span>}
          <span className="truncate" style={{ maxWidth: "70vw" }}>{row.thread.title}</span>
          {followed && <span style={{ color: "var(--unread)", fontWeight: 600, flex: "none" }}>★ Siguiendo</span>}
          {row.explore && <span style={{ color: "var(--muted)", flex: "none", border: "1px solid var(--line-strong)", borderRadius: 2, padding: "0 5px" }}>exploración</span>}
          {dev && <span style={{ color: "var(--alarm)", fontWeight: 600, flex: "none" }}>▲ Desviación</span>}
          <span className="ml-auto flex items-center gap-2 flex-none" style={{ color: "var(--faint)", whiteSpace: "nowrap" }}>
            {formatTimeShort(a.analysisDate)}
            {!read
              ? <span style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--unread)", display: "inline-block", animation: isLead ? "bgPulse 2.4s ease-in-out infinite" : undefined }} />
              : <span style={{ letterSpacing: ".14em" }}>Leído</span>}
          </span>
        </div>

        {/* Titular (clic = expandir/contraer) */}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          style={{ background: "transparent", border: "none", padding: 0, textAlign: "left", cursor: "pointer", width: "100%", display: "block", color: "inherit", font: "inherit" }}
        >
          <div className="flex items-start justify-between gap-4">
            <h3
              className="font-semibold tracking-[-.004em] flex-1 min-w-0"
              style={{
                margin: 0,
                fontSize: isLead ? "clamp(23px, 3vw, 32px)" : 19.5,
                lineHeight: isLead ? 1.25 : 1.34,
                color: "var(--fg-strong)",
                textWrap: "pretty",
                ...(expanded ? {} : clampStyle(isLead ? 4 : 3)),
              }}
            >
              {a.verdict}
            </h3>
            {row.heroImage && (
              <img
                src={row.heroImage}
                alt=""
                loading="lazy"
                onError={(e) => { e.currentTarget.style.display = "none"; }}
                className={isLead ? "w-24 h-16 md:w-32 md:h-20 object-cover rounded-sm flex-none mt-1" : "w-16 h-11 object-cover rounded-sm flex-none mt-0.5"}
                style={{ border: "1px solid var(--line)" }}
              />
            )}
          </div>
        </button>

        {/* Chips + acciones */}
        <div className="flex justify-between items-center gap-[12px] mt-[12px] flex-wrap">
          <div className="flex flex-wrap gap-[5px]">
            {badges.slice(0, maxBadges).map((b) => (
              <span key={b.bias} className={`${ibmPlexMono.className} inline-flex items-center gap-[5px] px-[7px] py-[2px] border rounded-sm whitespace-nowrap`} style={{
                fontSize: 9.5, fontWeight: 500, letterSpacing: ".08em", textTransform: "uppercase", color: "var(--chip-fg)",
                borderColor: `${b.color} / .3`, background: `${b.color} / .1`,
              }}>
                <span style={{ width: 5, height: 5, background: b.color, borderRadius: 1, flex: "none" }}></span>
                {b.name}<span style={{ color: b.color, fontWeight: 600 }}>{b.count}</span>
              </span>
            ))}
            {badges.length > maxBadges && <span className={ibmPlexMono.className} style={{ fontSize: 9, color: "var(--faint)", alignSelf: "center" }}>+{badges.length - maxBadges}</span>}
            {row.newArticlesToday > 0 && (
              <span className={ibmPlexMono.className} style={{ display: "inline-flex", alignItems: "center", padding: "2px 7px", borderRadius: 2, fontSize: 9.5, letterSpacing: ".07em", textTransform: "uppercase", color: "var(--unread)", background: "var(--line-strong)" }}>
                +{row.newArticlesToday} hoy
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={(e) => { e.stopPropagation(); onToggleFollow(); }}
              aria-pressed={followed}
              title={followed ? "Dejar de seguir este teatro" : "Seguir este teatro"}
              className={ibmPlexMono.className}
              style={{
                fontSize: 9.5, letterSpacing: ".08em", textTransform: "uppercase", cursor: "pointer",
                border: `1px solid ${followed ? "var(--unread)" : "var(--line)"}`, borderRadius: 3, padding: "2px 8px",
                background: "transparent", color: followed ? "var(--unread)" : "var(--muted)",
              }}
            >{followed ? "★ Siguiendo" : "☆ Seguir"}</button>
            <button
              onClick={(e) => { e.stopPropagation(); onDismiss(); }}
              title="No me interesa: no mostrar este teatro y penalizarlo"
              aria-label="No me interesa"
              className={ibmPlexMono.className}
              style={{ fontSize: 9.5, letterSpacing: ".08em", textTransform: "uppercase", cursor: "pointer", border: "1px solid var(--line)", borderRadius: 3, padding: "2px 7px", background: "transparent", color: "var(--faint)" }}
            >✕</button>
            <button onClick={(e) => { e.stopPropagation(); onToggleRead(); }} className={ibmPlexMono.className} style={{
              fontSize: 9.5, letterSpacing: ".08em", textTransform: "uppercase", cursor: "pointer",
              border: `1px solid ${read ? "var(--line)" : "var(--unread)"}`, borderRadius: 3, padding: "2px 8px",
              background: "transparent", color: read ? "var(--muted)" : "var(--unread)",
            }}>{read ? "Leído" : "Marcar leído"}</button>
            <button onClick={onToggle} className={ibmPlexMono.className} style={{
              fontSize: 9.5, letterSpacing: ".08em", textTransform: "uppercase", cursor: "pointer",
              border: "1px solid var(--line)", borderRadius: 3, padding: "2px 8px",
              background: "transparent", color: "var(--muted)",
            }}>{expanded ? "▴ Contraer" : "▾ Resumen"}</button>
          </div>
        </div>

        {/* Contenido expandido in-line */}
        {expanded && (
          <div style={{ marginTop: 16, borderTop: "1px dashed var(--line-strong)", paddingTop: 14 }}>
            {dev && a.deviation && (
              <div style={{ background: "var(--alarm-soft)", borderLeft: "3px solid var(--alarm)", padding: "10px 14px", marginBottom: 14 }}>
                <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--alarm)", fontWeight: 600 }}>▲ Desviación detectada</div>
                <p style={{ margin: "6px 0 0", fontSize: 14.5, lineHeight: 1.55, color: "var(--fg)", fontStyle: "italic" }}>{a.deviation}</p>
              </div>
            )}
            {summaryParagraphs.map((p, i) => (
              <p key={i} style={{ margin: "0 0 10px", fontSize: 15.5, lineHeight: 1.62, color: "var(--fg)", maxWidth: "70ch" }}>{p}</p>
            ))}
            {a.strategicIntent && (
              <div style={{ margin: "12px 0 0", padding: "10px 14px", border: "1px solid var(--line)", borderLeft: "3px solid var(--unread)" }}>
                <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--unread)", fontWeight: 600 }}>◆ Intención estratégica</div>
                <p style={{ margin: "5px 0 0", fontSize: 14, lineHeight: 1.55, color: "var(--fg)" }}>{a.strategicIntent}</p>
              </div>
            )}
            {a.predictionStatement && (
              <div className={`${ibmPlexMono.className}`} style={{ marginTop: 12, fontSize: 10, letterSpacing: ".06em", color: "var(--muted)", lineHeight: 1.6 }}>
                <span style={{ color: "var(--faint)", textTransform: "uppercase", letterSpacing: ".14em", marginRight: 8 }}>Predicción</span>
                <span style={{ fontFamily: `${playfair.style.fontFamily}, Georgia, serif`, fontSize: 14.5, letterSpacing: 0, color: "var(--fg)" }}>{a.predictionStatement}</span>
              </div>
            )}
            {(row.connections?.length ?? 0) > 0 && (
              <div style={{ marginTop: 12 }}>
                <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--faint)", marginBottom: 5 }}>
                  Conectado con
                </div>
                <div className="flex flex-col gap-1">
                  {(row.connections ?? []).map((c) => (
                    <Link key={c.threadId} href={`/dashboard/${c.threadId}`} className={`${ibmPlexMono.className}`} style={{ fontSize: 11, letterSpacing: ".03em", color: "var(--fg)", textDecoration: "none", lineHeight: 1.5 }}>
                      <span style={{ color: "var(--unread)", fontWeight: 600 }}>{LINK_LABEL[c.linkType] ?? c.linkType.replace(/_/g, " ")}</span>
                      {" · "}{c.title}{c.stable ? " (estable)" : ""} →
                    </Link>
                  ))}
                </div>
              </div>
            )}
            {(row.why?.length ?? 0) > 0 && (
              <div className={`${ibmPlexMono.className}`} style={{ marginTop: 12, fontSize: 9.5, letterSpacing: ".06em", color: "var(--faint)", lineHeight: 1.6 }}>
                <span style={{ textTransform: "uppercase", letterSpacing: ".14em", marginRight: 8, color: "var(--muted)" }}>¿Por qué veo esto?</span>
                {(row.why ?? []).join(" · ")}
              </div>
            )}
            <div style={{ marginTop: 16 }}>
              <Link href={`/dashboard/${row.thread.id}`} className={`${ibmPlexMono.className}`} style={{ fontSize: 10.5, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--unread)", fontWeight: 600 }}>
                Leer análisis completo →
              </Link>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
