import "server-only";
import path from "node:path";
import { readJson, writeJson } from "@/lib/jsonfile";
import { shared } from "@/lib/shared";

/**
 * Send a notification through Pings Dispatch (POST /v1/notify).
 *
 * Only `urgent` flashes a screen; everything else lands as a message. `key`
 * makes retries safe: Dispatch delivers the first and drops repeats for a
 * minute. Someone whose laptop is shut gets it when they're back (held 24 h).
 *
 * Configure with FERRY_PINGS_URL (e.g. http://192.168.1.5:43217) and
 * FERRY_PINGS_TOKEN (an integration token from Dispatch's /admin page).
 */

export interface PingInput {
  to: string;
  title: string;
  message: string;
  level?: "info" | "success" | "warn" | "urgent";
  url?: string;
  key?: string;
  topic?: string;
}

export interface PingResult {
  ok: boolean;
  skipped?: string;
  error?: string;
  delivered?: number;
  held?: number;
}

export function pingsConfigured(): boolean {
  return !!(process.env.FERRY_PINGS_URL && process.env.FERRY_PINGS_TOKEN);
}

/** How the last notification went. Kept on disk so a problem outlives a restart. */
export interface PingHealth {
  to: string;
  at: number;
  ok: boolean;
  error?: string;
  /** Failures in a row. */
  failures: number;
  lastOkAt?: number;
}

const HEALTH_FILE = path.join(process.cwd(), "data", "autopilot", "pings.json");

/** Why notifications to this person aren't arriving, in words, or null when the
 *  last one did (or none was sent to them yet). */
export async function pingProblem(to: string): Promise<string | null> {
  const h = await readJson<PingHealth | null>(HEALTH_FILE, null);
  if (!h || h.ok || h.to !== to) return null;
  const since = h.lastOkAt ? `since ${new Date(h.lastOkAt).toISOString().slice(0, 10)}` : "so far";
  return `Notifications to "${to}" aren't arriving (${h.failures} failed in a row, none delivered ${since}): ${h.error}.`;
}

/** Everyone Pings has told us about (peerId -> name), filled by the bot. */
export const pingPeers = shared("pings.peers", () => new Map<string, string>());

/** The names to choose a recipient from. */
export function pingNames(): string[] {
  return [...new Set(pingPeers.values())].sort((a, b) => a.localeCompare(b));
}

/** Best-effort by design: a notification that fails is logged and remembered
 *  (pingProblem), never allowed to fail the work it was reporting on. */
export async function sendPing(input: PingInput): Promise<PingResult> {
  const result = await deliver(input);
  if (!result.skipped) {
    const prev = await readJson<PingHealth | null>(HEALTH_FILE, null).catch(() => null);
    const same = prev?.to === input.to ? prev : null;
    const now = Date.now();
    await writeJson(HEALTH_FILE, {
      to: input.to,
      at: now,
      ok: result.ok,
      error: result.error,
      failures: result.ok ? 0 : (same?.failures ?? 0) + 1,
      lastOkAt: result.ok ? now : same?.lastOkAt,
    } satisfies PingHealth).catch((e) => console.error(`[ferry] couldn't record the ping result: ${String(e)}`));
  }
  return result;
}

async function deliver(input: PingInput): Promise<PingResult> {
  const base = process.env.FERRY_PINGS_URL;
  const token = process.env.FERRY_PINGS_TOKEN;
  if (!base || !token) return { ok: false, skipped: "FERRY_PINGS_URL / FERRY_PINGS_TOKEN not set" };
  if (!input.to) return { ok: false, skipped: "nobody is set to get notifications (Rules, on the Autopilot page)" };

  const body = {
    to: input.to,
    title: input.title,
    message: input.message,
    level: input.level ?? "info",
    ...(input.url ? { url: input.url } : {}),
    ...(input.key ? { key: input.key } : {}),
    ...(input.topic ? { topic: input.topic } : {}),
  };
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/v1/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      console.error(`[ferry] ping failed: HTTP ${res.status} ${text.slice(0, 200)}`);
      const why = res.status === 404 ? `Pings doesn't know anyone called "${input.to}" (HTTP 404)` : `HTTP ${res.status}: ${text.slice(0, 200)}`;
      return { ok: false, error: why };
    }
    const d = JSON.parse(text) as { delivered?: unknown[]; held?: unknown[] };
    return { ok: true, delivered: d.delivered?.length ?? 0, held: d.held?.length ?? 0 };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[ferry] ping failed: ${msg}`);
    return { ok: false, error: msg };
  }
}

/** Absolute link into Ferry for a notification. */
export function ferryUrl(pathname: string): string {
  const base = (process.env.FERRY_PUBLIC_URL || "http://localhost:3000").replace(/\/$/, "");
  return `${base}${pathname}`;
}
