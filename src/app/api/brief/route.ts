import { NextRequest, NextResponse } from "next/server";
import { getBrief, generateDailyBrief } from "@/lib/brief";

/*
 * GET /api/brief — Resumen diario (briefing ACH).
 *
 *   /api/brief                → el más reciente
 *   /api/brief?date=YYYY-MM-DD → el de esa fecha
 *
 * Devuelve { brief, dates } (dates = últimas fechas disponibles).
 *
 * POST /api/brief — regenera el resumen de HOY (útil para depurar; no se
 * ejecuta automáticamente salvo en el job diario).
 */
export async function GET(request: NextRequest) {
  try {
    const date = request.nextUrl.searchParams.get("date") ?? undefined;
    return NextResponse.json(getBrief(date));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error desconocido";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST() {
  try {
    const result = await generateDailyBrief({ force: true });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error desconocido";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
