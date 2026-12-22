import "server-only";
import { ABOUT, askClaude, claudeConfigured } from "@/lib/claude";
import { layout } from "@/lib/autopilot/layout";
import type { Snapshot, MonthFolder } from "@/lib/autopilot/inventory";
import type { Candidates, Plan } from "@/lib/autopilot/rules";
import type { Action, Policy, Run } from "@/lib/autopilot/store";

/**
 * Asks Claude to choose among the candidates the rules allow. Claude decides
 * what to hold back, what to prune, whether cache folders are worth clearing,
 * and writes the weekly summary. It cannot widen what's allowed: every choice
 * is checked against the candidate list afterwards (rules.enforce).
 * Runs on the owner's Claude subscription through headless Claude Code (lib/claude.ts).
 */

const system = (archiveName: string) => `You plan the weekly storage housekeeping for ${ABOUT}.

Work flows through three tiers:
- Dropbox (the team's live working space, shared with everyone). Each month's shoots live in a folder like "${layout().example}".
- The Dropbox sync machine's local disk, which mirrors selected Dropbox folders. Freeing Dropbox frees it too.
- The archive: a NAS ("${archiveName}") where finished months are kept.

The owner promises clients 6 months of retention and likes to keep 10-12 months when space allows. Deletions are one-tap approvals they make from their phone, so every deletion you propose costs them attention: propose the ones that matter, and explain each in a sentence they can decide on without opening anything.

You receive a snapshot of both tiers and a list of candidate actions that the rules already allow. Choose from those candidates only, by id:
- archive: copy a month from Dropbox to the archive (safe, copies only). Hold one back instead if it looks like work is still happening in it (edits in the last few days, a month that's still growing week to week), and say why.
- dropboxCleanup: remove a month from Dropbox that the archive already holds. It is re-verified file by file before anything is deleted. These free the most important space, because Dropbox is the tier the team works in.
- archivePrune: delete a month from the archive for good. Only propose these when the space is actually needed (the archives you chose don't fit), or a month is past the 12-month target and the archive is getting tight. Oldest first unless there's a clear reason otherwise. Never propose more than the shortfall needs, and say how much space it frees.
- recycleClear: permanently empty a month folder out of the NAS's own recycle bin. Someone already deleted it, but the NAS keeps it there and it still uses space. Propose these before any archivePrune when space is needed, and whenever a large one has sat there a while.
- cacheClear: delete rebuildable caches (Premiere previews, auto-saves, media cache) from an archived month. Worth it when the caches are large; prefer clearing caches over deleting a whole month.

The owner can set standing rules, shown in the policy you are given. With dropboxKeepFreeTB above 0, Ferry itself decides which months leave Dropbox (only when Dropbox has less than that free) and your dropboxCleanup choices are not used. With autoPruneArchive true, Ferry itself decides which months are deleted from the archive to make room and your archivePrune choices are not used. In either case leave that list empty and don't describe those deletions in your summary.

Also report anomalies worth a human's attention: a month far larger than its neighbours, archive and Dropbox copies that disagree, a tier trending toward full, folders the rules couldn't read, anything that looks misfiled.

forecast: one or two sentences on where space is heading on Dropbox and the archive, using the month sizes as the growth rate.
summary: the weekly message the owner reads on their phone. Plain English, under 700 characters, no headings or bullet symbols. Lead with what happened or needs their decision, then space, then anything odd. Use sizes like "4.3 TB".`;

const choice = {
  type: "object",
  properties: { candidateId: { type: "string" }, reason: { type: "string" } },
  required: ["candidateId", "reason"],
  additionalProperties: false,
};

const SCHEMA = {
  type: "object",
  properties: {
    archive: { type: "array", items: choice },
    hold: { type: "array", items: choice },
    dropboxCleanup: { type: "array", items: choice },
    archivePrune: { type: "array", items: choice },
    cacheClear: { type: "array", items: choice },
    recycleClear: { type: "array", items: choice },
    anomalies: {
      type: "array",
      items: {
        type: "object",
        properties: { severity: { type: "string", enum: ["info", "warn"] }, message: { type: "string" } },
        required: ["severity", "message"],
        additionalProperties: false,
      },
    },
    forecast: { type: "string" },
    summary: { type: "string" },
  },
  required: ["archive", "hold", "dropboxCleanup", "archivePrune", "cacheClear", "recycleClear", "anomalies", "forecast", "summary"],
  additionalProperties: false,
};

