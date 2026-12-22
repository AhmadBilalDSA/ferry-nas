import { NextResponse } from "next/server";
import { stopJob, StartError } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const job = await stopJob(id);
    if (!job) return NextResponse.json({ ok: false, error: "job not found" }, { status: 404 });
    return NextResponse.json({ ok: true, job });
  } catch (e) {
    if (e instanceof StartError) return NextResponse.json({ ok: false, error: e.message }, { status: 502 });
    throw e;
  }
}
