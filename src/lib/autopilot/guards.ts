import { endedMonthsAgo, monthKey, monthsAgo, parseMonthFolder, type MonthRef } from "@/lib/autopilot/months";
import { layout } from "@/lib/autopilot/layout";
import { HARD_MIN_KEEP_MONTHS, type Action } from "@/lib/autopilot/store";

/**
 * The last check before anything is deleted, made on the action itself at the
 * moment it runs. The rules decided this was allowed when it was proposed, which
 * can be weeks earlier; this trusts none of that. It only ever refuses.
 */

/** The month a path is, if (and only if) it's a month folder in the expected place. */
function monthAt(path: string, root: RegExp): MonthRef | null {
  const segs = path.split("/");
  if (segs.some((s) => !s.trim() || s === "." || s === "..")) return null;
  const m = root.exec(path);
  const month = parseMonthFolder(segs[segs.length - 1]);
  return m && month ? { year: Number(m[1]), month } : null;
}

/** Why this deletion must not run, or null when it may. */
export function refuseDelete(a: Pick<Action, "type" | "monthKey" | "params">, now = new Date()): string | null {
  const { dropboxPath = "", qnapPath = "" } = a.params;
  const target = a.type === "dropbox_cleanup" ? dropboxPath : qnapPath;
  if (!target) return "Missing the path to delete.";
  let where: ReturnType<typeof layout>["paths"];
  try {
    where = layout().paths;
  } catch (e) {
    return `Refused: ${e instanceof Error ? e.message : String(e)}`;
  }
  const root = a.type === "dropbox_cleanup" ? where.dropbox : a.type === "recycle_clear" ? where.recycle : where.archive;
  const ref = monthAt(target, root);
  if (!ref) return `Refused: "${target}" isn't a month folder where one is expected.`;
  if (monthKey(ref) !== a.monthKey) return `Refused: "${target}" isn't the month that was approved (${a.monthKey}).`;
  if (a.type === "dropbox_cleanup") {
    if (monthsAgo(ref, now) < 1) return "Refused: that month isn't over yet.";
    const copy = monthAt(qnapPath, where.archive);
    if (!copy || monthKey(copy) !== a.monthKey) return `Refused: the archive copy "${qnapPath}" isn't the same month.`;
  }
  if (a.type === "qnap_prune" && !endedMonthsAgo(ref, HARD_MIN_KEEP_MONTHS, now)) {
    return `Refused: less than ${HARD_MIN_KEEP_MONTHS} full months since that month ended.`;
  }
  return null;
}

/** True when one path is the other, or contains it. Case is ignored: SMB and
 *  Dropbox both do. */
export function overlaps(a: string, b: string): boolean {
  const x = `${a.replace(/\/+$/, "").toLowerCase()}/`;
  const y = `${b.replace(/\/+$/, "").toLowerCase()}/`;
  return x.startsWith(y) || y.startsWith(x);
}
