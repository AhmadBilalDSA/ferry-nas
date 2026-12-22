import { NextResponse } from "next/server";
import { currentRun } from "@/lib/autopilot/run";
import { getPolicy, listActions, listRuns, makeRoomRuleAvailable } from "@/lib/autopilot/store";
import { listDevices } from "@/lib/devices";
import { plannerConfigured } from "@/lib/autopilot/planner";
import { pingsConfigured, pingNames, pingProblem } from "@/lib/pings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OPEN = new Set(["waiting_space", "awaiting_approval", "approved", "running", "verifying"]);

export async function GET() {
  const [policy, runs, actions, devices] = await Promise.all([getPolicy(), listRuns(), listActions(), listDevices()]);
  const latest = runs[0];
  return NextResponse.json({
    ok: true,
    policy,
    devices: devices.map((d) => ({ id: d.id, name: d.name })),
    run: currentRun(),
    notifications: { to: policy.notifyTo, problem: await pingProblem(policy.notifyTo), knownNames: pingNames() },
    configured: { claude: plannerConfigured(), pings: pingsConfigured(), makeRoomRule: makeRoomRuleAvailable() },
    // Only the latest run's month list is ever read; the page polls this.
    runs: runs.slice(0, 12).map((r, i) => (i === 0 ? r : { ...r, inventory: undefined })),
    // Everything still in motion, plus the latest run's plan and recent history.
    actions: actions.filter((a) => OPEN.has(a.status) || a.runId === latest?.id || Date.now() - a.updatedAt < 14 * 86400_000).slice(0, 120),
  });
}
