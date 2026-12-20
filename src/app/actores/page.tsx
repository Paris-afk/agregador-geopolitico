"use client";

import { useState, useEffect } from "react";
import { IBM_Plex_Mono, Playfair_Display } from "next/font/google";
import Nav from "@/components/Nav";

/*
 * /actores — Capa de entidades: actores y arquitecturas.
 *
 * ACTORES: perfil vivo (intereses, líneas rojas, estrategia, gobierno y
 * último cambio de gobierno). ARQUITECTURAS: órdenes regionales con su
 * estado (se consolida / estable / se erosiona) y miembros.
 * Se actualizan en cada análisis (capa v2).
 */

const ibmPlexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"] });
const playfair = Playfair_Display({ subsets: ["latin"], weight: ["600", "700", "800"] });

type Actor = {
  id: number;
  name: string;
  type: string;
  interests: string | null;
  redLines: string | null;
  strategy: string | null;
  government: string | null;
  lastGovernmentChange: string | null;
  createdAt: string;
  updatedAt: string;
};

type Architecture = {
  id: number;
  name: string;
  purpose: string | null;
  members: string | null;
  status: string;
  statusNote: string | null;
  createdAt: string;
  updatedAt: string;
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
        --alarm: oklch(0.55 0.18 22);
        --confirm: oklch(0.45 0.12 150);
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
      --confirm: oklch(0.72 0.12 150);
      --accent: oklch(0.72 0.1 250);
    }
  `;
}

const TYPE_LABEL: Record<string, string> = {
  estado: "Estado",
  supranacional: "Supranacional",
  no_estatal: "No estatal",
  empresa: "Empresa",
  otro: "Otro",
};

const STATUS_LABEL: Record<string, string> = {
  consolidandose: "Se consolida",
  estable: "Estable",
  erosionandose: "Se erosiona",
};

function parseMembers(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("es-ES", { year: "numeric", month: "long", day: "numeric" });
}

export default function ActorsPage() {
  const [data, setData] = useState<{ actors: Actor[]; architectures: Architecture[] } | null>(null);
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
        const res = await fetch("/api/actors");
        const json = await res.json();
        if (res.ok) setData(json);
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  return (
    <>
      <style>{`${themeCSS(effectiveTheme)}`}</style>
      <div style={{ minHeight: "100vh", background: "var(--page-bg)", color: "var(--fg)", transition: "background .25s,color .25s", fontFamily: `${playfair.style.fontFamily}, Georgia, serif` }}>

        <div style={{ paddingTop: 14 }}>
          <Nav themePref={themePref} onThemeChange={setThemePref} />
        </div>

        <main className="max-w-[960px] mx-auto px-4 md:px-8 pb-[120px]">
          <h1 className="font-extrabold" style={{ margin: "36px 0 0", fontSize: "clamp(30px, 4.6vw, 48px)", letterSpacing: "-.012em", color: "var(--fg-strong)", textWrap: "pretty" }}>
            Actores y arquitecturas
          </h1>
          <div className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".2em", textTransform: "uppercase", color: "var(--faint)", marginTop: 12 }}>
            Perfiles vivos · órdenes regionales
          </div>

          {loading ? (
            <div className={`${ibmPlexMono.className} text-xs tracking-[.18em] uppercase`} style={{ color: "var(--muted)", padding: "60px 0", textAlign: "center" }}>Cargando...</div>
          ) : !data ? (
            <div className={`${ibmPlexMono.className} text-xs uppercase tracking-[.2em]`} style={{ color: "var(--muted)", padding: "60px 0", textAlign: "center" }}>Sin datos</div>
          ) : (
            <>
              <Section title="Arquitecturas" count={data.architectures.length} mt={40}>
                {data.architectures.length === 0 ? (
                  <Empty text="Aún no hay arquitecturas registradas (se crean en cada análisis)." />
                ) : (
                  data.architectures.map((arch) => {
                    const statusLabel = STATUS_LABEL[arch.status] ?? arch.status;
                    const statusColor = arch.status === "erosionandose" ? "var(--alarm)" : arch.status === "consolidandose" ? "var(--confirm)" : "var(--muted)";
                    const members = parseMembers(arch.members);
                    return (
                      <div key={arch.id} style={{ border: "1px solid var(--line)", borderRadius: 2, padding: "16px 20px", marginBottom: 10 }}>
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <span style={{ fontSize: 18, fontWeight: 700, color: "var(--fg-strong)" }}>{arch.name}</span>
                          <span className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".12em", textTransform: "uppercase", color: statusColor, border: `1px solid ${statusColor}`, borderRadius: 2, padding: "2px 8px", fontWeight: 600 }}>
                            {statusLabel}
                          </span>
                        </div>
                        {arch.purpose && <p style={{ margin: "10px 0 0", fontSize: 15, lineHeight: 1.55, color: "var(--fg)" }}>{arch.purpose}</p>}
                        {arch.statusNote && <p style={{ margin: "8px 0 0", fontSize: 14.5, lineHeight: 1.55, color: "var(--muted)", fontStyle: "italic" }}>{arch.statusNote}</p>}
                        <div className={`${ibmPlexMono.className} flex items-center gap-4 flex-wrap`} style={{ marginTop: 10, fontSize: 9.5, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--faint)" }}>
                          {members.length > 0 && <span>Miembros: {members.join(" · ")}</span>}
                          <span>Actualizada: {fmtDate(arch.updatedAt)}</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </Section>

              <Section title="Actores" count={data.actors.length} mt={48}>
                {data.actors.length === 0 ? (
                  <Empty text="Aún no hay actores registrados (se crean en cada análisis)." />
                ) : (
                  data.actors.map((actor) => (
                    <div key={actor.id} style={{ border: "1px solid var(--line)", borderRadius: 2, padding: "16px 20px", marginBottom: 10 }}>
                      <div className="flex items-center gap-3 flex-wrap">
                        <span style={{ fontSize: 18, fontWeight: 700, color: "var(--fg-strong)" }}>{actor.name}</span>
                        <span className={`${ibmPlexMono.className}`} style={{ fontSize: 9.5, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--muted)", border: "1px solid var(--line-strong)", borderRadius: 2, padding: "2px 8px" }}>
                          {TYPE_LABEL[actor.type] ?? actor.type}
                        </span>
                      </div>
                      <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12 }}>
                        {actor.government && <Field label="Gobierno actual" value={actor.government} />}
                        {actor.strategy && <Field label="Estrategia actual" value={actor.strategy} />}
                        {actor.interests && <Field label="Intereses" value={actor.interests} />}
                        {actor.redLines && <Field label="Líneas rojas" value={actor.redLines} />}
                        {actor.lastGovernmentChange && <Field label="Último cambio de gobierno" value={actor.lastGovernmentChange} accent />}
                      </div>
                      <div className={`${ibmPlexMono.className}`} style={{ marginTop: 10, fontSize: 9.5, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--faint)" }}>
                        Actualizado: {fmtDate(actor.updatedAt)}
                      </div>
                    </div>
                  ))
                )}
              </Section>
            </>
          )}
        </main>
      </div>
    </>
  );
}

function Section({ title, count, mt, children }: { title: string; count: number; mt: number; children: React.ReactNode }) {
  return (
    <section style={{ marginTop: mt }}>
      <div className="flex items-center gap-[14px] mb-4">
        <span className={`${ibmPlexMono.className}`} style={{ fontSize: 11, letterSpacing: ".24em", textTransform: "uppercase", color: "var(--fg-strong)", fontWeight: 600 }}>{title}</span>
        <span className={`${ibmPlexMono.className}`} style={{ fontSize: 10, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--faint)" }}>{count}</span>
        <span style={{ flex: 1, height: 1, background: "var(--line)" }}></span>
      </div>
      {children}
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <div className={`${ibmPlexMono.className} text-xs uppercase tracking-[.14em]`} style={{ color: "var(--faint)", padding: "14px 0" }}>{text}</div>;
}

function Field({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div>
      <div className={`${ibmPlexMono.className}`} style={{ fontSize: 9, letterSpacing: ".14em", textTransform: "uppercase", color: accent ? "var(--alarm)" : "var(--faint)", marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 14.5, lineHeight: 1.55, color: "var(--fg)" }}>{value}</div>
    </div>
  );
}
