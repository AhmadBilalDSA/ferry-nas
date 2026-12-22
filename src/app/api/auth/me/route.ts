import { NextRequest, NextResponse } from "next/server";
import { readToken, COOKIE_NAME } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const username = await readToken(req.cookies.get(COOKIE_NAME)?.value);
  if (!username) return NextResponse.json({ ok: false }, { status: 401 });
  return NextResponse.json({ ok: true, username });
}
