import { NextRequest, NextResponse } from "next/server";
import { changePolicy, PolicyConflict } from "@/lib/autopilot/run";
import { readPolicyInput } from "@/lib/autopilot/policy-input";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  const input = readPolicyInput(body);
  if (!input.ok) return NextResponse.json({ ok: false, error: input.error }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, policy: await changePolicy(input.next) });
  } catch (e) {
    if (e instanceof PolicyConflict) return NextResponse.json({ ok: false, error: e.message }, { status: 409 });
    throw e;
  }
}
