/*
 * lang.ts — Detección de contaminación de idioma en respuestas del modelo.
 *
 * El modelo a veces responde en el idioma del contenido cuando hay mucho
 * texto en chino/ruso en el contexto. Comprobamos si el texto contiene
 * rangos Unicode CJK (U+4E00–U+9FFF, U+3400–U+4DBF) o cirílico
 * (U+0400–U+04FF) en proporción > ~8% de los caracteres — si lo supera,
 * la respuesta no es español y debe descartarse/reintentarse.
 */
export function hasForeignLanguage(text: string): boolean {
  if (text.length < 50) return false;

  let foreign = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    // CJK unificado (chino/japonés/coreano)
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
      foreign++;
      continue;
    }
    // Cirílico (ruso, búlgaro, etc.)
    if (code >= 0x0400 && code <= 0x04ff) {
      foreign++;
    }
  }

  return foreign / text.length > 0.08;
}
