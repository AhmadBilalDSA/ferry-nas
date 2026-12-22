import { NextRequest, NextResponse } from "next/server";
import { layout } from "@/lib/autopilot/layout";
import { DROPBOX_FS, rc } from "@/lib/rcd";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Browse Dropbox one level at a time: ?path=a/b -> the folders directly inside it.
// Without a path it starts where the month folders are (FERRY_DROPBOX_MONTHS).
export async function GET(req: NextRequest) {
  const asked = req.nextUrl.searchParams.get("path");
  try {
    const path = asked ?? layout().dropbox.parent;
    const { list } = await rc.list(DROPBOX_FS, path, { dirsOnly: true, noModTime: true });
    const folders = list
      .filter((e) => e.IsDir)
      .map((e) => ({ name: e.Name, path: e.Path }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return NextResponse.json({ ok: true, path, folders });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status: 502 });
  }
}
