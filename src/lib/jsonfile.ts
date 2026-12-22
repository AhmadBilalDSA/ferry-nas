import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Ferry's state files. Two rules:
 *  - writes go to a temp file and are renamed in, so a crash mid-write never
 *    leaves half a file;
 *  - a file that exists but can't be parsed is kept (renamed to *.corrupt-<time>)
 *    and logged. Treating it as empty would let the next write erase it.
 */
export async function readJson<T>(file: string, fallback: T): Promise<T> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw e;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    const kept = `${file}.corrupt-${Date.now()}`;
    await fs.rename(file, kept).catch(() => {});
    console.error(`[ferry] ${path.basename(file)} was unreadable; kept as ${kept} and started fresh`);
    return fallback;
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 2));
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}
