#!/usr/bin/env tsx

/*
 * src/scripts/mark-stale.ts — Archiva artículos rancios (estado "stale").
 *
 * Marca como "stale" los artículos pending/deferred capturados ANTES del
 * corte (últimos CLASSIFY_MAX_AGE_DAYS días, 7 por defecto). Estos artículos
 * ya no se clasifican: clasificar noticias de hace semanas gasta tokens sin
 * valor analítico para el briefing diario.
 *
 * Por defecto corre en DRY-RUN (no modifica nada). Con STALE_APPLY=1 aplica.
 * Reversible: los artículos siguen en la BD (solo cambia su estado).
 *
 * Uso:
 *   npm run script:mark-stale                    # dry-run
 *   STALE_APPLY=1 npm run script:mark-stale      # aplicar
 *   CLASSIFY_MAX_AGE_DAYS=14 npm run script:mark-stale
 */

import { config } from "dotenv";
import { existsSync } from "fs";

const envPath = ".env.local";
if (!existsSync(envPath)) {
  console.error(`❌ No se encontró ${envPath}.`);
  process.exit(1);
}
config({ path: envPath });

async function main() {
  const { db } = await import("../lib/db/index");
  const { articles } = await import("../lib/db/schema");
  const { and, inArray, lt, sql, or, eq } = await import("drizzle-orm");

  const days = Number(process.env.CLASSIFY_MAX_AGE_DAYS) > 0 ? Number(process.env.CLASSIFY_MAX_AGE_DAYS) : 7;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const apply = process.env.STALE_APPLY === "1";

  const filter = and(
    inArray(articles.classificationStatus, ["pending", "deferred"]),
    lt(articles.fetchedAt, cutoff)
  );

  const count =
    db.select({ n: sql<number>`COUNT(*)` }).from(articles).where(filter).get()?.n ?? 0;

  const recentCount =
    db
      .select({ n: sql<number>`COUNT(*)` })
      .from(articles)
      .where(
        or(
          eq(articles.classificationStatus, "pending"),
          eq(articles.classificationStatus, "deferred")
        )
      )
      .get()?.n ?? 0;

  console.log("═".repeat(78));
  console.log(`  ARCHIVAR ARTÍCULOS RANCIOS (stale) — ${apply ? "APLICAR" : "DRY-RUN (no modifica nada)"}`);
  console.log("═".repeat(78));
  console.log(`Corte: fetchedAt < ${cutoff} (últimos ${days} días)`);
  console.log(`Pendientes/diferidos en total: ${recentCount}`);
  console.log(`Se ${apply ? "marcaron" : "marcarían"} como stale: ${count}`);

  if (!apply) {
    console.log("\nPara aplicar: STALE_APPLY=1 npm run script:mark-stale");
    return;
  }
  if (count === 0) {
    console.log("\n✅ Nada que archivar.");
    return;
  }

  db.update(articles)
    .set({ classificationStatus: "stale" })
    .where(filter)
    .run();

  const after =
    db
      .select({ n: sql<number>`COUNT(*)` })
      .from(articles)
      .where(
        or(
          eq(articles.classificationStatus, "pending"),
          eq(articles.classificationStatus, "deferred")
        )
      )
      .get()?.n ?? 0;

  console.log(`\n✅ Marcados ${count} artículos como stale. Quedan ${after} pendientes/diferidos recientes.`);
}

main();
