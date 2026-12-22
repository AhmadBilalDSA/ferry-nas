import { NextRequest, NextResponse } from "next/server";
import { createUser, UserError } from "@/lib/users";
import { checkInviteCode, sessionProblem, signToken, COOKIE_NAME, COOKIE_MAX_AGE } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const problem = sessionProblem();
  if (problem) return NextResponse.json({ ok: false, error: problem }, { status: 503 });
  let body: { username?: string; password?: string; invite?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid body" }, { status: 400 });
  }
  if (!checkInviteCode(body.invite)) {
    return NextResponse.json({ ok: false, error: "wrong team invite code" }, { status: 401 });
  }
  try {
    const user = await createUser(body.username ?? "", body.password ?? "");
    const res = NextResponse.json({ ok: true, username: user.username });
    // Sign them in immediately.
    res.cookies.set(COOKIE_NAME, await signToken(user.username), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: COOKIE_MAX_AGE,
    });
    return res;
  } catch (e) {
    const msg = e instanceof UserError ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status: 400 });
  }
}
