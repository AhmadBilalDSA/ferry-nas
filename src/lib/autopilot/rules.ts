import "server-only";
import { layout } from "@/lib/autopilot/layout";
import { endedMonthsAgo, monthsAgo } from "@/lib/autopilot/months";
import { isArchived, type MonthFolder, type Snapshot } from "@/lib/autopilot/inventory";
import { HARD_MIN_KEEP_MONTHS, STANDING_RULE, type Action, type Policy } from "@/lib/autopilot/store";
import { humanBytes } from "@/lib/format";

/**
 * The guardrails. These decide what is ALLOWED; the planner (Claude, or the
 * fallback below) only chooses among what's allowed, and anything it names
 * that isn't a candidate here is dropped. Keep every safety property in this
 * file, in code — never in the prompt.
 */

const GiB = 1024 ** 3;

export interface ArchiveCandidate {
  id: string;
  monthKey: string;
  label: string;
  dropboxPath: string;
  name: string;
  destBase: string;
  bytes: number;
  count: number;
  /** Already on the archive (a partial or earlier copy): finish it by size. */
  bytesAlreadyArchived: number;
  newestEdit?: string;
  editedRecently: boolean;
  monthsAgo: number;
}

export interface CleanupCandidate {
  id: string;
  monthKey: string;
  label: string;
  dropboxPath: string;
  bytes: number;
  archivedBytes: number;
  archivedCount: number;
  monthsAgo: number;
  /** Someone changed a file in it within the policy's "still active" window. */
  editedRecently: boolean;
}

export interface PruneCandidate {
  id: string;
  monthKey: string;
  label: string;
  archivePath: string;
  bytes: number;
  monthsAgo: number;
  /** Deleting it here loses it for good unless Dropbox still has it. */
  stillOnDropbox: boolean;
  /** Its Dropbox folder still holds files, so deleting the archive copy would only get it copied back. */
  dropboxHasFiles: boolean;
  /** The archive copy itself was changed within policy.activeWithinDays. */
  editedRecently: boolean;
  pastTarget: boolean;
}

export interface CacheCandidate {
  id: string;
  monthKey: string;
  label: string;
  archivePath: string;
  cacheBytes: number;
  cacheCount: number;
  monthsAgo: number;
}

export interface RecycleCandidate {
  id: string;
  monthKey: string;
  label: string;
  recyclePath: string; // "@Recycle/RealEstate-2025/…/WF 6_June"
  bytes: number;
}

export interface Candidates {
  archive: ArchiveCandidate[];
  dropboxCleanup: CleanupCandidate[];
  archivePrune: PruneCandidate[];
  cacheClear: CacheCandidate[];
  /** Already deleted, still in the QNAP recycle bin, still taking space. */
  recycleClear: RecycleCandidate[];
  /** Free space on the archive above the device's reserve. */
  archiveBudget: number;
  /** Dropbox months with nothing left to copy: complete on the archive, or empty. */
  settled: string[];
  /** Month key -> bytes the archive still lacks, for every Dropbox month old enough
   *  to archive that isn't fully there. Includes months an open action already covers. */
  stillNeeded: Record<string, number>;
  /** False when free space couldn't be read: "needed for space" can't be argued. */
  spaceKnown: boolean;
  notes: string[];
}

/** True when the last thing that happened to this month was a comparison with the
 *  archive that failed. By size it can still look archived (a few files among
 *  thousands), but it isn't: copy what's missing instead of proposing, every
 *  week, a removal that will be refused every week. */
export function failedCheck(actions: Action[], key: string): boolean {
  const last = actions
    .filter((a) => a.monthKey === key && ["archive", "dropbox_cleanup"].includes(a.type) && ["done", "failed"].includes(a.status))
    .sort((x, y) => y.updatedAt - x.updatedAt)[0];
  return !!last && last.status === "failed" && (last.type === "archive" || last.phase === "verify");
}

/** Two folders that both parse as the same month ("WF 7_Jul", "WF 7_Jul old"). */
function duplicates(months: MonthFolder[]): MonthFolder[][] {
  const by = new Map<string, MonthFolder[]>();
  for (const m of months) by.set(m.key, [...(by.get(m.key) ?? []), m]);
  return [...by.values()].filter((l) => l.length > 1);
}

