#!/usr/bin/env node
// Ferry as MCP tools, so Claude can drive it: see space and transfers, browse
// Dropbox, start/stop/resume copies, and run Autopilot.
//
// It's a thin client over Ferry's own HTTP API, authenticated with the agent
// token (FERRY_AGENT_TOKEN on the server). Config, first found wins:
//   FERRY_URL    env, else the file ~/.config/ferry/url, else http://localhost:3000
//   FERRY_TOKEN  env, else the file ~/.config/ferry/agent-token
//
// Register with Claude Code:
//   claude mcp add ferry --scope user -- node /path/to/ferry/mcp/ferry-mcp.mjs
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

function saved(name) {
  try {
    return readFileSync(join(homedir(), ".config", "ferry", name), "utf8").trim();
  } catch {
    return "";
  }
}

const BASE = (process.env.FERRY_URL || saved("url") || "http://localhost:3000").replace(/\/$/, "");

function token() {
  if (process.env.FERRY_TOKEN) return process.env.FERRY_TOKEN.trim();
  const t = saved("agent-token");
  if (!t) throw new Error("No Ferry agent token: set FERRY_TOKEN or create ~/.config/ferry/agent-token");
  return t;
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  if (!res.ok || data?.ok === false) {
    throw new Error(`Ferry ${method} ${path}: HTTP ${res.status} ${data?.error ?? data?.raw ?? ""}`.trim());
  }
  return data;
}

// Human-sized numbers, so tool results read well without post-processing.
function size(n) {
  if (n == null || !Number.isFinite(n) || n < 0) return null;
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

function transfer(j) {
  const s = j.stats;
  const p = j.progress;
  // Without a measured size, rclone's figure is only what it has listed so far.
  // It must never look like the size of the folder.
  const sizeKnown = p?.total != null;
  return {
    id: j.id,
    source: j.source,
    destination: j.dstFs,
    device: j.deviceName,
    status: j.status,
    origin: j.origin,
    reason: j.reason,
    error: j.error,
    verify: j.verify ? { status: j.verify.status, detail: j.verify.detail } : undefined,
    engineError: j.engineError && `can't reach the engine, numbers are the last known: ${j.engineError}`,
    copied: size(p?.copied ?? Math.max(j.bytesDone ?? 0, s?.bytes ?? 0)),
    folderSize: sizeKnown ? size(p.total) : "not measured yet",
    percent: p?.percent != null ? Math.round(p.percent * 10) / 10 : undefined,
    listedSoFar_notATotal: sizeKnown ? undefined : size(p?.listedSoFar ?? Math.max(j.bytesTotal ?? 0, s?.totalBytes ?? 0)),
    speed: s?.speed ? `${size(s.speed)}/s` : undefined,
    etaMinutesAtMost: p?.etaSeconds != null ? Math.round(p.etaSeconds / 60) : undefined,
    errors: s?.errors,
    startedAt: new Date(j.startedAt).toISOString(),
    finishedAt: j.finishedAt ? new Date(j.finishedAt).toISOString() : undefined,
    resumedFrom: j.resumedFrom,
    resumesByItselfAt: j.retryAt ? new Date(j.retryAt).toISOString() : undefined,
  };
}

const text = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] });

// Errors come back as tool errors (isError) rather than crashing the call.
const tool = (fn) => async (args) => {
  try {
    return text(await fn(args ?? {}));
  } catch (e) {
    return { ...text(e instanceof Error ? e.message : String(e)), isError: true };
  }
};

const server = new McpServer({ name: "ferry", version: "1.0.0" });

