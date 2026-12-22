import "server-only";
import path from "node:path";
import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { readJson, writeJson } from "@/lib/jsonfile";

export interface User {
  username: string;
  hash: string; // "salthex:hashhex"
  createdAt: number;
  passwordChangedAt?: number;
}

const DATA_DIR = path.join(process.cwd(), "data");
const FILE = path.join(DATA_DIR, "users.json");

export class UserError extends Error {}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hashHex] = stored.split(":");
  if (!salt || !hashHex) return false;
  const test = scryptSync(password, salt, 64);
  const orig = Buffer.from(hashHex, "hex");
  return orig.length === test.length && timingSafeEqual(orig, test);
}

const readAll = () => readJson<User[]>(FILE, []);
const writeAll = (users: User[]) => writeJson(FILE, users);

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;

export async function createUser(username: string, password: string): Promise<User> {
  const name = (username ?? "").trim();
  if (!USERNAME_RE.test(name)) {
    throw new UserError("Username must be 3–32 chars: letters, numbers, _ or -.");
  }
  if (!password || password.length < 6) {
    throw new UserError("Password must be at least 6 characters.");
  }
  const users = await readAll();
  if (users.some((u) => u.username.toLowerCase() === name.toLowerCase())) {
    throw new UserError("That username is already taken.");
  }
  const user: User = { username: name, hash: hashPassword(password), createdAt: Date.now() };
  users.push(user);
  await writeAll(users);
  return user;
}

export async function authenticate(username: string, password: string): Promise<boolean> {
  const users = await readAll();
  const user = users.find((u) => u.username.toLowerCase() === (username ?? "").trim().toLowerCase());
  if (!user) return false;
  return verifyPassword(password, user.hash);
}

export async function userCount(): Promise<number> {
  return (await readAll()).length;
}

/**
 * Change a user's own password. Requires the current one so a stolen session
 * cookie can't be turned into a permanent lockout of the real owner. Forgotten
 * passwords are reset from the shell with scripts/set-password.mjs instead.
 */
export async function changePassword(username: string, currentPassword: string, newPassword: string): Promise<void> {
  if (!newPassword || newPassword.length < 6) {
    throw new UserError("New password must be at least 6 characters.");
  }
  const users = await readAll();
  const user = users.find((u) => u.username.toLowerCase() === (username ?? "").trim().toLowerCase());
  if (!user) throw new UserError("Unknown user.");
  if (!verifyPassword(currentPassword, user.hash)) throw new UserError("Current password is wrong.");
  if (newPassword === currentPassword) throw new UserError("New password must be different from the current one.");
  user.hash = hashPassword(newPassword);
  user.passwordChangedAt = Date.now();
  await writeAll(users);
}
