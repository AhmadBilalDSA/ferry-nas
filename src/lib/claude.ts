import "server-only";
import { spawn } from "node:child_process";

/**
 * One question, one JSON answer, through Claude Code in headless mode
 * (`claude -p`). Billed to the owner's Claude subscription, not an API key: on the
 * box that needs Claude Code installed globally and CLAUDE_CODE_OAUTH_TOKEN
 * (from `claude setup-token`) in the env file.
 *
 * No tools, no MCP servers, no saved session, run from an empty directory: the
 * model sees only the system prompt and the prompt it's given.
 */

export const CLAUDE_MODEL = process.env.FERRY_CLAUDE_MODEL || "claude-opus-5-6";

/** Who Ferry works for, for the prompts. */
export const ABOUT = process.env.FERRY_ABOUT || "a photo and video team";

/** Configured when there's a subscription token on the box, or (in dev) when
 *  FERRY_CLAUDE_LOGGED_IN=1 says the local Claude Code is already signed in. */
export function claudeConfigured(): boolean {
  return !!(process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.FERRY_CLAUDE_LOGGED_IN === "1");
}

interface CliResult {
  subtype?: string;
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
}

export interface AskOptions {
  system: string;
  prompt: string;
  schema: object;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  timeoutMs?: number;
}

export interface AskResult<T> {
  output: T;
  usage: { inputTokens: number; outputTokens: number; model: string };
}

export async function askClaude<T>(opts: AskOptions): Promise<AskResult<T>> {
  const bin = process.env.FERRY_CLAUDE_BIN || "claude";
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  const args = [
    "-p",
    "--output-format", "json",
    "--model", CLAUDE_MODEL,
    "--effort", opts.effort ?? "high",
    "--tools", "",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--system-prompt", opts.system,
    "--json-schema", JSON.stringify(opts.schema),
  ];

  const res = await new Promise<CliResult>((resolve, reject) => {
    // An API key in the environment would take precedence over the subscription
    // token, so it's removed: this must bill to the subscription.
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    const child = spawn(bin, args, { cwd: "/tmp", env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`Claude Code didn't answer within ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdin.on("error", () => {}); // EPIPE if it exits early; "close" reports why
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`couldn't start Claude Code (${bin}): ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out) as CliResult);
      } catch {
        reject(new Error(`Claude Code exited ${code}: ${(err || out).trim().slice(0, 300)}`));
      }
    });
    child.stdin.end(opts.prompt);
  });

  if (res.is_error || res.subtype !== "success") {
    // Usage limits and auth problems land here, with the reason in `result`.
    throw new Error(`Claude Code: ${res.result?.slice(0, 300) || res.subtype || "error"}`);
  }
  if (res.structured_output == null) throw new Error("Claude Code returned no structured output");
  return {
    output: res.structured_output as T,
    usage: {
      inputTokens: (res.usage?.input_tokens ?? 0) + (res.usage?.cache_read_input_tokens ?? 0),
      outputTokens: res.usage?.output_tokens ?? 0,
      model: CLAUDE_MODEL,
    },
  };
}