const TB = 1e12;
const tb = (n?: number) => (n == null ? null : Math.round((n / TB) * 100) / 100);

function month(m: MonthFolder) {
  const s = m.stats;
  return {
    month: m.label,
    folder: m.path,
    sizeTB: tb(s?.bytes),
    files: s?.count ?? null,
    newestEdit: s?.newestModTime ?? null,
    // Settled months aren't re-read every week, so these figures have an age.
    readOn: m.scannedAt ? new Date(m.scannedAt).toISOString().slice(0, 10) : null,
    cacheTB: s && s.cacheBytes ? tb(s.cacheBytes) : undefined,
    byKindTB: s && Object.keys(s.byKind).length ? Object.fromEntries(Object.entries(s.byKind).map(([k, v]) => [k, tb(v)])) : undefined,
  };
}

export interface PlannerInput {
  snapshot: Snapshot;
  candidates: Candidates;
  policy: Policy;
  recentActions: Action[];
  lastRun?: Run;
}

export interface PlannerResult {
  plan: Plan;
  usage: { inputTokens: number; outputTokens: number; model: string };
}

export const plannerConfigured = claudeConfigured;

export async function planWithClaude(input: PlannerInput): Promise<PlannerResult> {
  const { snapshot: s, candidates: c, policy } = input;
  const facts = {
    today: new Date().toISOString().slice(0, 10),
    policy: {
      archiveAfterMonths: policy.archiveAfterMonths,
      minKeepMonths: policy.minKeepMonths,
      targetKeepMonths: policy.targetKeepMonths,
      editedRecentlyMeansWithinDays: policy.activeWithinDays,
      dropboxKeepFreeTB: policy.dropboxKeepFreeTB,
      autoPruneArchive: policy.autoPruneArchive,
    },
    dropbox: {
      freeTB: tb(s.dropbox.space.free),
      totalTB: tb(s.dropbox.space.total),
      months: s.dropbox.months.map(month),
      yearsNotInMonthLayout: s.dropbox.otherYears,
    },
    archive: {
      device: s.device.name,
      freeTB: tb(s.archive.space.free),
      totalTB: tb(s.archive.space.total),
      reserveTB: tb(s.device.reserveGiB * 1024 ** 3),
      budgetForNewArchivesTB: tb(c.archiveBudget),
      months: s.archive.months.map(month),
      inRecycleBin: s.recycle.months.map(month),
    },
    readErrors: s.errors,
    candidates: {
      archive: c.archive.map((a) => ({
        id: a.id,
        month: a.label,
        sizeTB: tb(a.bytes),
        alreadyOnArchiveTB: tb(a.bytesAlreadyArchived),
        newestEdit: a.newestEdit,
        editedRecently: a.editedRecently,
      })),
      dropboxCleanup: c.dropboxCleanup.map((d) => ({ id: d.id, month: d.label, freesTB: tb(d.bytes) })),
      archivePrune: c.archivePrune.map((p) => ({
        id: p.id,
        month: p.label,
        freesTB: tb(p.bytes),
        monthsAgo: p.monthsAgo,
        pastTarget: p.pastTarget,
        stillOnDropbox: p.stillOnDropbox,
      })),
      cacheClear: c.cacheClear.map((x) => ({ id: x.id, month: x.label, freesTB: tb(x.cacheBytes), files: x.cacheCount })),
      recycleClear: c.recycleClear.map((r) => ({ id: r.id, month: r.label, folder: r.recyclePath, freesTB: tb(r.bytes) })),
    },
    ruleNotes: c.notes,
    // What happened to recent proposals, including ones the owner turned down: don't
    // re-propose a denial next week without a new reason.
    recentDecisions: input.recentActions.slice(0, 40).map((a) => ({
      type: a.type,
      month: a.label,
      status: a.status,
      when: new Date(a.updatedAt).toISOString().slice(0, 10),
      detail: a.detail,
    })),
    lastWeeksSummary: input.lastRun?.summary ?? null,
  };

  const { output: plan, usage } = await askClaude<Plan>({
    system: system(s.device.name),
    prompt: `This week's snapshot:\n\n${JSON.stringify(facts, null, 1)}`,
    schema: SCHEMA,
    effort: "high",
  });
  if (!Array.isArray(plan.archive)) throw new Error("Claude Code returned no plan");
  return { plan, usage };
}
