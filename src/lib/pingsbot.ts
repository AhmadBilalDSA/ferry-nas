import "server-only";
import { randomUUID } from "node:crypto";
import { plainAnswer } from "@/lib/approval";
import { ABOUT, askClaude, claudeConfigured } from "@/lib/claude";
import { humanBytes } from "@/lib/format";
import { listJobs } from "@/lib/jobs";
import { pingPeers } from "@/lib/pings";
import { decide, startRun, currentRun, requestRecycleClear } from "@/lib/autopilot/run";
import { layout } from "@/lib/autopilot/layout";
import { getPolicy, listActions, listRuns, type Action, type MonthSummary } from "@/lib/autopilot/store";

/**
 * Ferry as a peer on Pings Dispatch: it shows up in the buddy list as "Ferry"
 * (an agent), and answers DMs with Claude on the subscription as the brain.
 *
 * It uses the same device token as notifications (an integration token, peerId
 * "itg-<name>"), so "Ferry" is one identity whether it's announcing or talking.
 * Wire format: docs/PROTOCOL.md in Pings. Register every 30 s as a heartbeat,
 * hold one relay WebSocket, and speak the chat envelope over it: ack every
 * private message (that's the ✓✓), then reply as a new private message.
 *
 * Approvals by chat: only from the person Autopilot reports to (policy.notifyTo,
 * as Dispatch stamped it, not as the message claims), only for actions that are
 * actually awaiting approval, and only when the message itself plainly says
 * yes or no. Claude interprets; code gates.
 */

const PEER_ID = process.env.FERRY_PINGS_PEER_ID || "itg-ferry";
// Shown as Ferry's address in Pings. Messages go through the relay either way.
const SHOWN_IP = process.env.FERRY_PINGS_IP || "127.0.0.1";
const NAME = process.env.FERRY_PINGS_NAME || "Ferry";
const HEARTBEAT_MS = 30_000;

interface Envelope {
  id?: string;
  kind?: string;
  from?: string;
  fromPeerId?: string;
  fromIp?: string;
  toIp?: string;
  message?: string;
  timestamp?: number;
}

interface Frame {
  channel?: string;
  from?: string;
  payload?: Envelope & { type?: string };
}

let started = false;
let ws: WebSocket | null = null;
let backoff = 1_000;
const history = new Map<string, { role: "them" | "ferry"; text: string; at: number }[]>();
const queues = new Map<string, Promise<unknown>>();
// peerId -> display name, from the roster, for deciding who may approve.
const names = pingPeers;

function base(): string | null {
  const url = process.env.FERRY_PINGS_URL;
  return url ? url.replace(/\/$/, "") : null;
}

function token(): string {
  return process.env.FERRY_PINGS_TOKEN || "";
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base()}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token()}`, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
}

async function heartbeat(): Promise<void> {
  try {
    const res = await api("/v1/register", {
      method: "POST",
      body: JSON.stringify({ peerId: PEER_ID, name: NAME, kind: "agent", ip: SHOWN_IP, port: 43210 }),
    });
    if (!res.ok) console.error(`[ferry] pings register: HTTP ${res.status} (is the token for ${PEER_ID}?)`);
    const peers = await api("/v1/peers").then((r) => (r.ok ? r.json() : { peers: [] }));
    for (const p of (peers as { peers: { peerId: string; name: string }[] }).peers) names.set(p.peerId, p.name);
  } catch (e) {
    console.error(`[ferry] pings heartbeat failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function send(to: string, payload: Envelope): void {
  if (ws?.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ to, channel: "chat", payload }));
}

function envelope(kind: "private" | "ack", message: string, id: string): Envelope {
  // Dispatch overwrites from/fromPeerId/fromIp with what it knows; these are
  // just the honest values.
  return { id, kind, from: NAME, fromPeerId: PEER_ID, fromIp: "", toIp: "", message, timestamp: Date.now() };
}

function connect(): void {
  const b = base();
  if (!b) return;
  const url = `${b.replace(/^http/, "ws")}/v1/ws?token=${encodeURIComponent(token())}`;
  const sock = new WebSocket(url);
  ws = sock;
  sock.addEventListener("open", () => {
    backoff = 1_000;
    console.log(`[ferry] pings bot connected as ${NAME} (${PEER_ID})`);
  });
  sock.addEventListener("message", (ev) => {
    let frame: Frame;
    try {
      frame = JSON.parse(String(ev.data)) as Frame;
    } catch {
      return;
    }
    if (frame.channel !== "chat" || !frame.from || !frame.payload) return;
    const p = frame.payload;
    if (p.kind !== "private" || !p.message?.trim()) return; // team chat, acks: not for us
    if (p.id) send(frame.from, { ...envelope("ack", "", p.id) });
    const from = frame.from;
    const prev = queues.get(from) ?? Promise.resolve();
    // One conversation at a time per person, in order.
    const next = prev.then(() => handle(from, p.from || names.get(from) || "someone", p.message!.trim()));
    queues.set(
      from,
      next.catch(() => {}),
    );
  });
  sock.addEventListener("close", () => {
    if (ws === sock) ws = null;
    const wait = backoff;
    backoff = Math.min(backoff * 2, 60_000);
    setTimeout(connect, wait);
  });
  sock.addEventListener("error", () => {
    /* close follows; reconnect happens there */
  });
}

