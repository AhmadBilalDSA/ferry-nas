import "server-only";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { getSettings } from "@/lib/settings";

/**
 * Client for the rclone remote-control daemon (rcd), the engine.
 *
 * Two transports:
 *  - "ssh": SSH-exec a curl on the engine's host. rcd stays bound to localhost there,
 *           and its password is read there, so nothing sensitive crosses the
 *           network and nothing new is exposed on the LAN. ControlMaster keeps a
 *           multiplexed connection so warm calls are ~15-20ms.
 *  - "http": direct HTTP to rcd. Use when Ferry runs on the same machine.
 */

const TRANSPORT = process.env.FERRY_RC_TRANSPORT || "ssh";
const SSH_KEY = (process.env.FERRY_SSH_KEY || "").replace(/^~(?=\/)/, process.env.HOME ?? "~");
const RC_URL = process.env.FERRY_RC_URL || "http://127.0.0.1:5572";
const RC_USER = process.env.FERRY_RC_USER || "ferry";
const RC_PASS = process.env.FERRY_RC_PASS || "";
const RC_SECRET = process.env.FERRY_RC_SECRET || "~/.config/ferry/rcd.secret";

// A call that hangs would otherwise block the tracker, and with it every other
// job, for good. Listing or sizing a 450k-file month legitimately takes long.
const TIMEOUT_MS = 2 * 60_000;
const LONG_TIMEOUT_MS = 2 * 3600_000;

/** The Dropbox remote in the engine's rclone config, as "name:". */
export const DROPBOX_FS = `${(process.env.FERRY_DROPBOX_REMOTE || "db").replace(/:$/, "")}:`;

export class RcError extends Error {
  readonly endpoint: string;
  /** The engine never answered (host down, SSH failure, timeout), as opposed to
   *  answering with an error. Nothing can be concluded about its jobs. */
  readonly unreachable: boolean;
  constructor(message: string, endpoint: string, unreachable = false) {
    super(message);
    this.name = "RcError";
    this.endpoint = endpoint;
    this.unreachable = unreachable;
  }
}

// rclone rc reports failures as a JSON body { error, input, path, status } with
// an HTTP 4xx/5xx. curl (no --fail) still exits 0 and prints that body, so we
// must detect the error shape ourselves — otherwise a failed call looks like a
// successful one that merely returned an object with an `error` field.
function rcErrorOf(obj: unknown): string | null {
  if (obj && typeof obj === "object") {
    const o = obj as { error?: unknown; status?: unknown };
    if (typeof o.error === "string" && typeof o.status === "number" && o.status >= 400) return o.error;
  }
  return null;
}

// One multiplexed SSH connection per host. Keying the control socket by host
// matters: if the engine's IP changes, a socket named for the old host must not
// be reused for the new one.
function controlPathFor(host: string): string {
  return `/tmp/ferry-rcd-${host.replace(/[^a-zA-Z0-9]/g, "_")}`;
}