/** Month keys some unfinished action already covers, so a run never doubles up. */
function busy(actions: Action[]): Set<string> {
  const open = new Set(["awaiting_approval", "approved", "running", "verifying", "waiting_space"]);
  return new Set(actions.filter((a) => open.has(a.status)).map((a) => `${a.type}:${a.monthKey}`));
}

export function buildCandidates(snap: Snapshot, policy: Policy, actions: Action[], now = new Date()): Candidates {
  const notes: string[] = [];
  const inFlight = busy(actions);
  const archiveByKey = new Map(snap.archive.months.map((m) => [m.key, m]));
  const dropboxByKey = new Map(snap.dropbox.months.map((m) => [m.key, m]));

  // With two folders for one month, "the archive has this month" can be true of
  // the wrong one. People sort that out; nothing is deleted for them meanwhile.
  const ambiguous = new Set<string>();
  for (const [where, months] of [["Dropbox", snap.dropbox.months], [snap.device.name, snap.archive.months]] as const) {
    for (const d of duplicates(months)) {
      ambiguous.add(d[0].key);
      notes.push(`${where} has ${d.length} folders for ${d[0].label} (${d.map((m) => m.path).join("; ")}). No removals are offered for that month until there's one.`);
    }
  }

  const spaceKnown = snap.archive.space.free != null;
  if (!spaceKnown) notes.push(`${snap.device.name}'s free space couldn't be read, so no removals are offered to make room.`);
  const free = snap.archive.space.free ?? 0;
  const archiveBudget = Math.max(0, free - snap.device.reserveGiB * GiB);

  const archive: ArchiveCandidate[] = [];
  const dropboxCleanup: CleanupCandidate[] = [];
  const stillNeeded: Record<string, number> = {};
  const settled: string[] = [];

  for (const m of snap.dropbox.months) {
    const ago = monthsAgo(m, now);
    if (ago < policy.archiveAfterMonths) continue;
    if (!m.stats) {
      notes.push(`${m.label} on Dropbox couldn't be read this run, so it was left alone.`);
      continue;
    }
    if (m.stats.count === 0) {
      notes.push(`${m.label} is an empty folder on Dropbox; nothing to archive.`);
      settled.push(m.key);
      continue;
    }
    const ar = archiveByKey.get(m.key);
    if (ar && !ar.stats) {
      // It exists on the archive but couldn't be read: don't guess either way.
      notes.push(`${m.label} is on ${snap.device.name} but couldn't be read this run, so it was left alone.`);
      continue;
    }
    const missing = Math.max(0, m.stats.bytes - (ar?.stats?.bytes ?? 0));
    if (isArchived(m, ar) && !failedCheck(actions, m.key)) {
      // "Archived" allows for a little junk. A copy still waiting to finish is only
      // done when nothing at all is missing.
      if (missing === 0) settled.push(m.key);
      else stillNeeded[m.key] = missing;
      // Only an exact month match counts, and the executor re-verifies file by
      // file before deleting anything from Dropbox.
      if (!inFlight.has(`dropbox_cleanup:${m.key}`) && !inFlight.has(`qnap_prune:${m.key}`) && !ambiguous.has(m.key)) {
        dropboxCleanup.push({
          id: `dropbox_cleanup:${m.key}`,
          monthKey: m.key,
          label: m.label,
          dropboxPath: m.path,
          bytes: m.stats.bytes,
          archivedBytes: ar!.stats!.bytes,
          archivedCount: ar!.stats!.count,
          monthsAgo: ago,
          editedRecently: (m.stats.newestModTime ? Date.parse(m.stats.newestModTime) : 0) > now.getTime() - policy.activeWithinDays * 86400_000,
        });
      }
      continue;
    }
    stillNeeded[m.key] = missing;
    if (inFlight.has(`archive:${m.key}`)) continue;
    const newest = m.stats.newestModTime ? Date.parse(m.stats.newestModTime) : 0;
    archive.push({
      id: `archive:${m.key}`,
      monthKey: m.key,
      label: m.label,
      dropboxPath: m.path,
      // Under the name it has there: "WF 9_Sep" and "WF 9_Sept" are one month.
      name: ar ? ar.name : m.name,
      // A partial copy already on the archive is finished in place, wherever it is.
      destBase: ar ? ar.path.split("/").slice(0, -1).join("/") : layout().archiveBase(m.year),
      bytes: m.stats.bytes,
      count: m.stats.count,
      bytesAlreadyArchived: ar?.stats?.bytes ?? 0,
      newestEdit: m.stats.newestModTime,
      editedRecently: newest > now.getTime() - policy.activeWithinDays * 86400_000,
      monthsAgo: ago,
    });
  }

  const archivePrune: PruneCandidate[] = [];
  const cacheClear: CacheCandidate[] = [];
  for (const m of snap.archive.months) {
    const ago = monthsAgo(m, now);
    if (!m.stats) continue;
    // The client promise: nothing is offered for deletion until minKeepMonths
    // full months after the month ended. Hard floor, enforced in store.ts too.
    // Never while a copy into it, or a Dropbox removal that relies on it, is open.
    const open = ["qnap_prune", "archive", "dropbox_cleanup"].some((t) => inFlight.has(`${t}:${m.key}`));
    if (spaceKnown && endedMonthsAgo(m, policy.minKeepMonths, now) && !open && !ambiguous.has(m.key)) {
      archivePrune.push({
        id: `qnap_prune:${m.key}`,
        monthKey: m.key,
        label: m.label,
        archivePath: m.path,
        bytes: m.stats.bytes,
        monthsAgo: ago,
        stillOnDropbox: dropboxByKey.has(m.key),
        // An emptied folder left behind on Dropbox is not a copy. Unreadable counts as files.
        dropboxHasFiles: dropboxByKey.has(m.key) && dropboxByKey.get(m.key)!.stats?.count !== 0,
        // Someone working from the archive copy: not a month to delete unasked.
        editedRecently: (m.stats.newestModTime ? Date.parse(m.stats.newestModTime) : 0) > now.getTime() - policy.activeWithinDays * 86400_000,
        pastTarget: ago > policy.targetKeepMonths,
      });
    }
    if (
      ago >= policy.cacheClearAfterMonths &&
      m.stats.cacheBytes > 5 * GiB &&
      !inFlight.has(`cache_clear:${m.key}`)
    ) {
      cacheClear.push({
        id: `cache_clear:${m.key}`,
        monthKey: m.key,
        label: m.label,
        archivePath: m.path,
        cacheBytes: m.stats.cacheBytes,
        cacheCount: m.stats.cacheCount,
        monthsAgo: ago,
      });
    }
  }
  archivePrune.sort((a, b) => b.monthsAgo - a.monthsAgo); // oldest first

  // Anything in the recycle bin was already deleted by someone; clearing it only makes
  // that final. Still an approval every time, because it can't be undone.
  const recycleClear: RecycleCandidate[] = snap.recycle.months
    .filter((m) => (m.stats?.bytes ?? 0) > 0 && !inFlight.has(`recycle_clear:${m.key}`))
    .map((m) => ({
      id: `recycle_clear:${m.key}`,
      monthKey: m.key,
      label: m.label,
      recyclePath: m.path,
      bytes: m.stats!.bytes,
    }));

  return { archive, dropboxCleanup, archivePrune, cacheClear, recycleClear, archiveBudget, stillNeeded, settled, spaceKnown, notes };
}

