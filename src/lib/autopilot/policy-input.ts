import { HARD_MIN_KEEP_MONTHS, makeRoomRuleAvailable, type Policy } from "@/lib/autopilot/store";

const INTS: Record<string, [number, number]> = {
  archiveAfterMonths: [1, 12],
  minKeepMonths: [HARD_MIN_KEEP_MONTHS, 60],
  targetKeepMonths: [HARD_MIN_KEEP_MONTHS, 120],
  cacheClearAfterMonths: [1, 60],
  activeWithinDays: [0, 60],
  weeklyDay: [0, 6],
  weeklyHour: [0, 23],
};

/** The settings a request may change, checked. Anything it can't vouch for is an
 *  error, never a quiet default: two of these settings decide deletions. */
export function readPolicyInput(body: Record<string, unknown>): { ok: true; next: Partial<Policy> } | { ok: false; error: string } {
  const next: Partial<Policy> = {};
  if (body.mode !== undefined) {
    if (body.mode !== "dry-run" && body.mode !== "live") return { ok: false, error: 'mode must be "dry-run" or "live"' };
    next.mode = body.mode;
  }
  for (const [k, [lo, hi]] of Object.entries(INTS)) {
    if (body[k] === undefined) continue;
    const n = Number(body[k]);
    if (!Number.isInteger(n) || n < lo || n > hi) return { ok: false, error: `${k} must be a whole number from ${lo} to ${hi}` };
    (next as Record<string, number>)[k] = n;
  }
  if (typeof body.notifyTo === "string" && body.notifyTo.trim()) next.notifyTo = body.notifyTo.trim();
  if (body.archiveDeviceId !== undefined) {
    if (typeof body.archiveDeviceId !== "string" || !body.archiveDeviceId.trim()) return { ok: false, error: "archiveDeviceId must be a device's id" };
    next.archiveDeviceId = body.archiveDeviceId.trim();
  }
  if (body.dropboxKeepFreeTB !== undefined) {
    // Only a real number: null, "" and true would all turn into 0 or 1 and change the rule quietly.
    const n = body.dropboxKeepFreeTB;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1000) return { ok: false, error: "dropboxKeepFreeTB must be a number from 0 to 1000" };
    next.dropboxKeepFreeTB = n;
  }
  if (body.autoPruneArchive !== undefined) {
    if (typeof body.autoPruneArchive !== "boolean") return { ok: false, error: "autoPruneArchive must be true or false" };
    if (body.autoPruneArchive && !makeRoomRuleAvailable()) {
      return { ok: false, error: "Making room on the archive without asking isn't available yet. Ferry asks before each deletion from the archive." };
    }
    next.autoPruneArchive = body.autoPruneArchive;
  }
  return { ok: true, next };
}