function sshCall<T>(endpoint: string, params: Record<string, unknown>, host: string, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const remote =
      `curl -s -u ${RC_USER}:"$(cat ${RC_SECRET})" -X POST ${RC_URL}/${endpoint} ` +
      `-H "Content-Type: application/json" --data-binary @-`;
    const ssh = spawn("ssh", [
      ...(SSH_KEY ? ["-i", SSH_KEY] : []),
      "-o", "BatchMode=yes",
      "-o", "ConnectTimeout=10",
      // Notice a dead link within a minute instead of waiting on it forever.
      "-o", "ServerAliveInterval=15",
      "-o", "ServerAliveCountMax=4",
      "-o", "StrictHostKeyChecking=accept-new",
      "-o", "ControlMaster=auto",
      "-o", `ControlPath=${controlPathFor(host)}`,
      "-o", "ControlPersist=300",
      host, remote,
    ]);
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      ssh.kill("SIGKILL");
      reject(new RcError(`no answer within ${Math.round(timeoutMs / 1000)}s`, endpoint, true));
    }, timeoutMs);
    // Decode as a stream: a multi-byte character split across two chunks must not
    // turn into garbage inside a file name.
    ssh.stdout.setEncoding("utf8");
    ssh.stderr.setEncoding("utf8");
    ssh.stdout.on("data", (d) => (out += d));
    ssh.stderr.on("data", (d) => (err += d));
    ssh.on("error", (e) => {
      clearTimeout(timer);
      reject(new RcError(e.message, endpoint, true));
    });
    // If ssh dies before reading its input, the write fails with EPIPE. Unhandled,
    // that takes the whole server down; "close" below reports the real reason.
    ssh.stdin.on("error", () => {});
    ssh.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new RcError(`ssh exit ${code}: ${(err || out).slice(0, 300)}`, endpoint, true));
      let obj: unknown;
      try {
        obj = JSON.parse(out);
      } catch {
        return reject(new RcError(`non-JSON reply: ${out.slice(0, 200)}`, endpoint));
      }
      const rcErr = rcErrorOf(obj);
      if (rcErr) return reject(new RcError(rcErr, endpoint));
      resolve(obj as T);
    });
    ssh.stdin.write(JSON.stringify(params));
    ssh.stdin.end();
  });
}