server.registerTool(
  "ferry_status",
  {
    title: "Ferry status",
    description:
      "Overview of Ferry: whether the transfer engine is up, each destination device with free space, transfers that are running or recently ended, and Autopilot's mode, last plan summary and anything waiting for approval. Start here.",
    annotations: { readOnlyHint: true },
  },
  tool(async () => {
    const [engine, devices, transfers, auto] = await Promise.all([
      api("/api/engine").catch((e) => ({ ok: false, error: e.message })),
      api("/api/devices"),
      api("/api/transfers"),
      api("/api/autopilot"),
    ]);
    const last = auto.runs?.find((r) => r.status === "done");
    return {
      engine: engine.ok ? "up" : `down: ${engine.error}`,
      devices: devices.devices.map((d) => ({
        id: d.id,
        name: d.name,
        where: `${d.host}/${d.share}/${d.basePath}`,
        free: size(d.space?.free),
        total: size(d.space?.total),
        reserve: `${d.reserveGiB} GiB`,
      })),
      transfers: transfers.jobs.slice(0, 8).map(transfer),
      autopilot: {
        mode: auto.policy.mode,
        runningNow: auto.run,
        notifications: auto.notifications ? { to: auto.notifications.to, problem: auto.notifications.problem ?? "none" } : undefined,
        lastPlan: last ? { at: new Date(last.finishedAt ?? last.startedAt).toISOString(), planner: last.planner, summary: last.summary } : null,
        awaitingApproval: auto.actions.filter((a) => a.status === "awaiting_approval").map((a) => ({ id: a.id, type: a.type, month: a.label, size: size(a.bytes), reason: a.reason })),
      },
    };
  }),
);

server.registerTool(
  "ferry_browse_dropbox",
  {
    title: "Browse Dropbox",
    description:
      'List the folders directly inside a Dropbox path. Leave path out to start where the month folders are. Folders only, one level; no sizes (sizing big trees through the engine slows Ferry for everyone).',
    inputSchema: { path: z.string().optional().describe('Dropbox path, e.g. "Real Estate/2026/Working Files"; "" is the top') },
    annotations: { readOnlyHint: true },
  },
  tool(async ({ path }) => {
    const d = await api(path == null ? "/api/dropbox" : `/api/dropbox?path=${encodeURIComponent(path)}`);
    return { path: d.path, folders: d.folders.map((f) => f.path) };
  }),
);

server.registerTool(
  "ferry_list_transfers",
  {
    title: "List transfers",
    description: "Ferry's transfers, newest first, with live progress for running ones and verification results for finished ones. folderSize is the real size of the source folder; while it says \"not measured yet\" there is no total, percentage or ETA to quote (listedSoFar keeps growing). \"queued\" transfers start by themselves; interrupted ones resume by themselves at resumesByItselfAt.",
    inputSchema: { limit: z.number().int().min(1).max(50).default(10) },
    annotations: { readOnlyHint: true },
  },
  tool(async ({ limit }) => (await api("/api/transfers")).jobs.slice(0, limit).map(transfer)),
);

server.registerTool(
  "ferry_start_transfer",
  {
    title: "Start a transfer",
    description:
      "Copy a Dropbox folder to a destination device (copy only; nothing is deleted from Dropbox). It lands at <device base path>/<destName or the folder's name>, and is verified automatically when it finishes. A space guard stops it before the device drops below its reserve. When the device already has enough copies running it is queued and starts by itself. Check the device's base path in ferry_status first: the destination is easy to get wrong.",
    inputSchema: {
      source: z.string().describe('Dropbox folder path, e.g. "Real Estate/2026/Working Files/WF 8_Aug"'),
      deviceId: z.string().describe("Destination device id from ferry_status"),
      destName: z.string().optional().describe("Folder name at the destination; defaults to the source folder's name"),
    },
  },
  tool(async ({ source, deviceId, destName }) => transfer((await api("/api/transfers", { method: "POST", body: { source, deviceId, destName } })).job)),
);

server.registerTool(
  "ferry_stop_transfer",
  {
    title: "Stop a transfer",
    description: "Stop a running transfer, take a queued one out of the queue, or call off an automatic resume. What's already copied stays; ferry_resume_transfer continues it later.",
    inputSchema: { id: z.string() },
    annotations: { destructiveHint: false },
  },
  tool(async ({ id }) => api(`/api/transfers/${encodeURIComponent(id)}/stop`, { method: "POST" })),
);

server.registerTool(
  "ferry_resume_transfer",
  {
    title: "Resume a transfer",
    description:
      "Continue a transfer that stopped (error, space limit, stopped, lost track). It re-checks what's already at the destination, copies only what's missing, then verifies. Same destination as before.",
    inputSchema: { id: z.string() },
  },
  tool(async ({ id }) => transfer((await api(`/api/transfers/${encodeURIComponent(id)}/resume`, { method: "POST" })).job)),
);