export function startPingsBot(): void {
  if (started || !base() || !token()) return;
  started = true;
  void heartbeat();
  setInterval(heartbeat, HEARTBEAT_MS);
  connect();
}

// ---- Conversation ---------------------------------------------------------

const system = () => `You are Ferry, the storage assistant for ${ABOUT}. You live in Pings, the team's messaging app, and you're talking to someone who DMed you.

You look after three tiers: Dropbox (the team's live working space), the Dropbox sync machine's local disk (mirrors selected Dropbox folders), and the archive, a NAS on the network. Each month's work is a folder like "${layout().example}". Every week Autopilot plans what to archive and what to free up; archiving runs by itself, and deletions wait for the owner's approval, except the ones a standing rule of theirs covers (in live mode: policy.dropboxKeepFreeTB above 0 lets archived months leave Dropbox when it runs short, policy.autoPruneArchive would let the archive's oldest months go when a new month doesn't fit, but that rule is locked off for now and can't be switched on from here or from the page, so every deletion from the archive asks first; don't suggest switching it on).

You're given Ferry's current state as JSON with each message. Answer from it: space on each tier, what's archived, what's running, what's waiting for approval and why. lastPlan.dropboxMonths and lastPlan.archiveMonths list every month folder as of the last run; use them for "is X archived" questions, and say how old that information is. If the state doesn't say, say you don't know rather than guessing, and offer to start a run.

Write like a colleague texting back: short, plain sentences, no headings, no bullet symbols, no markdown. Sizes like "4.3 TB". A couple of sentences is usually right.

Actions you can take, only when the person clearly asks in this message:
- decisions: approve or deny an action that is awaiting approval, by its id. Only when their message plainly says yes or no to it (for example "yes", "approve", "go ahead", "not now", "no"). If several are pending and it's unclear which they mean, ask instead of deciding.
- runNow: start an Autopilot run now (it takes a while; say so).
- requestRecycleClear: when they ask to empty something out of the archive's recycle bin, name the folder(s): the path from lastPlan.recycleBinMonths if it's there, otherwise the folder name they gave (like "${layout().example}"); Ferry looks it up in the recycle bin live. This doesn't delete anything yet: it creates an approval request, and you should tell them to reply yes to empty it for good (it can't be undone). If Ferry can't find it, you'll see a note saying so.
If you take an action, say what you did in the reply.`;

const SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" },
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: { actionId: { type: "string" }, decision: { type: "string", enum: ["approve", "deny"] } },
        required: ["actionId", "decision"],
        additionalProperties: false,
      },
    },
    runNow: { type: "boolean" },
    requestRecycleClear: { type: "array", items: { type: "string" } },
  },
  required: ["reply", "decisions", "runNow", "requestRecycleClear"],
  additionalProperties: false,
};

function month(m: MonthSummary) {
  return { month: m.month, folder: m.folder, size: humanBytes(m.bytes), files: m.files, newestEdit: m.newestEdit?.slice(0, 10) };
}

function brief(a: Action) {
  return {
    id: a.id,
    what: { archive: "archive", dropbox_cleanup: "remove from Dropbox", qnap_prune: "delete from the archive", cache_clear: "clear caches on the archive", recycle_clear: "empty from the archive's recycle bin" }[a.type],
    month: a.label,
    size: humanBytes(a.bytes),
    status: a.status,
    reason: a.reason,
    detail: a.detail,
    updated: new Date(a.updatedAt).toISOString().slice(0, 16),
  };
}