async function httpCall<T>(endpoint: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
  const res = await fetch(`${RC_URL}/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Basic " + Buffer.from(`${RC_USER}:${RC_PASS}`).toString("base64"),
    },
    body: JSON.stringify(params),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((e: unknown) => {
    throw new RcError(e instanceof Error ? e.message : String(e), endpoint, true);
  });
  const text = await res.text();
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new RcError(`non-JSON reply: ${text.slice(0, 200)}`, endpoint);
  }
  const rcErr = rcErrorOf(obj);
  if (!res.ok || rcErr) throw new RcError(rcErr ?? `http ${res.status}`, endpoint);
  return obj as T;
}

/**
 * Call the engine. `hostOverride` lets the Settings dialog test a candidate host
 * before committing it; otherwise the saved setting is used.
 */
export async function rcCall<T = unknown>(
  endpoint: string,
  params: Record<string, unknown> = {},
  hostOverride?: string,
  timeoutMs = TIMEOUT_MS,
): Promise<T> {
  if (TRANSPORT === "http") return httpCall<T>(endpoint, params, timeoutMs);
  const host = hostOverride ?? (await getSettings()).engineHost;
  if (!host) throw new RcError("no engine host is set: use FERRY_SSH_HOST or the Settings dialog", endpoint, true);
  return sshCall<T>(endpoint, params, host, timeoutMs);
}

// ---- Typed shapes we use ---------------------------------------------------

export interface RcEntry {
  Path: string;
  Name: string;
  Size: number;
  MimeType: string;
  ModTime: string;
  IsDir: boolean;
  ID?: string;
}

export interface RcStats {
  bytes: number;
  checks: number;
  deletes: number;
  elapsedTime: number;
  errors: number;
  eta: number | null;
  fatalError: boolean;
  speed: number;
  totalBytes: number;
  totalChecks: number;
  totalTransfers: number;
  transfers: number;
  transferring?: { name: string; bytes: number; size: number; speed: number }[];
}

/**
 * An engine job. The number alone doesn't identify one: rclone counts from 1
 * again after every restart, so an old number soon belongs to somebody else's
 * job. The group is a name we choose per job, and job/status echoes it back.
 */
export interface RcJobRef {
  jobid: number;
  group?: string; // missing only on jobs started before Ferry recorded groups
  startedAt?: number; // when Ferry started it (ms); identifies a job that has no group
}

interface RcJobStatus {
  finished: boolean;
  success: boolean;
  error: string;
  duration: number;
  group: string;
  startTime?: string;
  output?: Record<string, unknown> | null;
}

/** How far the engine's start time may be from Ferry's own record of it. The two
 *  are taken a moment apart, on machines whose clocks can differ a little. */
const START_SLACK_MS = 5 * 60_000;

/** True when the engine's job is not the one this ref was made for. After a
 *  restart rclone counts from 1 again, so an old number can name a new job. */
export function isReusedJob(ref: RcJobRef, s: { group: string; startTime?: string }): boolean {
  if (ref.group) return s.group !== ref.group;
  // No group to compare. A job Ferry names itself is never an ungrouped one, and
  // an unnamed one must have started when Ferry says this one did.
  if (!/^job\/\d+$/.test(s.group)) return true;
  if (ref.startedAt == null || !s.startTime) return false;
  const t = Date.parse(s.startTime);
  return Number.isFinite(t) && Math.abs(t - ref.startedAt) > START_SLACK_MS;
}

/** "lost": the engine restarted, or the job ended and rclone forgot it (it
 *  drops finished jobs after 60 s). Transport trouble throws instead. */
export type RcJobState =
  | { state: "running" }
  | { state: "lost" }
  | { state: "finished"; ok: boolean; error: string; output: Record<string, unknown> };

async function startAsync(endpoint: string, params: Record<string, unknown>): Promise<{ jobid: number; group: string }> {
  const group = `ferry/${randomUUID()}`;
  const { jobid } = await rcCall<{ jobid: number }>(endpoint, { ...params, _async: true, _group: group });
  return { jobid, group };
}

/** Refuse a delete whose path is empty or climbs: rclone's purge with an empty
 *  `remote` deletes everything in `fs`, i.e. the whole share or Dropbox. */
export function assertSafeRemote(remote: string): string {
  const parts = remote.split("/");
  if (!remote.trim() || parts.some((p) => !p.trim() || p === "." || p === "..")) {
    throw new Error(`refusing to delete "${remote}": not a plain folder path`);
  }
  return remote;
}

export interface CheckResult {
  ok: boolean;
  /** One line for a person: what's wrong, with a few names. */
  detail: string;
}

/**
 * Read the outcome of an operations/check job.
 *
 * The job "succeeds" whenever the comparison RAN: differences are only reported
 * in its output (success: false plus the lists). Judging by the job's own success
 * flag means every check passes. Anything unexpected counts as not verified.
 */
export function readCheck(job: Extract<RcJobState, { state: "finished" }>): CheckResult {
  if (!job.ok) return { ok: false, detail: job.error || "the check failed to run" };
  const list = (k: string) => (Array.isArray(job.output[k]) ? (job.output[k] as string[]) : []);
  const missing = list("missingOnDst");
  const differ = list("differ");
  const errors = list("error");
  if (job.output.success === true && !missing.length && !differ.length && !errors.length) return { ok: true, detail: "" };
  const say = (names: string[], what: string) =>
    names.length ? `${names.length} ${what} (${names.slice(0, 3).join(", ")}${names.length > 3 ? ", …" : ""})` : "";
  const parts = [say(missing, "missing from the copy"), say(differ, "different size"), say(errors, "unreadable")].filter(Boolean);
  return { ok: false, detail: parts.join("; ") || String(job.output.status ?? "the engine gave no result") };
}

// ---- Convenience wrappers --------------------------------------------------

/** "db:" + "a/b" -> "db:a/b"; "qnap:Storage" + "a/b" -> "qnap:Storage/a/b". */
export function fsAt(fs: string, remote: string): string {
  const path = remote.replace(/^\/+/, "");
  if (!path) return fs;
  return fs.endsWith(":") || fs.endsWith("/") ? `${fs}${path}` : `${fs}/${path}`;
}

export const rc = {
  noop: () => rcCall<Record<string, never>>("rc/noop"),
  listRemotes: () => rcCall<{ remotes: string[] }>("config/listremotes"),
  // Probe a candidate engine host without changing the saved setting.
  listRemotesOn: (host: string) => rcCall<{ remotes: string[] }>("config/listremotes", {}, host),
  list: (fs: string, remote: string, opt: Record<string, unknown> = {}, config?: Record<string, unknown>) =>
    rcCall<{ list: RcEntry[] }>("operations/list", { fs, remote, opt, ...(config ? { _config: config } : {}) }, undefined, opt.recurse ? LONG_TIMEOUT_MS : undefined),
  about: (fs: string) => rcCall<{ total?: number; used?: number; free?: number }>("operations/about", { fs }),
  // operations/size has no `remote` parameter: it measures all of `fs`. The folder
  // has to be part of the fs string, or every folder reports the whole remote's size.
  size: (fs: string, remote: string, config?: Record<string, unknown>) =>
    rcCall<{ count: number; bytes: number }>(
      "operations/size",
      { fs: fsAt(fs, remote), ...(config ? { _config: config } : {}) },
      undefined,
      LONG_TIMEOUT_MS,
    ),
  // The same measurement as a background job; { bytes, count } ends up in its output.
  sizeAsync: (fs: string, filter?: Record<string, unknown>, config?: Record<string, unknown>) =>
    startAsync("operations/size", { fs, ...(filter ? { _filter: filter } : {}), ...(config ? { _config: config } : {}) }),
  stats: (group?: string) => rcCall<RcStats>("core/stats", group ? { group } : {}),
  jobState: async (ref: RcJobRef): Promise<RcJobState> => {
    let s: RcJobStatus;
    try {
      s = await rcCall<RcJobStatus>("job/status", { jobid: ref.jobid });
    } catch (e) {
      if (e instanceof RcError && !e.unreachable && /job not found/i.test(e.message)) return { state: "lost" };
      throw e;
    }
    if (isReusedJob(ref, s)) return { state: "lost" };
    if (!s.finished) return { state: "running" };
    return { state: "finished", ok: s.success, error: s.error, output: s.output ?? {} };
  },
  jobStop: (jobid: number) => rcCall("job/stop", { jobid }),
  configCreate: (name: string, type: string, parameters: Record<string, string>) =>
    rcCall("config/create", { name, type, parameters, opt: { obscure: true } }),
  configDelete: (name: string) => rcCall("config/delete", { name }),
  mkdir: (fs: string, remote: string) => rcCall("operations/mkdir", { fs, remote }),
  rmdir: (fs: string, remote: string) => rcCall("operations/rmdir", { fs, remote }),
  // Start an async copy. Poll it with jobState, its stats with statsGroup.
  copyAsync: (
    srcFs: string,
    dstFs: string,
    config: Record<string, unknown>,
    filter?: Record<string, unknown>,
  ) =>
    startAsync("sync/copy", {
      srcFs,
      dstFs,
      createEmptySrcDirs: true,
      _config: config,
      ...(filter ? { _filter: filter } : {}),
    }),
  // Compare async; read the result with readCheck, never from the job's success.
  // oneWay (capital W; rclone ignores other spellings) = only flag source files
  // missing or differing on dest. SizeOnly because Dropbox and SMB share no hash.
  checkAsync: (srcFs: string, dstFs: string, filter: Record<string, unknown>, config: Record<string, unknown> = {}) =>
    startAsync("operations/check", {
      srcFs,
      dstFs,
      oneWay: true,
      _config: { SizeOnly: true, ...config },
      _filter: filter,
    }),
  // Delete a whole folder tree. Many NASes move it to a recycle bin; Dropbox keeps
  // it in its own deleted-files history.
  purgeAsync: async (fs: string, remote: string) =>
    startAsync("operations/purge", { fs, remote: assertSafeRemote(remote) }),
  // Delete only the files a filter selects. Emptied directories stay.
  deleteAsync: (fs: string, filter: Record<string, unknown>) =>
    startAsync("operations/delete", { fs, _filter: filter }),
};

export function statsGroup(ref: RcJobRef): string {
  return ref.group ?? `job/${ref.jobid}`;
}
