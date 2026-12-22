import { NextRequest, NextResponse } from "next/server";
import { listDevices, addDevice, DeviceError } from "@/lib/devices";
import { rc, RcError } from "@/lib/rcd";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Devices plus a live free-space read per device (best-effort).
export async function GET() {
  const devices = await listDevices();
  const withSpace = await Promise.all(
    devices.map(async (d) => {
      try {
        const about = await rc.about(`${d.remote}:${d.share}`);
        return { ...d, space: { total: about.total ?? null, used: about.used ?? null, free: about.free ?? null } };
      } catch {
        return { ...d, space: null as null };
      }
    }),
  );
  return NextResponse.json({ ok: true, devices: withSpace });
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  try {
    const device = await addDevice({
      name: String(body.name ?? ""),
      host: String(body.host ?? ""),
      share: String(body.share ?? ""),
      basePath: body.basePath != null ? String(body.basePath) : "",
      reserveGiB: body.reserveGiB != null ? Number(body.reserveGiB) : undefined,
      username: String(body.username ?? ""),
      password: String(body.password ?? ""),
      note: body.note != null ? String(body.note) : undefined,
    });
    return NextResponse.json({ ok: true, device });
  } catch (e) {
    const status = e instanceof DeviceError ? 400 : 502;
    const msg = e instanceof DeviceError || e instanceof RcError ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status });
  }
}
