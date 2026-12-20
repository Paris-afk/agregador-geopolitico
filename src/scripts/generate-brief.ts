#!/usr/bin/env tsx

/*
 * src/scripts/generate-brief.ts — Genera (o regenera) el RESUMEN DIARIO.
 *
 * Uso:
 *   npm run script:brief                 # brief de HOY (hora local)
 *   npm run script:brief -- 2026-11-14   # brief de una fecha concreta
 *   npm run script:brief -- --force      # regenera aunque ya exista
 *
 * Normalmente lo genera el job diario (fase 3d) al terminar; este script
 * sirve para relanzarlo a mano o reconstruir un día pasado.
 */

import { config } from "dotenv";
import { existsSync } from "fs";

/*
 * IMPORTANTE: config() va ANTES de cualquier import de módulos que crean el
 * cliente DeepSeek. Por eso NO se importa brief.ts de forma estática:
 * se importa dinámicamente dentro de main().
 */
const envPath = ".env.local";
if (!existsSync(envPath)) {
  console.error(`❌ No se encontró ${envPath}.`);
  process.exit(1);
}
config({ path: envPath });

function localDateISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const dateArg = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));

  // Mediodía local de la fecha pedida (o ahora mismo si no hay fecha).
  const now = dateArg ? new Date(`${dateArg}T12:00:00`) : new Date();
  if (isNaN(now.getTime())) {
    console.error(`❌ Fecha inválida: ${dateArg}`);
    process.exit(1);
  }

  console.log(`🗞 Generando resumen diario para ${localDateISO(now)}${force ? " (force)" : ""}...`);
  const { generateDailyBrief } = await import("../lib/brief");
  const result = await generateDailyBrief({ force, now });
  console.log(JSON.stringify(result));
}

main();
