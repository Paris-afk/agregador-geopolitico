import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db/index";
import { userSignals, threads } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

/*
 * POST /api/signals — Registra una señal implícita del lector para el motor
 * de recomendación (user_signals).
 *
 * Body: { threadId: number, analysisId?: number | null,
 *         signalType: "expandido" | "leido" | "visto" | "no_me_interesa" }
 *
 * Devuelve { ok: true, id }.
 */
const ALLOWED = ["expandido", "leido", "visto", "no_me_interesa"] as const;
type SignalType = (typeof ALLOWED)[number];

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      threadId?: number;
      analysisId?: number | null;
      signalType?: string;
    };

    const threadId = Number(body.threadId);
    if (!Number.isFinite(threadId) || threadId <= 0) {
      return NextResponse.json({ error: "threadId inválido" }, { status: 400 });
    }
    const signalType = body.signalType as SignalType;
    if (!ALLOWED.includes(signalType)) {
      return NextResponse.json({ error: "signalType inválido" }, { status: 400 });
    }
    const thread = db.select({ id: threads.id }).from(threads).where(eq(threads.id, threadId)).get();
    if (!thread) {
      return NextResponse.json({ error: "Teatro no encontrado" }, { status: 404 });
    }

    const analysisId =
      typeof body.analysisId === "number" && Number.isFinite(body.analysisId) ? body.analysisId : null;

    const inserted = db
      .insert(userSignals)
      .values({ threadId, analysisId, signalType, createdAt: new Date().toISOString() })
      .returning({ id: userSignals.id })
      .get();

    return NextResponse.json({ ok: true, id: inserted.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error desconocido";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
