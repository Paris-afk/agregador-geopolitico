import { NextResponse } from "next/server";
import { db } from "@/lib/db/index";
import { actors, architectures } from "@/lib/db/schema";
import { desc } from "drizzle-orm";

/*
 * GET /api/actors — Capa de entidades v2.
 *
 * Devuelve los perfiles vivos de actores (estado, supranacional, empresa…)
 * y las arquitecturas regionales con su estado, ordenados por última
 * actualización (más recientes primero).
 */
export async function GET() {
  try {
    const actorRows = db.select().from(actors).orderBy(desc(actors.updatedAt)).all();
    const archRows = db.select().from(architectures).orderBy(desc(architectures.updatedAt)).all();
    return NextResponse.json({ actors: actorRows, architectures: archRows });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error desconocido";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
