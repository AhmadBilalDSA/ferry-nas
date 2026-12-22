import { NextRequest, NextResponse } from "next/server";
import { authenticate } from "@/lib/users";
import { sessionProblem, signToken, COOKIE_NAME, COOKIE_MAX_AGE } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const problem = sessionProblem();
  if (problem) return NextResponse.json({ ok: false, error: problem }, { status: 503 });
  let body: { username?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid body" }, { status: 400 });
  }
  const username = (body.username ?? "").trim();
  if (!(await authenticate(username, body.password ?? ""))) {
    return NextResponse.json({ ok: false, error: "wrong username or password" }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true, username });
  res.cookies.set(COOKIE_NAME, await signToken(username), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: COOKIE_MAX_AGE,
  });
  return res;
}
