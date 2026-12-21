import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db/index";
import { threadFollows, threads } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

/*
 * POST /api/follows — Seguir (★) o dejar de seguir un teatro.
 *
 * Body: { threadId: number, follow: boolean }
 * Devuelve { ok: true, following }.
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { threadId?: number; follow?: boolean };
    const threadId = Number(body.threadId);
    if (!Number.isFinite(threadId) || threadId <= 0) {
      return NextResponse.json({ error: "threadId inválido" }, { status: 400 });
    }
    const follow = body.follow === true;

    if (follow) {
      const thread = db.select({ id: threads.id }).from(threads).where(eq(threads.id, threadId)).get();
      if (!thread) return NextResponse.json({ error: "Teatro no encontrado" }, { status: 404 });
      const existing = db.select().from(threadFollows).where(eq(threadFollows.threadId, threadId)).get();
      if (!existing) {
        db.insert(threadFollows).values({ threadId, createdAt: new Date().toISOString() }).run();
      }
    } else {
      db.delete(threadFollows).where(eq(threadFollows.threadId, threadId)).run();
    }

    return NextResponse.json({ ok: true, following: follow });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error desconocido";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