// ---- Plans ----------------------------------------------------------------

export interface PlanChoice {
  candidateId: string;
  reason: string;
}

export interface Plan {
  archive: PlanChoice[];
  hold: PlanChoice[];
  dropboxCleanup: PlanChoice[];
  archivePrune: PlanChoice[];
  cacheClear: PlanChoice[];
  recycleClear: PlanChoice[];
  anomalies: { severity: "info" | "warn"; message: string }[];
  forecast: string;
  summary: string;
}

/** Keep only choices that name a real candidate of the right kind, once each. */
export function enforce(plan: Plan, c: Candidates): { plan: Plan; rejected: string[] } {
  const rejected: string[] = [];
  const pick = (choices: PlanChoice[], allowed: { id: string }[], what: string): PlanChoice[] => {
    const ids = new Set(allowed.map((x) => x.id));
    const seen = new Set<string>();
    return choices.filter((ch) => {
      if (!ids.has(ch.candidateId)) {
        rejected.push(`${what} "${ch.candidateId}" is not an allowed ${what} this run`);
        return false;
      }
      if (seen.has(ch.candidateId)) return false;
      seen.add(ch.candidateId);
      return true;
    });
  };
  const hold = pick(plan.hold, c.archive, "hold");
  const held = new Set(hold.map((h) => h.candidateId));
  const archive = pick(plan.archive, c.archive, "archive").filter((a) => {
    if (held.has(a.candidateId)) {
      rejected.push(`archive "${a.candidateId}" was also held; holding it`);
      return false;
    }
    return true;
  });
  const dropboxCleanup = pick(plan.dropboxCleanup, c.dropboxCleanup, "Dropbox cleanup");
  // Approving both would leave the month nowhere.
  const leavingDropbox = new Set(dropboxCleanup.map((d) => d.candidateId.split(":")[1]));
  const archivePrune = pick(plan.archivePrune, c.archivePrune, "archive prune").filter((p) => {
    if (!leavingDropbox.has(p.candidateId.split(":")[1])) return true;
    rejected.push(`archive prune "${p.candidateId}" would delete the only copy left after its Dropbox cleanup`);
    return false;
  });
  return {
    plan: {
      ...plan,
      archive,
      hold,
      dropboxCleanup,
      archivePrune,
      cacheClear: pick(plan.cacheClear, c.cacheClear, "cache clear"),
      recycleClear: pick(plan.recycleClear ?? [], c.recycleClear, "recycle bin clear"),
    },
    rejected,
  };
}

