import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { COOKIE_NAME, verifyToken, isAgentAuth } from "@/lib/auth";

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Public: the login + signup pages and the auth API.
  if (pathname === "/login" || pathname === "/signup" || pathname.startsWith("/api/auth")) {
    return NextResponse.next();
  }

  // Programs (the Ferry MCP server) use the agent token, API only.
  if (pathname.startsWith("/api") && isAgentAuth(req.headers.get("authorization"))) {
    return NextResponse.next();
  }

  const ok = await verifyToken(req.cookies.get(COOKIE_NAME)?.value);
  if (ok) return NextResponse.next();

  // API calls get a 401; page navigations get redirected to /login.
  if (pathname.startsWith("/api")) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
