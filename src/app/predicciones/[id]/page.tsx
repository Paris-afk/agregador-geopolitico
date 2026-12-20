"use client";

import { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { IBM_Plex_Mono, Playfair_Display } from "next/font/google";
import Nav from "@/components/Nav";

/*
 * /predicciones/[id] — Detalle de una predicción.
 *
 * El statement como titular editorial, la condición, la falsación, las fechas,
 * el status, y si está resuelta: la resolución y los artículos de evidencia.
 */

const ibmPlexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"] });
const playfair = Playfair_Display({ subsets: ["latin"], weight: ["600", "700", "800"] });

type Prediction = {
  id: number;
  sourceType: "thread" | "meta";
  sourceId: number;
  threadId: number | null;
  statement: string;
  condition: string | null;
  falsificationCondition: string | null;
  reviewDate: string | null;
  status: "pending" | "confirmed" | "falsified" | "unverifiable";
  confidence: "alta" | "media" | "baja" | null;
  rebuttal: string | null;
  resolution: string | null;
  resolvedAt: string | null;
  evidenceArticleIds: string | null;
  createdAt: string;
  probability: number | null;
  probabilityInitial: number | null;
  indicators: string | null;
  lastCheckedAt: string | null;
  resolvedBias: string | null;
};

type PredictionUpdate = {
  id: number;
  predictionId: number;
  updateDate: string;
  probabilityBefore: number | null;
  probabilityAfter: number;
  direction: "sube" | "baja" | "igual";
  rationale: string;
  evidenceArticleIds: string | null;
  evidenceEventIds: string | null;
  createdAt: string;
};

type Indicator = { texto: string; efecto: "sube" | "baja" };

function parseIndicators(raw: string | null): Indicator[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.filter((x) => x && typeof x.texto === "string") : [];
  } catch {
    return [];
  }
}

type Thread = { id: number; title: string };
type Analysis = { id: number; verdict: string; analysisDate: string };
type Meta = { id: number; verdict: string; periodEnd: string };
type EvidenceArticle = { id: number; title: string; url: string | null; sourceName: string | null };

type ThemeMode = "auto" | "light" | "dark";

function themeCSS(effective: "light" | "dark"): string {
  if (effective === "light") {
    return `
      :root {
        --page-bg: oklch(0.98 0.002 95);
        --fg: oklch(0.26 0.01 90);
        --fg-strong: oklch(0.12 0.01 85);
        --muted: oklch(0.48 0.01 82);
        --faint: oklch(0.6 0.008 85);
        --line: oklch(0 0 0 / .1);
        --line-strong: oklch(0 0 0 / .18);
        --alarm: oklch(0.55 0.18 22);
        --alarm-soft: oklch(0.55 0.18 22 / .08);
        --confirm: oklch(0.45 0.12 150);
        --confirm-soft: oklch(0.45 0.12 150 / .08);
        --falsify: oklch(0.55 0.18 22);
        --falsify-soft: oklch(0.55 0.18 22 / .08);
        --accent: oklch(0.5 0.12 250);
      }
    `;
  }
  return `
    :root {
      --page-bg: oklch(0.148 0.006 74);
      --fg: oklch(0.78 0.014 84);
      --fg-strong: oklch(0.94 0.02 88);
      --muted: oklch(0.55 0.012 82);
      --faint: oklch(0.46 0.01 82);
      --line: oklch(1 0 0 / .09);
      --line-strong: oklch(1 0 0 / .22);
      --alarm: oklch(0.65 0.19 26);
      --alarm-soft: oklch(0.65 0.19 26 / .08);
      --confirm: oklch(0.72 0.12 150);
      --confirm-soft: oklch(0.72 0.12 150 / .08);
      --falsify: oklch(0.68 0.19 26);
      --falsify-soft: oklch(0.68 0.19 26 / .08);
      --accent: oklch(0.72 0.1 250);
    }
  `;
}

const STATUS_META: Record<string, { label: string; color: string; soft: string }> = {
  confirmed: { label: "CONFIRMADA", color: "var(--confirm)", soft: "var(--confirm-soft)" },
  falsified: { label: "FALSADA", color: "var(--falsify)", soft: "var(--falsify-soft)" },
  unverifiable: { label: "INVERIFICABLE", color: "var(--faint)", soft: "transparent" },
  pending: { label: "EN CURSO", color: "var(--muted)", soft: "transparent" },
};