/** How many more bytes the chosen archives need than the archive has room for. */
export function archiveShortfall(plan: Plan, c: Candidates): number {
  const byId = new Map(c.archive.map((a) => [a.id, a]));
  const need = plan.archive.reduce((sum, ch) => {
    const a = byId.get(ch.candidateId);
    return sum + (a ? Math.max(0, a.bytes - a.bytesAlreadyArchived) : 0);
  }, 0);
  return Math.max(0, need - c.archiveBudget);
}

/** The plan without Claude: archive everything eligible that isn't being edited,
 *  offer Dropbox cleanup for everything verified, prune oldest-first only as
 *  far as the shortfall needs. No cache clears — that's a judgment call. */
export function fallbackPlan(c: Candidates, why: string): Plan {
  const archive = c.archive.filter((a) => !a.editedRecently);
  const hold = c.archive.filter((a) => a.editedRecently);
  const plan: Plan = {
    archive: archive.map((a) => ({ candidateId: a.id, reason: "Old enough to archive." })),
    hold: hold.map((a) => ({ candidateId: a.id, reason: "Edited in the last week; waiting until it settles." })),
    dropboxCleanup: c.dropboxCleanup.map((d) => ({
      candidateId: d.id,
      reason: "Already on the archive; frees Dropbox once re-verified.",
    })),
    archivePrune: [],
    cacheClear: [],
    recycleClear: [],
    anomalies: [{ severity: "warn", message: `Planned by the built-in rules, not Claude: ${why}` }],
    forecast: "",
    summary: "",
  };
  let short = c.spaceKnown ? archiveShortfall(plan, c) : 0;
  // Space already deleted comes back first, before anything else is removed.
  for (const r of c.recycleClear) {
    if (short <= 0) break;
    plan.recycleClear.push({ candidateId: r.id, reason: "Already deleted, still in the recycle bin; needed for space." });
    short -= r.bytes;
  }
  const leaving = new Set(c.dropboxCleanup.map((d) => d.monthKey));
  for (const p of c.archivePrune) {
    if (short <= 0) break;
    if (leaving.has(p.monthKey)) continue; // about to be the only copy
    plan.archivePrune.push({ candidateId: p.id, reason: "Oldest month past the 6-month promise; needed for space." });
    short -= p.bytes;
  }
  return plan;
}

