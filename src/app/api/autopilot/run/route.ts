import { NextResponse } from "next/server";
import { startRun } from "@/lib/autopilot/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Run the planner now. It reads both tiers first, which can take a while, so
// this returns immediately and the page polls for the result.
export async function POST() {
  const { started } = startRun("manual");
  return NextResponse.json({ ok: true, started });
}