export default function PredictionDetailPage() {
  const params = useParams();
  const id = params.id as string;
  const [data, setData] = useState<{ prediction: Prediction; thread: Thread | null; sourceAnalysis: Analysis | null; sourceMeta: Meta | null; evidenceArticles: EvidenceArticle[]; updates: PredictionUpdate[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [themePref, setThemePref] = useState<ThemeMode>("auto");
  const [systemDark, setSystemDark] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const h = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);

  const effectiveTheme: "light" | "dark" = themePref === "auto" ? (systemDark ? "dark" : "light") : themePref;

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch(`/api/predictions/${id}`);
        const json = await res.json();
        if (res.ok) setData(json);
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [id]);

  return (
    <>
      <style>{`${themeCSS(effectiveTheme)}`}</style>
      <div style={{ minHeight: "100vh", background: "var(--page-bg)", color: "var(--fg)", transition: "background .25s,color .25s", fontFamily: `${playfair.style.fontFamily}, Georgia, serif` }}>

        {/* Nav */}
        <div className="max-w-[820px] mx-auto pt-[26px] px-4 md:px-8">
          <div style={{ paddingTop: 14 }}>
            <Nav themePref={themePref} onThemeChange={setThemePref} />
          </div>
          <Link href="/predicciones" className={`${ibmPlexMono.className} inline-flex items-center gap-[9px] mt-[18px]`} style={{ fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--muted)" }}>
            <span style={{ fontSize: 14, lineHeight: 1 }}>←</span>Volver a predicciones
          </Link>
        </div>

        <main className="max-w-[820px] mx-auto px-4 md:px-8 pb-[110px]">
          {loading ? (
            <div className={`${ibmPlexMono.className} text-xs tracking-[.18em] uppercase`} style={{ color: "var(--muted)", padding: "60px 0", textAlign: "center" }}>Cargando predicción...</div>
          ) : !data ? (
            <div className={`${ibmPlexMono.className} text-xs uppercase tracking-[.2em]`} style={{ color: "var(--muted)", padding: "60px 0", textAlign: "center" }}>Predicción no encontrada</div>
          ) : (
            <article style={{ paddingTop: 44 }}>
              {(() => {
                const p = data.prediction;
                const sm = STATUS_META[p.status];
                return (
                  <>
                    {/* Antetítulo + status */}
                    <div className={`${ibmPlexMono.className} flex items-center gap-3 flex-wrap`} style={{ fontSize: 11, letterSpacing: ".18em", textTransform: "uppercase", color: "var(--muted)" }}>
                      <span style={{ color: "var(--accent)", fontWeight: 600 }}>{p.sourceType === "meta" ? "◆ Predicción sistémica" : "◆ Predicción de teatro"}</span>
                      <span style={{ width: 16, height: 1, background: "var(--line-strong)" }}></span>
                      <span style={{ display: "inline-block", padding: "2px 8px", border: "1px solid", borderRadius: 2, fontSize: 9.5, letterSpacing: ".12em", fontWeight: 600, color: sm.color, borderColor: sm.color, background: sm.soft }}>{sm.label}</span>
                      {p.confidence && (
                        <span style={{ display: "inline-block", padding: "2px 8px", border: "1px solid var(--line-strong)", borderRadius: 2, fontSize: 9.5, letterSpacing: ".12em", fontWeight: 600, color: "var(--muted)" }}>
                          Confianza {p.confidence}
                        </span>
                      )}
                      {p.probability !== null && p.probability !== undefined && (
                        <span style={{ display: "inline-block", padding: "2px 8px", border: "1px solid var(--accent)", borderRadius: 2, fontSize: 9.5, letterSpacing: ".12em", fontWeight: 600, color: "var(--accent)" }}>
                          Probabilidad {p.probability}%
                        </span>
                      )}
                    </div>

                    {/* Statement como titular */}
                    <h1 className="font-bold" style={{ margin: "22px 0 0", fontSize: "clamp(26px, 4.2vw, 40px)", lineHeight: 1.2, letterSpacing: "-.01em", color: "var(--fg-strong)", textWrap: "pretty" }}>
                      {p.statement}
                    </h1>
                    <div className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--faint)", marginTop: 14 }}>Predicción del analista</div>

                    {/* Fechas */}
                    <div className={`${ibmPlexMono.className} flex items-center gap-4 flex-wrap`} style={{ fontSize: 10.5, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--muted)", marginTop: 16 }}>
                      <span>Creada: {new Date(p.createdAt).toLocaleDateString("es-ES", { year: "numeric", month: "long", day: "numeric" })}</span>
                      <span>·</span>
                      <span>Revisión: {p.reviewDate ? new Date(p.reviewDate).toLocaleDateString("es-ES", { year: "numeric", month: "long", day: "numeric" }) : "sin fecha"}</span>
                      {p.reviewDate && p.status === "pending" && (
                        <>
                          <span>·</span>
                          <span style={{ color: "var(--accent)" }}>{Math.max(0, Math.ceil((new Date(p.reviewDate).getTime() - Date.now()) / (24 * 60 * 60 * 1000)))} días restantes</span>
                        </>
                      )}
                    </div>

                    {/* Condición y falsación */}
                    <div style={{ marginTop: 30, display: "flex", flexDirection: "column", gap: 14 }}>
                      {p.condition && (
                        <InfoBox label="Condición que la dispara">{p.condition}</InfoBox>
                      )}
                      {p.falsificationCondition && (
                        <InfoBox label="Se falsaría si" accent="var(--alarm)">{p.falsificationCondition}</InfoBox>
                      )}
                    </div>

                    {/* SEGUIMIENTO (predicciones v2): curva, indicadores, historial */}
                    {(p.probabilityInitial !== null && p.probabilityInitial !== undefined) || (data.updates && data.updates.length > 0) ? (
                      <div style={{ marginTop: 36 }}>
                        <div className="flex items-center gap-[14px] mb-3">
                          <span className={`${ibmPlexMono.className}`} style={{ fontSize: 11, letterSpacing: ".24em", textTransform: "uppercase", color: "var(--fg-strong)", fontWeight: 600 }}>Seguimiento</span>
                          <span style={{ flex: 1, height: 1, background: "var(--line)" }}></span>
                        </div>

                        <ProbabilityCurve prediction={p} updates={data.updates ?? []} />

                        {(() => {
                          const indicators = parseIndicators(p.indicators);
                          if (indicators.length === 0) return null;
                          return (
                            <div style={{ marginTop: 18 }}>
                              <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--faint)", marginBottom: 8 }}>Indicadores</div>
                              {indicators.map((ind, i) => (
                                <div key={i} style={{ display: "flex", gap: 10, alignItems: "baseline", marginBottom: 6 }}>
                                  <span className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, fontWeight: 600, letterSpacing: ".1em", textTransform: "uppercase", color: ind.efecto === "sube" ? "var(--confirm)" : "var(--falsify)", flex: "0 0 42px" }}>
                                    {ind.efecto === "sube" ? "▲ sube" : "▼ baja"}
                                  </span>
                                  <span style={{ fontSize: 14.5, lineHeight: 1.55, color: "var(--fg)" }}>{ind.texto}</span>
                                </div>
                              ))}
                            </div>
                          );
                        })()}

                        {data.updates && data.updates.length > 0 && (
                          <div style={{ marginTop: 22 }}>
                            <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--faint)", marginBottom: 10 }}>
                              Historial de seguimiento ({data.updates.length})
                            </div>
                            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                              {[...data.updates].reverse().map((u) => (
                                <div key={u.id} style={{ borderLeft: `3px solid ${u.direction === "sube" ? "var(--confirm)" : u.direction === "baja" ? "var(--falsify)" : "var(--line-strong)"}`, padding: "4px 0 4px 14px" }}>
                                  <div className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--muted)" }}>
                                    {new Date(u.updateDate).toLocaleDateString("es-ES", { year: "numeric", month: "long", day: "numeric" })} · {u.probabilityBefore ?? "?"}% → {u.probabilityAfter}% ({u.direction})
                                  </div>
                                  <p style={{ margin: "6px 0 0", fontSize: 14.5, lineHeight: 1.55, color: "var(--fg)" }}>{u.rationale}</p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : null}

                    {/* Resolución si está resuelta */}
                    {p.status !== "pending" && (
                      <div style={{ marginTop: 34 }}>
                        <div className="flex items-center gap-[14px] mb-3">
                          <span className={`${ibmPlexMono.className}`} style={{ fontSize: 11, letterSpacing: ".24em", textTransform: "uppercase", color: "var(--fg-strong)", fontWeight: 600 }}>Resolución</span>
                          <span style={{ flex: 1, height: 1, background: "var(--line)" }}></span>
                        </div>
                        <div style={{ padding: "18px 22px", border: "1px solid var(--line)", borderLeft: `3px solid ${sm.color}`, background: sm.soft }}>
                          <p style={{ margin: 0, fontSize: 15.5, lineHeight: 1.6, color: "var(--fg)" }}>{p.resolution ?? "Sin resolución registrada."}</p>
                          {p.resolvedAt && (
                            <div className={`${ibmPlexMono.className}`} style={{ marginTop: 10, fontSize: 9.5, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--faint)" }}>Resuelta: {p.resolvedAt.slice(0, 10)}</div>
                          )}
                          {p.resolvedBias && (
                            <div className={`${ibmPlexMono.className}`} style={{ marginTop: 6, fontSize: 9.5, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--accent)" }}>Perspectiva que lo anticipó: {p.resolvedBias}</div>
                          )}
                        </div>

                        {/* Evidencia */}
                        {data.evidenceArticles.length > 0 && (
                          <div style={{ marginTop: 22 }}>
                            <div className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--faint)", marginBottom: 12 }}>Evidencia ({data.evidenceArticles.length} artículos)</div>
                            <div className="flex flex-col gap-2">
                              {data.evidenceArticles.map((a) => (
                                <a key={a.id} href={a.url ?? "#"} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between gap-3 px-4 py-3 border rounded-sm transition-colors hover:opacity-80" style={{ borderColor: "var(--line)", textDecoration: "none" }}>
                                  <span style={{ fontSize: 14, color: "var(--fg)" }}>{a.title}</span>
                                  <span className={`${ibmPlexMono.className} text-[11px] flex-none`} style={{ color: "var(--faint)" }}>{a.sourceName ?? ""} ↗</span>
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* REFUTACIÓN — el analista escéptico habla */}
                    {p.rebuttal && (
                      <div style={{ marginTop: 40 }}>
                        <div className="flex items-center gap-[14px] mb-3">
                          <span className={`${ibmPlexMono.className}`} style={{ fontSize: 11, letterSpacing: ".24em", textTransform: "uppercase", color: "var(--alarm)", fontWeight: 600 }}>Refutación</span>
                          <span className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--faint)" }}>Contra-argumento que sobrevivió</span>
                          <span style={{ flex: 1, height: 1, background: "var(--line)" }}></span>
                        </div>
                        <div style={{ border: "1px solid var(--alarm)", borderLeft: "3px solid var(--alarm)", background: "var(--alarm-soft)", padding: "20px 24px" }}>
                          <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--alarm)", fontWeight: 600, marginBottom: 8 }}>El analista escéptico</div>
                          <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6, color: "var(--fg)" }}>{p.rebuttal}</p>
                        </div>
                      </div>
                    )}

                    {/* Contexto de origen */}
                    <div style={{ marginTop: 36, paddingTop: 20, borderTop: "1px solid var(--line)" }}>
                      <div className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--faint)", marginBottom: 14 }}>Contexto de origen</div>
                      {data.thread && (
                        <Link href={`/dashboard/${data.thread.id}`} className={`${ibmPlexMono.className} inline-flex items-center gap-2`} style={{ fontSize: 12, color: "var(--accent)" }}>
                          Teatro: {data.thread.title} →
                        </Link>
                      )}
                      {data.sourceAnalysis && (
                        <div className={`${ibmPlexMono.className}`} style={{ fontSize: 11, color: "var(--muted)", marginTop: 8 }}>
                          Análisis #{data.sourceAnalysis.id} ({new Date(data.sourceAnalysis.analysisDate).toLocaleDateString("es-ES", { year: "numeric", month: "long", day: "numeric" })})
                          <div style={{ marginTop: 4, color: "var(--fg)", fontSize: 13, fontStyle: "italic" }}>{data.sourceAnalysis.verdict}</div>
                        </div>
                      )}
                      {data.sourceMeta && (
                        <div className={`${ibmPlexMono.className}`} style={{ fontSize: 11, color: "var(--muted)", marginTop: 8 }}>
                          Meta-análisis #{data.sourceMeta.id}
                        </div>
                      )}
                    </div>
                  </>
                );
              })()}
            </article>
          )}
        </main>
      </div>
    </>
  );
}

function InfoBox({ label, children, accent }: { label: string; children: string; accent?: string }) {
  return (
    <div style={{ padding: "14px 18px", border: "1px solid var(--line)", borderLeft: `3px solid ${accent ?? "var(--accent)"}` }}>
      <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".16em", textTransform: "uppercase", color: accent ?? "var(--accent)", fontWeight: 600, marginBottom: 6 }}>{label}</div>
      <p style={{ margin: 0, fontSize: 15, lineHeight: 1.55, color: "var(--fg)" }}>{children}</p>
    </div>
  );
}

/*
 * ProbabilityCurve — curva de probabilidad (0-100%) a lo largo del tiempo:
 *   punto inicial = probabilityInitial (al crearse)
 *   puntos siguientes = probabilityAfter de cada prediction_update
 * SVG ligero, sin librerías.
 */
function ProbabilityCurve({ prediction, updates }: { prediction: Prediction; updates: PredictionUpdate[] }) {
  const points: Array<{ label: string; value: number; dir?: string }> = [];
  const startVal = prediction.probabilityInitial ?? prediction.probability;
  if (startVal !== null && startVal !== undefined) {
    points.push({ label: new Date(prediction.createdAt).toLocaleDateString("es-ES", { day: "numeric", month: "short" }), value: startVal });
  }
  for (const u of updates) {
    points.push({
      label: new Date(u.updateDate).toLocaleDateString("es-ES", { day: "numeric", month: "short" }),
      value: u.probabilityAfter,
      dir: u.direction,
    });
  }
  if (points.length === 0) return null;

  const W = 560;
  const H = 150;
  const padX = 28;
  const padY = 18;
  const innerW = W - padX * 2;
  const innerH = H - padY * 2;
  const n = points.length;
  const xAt = (i: number) => (n === 1 ? W / 2 : padX + (i * innerW) / (n - 1));
  const yAt = (v: number) => padY + innerH * (1 - v / 100);
  const poly = points.map((p, i) => `${xAt(i)},${yAt(p.value)}`).join(" ");

  return (
    <div style={{ border: "1px solid var(--line)", padding: "14px 16px 10px" }}>
      <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--faint)", marginBottom: 6 }}>
        Evolución de la probabilidad
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" aria-label="Curva de probabilidad">
        {[0, 25, 50, 75, 100].map((g) => (
          <g key={g}>
            <line x1={padX} x2={W - padX} y1={yAt(g)} y2={yAt(g)} stroke="var(--line)" strokeWidth={1} />
            <text x={4} y={yAt(g) + 3} fontSize={8} fill="var(--faint)" fontFamily="monospace">{g}</text>
          </g>
        ))}
        <line x1={padX} x2={W - padX} y1={yAt(50)} y2={yAt(50)} stroke="var(--line-strong)" strokeDasharray="3 3" strokeWidth={1} />
        {n > 1 && <polyline points={poly} fill="none" stroke="var(--accent)" strokeWidth={2} />}
        {points.map((p, i) => (
          <g key={i}>
            <circle cx={xAt(i)} cy={yAt(p.value)} r={4} fill="var(--accent)" />
            <text x={xAt(i)} y={yAt(p.value) - 9} fontSize={9} textAnchor="middle" fill="var(--fg-strong)" fontFamily="monospace">{p.value}%</text>
            <text x={xAt(i)} y={H - 3} fontSize={8} textAnchor="middle" fill="var(--faint)" fontFamily="monospace">{p.label}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
