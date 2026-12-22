// Signed-cookie session carrying the username. Uses Web Crypto so it works in
// both the proxy and Node route handlers.
// Token format: "<username>.<expiryMs>.<hmacHex>" (username is [A-Za-z0-9_-]).

const COOKIE = "ferry_session";
const TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Values that are in this repository, so anyone could sign a session with them.
const PUBLISHED = new Set(["change-me-too", "change-me", "dev-insecure-secret"]);

/** Why nobody can sign in on this install, or null. */
export function sessionProblem(): string | null {
  const s = process.env.FERRY_SESSION_SECRET || "";
  if (s && !PUBLISHED.has(s)) return null;
  return "FERRY_SESSION_SECRET isn't set. Put a long random string in the env file (openssl rand -hex 32) and restart Ferry.";
}

function secret(): string {
  const problem = sessionProblem();
  if (problem) throw new Error(problem);
  return process.env.FERRY_SESSION_SECRET!;
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export const COOKIE_NAME = COOKIE;
export const COOKIE_MAX_AGE = TTL_MS / 1000;

export async function signToken(username: string): Promise<string> {
  const payload = `${username}.${Date.now() + TTL_MS}`;
  return `${payload}.${await hmacHex(payload)}`;
}

/** Returns the username if the token is valid and unexpired, else null. */
export async function readToken(token: string | undefined): Promise<string | null> {
  if (!token || sessionProblem()) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [username, expiryStr, sig] = parts;
  const expiry = Number(expiryStr);
  if (!/^[A-Za-z0-9_-]{3,32}$/.test(username)) return null;
  if (!Number.isFinite(expiry) || expiry < Date.now()) return null;
  if (!sameText(await hmacHex(`${username}.${expiryStr}`), sig)) return null;
  return username;
}

export async function verifyToken(token: string | undefined): Promise<boolean> {
  return (await readToken(token)) !== null;
}

/**
 * The agent token: lets a program (the Ferry MCP server that Claude drives)
 * call /api/* with `Authorization: Bearer <FERRY_AGENT_TOKEN>` instead of a
 * login cookie. Unset = no agent access at all.
 */
export function isAgentAuth(header: string | null | undefined): boolean {
  const expected = process.env.FERRY_AGENT_TOKEN || "";
  if (!expected || !header?.startsWith("Bearer ")) return false;
  return sameText(header.slice(7), expected);
}

/** The team invite code required to create an account (the FERRY_APP_PASSWORD). */
export function checkInviteCode(input: string | undefined): boolean {
  const expected = process.env.FERRY_APP_PASSWORD || "";
  return !!input && !!expected && !PUBLISHED.has(expected) && sameText(input, expected);
}
