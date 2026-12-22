/**
 * What a poll costs when the engine is slow or silent, against a stand-in engine
 * that answers late or not at all. No rclone needed.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DELAY_MS = 300;
const root = mkdtempSync(join(tmpdir(), "ferry-poll-"));
let mode: "slow" | "dead" = "slow";
let calls: string[] = [];

const server: Server = createServer((req, res) => {
  const endpoint = (req.url ?? "").slice(1);
  calls.push(endpoint);
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (mode === "dead") return void setTimeout(() => req.socket.destroy(), DELAY_MS);
    const { jobid } = JSON.parse(body || "{}") as { jobid?: number };
    const reply = endpoint === "job/status" ? { finished: false, success: false, error: "", group: `ferry/${jobid}` } : { bytes: 5, totalBytes: 10 };
    setTimeout(() => res.end(JSON.stringify(reply)), DELAY_MS);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.FERRY_RC_TRANSPORT = "http";
process.env.FERRY_RC_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
process.chdir(root); // Ferry keeps its state in ./data

const { listJobsWithLive } = await import("@/lib/jobs");

const save = (f: string, v: unknown) => writeFileSync(join(root, "data", f), JSON.stringify(v));
const job = (n: number, status: string) => ({
  id: `j${n}`, jobid: n, group: `ferry/${n}`, source: `a/${n}`, deviceId: "nas", deviceName: "NAS", destName: `${n}`,
  srcFs: `db:a/${n}`, dstFs: `nas:Share/${n}`, startedAt: n, status,
});

before(() => {
  mkdirSync(join(root, "data"), { recursive: true });
  save("devices.json", [{ id: "nas", name: "NAS", remote: "nas", host: "", share: "Share", basePath: "", reserveGiB: 1 }]);
});
after(() => {
  server.closeAllConnections();
  server.close();
  process.chdir(tmpdir());
  rmSync(root, { recursive: true, force: true });
});

test("running transfers are polled together, not one after another", async () => {
  mode = "slow";
  save("jobs.json", [1, 2, 3, 4].map((n) => job(n, "running")));
  const t = performance.now();
  const jobs = await listJobsWithLive(0);
  const took = performance.now() - t;
  console.log(`# 4 running transfers, ${DELAY_MS} ms engine: ${Math.round(took)} ms`);
  assert.deepEqual(jobs.map((j) => [j.id, j.status, j.stats?.bytes]), [1, 2, 3, 4].map((n) => [`j${n}`, "running", 5]));
  assert.ok(took < DELAY_MS * 3, `took ${Math.round(took)} ms`);
});

test("a silent engine is asked for one queued transfer, and the rest wait with it", async () => {
  mode = "dead";
  calls = [];
  save("jobs.json", [1, 2, 3, 4].map((n) => job(n, "queued")));
  const jobs = await listJobsWithLive(0);
  console.log(`# 4 queued transfers, silent engine: ${calls.length} calls`);
  assert.ok(jobs.every((j) => j.status === "queued" && j.notBefore! > Date.now() && /Waiting for the engine/.test(j.reason ?? "")));
  assert.equal(calls.length, 2, "one free-space question and its single retry");
});