async function state() {
  const [policy, runs, actions, jobs] = await Promise.all([getPolicy(), listRuns(), listActions(), listJobs()]);
  const last = runs.find((r) => r.status === "done");
  const open = new Set(["awaiting_approval", "approved", "running", "verifying", "waiting_space"]);
  return {
    now: new Date().toISOString().slice(0, 16),
    autopilot: {
      mode: policy.mode,
      standingRules: { dropboxKeepFreeTB: policy.dropboxKeepFreeTB, autoPruneArchive: policy.autoPruneArchive },
      schedule: `weekly, day ${policy.weeklyDay} (0 = Sunday) at ${policy.weeklyHour}:00 ${policy.timeZone}`,
      runningNow: currentRun(),
    },
    lastPlan: last
      ? {
          at: new Date(last.finishedAt ?? last.startedAt).toISOString().slice(0, 16),
          summary: last.summary,
          forecast: last.forecast,
          anomalies: last.anomalies,
          dropboxFree: humanBytes(last.space?.dropbox?.free),
          dropboxTotal: humanBytes(last.space?.dropbox?.total),
          archiveFree: humanBytes(last.space?.archive?.free),
          archiveTotal: humanBytes(last.space?.archive?.total),
          // Month folders on each tier as of that run (size, file count, newest edit).
          dropboxMonths: last.inventory?.dropbox.map(month),
          archiveMonths: last.inventory?.archive.map(month),
          // Deleted but still in the archive's recycle bin, still using space.
          recycleBinMonths: last.inventory?.recycle?.map(month),
        }
      : null,
    awaitingApproval: actions.filter((a) => a.status === "awaiting_approval").map(brief),
    inProgress: actions.filter((a) => open.has(a.status) && a.status !== "awaiting_approval").map(brief),
    recent: actions.filter((a) => ["done", "failed", "denied"].includes(a.status)).slice(0, 8).map(brief),
    transfers: jobs.slice(0, 5).map((j) => ({
      source: j.source,
      to: j.dstFs,
      status: j.status,
      verify: j.verify?.status,
      // bytesDone is what THIS transfer moved; a resume skips what was already there.
      movedThisRun: humanBytes(j.bytesDone),
      folderSize: j.sourceBytes != null ? humanBytes(j.sourceBytes) : "not measured yet",
      resumesByItselfAt: j.retryAt ? new Date(j.retryAt).toISOString().slice(0, 16) : undefined,
      started: new Date(j.startedAt).toISOString().slice(0, 16),
    })),
  };
}

async function handle(fromPeer: string, fromName: string, text: string): Promise<void> {
  const convo = history.get(fromPeer) ?? [];
  convo.push({ role: "them", text, at: Date.now() });
  const reply = (msg: string) => {
    convo.push({ role: "ferry", text: msg, at: Date.now() });
    history.set(fromPeer, convo.slice(-12));
    send(fromPeer, envelope("private", msg, randomUUID()));
  };

  if (!claudeConfigured()) {
    reply("I can't think right now: my Claude connection isn't set up yet. The Autopilot page still works.");
    return;
  }

  try {
    const policy = await getPolicy();
    // notifyTo is a display name or, stricter, a peer id: names can be changed.
    // Nobody set means nobody may approve.
    const approver = !!policy.notifyTo && (fromPeer === policy.notifyTo || (names.get(fromPeer) ?? fromName).toLowerCase() === policy.notifyTo.toLowerCase());
    const recent = convo.filter((m) => Date.now() - m.at < 6 * 3600_000).slice(-10);
    const prompt = JSON.stringify(
      {
        from: names.get(fromPeer) ?? fromName,
        mayApprove: approver,
        conversation: recent.map((m) => `${m.role === "ferry" ? "Ferry" : "Them"}: ${m.text}`),
        ferryState: await state(),
      },
      null,
      1,
    );
    const { output } = await askClaude<{
      reply: string;
      decisions: { actionId: string; decision: "approve" | "deny" }[];
      runNow: boolean;
      requestRecycleClear: string[];
    }>({
      system: system(),
      prompt,
      schema: SCHEMA,
      effort: "medium",
      timeoutMs: 3 * 60_000,
    });

    const notes: string[] = [];
    if (output.decisions.length) {
      // The gates: right person, a plain yes/no in this very message, and the
      // action must really be waiting (decide() refuses anything else).
      if (!approver) notes.push(`(Only ${policy.notifyTo} can approve, so I didn't change anything.)`);
      else {
        const said = plainAnswer(text);
        for (const d of output.decisions) {
          if (d.decision !== said) {
            notes.push("(Tell me yes or no plainly, one at a time, and I'll do it.)");
            break;
          }
          try {
            await decide(d.actionId, d.decision, `${names.get(fromPeer) ?? fromName} via Pings`);
          } catch (e) {
            notes.push(`(Couldn't ${d.decision} that one: ${e instanceof Error ? e.message : String(e)}.)`);
          }
        }
      }
    }
    if (output.runNow && approver) startRun("manual");
    for (const folder of output.requestRecycleClear ?? []) {
      if (!approver) break;
      try {
        await requestRecycleClear(folder, `${names.get(fromPeer) ?? fromName} asked in Pings to empty this from the recycle bin.`);
      } catch (e) {
        notes.push(`(${e instanceof Error ? e.message : String(e)}.)`);
      }
    }
    reply([output.reply, ...notes].join(" "));
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error(`[ferry] pings bot: ${why}`);
    reply(/limit/i.test(why) ? "I've hit the Claude usage limit for now. Try me again later." : "Something went wrong on my end. Try again in a minute.");
  }
}
