/** Folder names are configurable; what may be deleted follows them exactly. */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { checkInviteCode, readToken, sessionProblem, signToken } from "@/lib/auth";
import { refuseDelete } from "@/lib/autopilot/guards";
import { layout, LayoutError } from "@/lib/autopilot/layout";
import { parseMonthFolder } from "@/lib/autopilot/months";
import { readPolicyInput } from "@/lib/autopilot/policy-input";
import type { Action } from "@/lib/autopilot/store";
import { validateEngineHost } from "@/lib/settings";

const NOW = new Date(2026, 11, 21);
const NAMES = ["FERRY_DROPBOX_MONTHS", "FERRY_ARCHIVE_YEAR", "FERRY_MONTH_FOLDER", "FERRY_RECYCLE_BIN"];
const use = (...values: (string | undefined)[]) => NAMES.forEach((n, i) => (values[i] === undefined ? delete process.env[n] : (process.env[n] = values[i])));
afterEach(() => use());
const no = (type: Action["type"], monthKey: string, params: Action["params"]) => refuseDelete({ type, monthKey, params }, NOW);

test("month folder names: the default, and other patterns", () => {
  const month = (names: string[]) => names.map(parseMonthFolder);
  assert.deepEqual(month(["WF 7_Jul", "wf7_x", "WF  12 _Dec", "WF 13_x", "WF 0_x", "XWF 7_Jul", "WF 7", "WF 123_x"]), [7, 7, 12, null, null, null, null, null]);
  use(undefined, undefined, "{n}");
  assert.deepEqual(month(["3", "03", "12", "3 Main Street", "2026", "3_Mar"]), [3, 3, 12, null, null, null]);
  use(undefined, undefined, "Month {n} (");
  assert.deepEqual(month(["Month 4 (April)", "Month 4", "WF 4_Apr"]), [4, null, null]);
  use(undefined, undefined, "a.b{n}+");
  assert.deepEqual(month(["a.b4+", "axb4+", "a.b4"]), [4, null, null], "taken literally, not as a pattern");
});

test("deletions follow a custom layout, and refuse the default one under it", () => {
  use("Shoots/Year {year}", "Backups/Photos/{year}", "{n} - ", "#recycle");
  assert.equal(layout().archiveBase(2026), "Backups/Photos/2026");
  assert.equal(layout().dropbox.parent, "Shoots");
  const db = "Shoots/Year 2026/5 - May";
  const ar = "Backups/Photos/2026/5 - May";
  assert.equal(no("dropbox_cleanup", "2026-05", { dropboxPath: db, qnapPath: ar }), null);
  assert.equal(no("qnap_prune", "2026-05", { qnapPath: ar }), null);
  assert.equal(no("recycle_clear", "2026-05", { qnapPath: `#recycle/${ar}` }), null);
  for (const qnapPath of ["Backups/Photos/2026", "Backups/Photos", "Backups", "Photos/2026/5 - May", `x/${ar}`, `${ar}/sub`, `#recycle/${ar}`, "Backups/Photos/2026/../5 - May", "RealEstate-2026/WF 5_May"])
    assert.ok(no("qnap_prune", "2026-05", { qnapPath }), qnapPath);
  for (const dropboxPath of ["Shoots/Year 2026", "Shoots", "Shoots/Year 2026/x/5 - May", "Real Estate/2026/Working Files/WF 5_May"])
    assert.ok(no("dropbox_cleanup", "2026-05", { dropboxPath, qnapPath: ar }), dropboxPath);
  assert.ok(no("recycle_clear", "2026-05", { qnapPath: ar }), "not in the bin");
});

test("without a recycle bin, nothing counts as being in one", () => {
  use(undefined, undefined, undefined, "");
  assert.ok(no("recycle_clear", "2025-06", { qnapPath: "@Recycle/RealEstate-2025/WF 6_June" }));
  assert.ok(no("recycle_clear", "2025-06", { qnapPath: "RealEstate-2025/WF 6_June" }));
});

test("a layout that could mean two things is an error, and then nothing may be deleted", () => {
  const bad: (string | undefined)[][] = [
    ["Real Estate/Working Files"], ["{year}/{year}"], ["/a/{year}"], ["a/{year}/"], ["a//{year}"], ["../{year}"], ["a/{yr}/{year}"], ["20{year}"],
    [undefined, "Archive"], [undefined, "{year}/Months"], [undefined, "@Recycle/{year}"],
    [undefined, undefined, "WF"], [undefined, undefined, "a/{n}"], [undefined, undefined, "1{n}"], [undefined, undefined, "Phase 1 {n}"], [undefined, undefined, "{n} 2"], [undefined, undefined, "{n}{n}"], [undefined, undefined, " {n}"],
    [undefined, undefined, undefined, "a/b"], [undefined, undefined, undefined, ".."],
  ];
  for (const values of bad) {
    use(...values);
    assert.throws(() => layout(), LayoutError, JSON.stringify(values));
    assert.match(no("qnap_prune", "2025-06", { qnapPath: "RealEstate-2025/WF 6_June" }) ?? "", /^Refused: FERRY_/);
  }
});

test("sessions need a secret of this install's own", async () => {
  for (const s of [undefined, "", "change-me-too", "dev-insecure-secret"]) {
    if (s === undefined) delete process.env.FERRY_SESSION_SECRET;
    else process.env.FERRY_SESSION_SECRET = s;
    assert.ok(sessionProblem(), String(s));
    await assert.rejects(signToken("sam"));
  }
  process.env.FERRY_SESSION_SECRET = "a-secret-of-its-own";
  const token = await signToken("sam");
  assert.equal(await readToken(token), "sam");
  assert.equal(await readToken(token.replace("sam", "max")), null);
  process.env.FERRY_SESSION_SECRET = "change-me-too";
  assert.equal(await readToken(token), null);
  process.env.FERRY_APP_PASSWORD = "change-me";
  assert.equal(checkInviteCode("change-me"), false);
  process.env.FERRY_APP_PASSWORD = "real";
  assert.deepEqual([checkInviteCode("real"), checkInviteCode("reel"), checkInviteCode("")], [true, false, false]);
});

test("settings input: engine host and archive device", () => {
  assert.equal(validateEngineHost("admin@nas.local"), null);
  for (const h of ["", "nas", "-oProxyCommand@x", "a@-x", "a b@c"]) assert.ok(validateEngineHost(h), h);
  assert.deepEqual(readPolicyInput({ archiveDeviceId: " nas " }), { ok: true, next: { archiveDeviceId: "nas" } });
  for (const archiveDeviceId of ["", 5, null]) assert.equal(readPolicyInput({ archiveDeviceId }).ok, false);
});
