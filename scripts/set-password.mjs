#!/usr/bin/env node
// Set a Ferry user's password from the shell, for when someone has forgotten
// theirs. Run it on the box that holds data/users.json, from the app's
// working directory (the same one the systemd unit uses):
//
//   node scripts/set-password.mjs <username>
//
// The new password is prompted for with echo off, so it never lands in shell
// history. Hash format matches src/lib/users.ts (scrypt, "salthex:hashhex").
import { promises as fs } from "node:fs";
import path from "node:path";
import { scryptSync, randomBytes } from "node:crypto";
import readline from "node:readline";

const username = process.argv[2];
if (!username) {
  console.error("usage: node scripts/set-password.mjs <username>");
  process.exit(2);
}

const FILE = path.join(process.cwd(), "data", "users.json");

let users;
try {
  users = JSON.parse(await fs.readFile(FILE, "utf8"));
} catch {
  console.error(`no users file at ${FILE} — run this from the Ferry app directory on the server`);
  process.exit(1);
}
const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
if (!user) {
  console.error(`no user "${username}". Known: ${users.map((u) => u.username).join(", ") || "(none)"}`);
  process.exit(1);
}

// Prompting. Lines are queued rather than read per-question because piped
// input arrives all at once, and a line that lands while no question is
// pending would otherwise be dropped. Echo is masked only on a real terminal.
const tty = !!process.stdin.isTTY;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
let muted = false;
if (tty) {
  const write = rl._writeToOutput.bind(rl);
  rl._writeToOutput = (str) => {
    if (!muted) write(str);
  };
}
const waiting = []; // resolvers for questions asked before a line arrived
const lines = []; // lines that arrived before anyone asked
rl.on("line", (line) => {
  muted = false;
  if (tty) process.stdout.write("\n");
  const next = waiting.shift();
  if (next) next(line);
  else lines.push(line);
});
rl.on("close", () => {
  while (waiting.length) waiting.shift()("");
});
function askHidden(question) {
  return new Promise((resolve) => {
    if (lines.length) return resolve(lines.shift());
    rl.setPrompt(question);
    rl.prompt();
    muted = true;
    waiting.push(resolve);
  });
}
function fail(msg) {
  rl.close();
  console.error(msg);
  process.exit(1);
}

const pw = await askHidden(`New password for ${user.username}: `);
if (pw.length < 6) fail("password must be at least 6 characters");
const again = await askHidden("Confirm: ");
rl.close();
if (pw !== again) fail("passwords don't match");

const salt = randomBytes(16).toString("hex");
user.hash = `${salt}:${scryptSync(pw, salt, 64).toString("hex")}`;
user.passwordChangedAt = Date.now();
await fs.writeFile(FILE, JSON.stringify(users, null, 2));
console.log(`password updated for ${user.username}`);
