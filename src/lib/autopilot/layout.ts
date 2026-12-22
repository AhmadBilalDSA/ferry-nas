/**
 * Where month folders live on each side, from the environment. Everything that
 * finds, copies or deletes a month goes through these patterns, so a setting that
 * could mean two things is an error, never a guess: with a bad layout Autopilot
 * finds nothing and refuses every deletion.
 *
 *   FERRY_DROPBOX_MONTHS  the Dropbox folder that holds a year's month folders
 *   FERRY_ARCHIVE_YEAR    the archive folder for a year, relative to the share
 *   FERRY_MONTH_FOLDER    how a month folder's name starts; {n} is the month, 1-12
 *   FERRY_RECYCLE_BIN     the NAS's own recycle bin on the share; empty = none
 */

export interface YearFolder {
  /** The folder the year folders sit in; "" is the top. */
  parent: string;
  /** Matches one year folder's name; group 1 is the year. */
  name: RegExp;
  /** What follows the year folder, "" when nothing does. */
  rest: string;
}

export interface Layout {
  dropbox: YearFolder;
  archive: YearFolder;
  /** The archive folder a new month of that year is copied into. */
  archiveBase: (year: number) => string;
  /** Matches a month folder's name; group 1 is the month's number. */
  month: RegExp;
  /** A month folder's name, for explaining. */
  example: string;
  recycleBin: string;
  /** Whole paths of month folders; group 1 is the year. Deletions must match one. */
  paths: { dropbox: RegExp; archive: RegExp; recycle: RegExp };
}

export class LayoutError extends Error {}

const DEFAULTS = {
  FERRY_DROPBOX_MONTHS: "Real Estate/{year}/Working Files",
  FERRY_ARCHIVE_YEAR: "RealEstate-{year}",
  FERRY_MONTH_FOLDER: "WF {n}_",
  FERRY_RECYCLE_BIN: "@Recycle",
};
type Name = keyof typeof DEFAULTS;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const NEVER = /(?!)/;

/** Exactly one token, and no digit next to it, spaces or not: "1 {n}" could be read two ways. */
function around(name: Name, value: string, token: string): [string, string] {
  const parts = value.split(token);
  if (parts.length !== 2) throw new LayoutError(`${name} must contain ${token} exactly once (it is "${value}").`);
  const [before, after] = parts;
  if (/[{}]/.test(before + after)) throw new LayoutError(`${name} may only use ${token} (it is "${value}").`);
  if (/\d\s*$/.test(before) || /^\s*\d/.test(after)) throw new LayoutError(`${name} can't have a digit right next to ${token} (it is "${value}").`);
  return [before, after];
}

function plainPath(name: Name, value: string): string[] {
  const segs = value.split("/");
  if (segs.some((s) => !s || s !== s.trim() || s === "." || s === "..")) {
    throw new LayoutError(`${name} must be a plain folder path without a slash at either end (it is "${value}").`);
  }
  return segs;
}

function yearFolder(name: Name, value: string): YearFolder {
  const segs = plainPath(name, value);
  around(name, value, "{year}");
  const at = segs.findIndex((s) => s.includes("{year}"));
  const [before, after] = segs[at].split("{year}");
  return { parent: segs.slice(0, at).join("/"), name: new RegExp(`^${esc(before)}(\\d{4})${esc(after)}$`), rest: segs.slice(at + 1).join("/") };
}

function build(get: (n: Name) => string): Layout {
  const dropboxText = get("FERRY_DROPBOX_MONTHS");
  const archiveText = get("FERRY_ARCHIVE_YEAR");
  const monthText = get("FERRY_MONTH_FOLDER");
  const recycleBin = get("FERRY_RECYCLE_BIN");

  const dropbox = yearFolder("FERRY_DROPBOX_MONTHS", dropboxText);
  const archive = yearFolder("FERRY_ARCHIVE_YEAR", archiveText);
  if (archive.rest) throw new LayoutError(`FERRY_ARCHIVE_YEAR must end with the year's folder (it is "${archiveText}").`);

  if (monthText.includes("/") || monthText !== monthText.trimStart()) {
    throw new LayoutError(`FERRY_MONTH_FOLDER is one folder name, not a path (it is "${monthText}").`);
  }
  const [before, after] = around("FERRY_MONTH_FOLDER", monthText, "{n}");
  // Spaces are optional, as people type them. What follows the pattern is free
  // ("WF 7_Jul", "WF 7_July"), unless nothing marks where the number ends: then
  // the number must be the end, or "3 Main Street" would be March.
  const loose = (s: string) => s.split(/\s+/).map(esc).join("\\s*");
  const month = new RegExp(`^${loose(before)}\\s*(\\d{1,2})${after.trim() ? `\\s*${loose(after)}` : "$"}`, "i");

  if (recycleBin && (plainPath("FERRY_RECYCLE_BIN", recycleBin).length > 1 || /[{}]/.test(recycleBin))) {
    throw new LayoutError(`FERRY_RECYCLE_BIN is one folder at the top of the share (it is "${recycleBin}").`);
  }
  if (recycleBin && archiveText.split("/")[0].toLowerCase() === recycleBin.toLowerCase()) {
    throw new LayoutError("FERRY_ARCHIVE_YEAR can't be inside the recycle bin.");
  }

  const year = (text: string) => text.split("{year}").map(esc).join("(\\d{4})");
  const archivePath = `${year(archiveText)}\\/(?:[^/]+\\/){0,3}[^/]+$`;
  return {
    dropbox,
    archive,
    archiveBase: (y) => archiveText.replace("{year}", () => String(y)),
    month,
    example: after.trim() ? `${before}7${after}Jul` : `${before}7`,
    recycleBin,
    paths: {
      dropbox: new RegExp(`^${year(dropboxText)}\\/[^/]+$`),
      archive: new RegExp(`^${archivePath}`),
      recycle: recycleBin ? new RegExp(`^${esc(recycleBin)}\\/${archivePath}`) : NEVER,
    },
  };
}

let cached: { key: string; layout: Layout } | undefined;

/** The layout in force. Throws LayoutError when a setting can't be used. */
export function layout(): Layout {
  // Unset means the default. Empty is a real answer only for the recycle bin.
  const get = (n: Name) => (n === "FERRY_RECYCLE_BIN" ? (process.env[n] ?? DEFAULTS[n]) : process.env[n] || DEFAULTS[n]);
  const key = JSON.stringify((Object.keys(DEFAULTS) as Name[]).map(get));
  if (cached?.key !== key) cached = { key, layout: build(get) };
  return cached.layout;
}