const TB = 1024 ** 4;
/** Space a deletion freed can take a while to show (Dropbox's figure, the NAS's
 *  recycle bin). Until then the deletion counts as done, so the next run doesn't
 *  delete a second month for the same gap. */
const SETTLE_MS = 24 * 3600_000;
/** An approved deletion that hasn't finished after this long is stuck, not on its way. */
const STUCK_MS = 3 * 24 * 3600_000;
/** The most months the make-room rule has deleting at one time. A month that needs
 *  more gets them over several runs, each run seeing what the last one freed. */
export const MAX_RULE_PRUNES_PER_RUN = 2;
/** A deletion on the archive that finished this close to the reading of its free
 *  space may not be in that reading yet. */
const ARCHIVE_SETTLE_MS = 15 * 60_000;

/** What the standing rules decided: the plan with their choices in it, and the
 *  candidate ids that need no approval. */
export interface Standing {
  plan: Plan;
  auto: Set<string>;
  notes: string[];
  /** For each archive deletion the make-room rule chose: the month it makes room for. */
  forMonth: Record<string, string>;
  /** And what that month had when it was chosen: room on the archive, and bytes
   *  already there. The next run measures against this whether the space came back. */
  basis: Record<string, { room: number; there: number }>;
}

export interface StandingContext {
  dropboxSpace: { total?: number; free?: number };
  actions?: Action[];
  /** What this run couldn't read. With anything missing, the rules delete nothing. */
  readErrors?: string[];
  /** Transfers to the archive that are still open, by name. While there are any,
   *  the make-room rule waits: what they will still write isn't known exactly. */
  openCopies?: string[];
  /** When the archive's free space was read. Deletions done before that are in it. */
  spaceReadAt?: number;
  now?: number;
}

/** What deletions of this type are about to free, or freed since `doneSince`, and
 *  the ones that have been "about to" for too long to count on. A deletion with no
 *  size on record counts as unknown, and on an unknown the rules delete nothing. */
function underWay(
  actions: Action[],
  type: Action["type"],
  at: number,
  doneSince: number,
): { bytes: number; count: number; stuck: Action[]; unknown: boolean } {
  let bytes = 0;
  let count = 0;
  let unknown = false;
  const stuck: Action[] = [];
  const add = (a: Action) => {
    count++;
    if (Number.isFinite(a.bytes) && a.bytes >= 0) bytes += a.bytes;
    else unknown = true;
  };
  for (const a of actions) {
    if (a.type !== type) continue;
    if (["approved", "verifying", "running"].includes(a.status)) {
      if (at - a.updatedAt < STUCK_MS) add(a);
      else stuck.push(a);
    } else if (a.status === "done" && a.updatedAt > doneSince) add(a);
  }
  return { bytes, count, stuck, unknown };
}

/** Month keys whose latest decided action of this type was a person's "no". */
function saidNo(actions: Action[], type: Action["type"]): Set<string> {
  const latest = new Map<string, Action>();
  for (const a of actions) {
    if (a.type !== type || !["done", "failed", "denied"].includes(a.status)) continue;
    const cur = latest.get(a.monthKey);
    if (!cur || a.updatedAt > cur.updatedAt) latest.set(a.monthKey, a);
  }
  return new Set([...latest.values()].filter((a) => a.status === "denied").map((a) => a.monthKey));
}

/**
 * The owner's standing rules: the deletions that happen without asking.
 *  - Dropbox: keep `dropboxKeepFreeTB` free. Only when it has less do months leave
 *    it: the oldest ones verified on the archive, as few as it takes. Nothing else
 *    is offered, because a full Dropbox is fine while there is room to add to it.
 *  - Archive: when a month chosen for archiving doesn't fit, the archive's oldest
 *    months past the promise go, as few as it takes, and only if that makes it fit.
 * Give it a plan that enforce() has already cleaned; run enforce() on the result
 * too. The executor checks every deletion again when it runs. A rule that is off
 * leaves its part of the plan alone. Nothing here touches the recycle bin: emptying
 * what a person deleted by hand always needs a person. Both rules stand down when
 * the run couldn't read something, when a month was edited recently, and for a
 * month the owner said no to.
 */
