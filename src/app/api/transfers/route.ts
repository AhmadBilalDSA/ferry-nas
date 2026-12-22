import { NextRequest, NextResponse } from "next/server";
import { startJob, listJobsWithLive, StartError } from "@/lib/jobs";
import { RcError } from "@/lib/rcd";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const jobs = await listJobsWithLive();
  return NextResponse.json({ ok: true, jobs });
}

export async function POST(req: NextRequest) {
  let body: { source?: string; deviceId?: string; destName?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  if (!body.source || !body.deviceId) {
    return NextResponse.json({ ok: false, error: "source and deviceId are required" }, { status: 400 });
  }
  try {
    const job = await startJob(body.source, body.deviceId, body.destName);
    return NextResponse.json({ ok: true, job });
  } catch (e) {
    const status = e instanceof StartError ? 409 : 502;
    const msg = e instanceof StartError || e instanceof RcError ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status });
  }
}
