import "server-only";
import path from "node:path";
import { readJson, writeJson } from "@/lib/jsonfile";

/**
 * Runtime settings, editable from the app's Settings dialog. Persisted to disk
 * so they survive restarts and don't need a redeploy.
 *
 * The engine host matters because a NAS on DHCP can change address;
 * when that happens every engine call fails with an SSH timeout. Being able to
 * repoint it from the UI turns a redeploy into a ten-second fix.
 */
export interface Settings {
  engineHost: string; // e.g. "admin@192.168.1.10"; "" until it's set
}

const DATA_DIR = path.join(process.cwd(), "data");
const FILE = path.join(DATA_DIR, "settings.json");

function envDefaults(): Settings {
  return { engineHost: process.env.FERRY_SSH_HOST || "" };
}

export async function getSettings(): Promise<Settings> {
  return { ...envDefaults(), ...(await readJson<Partial<Settings>>(FILE, {})) };
}

export async function saveSettings(next: Partial<Settings>): Promise<Settings> {
  const merged = { ...(await getSettings()), ...next };
  await writeJson(FILE, merged);
  return merged;
}

const HOST_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export function validateEngineHost(host: string): string | null {
  const h = (host ?? "").trim();
  if (!h) return "Engine host is required.";
  if (!HOST_RE.test(h)) return 'Use the form "user@host", e.g. admin@192.168.1.10.';
  return null;
}