export function standingRules(
  plan: Plan,
  c: Candidates,
  policy: Pick<Policy, "dropboxKeepFreeTB" | "autoPruneArchive">,
  ctx: StandingContext,
): Standing {
  const auto = new Set<string>();
  const notes: string[] = [];
  const forMonth: Record<string, string> = {};
  const basis: Standing["basis"] = {};
  const actions = ctx.actions ?? [];
  const at = ctx.now ?? Date.now();
  let next = plan;
  const keepFree = policy.dropboxKeepFreeTB > 0;
  const makeRoom = policy.autoPruneArchive === true;
  if (!keepFree && !makeRoom) return { plan, auto, notes, forMonth, basis };

  // A partial picture is no basis for deleting unattended: a Dropbox year that failed
  // to list looks exactly like months that are no longer on Dropbox.
  if (ctx.readErrors?.length) {
    notes.push(`Part of this run's reading failed (${ctx.readErrors.join("; ")}), so your standing rules removed nothing this time.`);
    return { plan: { ...next, ...(keepFree ? { dropboxCleanup: [] } : {}), ...(makeRoom ? { archivePrune: [] } : {}) }, auto, notes, forMonth, basis };
  }

  if (keepFree) {
    const keep = policy.dropboxKeepFreeTB * TB;
    const { free, total } = ctx.dropboxSpace;
    const chosen: PlanChoice[] = [];
    // rclone can report an over-full Dropbox as a huge free figure. More free than
    // there is space is not a reading to delete on, or to rest on.
    if (free == null || !Number.isFinite(free) || free < 0 || (total != null && free > total)) {
      notes.push("Dropbox's free space couldn't be read, so nothing is removed from it this run. If Dropbox is full, check it by hand.");
    } else {
      const coming = underWay(actions, "dropbox_cleanup", at, at - SETTLE_MS);
      for (const a of coming.stuck) notes.push(`Removing ${a.label} from Dropbox was approved days ago and still hasn't finished. Look at it on the Autopilot page.`);
      if (coming.unknown) notes.push("A removal from Dropbox is under way with no size on record, so nothing more is removed from Dropbox this run.");
      let short = coming.unknown ? 0 : keep - free - coming.bytes;
      const no = saidNo(actions, "dropbox_cleanup");
      const skipped: string[] = [];
      for (const d of [...c.dropboxCleanup].sort((a, b) => b.monthsAgo - a.monthsAgo)) {
        if (short <= 0) break;
        if (d.editedRecently) {
          skipped.push(`${d.label} (edited recently)`);
          continue;
        }
        if (no.has(d.monthKey)) {
          skipped.push(`${d.label} (you said no to removing it)`);
          continue;
        }
        chosen.push({
          candidateId: d.id,
          reason: `Dropbox has ${humanBytes(free)} free, under the ${humanBytes(keep)} kept free. This is the oldest month that is verified on the archive.`,
        });
        auto.add(d.id);
        short -= d.bytes;
      }
      if (short > 0) {
        notes.push(
          `Dropbox is ${humanBytes(short)} short of the ${humanBytes(keep)} kept free, and no more of its months can be removed by rule.` +
            (skipped.length ? ` Left alone: ${skipped.join(", ")}.` : " None of the others is verified on the archive yet."),
        );
      }
    }
    next = { ...next, dropboxCleanup: chosen };
  }

  if (makeRoom && c.spaceKnown) {
    const held = new Set(next.hold.map((h) => h.candidateId));
    const byId = new Map(c.archive.map((a) => [a.id, a]));
    // What needs room, oldest month first: archives already waiting for space (as far
    // as today's reading says they still lack something), then the ones this plan
    // chose (each once, and not the ones it also holds). `there` is what the month
    // already has on the archive.
    const waiting = actions
      .filter((a) => a.type === "archive" && a.status === "waiting_space" && (c.stillNeeded[a.monthKey] ?? 0) > 0)
      .sort((x, y) => x.monthKey.localeCompare(y.monthKey));
    const picked = [...new Set(next.archive.map((ch) => ch.candidateId))]
      .filter((id) => !held.has(id))
      .map((id) => byId.get(id))
      .filter((a): a is ArchiveCandidate => !!a)
      .sort((a, b) => b.monthsAgo - a.monthsAgo);
    const needs = [
      // A waiting copy needs what today's reading says is missing: files may have
      // arrived, or been copied by hand, since its record was written.
      ...waiting.map((a) => {
        const bytes = c.stillNeeded[a.monthKey];
        return { label: a.label, monthKey: a.monthKey, bytes, there: Math.max(0, a.bytes - bytes) };
      }),
      ...picked.map((a) => ({ label: a.label, monthKey: a.monthKey, bytes: Math.max(0, a.bytes - a.bytesAlreadyArchived), there: a.bytesAlreadyArchived })),
    ];
    // Never the copy something still depends on: a month being archived into, or one
    // leaving Dropbox in this plan. Not a month whose files are still on Dropbox: the
    // next run would copy it straight back and delete another month to fit it. Not a
    // month the owner said no to, and not one whose archive copy was changed lately.
    const inUse = new Set([...needs.map((n) => n.monthKey), ...next.dropboxCleanup.map((ch) => ch.candidateId.split(":")[1])]);
    const no = saidNo(actions, "qnap_prune");
    const free = c.archivePrune.filter((p) => !inUse.has(p.monthKey));
    const stuck = free.filter((p) => p.dropboxHasFiles);
    const refused = free.filter((p) => !p.dropboxHasFiles && no.has(p.monthKey));
    const edited = free.filter((p) => !p.dropboxHasFiles && !no.has(p.monthKey) && p.editedRecently);
    const pool = free.filter((p) => !p.dropboxHasFiles && !no.has(p.monthKey) && !p.editedRecently); // oldest first
    const names = (l: { label: string }[]) => l.map((p) => p.label).join(", ");
    const passedOver =
      (stuck.length ? ` Not deleted because their files are still on Dropbox: ${names(stuck)}.` : "") +
      (refused.length ? ` Not deleted because you said no: ${names(refused)}.` : "") +
      (edited.length ? ` Not deleted because their archive copy was changed recently: ${names(edited)}.` : "");
    const archivePrune: PlanChoice[] = [];
    // Room that deletions already approved are bringing back. One that finished before
    // the free space was read is in that reading already.
    const doneSince = (ctx.spaceReadAt ?? at) - ARCHIVE_SETTLE_MS;
    const coming = underWay(actions, "qnap_prune", at, doneSince);
    for (const a of coming.stuck) notes.push(`Deleting ${a.label} from the archive was approved days ago and still hasn't finished. Look at it on the Autopilot page.`);
    if (coming.unknown) notes.push("A deletion on the archive is under way with no size on record, so no more months are deleted from it this run.");
    let room = c.archiveBudget + coming.bytes;
    let allowed = Math.max(0, MAX_RULE_PRUNES_PER_RUN - coming.count);
    const bin = c.recycleClear.reduce((sum, r) => sum + r.bytes, 0);
    /** Months this rule deleted for one month, whose space should be showing by now. */
    const madeFor = (key: string) =>
      actions.filter(
        (a) => a.type === "qnap_prune" && a.decidedBy === STANDING_RULE && a.params.forMonth === key && a.status === "done" && a.updatedAt <= doneSince,
      );
    // A copy still running to the archive will write an amount nobody knows exactly
    // (a resumed copy, a listing still going). Deleting on a guess is not on: wait.
    const open = ctx.openCopies ?? [];
    if (open.length && needs.reduce((sum, n) => sum + n.bytes, 0) > room) {
      notes.push(
        `New months don't fit on the archive yet, and copies to it are still running (${[...new Set(open)].join(", ")}). No month is deleted to make room until they finish, because what they still have to write isn't known exactly.`,
      );
    }
    let taken = 0;
    // A deletion stuck for days is space nobody can count on or rule out: no more on top of it.
    for (const n of coming.unknown || coming.stuck.length || open.length ? [] : needs) {
      if (n.bytes <= room) {
        room -= n.bytes;
        continue;
      }
      const have = humanBytes(Math.max(0, room));
      if (room + bin >= n.bytes) {
        notes.push(
          `${n.label} needs ${humanBytes(n.bytes)} on the archive and there is ${have}. The recycle bin holds ${humanBytes(bin)} (${names(c.recycleClear)}); emptying it would make the room, and only you can do that. No month was deleted for it.`,
        );
        continue;
      }
      // The rule deleted for this month before. The room it has should have grown by
      // about that much since (counting what the month itself has copied meanwhile).
      // If it hasn't, the rule stops deleting on its own for this month and asks.
      const before = madeFor(n.monthKey);
      const freed = before.reduce((sum, a) => sum + (Number.isFinite(a.bytes) ? a.bytes : 0), 0);
      let ask = false;
      if (before.length) {
        const first = before.reduce((x, y) => (y.createdAt < x.createdAt ? y : x));
        const base = first.params.roomBefore;
        // Only space that is really there counts: not what deletions still under way
        // are expected to bring, and not what a deletion the owner approved for this
        // month brought. Otherwise one approved deletion would release the brake.
        const byOwner = actions
          .filter((a) => a.type === "qnap_prune" && a.decidedBy !== STANDING_RULE && a.params.forMonth === n.monthKey && a.status === "done" && a.createdAt >= first.createdAt)
          .reduce((sum, a) => sum + (Number.isFinite(a.bytes) ? a.bytes : 0), 0);
        const grew =
          typeof base === "number" && Number.isFinite(base)
            ? room - coming.bytes - byOwner + Math.max(0, n.there - (first.params.thereBefore ?? 0)) - base
            : 0;
        ask = grew < freed / 2;
      }
      let upTo = taken;
      let gain = 0;
      while (upTo < pool.length && room + gain < n.bytes) gain += pool[upTo++].bytes;
      if (room + gain < n.bytes) {
        // Deleting months that still wouldn't make it fit helps nobody.
        notes.push(
          `${n.label} needs ${humanBytes(n.bytes)} on the archive and there is ${have}. Deleting every month the rule may delete would not make it fit, so none was deleted for it.` + passedOver,
        );
        continue;
      }
      const want = upTo - taken;
      const now = Math.min(want, allowed);
      for (const p of pool.slice(taken, taken + now)) {
        archivePrune.push({
          candidateId: p.id,
          reason: ask
            ? `${n.label} still needs space on the archive. ${names(before)} ${before.length > 1 ? "were" : "was"} deleted for it and too little of that space has shown up, so this one waits for your OK. Leaving it unanswered is safe. "Not now" takes this month off the rule's list for good.`
            : `Oldest month on the archive, past the ${HARD_MIN_KEEP_MONTHS}-month promise. ${n.label} needs the space.`,
        });
        if (!ask) auto.add(p.id);
        forMonth[p.id] = n.monthKey;
        basis[p.id] = { room, there: n.there };
      }
      allowed -= now;
      if (ask) {
        notes.push(
          `${names(before)} ${before.length > 1 ? "were" : "was"} deleted from the archive to make room for ${n.label}, but the room there hasn't grown by it (${have} available now). The rule deletes no more for it on its own${now ? ": the next deletion waits for your OK, and leaving it unanswered is safe" : ""}. Check the NAS first: its recycle bin or snapshots may be holding the space, or something else used it. Newer months wait behind it.`,
        );
        break;
      }
      if (now < want) {
        // The room made so far is this month's. Newer months wait behind it, here and
        // in the executor, or they would take it and this month would never fit.
        notes.push(
          `${n.label} needs ${humanBytes(n.bytes)} on the archive, which takes ${want} more months deleted. The rule has at most ${MAX_RULE_PRUNES_PER_RUN} deleting at a time, so ${now ? `${now} go now and the rest` : "they"} follow in the next runs.`,
        );
        break;
      }
      taken = upTo;
      room += gain - n.bytes;
    }
    if (archivePrune.length && passedOver) notes.push(`Passed over when making room on the archive.${passedOver}`);
    if (archivePrune.length && bin > 0) {
      notes.push(`The archive's recycle bin holds ${humanBytes(bin)} that only you can empty (${names(c.recycleClear)}).`);
    }
    next = { ...next, archivePrune };
  }
  return { plan: next, auto, notes, forMonth, basis };
}
