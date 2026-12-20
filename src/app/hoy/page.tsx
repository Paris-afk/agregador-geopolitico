"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { IBM_Plex_Mono, Playfair_Display } from "next/font/google";
import Nav from "@/components/Nav";

/*
 * /hoy — BRIEFING DIARIO (resumen del día en formato ACH).
 *
 * No es un resumen de noticias: es el delta del día. Cada movimiento lleva
 * "por qué ahora", 2-4 hipótesis competidoras (H1, H2, H3…) y "qué lo
 * decide" (los indicadores observables que distinguen entre ellas).
 * Al pie: "qué vigilar mañana".
 */

const ibmPlexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"] });
const playfair = Playfair_Display({ subsets: ["latin"], weight: ["600", "700", "800"] });

type BriefItem = {
  title: string;
  threadId: number | null;
  eventIds: number[];
  predictionIds: number[];
  whyNow: string;
  hypotheses: Array<{ label: string; text: string }>;
  decidedBy: string;
};

type Brief = {
  id: number;
  briefDate: string;
  headline: string;
  overview: string;
  items: BriefItem[];
  watchNext: string;
  threadIds: number[];
  eventIds: number[];
  predictionIds: number[];
  createdAt: string;
  read: boolean;
};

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
        --rule: oklch(0 0 0 / .55);
        --alarm: oklch(0.55 0.18 22);
        --alarm-soft: oklch(0.55 0.18 22 / .08);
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
      --rule: oklch(0.9 0.018 88 / .46);
      --alarm: oklch(0.65 0.19 26);
      --alarm-soft: oklch(0.65 0.19 26 / .08);
      --accent: oklch(0.72 0.1 250);
    }
  `;
}

function formatBriefDate(iso: string): string {
  // briefDate es YYYY-MM-DD local; se añade T12:00 para evitar saltos de zona.
  const d = new Date(`${iso}T12:00:00`);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

export default function TodayBriefPage() {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [dates, setDates] = useState<string[]>([]);
  const [threadTitles, setThreadTitles] = useState<Record<number, string>>({});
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

  const load = useCallback(async (date?: string) => {
    setLoading(true);
    try {
      const res = await fetch(date ? `/api/brief?date=${encodeURIComponent(date)}` : "/api/brief");
      const json = await res.json();
      setBrief(json.brief ?? null);
      setDates(Array.isArray(json.dates) ? json.dates : []);
      setThreadTitles(json.threadTitles ?? {});
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <style>{`${themeCSS(effectiveTheme)}`}</style>
      <div style={{ minHeight: "100vh", background: "var(--page-bg)", color: "var(--fg)", transition: "background .25s,color .25s", fontFamily: `${playfair.style.fontFamily}, Georgia, serif` }}>

        <div style={{ paddingTop: 14 }}>
          <Nav themePref={themePref} onThemeChange={setThemePref} />
        </div>

        <main className="max-w-[860px] mx-auto px-4 md:px-8 pb-[120px]">
          {loading ? (
            <div className={`${ibmPlexMono.className} text-xs tracking-[.18em] uppercase`} style={{ color: "var(--muted)", padding: "60px 0", textAlign: "center" }}>
              Cargando briefing...
            </div>
          ) : !brief ? (
            <div style={{ padding: "80px 0", textAlign: "center" }}>
              <p className={`${ibmPlexMono.className} text-xs uppercase tracking-[.2em]`} style={{ color: "var(--muted)" }}>Aún no hay resumen diario</p>
              <p style={{ color: "var(--faint)", marginTop: 12 }}>
                Se genera al final del job diario tras analizar los teatros con novedades (fase 3d).
              </p>
            </div>
          ) : (
            <article style={{ paddingTop: 42 }}>
              {/* Antetítulo */}
              <div className={`${ibmPlexMono.className} flex items-center gap-3 flex-wrap`} style={{ fontSize: 11, letterSpacing: ".18em", textTransform: "uppercase", color: "var(--accent)" }}>
                <span style={{ fontWeight: 600 }}>◆ Briefing diario</span>
                <span style={{ width: 16, height: 1, background: "var(--line-strong)" }}></span>
                <span style={{ color: "var(--muted)" }}>{formatBriefDate(brief.briefDate)}</span>
              </div>

              {/* Fechas disponibles */}
              {dates.length > 1 && (
                <div className={`${ibmPlexMono.className} flex items-center gap-2 flex-wrap`} style={{ marginTop: 14 }}>
                  {dates.slice(0, 10).map((d) => (
                    <button
                      key={d}
                      onClick={() => load(d)}
                      style={{
                        fontSize: 9.5, letterSpacing: ".1em", textTransform: "uppercase", cursor: "pointer",
                        padding: "3px 8px", borderRadius: 2,
                        border: `1px solid ${d === brief.briefDate ? "var(--accent)" : "var(--line)"}`,
                        background: "transparent",
                        color: d === brief.briefDate ? "var(--accent)" : "var(--muted)",
                      }}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              )}

              {/* Titular */}
              <h1 className="font-extrabold" style={{ margin: "20px 0 0", fontSize: "clamp(30px, 5vw, 52px)", lineHeight: 1.08, letterSpacing: "-.015em", color: "var(--fg-strong)", textWrap: "pretty" }}>
                {brief.headline}
              </h1>

              {/* Qué ha cambiado hoy y por qué importa */}
              <p style={{ margin: "22px 0 0", fontSize: 19, lineHeight: 1.65, color: "var(--fg)", maxWidth: "68ch", textWrap: "pretty" }}>
                {brief.overview}
              </p>

              {/* Movimientos del día (ACH) */}
              <div style={{ marginTop: 44, display: "flex", flexDirection: "column", gap: 36 }}>
                {brief.items.map((item, idx) => (
                  <section key={idx} style={{ borderTop: "1px solid var(--line-strong)", paddingTop: 24 }}>
                    <div className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--faint)" }}>
                      Movimiento {idx + 1}
                    </div>
                    <h2 className="font-bold" style={{ margin: "8px 0 0", fontSize: "clamp(21px, 3vw, 27px)", lineHeight: 1.25, color: "var(--fg-strong)", textWrap: "pretty" }}>
                      {item.title}
                    </h2>

                    {item.whyNow && (
                      <p style={{ margin: "14px 0 0", fontSize: 16.5, lineHeight: 1.65, color: "var(--fg)" }}>
                        <span className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--muted)", marginRight: 10 }}>Por qué ahora</span>
                        {item.whyNow}
                      </p>
                    )}

                    {item.hypotheses.length > 0 && (
                      <div style={{ marginTop: 18, display: "flex", flexDirection: "column", gap: 10 }}>
                        {item.hypotheses.map((h, hi) => (
                          <div key={hi} style={{ display: "flex", gap: 14, alignItems: "baseline" }}>
                            <span className={`${ibmPlexMono.className}`} style={{ fontSize: 11, fontWeight: 600, letterSpacing: ".08em", color: "var(--accent)", flex: "0 0 28px" }}>{h.label}</span>
                            <span style={{ fontSize: 15.5, lineHeight: 1.6, color: "var(--fg)" }}>{h.text}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {item.decidedBy && (
                      <div style={{ marginTop: 18, borderLeft: "3px solid var(--alarm)", background: "var(--alarm-soft)", padding: "12px 16px" }}>
                        <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--alarm)", fontWeight: 600, marginBottom: 5 }}>
                          Qué lo decide
                        </div>
                        <div style={{ fontSize: 15, lineHeight: 1.6, color: "var(--fg)" }}>{item.decidedBy}</div>
                      </div>
                    )}

                    {(item.threadId !== null || item.predictionIds.length > 0) && (
                      <div className={`${ibmPlexMono.className} flex items-center gap-4 flex-wrap`} style={{ marginTop: 14, fontSize: 10.5, letterSpacing: ".1em", textTransform: "uppercase" }}>
                        {item.threadId !== null && (
                          <Link href={`/dashboard/${item.threadId}`} style={{ color: "var(--accent)" }}>
                            Teatro: {threadTitles[item.threadId] ?? `#${item.threadId}`} →
                          </Link>
                        )}
                        {item.predictionIds.map((pid) => (
                          <Link key={pid} href={`/predicciones/${pid}`} style={{ color: "var(--accent)" }}>
                            Predicción #{pid} →
                          </Link>
                        ))}
                      </div>
                    )}
                  </section>
                ))}
              </div>

              {/* Qué vigilar mañana */}
              {brief.watchNext && (
                <div style={{ marginTop: 44, border: "1px solid var(--line-strong)", borderLeft: "3px solid var(--accent)", padding: "22px 26px" }}>
                  <div className={`${ibmPlexMono.className}`} style={{ fontSize: 11, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--accent)", fontWeight: 600 }}>
                    ◆ Qué vigilar mañana
                  </div>
                  <p style={{ margin: "12px 0 0", fontSize: 16.5, lineHeight: 1.65, color: "var(--fg-strong)" }}>{brief.watchNext}</p>
                </div>
              )}

              <footer className={`${ibmPlexMono.className} flex justify-between items-center flex-wrap gap-[10px]`} style={{
                marginTop: 48, paddingTop: 18, borderTop: "1px solid var(--line)", fontSize: 10, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--faint)",
              }}>
                <Link href="/dashboard" style={{ color: "var(--muted)" }}>← Al boletín</Link>
                <span>Fuente única · no redistribuir</span>
              </footer>
            </article>
          )}
        </main>
      </div>
    </>
  );
}
