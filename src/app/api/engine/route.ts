import { NextResponse } from "next/server";
import { rc, RcError } from "@/lib/rcd";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Engine health: is rcd reachable, and which remotes does it know?
export async function GET() {
  try {
    await rc.noop();
    const { remotes } = await rc.listRemotes();
    return NextResponse.json({ ok: true, remotes });
  } catch (e) {
    const msg = e instanceof RcError ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status: 502 });
  }
}
