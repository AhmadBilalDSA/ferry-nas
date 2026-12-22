import { layout } from "@/lib/autopilot/layout";

/**
 * Month folders. People spell the month after the number as they like ("WF 7_Jul",
 * "WF 9_Sept", "WF 6_June"), so the number is the only reliable part; the year
 * comes from the folder it sits in. The pattern is FERRY_MONTH_FOLDER.
 */

export interface MonthRef {
  year: number;
  month: number; // 1-12
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function parseMonthFolder(name: string): number | null {
  const m = layout().month.exec(name.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 12 ? n : null;
}

export function monthKey(r: MonthRef): string {
  return `${r.year}-${String(r.month).padStart(2, "0")}`;
}

export function monthLabel(r: MonthRef): string {
  return `${SHORT[r.month - 1]} ${r.year}`;
}

export function monthIndex(r: MonthRef): number {
  return r.year * 12 + (r.month - 1);
}

export function currentMonthIndex(now = new Date()): number {
  return now.getFullYear() * 12 + now.getMonth();
}

/** Whole months between this month and now: last month is 1. */
export function monthsAgo(r: MonthRef, now = new Date()): number {
  return currentMonthIndex(now) - monthIndex(r);
}

/** The first moment after the month ends. */
export function monthEnd(r: MonthRef): Date {
  return new Date(r.year, r.month, 1);
}

/** True once at least `months` full months have passed since the month ended.
 *  This is the client-promise floor: a month shot in March is protected until
 *  the end of September. */
export function endedMonthsAgo(r: MonthRef, months: number, now = new Date()): boolean {
  const end = monthEnd(r);
  const cutoff = new Date(end.getFullYear(), end.getMonth() + months, end.getDate());
  return cutoff.getTime() <= now.getTime();
}