server.registerTool(
  "ferry_autopilot",
  {
    title: "Autopilot plan and actions",
    description:
      "Autopilot's latest plan in full: summary, forecast, anomalies, month inventory of Dropbox, the archive and its recycle bin, and every recent action with its status and reason.",
    annotations: { readOnlyHint: true },
  },
  tool(async () => {
    const a = await api("/api/autopilot");
    const last = a.runs?.[0];
    return {
      policy: a.policy,
      configured: a.configured,
      runningNow: a.run,
      latestRun: last && {
        status: last.status,
        at: new Date(last.finishedAt ?? last.startedAt).toISOString(),
        planner: last.planner,
        plannerNote: last.plannerNote,
        summary: last.summary,
        forecast: last.forecast,
        anomalies: last.anomalies,
        space: last.space && {
          dropboxFree: size(last.space.dropbox?.free),
          dropboxTotal: size(last.space.dropbox?.total),
          archiveFree: size(last.space.archive?.free),
          archiveTotal: size(last.space.archive?.total),
        },
        inventory: last.inventory && Object.fromEntries(
          Object.entries(last.inventory).map(([tier, months]) => [
            tier,
            (months ?? []).map((m) => ({ month: m.month, folder: m.folder, size: size(m.bytes), files: m.files, newestEdit: m.newestEdit?.slice(0, 10) })),
          ]),
        ),
      },
      actions: a.actions.map((x) => ({ id: x.id, type: x.type, month: x.label, size: size(x.bytes), status: x.status, reason: x.reason, detail: x.detail, decidedBy: x.decidedBy })),
    };
  }),
);

server.registerTool(
  "ferry_autopilot_run",
  {
    title: "Run Autopilot now",
    description: "Start an Autopilot run: scan both tiers, plan with Claude, record actions, send the owner the summary. Takes minutes to hours; poll ferry_autopilot. In dry-run mode it only plans.",
  },
  tool(async () => {
    const d = await api("/api/autopilot/run", { method: "POST" });
    return d.started ? "Started. Poll ferry_autopilot for the result." : "A run is already in progress.";
  }),
);

server.registerTool(
  "ferry_autopilot_decide",
  {
    title: "Approve or deny an Autopilot action",
    description:
      "Approve or deny an action that is awaiting approval (removing a month from Dropbox, deleting from the archive, clearing caches or the recycle bin). Approved deletions are permanent. Only do this when the user has explicitly told you to, in this conversation, for this action.",
    inputSchema: { actionId: z.string(), decision: z.enum(["approve", "deny"]) },
    annotations: { destructiveHint: true },
  },
  tool(async ({ actionId, decision }) => (await api(`/api/autopilot/actions/${encodeURIComponent(actionId)}`, { method: "POST", body: { decision } })).action),
);

server.registerTool(
  "ferry_autopilot_mode",
  {
    title: "Set Autopilot mode",
    description:
      'Switch Autopilot between "dry-run" (plans and reports only) and "live" (archives start by themselves; deletions still need approval, except the ones a standing rule under Rules on the Autopilot page covers). Only when the user asks.',
    inputSchema: { mode: z.enum(["dry-run", "live"]) },
  },
  tool(async ({ mode }) => (await api("/api/autopilot/policy", { method: "POST", body: { mode } })).policy),
);

server.registerTool(
  "ferry_autopilot_notify",
  {
    title: "Set who gets Ferry's notifications",
    description:
      "Set the person Autopilot's summaries and approval requests go to (their name exactly as it appears in Pings), then send them a test ping. This person can also approve deletions by chat, so only change it when the user asks. Without a name, lists the names Pings knows and any delivery problem.",
    inputSchema: { to: z.string().optional() },
  },
  tool(async ({ to }) => {
    if (!to) return (await api("/api/autopilot")).notifications;
    await api("/api/autopilot/policy", { method: "POST", body: { notifyTo: to } });
    const sent = await api("/api/autopilot/test-ping", { method: "POST" }).catch((e) => ({ error: e.message }));
    return sent.error ? `Saved, but the test ping failed: ${sent.error}` : `Saved. Test ping sent to ${to}.`;
  }),
);

await server.connect(new StdioServerTransport());
