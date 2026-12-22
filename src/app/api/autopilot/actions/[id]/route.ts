import { NextRequest, NextResponse } from "next/server";
import { decide } from "@/lib/autopilot/run";
import { readToken, COOKIE_NAME, isAgentAuth } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Approve or deny a proposed deletion. The executor picks approved ones up on
// its next tick (within a minute).
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const who = isAgentAuth(req.headers.get("authorization"))
    ? "Claude (MCP)"
    : ((await readToken(req.cookies.get(COOKIE_NAME)?.value)) ?? "unknown");
  let body: { decision?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  if (body.decision !== "approve" && body.decision !== "deny") {
    return NextResponse.json({ ok: false, error: 'decision must be "approve" or "deny"' }, { status: 400 });
  }
  try {
    const action = await decide(id, body.decision, who);
    return NextResponse.json({ ok: true, action });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 409 });
  }
}
