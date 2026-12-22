// Next.js calls register() once when the server starts.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startTracker } = await import("@/lib/tracker");
    startTracker();
    const { startAutopilot } = await import("@/lib/autopilot/scheduler");
    startAutopilot();
    const { startPingsBot } = await import("@/lib/pingsbot");
    startPingsBot();
  }
}
