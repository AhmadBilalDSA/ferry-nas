import "server-only";
import { listJobsWithLive } from "@/lib/jobs";

/**
 * Advances job state on the server, on a timer.
 *
 * Why this exists: progress used to be driven entirely by the browser polling
 * /api/transfers. Close the tab overnight and nothing advanced — so when a
 * transfer ended, rclone expired the finished job (60s by default) and the next
 * morning's poll found nothing, leaving a job stuck at "interrupted" with no
 * record of how it actually ended. Tracking here means the outcome is captured
 * whether or not anyone is looking. It also starts queued transfers and resumes
 * interrupted ones.
 */

const INTERVAL_MS = 5000;
let started = false;
let inFlight = false;

export function startTracker(): void {
  if (started) return;
  started = true;

  const tick = async () => {
    // Never overlap: if the engine is unreachable each call can hang for the
    // SSH connect timeout, and stacking those would pile up connections.
    if (inFlight) return;
    inFlight = true;
    try {
      await listJobsWithLive(0); // advances + persists as a side effect
    } catch (e) {
      // Engine trouble is handled per job; this is Ferry's own (disk full, say).
      console.error(`[ferry] job tracker: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      inFlight = false;
    }
  };

  setInterval(tick, INTERVAL_MS);
  void tick();
  // Printed to the service log so it's possible to confirm tracking is live
  // without waiting for a transfer to prove it.
  console.log(`[ferry] job tracker started (every ${INTERVAL_MS / 1000}s)`);
}
