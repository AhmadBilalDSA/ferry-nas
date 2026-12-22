import { NextResponse } from "next/server";
import { sendPing, ferryUrl } from "@/lib/pings";
import { getPolicy } from "@/lib/autopilot/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const policy = await getPolicy();
  const result = await sendPing({
    to: policy.notifyTo,
    title: "Ferry Autopilot",
    message: "Test ping. Summaries and approval requests will arrive like this.",
    level: "info",
    url: ferryUrl("/autopilot"),
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
