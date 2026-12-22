import { NextRequest, NextResponse } from "next/server";
import { changePassword, UserError } from "@/lib/users";
import { readToken, COOKIE_NAME } from "@/lib/auth";

export const runtime = "nodejs";

// /api/auth/* is exempt from the auth middleware (login and signup live there),
// so this route has to check the session itself.
export async function POST(req: NextRequest) {
  const username = await readToken(req.cookies.get(COOKIE_NAME)?.value);
  if (!username) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

  let body: { currentPassword?: string; newPassword?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid body" }, { status: 400 });
  }
  try {
    await changePassword(username, body.currentPassword ?? "", body.newPassword ?? "");
    return NextResponse.json({ ok: true });
  } catch (e) {
    const known = e instanceof UserError;
    return NextResponse.json({ ok: false, error: known ? e.message : String(e) }, { status: known ? 400 : 500 });
  }
}
