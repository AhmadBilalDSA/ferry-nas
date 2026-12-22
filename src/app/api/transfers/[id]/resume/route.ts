import { NextResponse } from "next/server";
import { resumeJob, StartError } from "@/lib/jobs";
import { RcError } from "@/lib/rcd";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const job = await resumeJob(id);
    return NextResponse.json({ ok: true, job });
  } catch (e) {
    const status = e instanceof StartError ? 409 : 502;
    const msg = e instanceof StartError || e instanceof RcError ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status });
  }
}
