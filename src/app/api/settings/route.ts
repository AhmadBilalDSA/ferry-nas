import { NextRequest, NextResponse } from "next/server";
import { getSettings, saveSettings, validateEngineHost } from "@/lib/settings";
import { rc, RcError } from "@/lib/rcd";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ ok: true, settings: await getSettings() });
}

export async function POST(req: NextRequest) {
  let body: { engineHost?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }

  const engineHost = (body.engineHost ?? "").trim();
  const invalid = validateEngineHost(engineHost);
  if (invalid) return NextResponse.json({ ok: false, error: invalid }, { status: 400 });

  // Test before saving — otherwise a typo silently breaks every transfer.
  try {
    const { remotes } = await rc.listRemotesOn(engineHost);
    const settings = await saveSettings({ engineHost });
    return NextResponse.json({ ok: true, settings, remotes });
  } catch (e) {
    const msg = e instanceof RcError ? e.message : String(e);
    return NextResponse.json(
      { ok: false, error: `Could not reach the engine at ${engineHost}. ${msg}` },
      { status: 502 },
    );
  }
}
