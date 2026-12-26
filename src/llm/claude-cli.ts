// Runs the signed-in Claude Code CLI headlessly. Shared by the orchestrator agent and the
// employees, so both use the same login, env isolation and error handling.
import { execFileSync, spawn } from "node:child_process";

export interface ClaudeRun {
  ok: boolean;
  text: string;
  costUsd: number;
  turns: number;
  sessionId?: string;
  error?: string;
  /** it came to its own end: finished, or used up the turns, money or time it was given */ ended: boolean;
  durationMs: number;
}

export const SIGNED_OUT = /log ?in|OAuth|authenticat/i;

/** Env for the child. When this process itself runs inside a Claude Code session, that session's
 *  variables would change the child's login and settings, so drop them. CLAUDE.md files and
 *  auto-memory are always off: they could tell the agent about the sim's hidden problems. */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  if (env.CLAUDECODE)
    for (const k of Object.keys(out)) if (/^CLAUDE/.test(k) || k === "ANTHROPIC_BASE_URL") delete out[k];
  out.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  out.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1";
  out.CLAUDE_CODE_TOTAL_TOKENS_REMINDER = "off"; // nobody is told what they may still use
  return out;
}

/** Claude Code tells every conversation the email address of whoever is signed in, and has no setting against it. Someone being
 *  played may give it out as their own, so it's taken out of what they say. */
export function withoutAccountEmail(text: string, account?: string) {
  if (!text.includes("@")) return text;
  account ??= signedIn ??= accountEmail();
  return account
    ? text.replace(new RegExp(account.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "customer@example.com")
    : text;
}
let signedIn: string | undefined;
/** The address Claude Code is signed in with on this computer; empty with an API key. */
export const accountEmail = () => {
  try {
    const status = execFileSync("claude", ["auth", "status"], { encoding: "utf8", env: childEnv() });
    return String(JSON.parse(status).email ?? "");
  } catch {
    return "";
  }
};

/** Waits out an outage or a usage limit: tries again, less and less often, for as long as Claude can't be reached. Throws once it's no
 *  use, so that a run stops at its last save instead of going on without the answer. One that broke off halfway comes back as it is. */
export async function patiently(who: string, run: () => Promise<ClaudeRun>, hours = 6): Promise<ClaudeRun> {
  let since: number | undefined;
  for (let wait = 15_000; ; wait = Math.min(300_000, wait * 2)) {
    const r = await run(),
      why = r.error ?? "";
    if (r.ended) return r;
    if (SIGNED_OUT.test(why))
      throw new Error(`Claude is signed out, stopping. Run "claude auth login", then go on from the save. ${why}`);
    if (r.costUsd) return r;
    since ??= Date.now(); // counted from the first failure, so a computer that was asleep gets its chance too
    if (Date.now() - since + wait > hours * 3600e3)
      throw new Error(`Claude couldn't be reached for ${hours} hours, stopping. Go on from the save. ${why}`);
    console.error(`[${who}] waiting ${wait / 1000}s to try again: ${why.slice(0, 140)}`);
    await new Promise(go => setTimeout(go, wait));
  }
}

/** `--output-format json` prints one result object, or an array of messages in verbose mode; `stream-json` prints a message a line, the result last. */
export function parseClaudeOutput(out: string): Omit<ClaudeRun, "durationMs"> {
  const start = out.search(/^\s*[[{]\s*["{]/m);
  const streamed = out
    .split("\n")
    .reverse()
    .flatMap(l => {
      if (!l.startsWith("{") || !l.includes('"result"')) return [];
      try {
        const m = JSON.parse(l) as { type?: string };
        return m.type === "result" ? [m] : [];
      } catch {
        return [];
      }
    })[0];
  const j = streamed ?? (JSON.parse(out.slice(Math.max(0, start)).trim()) as unknown);
  const r = (Array.isArray(j) ? j.find(m => m?.type === "result") : j) as
    | {
        type?: string;
        result?: string;
        total_cost_usd?: number;
        num_turns?: number;
        session_id?: string;
        is_error?: boolean;
        subtype?: string;
      }
    | undefined;
  if (r?.type !== "result") throw new Error("no result message in claude output");
  const failed = !!r.is_error || r.subtype !== "success";
  return {
    ok: !failed,
    ended: !failed || ["error_max_turns", "error_max_budget_usd"].includes(r.subtype ?? ""),
    text: r.result ?? "",
    costUsd: r.total_cost_usd ?? 0,
    turns: r.num_turns ?? 0,
    sessionId: r.session_id,
    error: failed ? (r.result || r.subtype || "error").slice(0, 300) : undefined,
  };
}

export function runClaude(
  argv: string[],
  o: {
    bin?: string;
    cwd?: string;
    timeoutMs?: number;
    /** what to count for one that ran out of time: what it really spent is lost with it */ lostUsd?: number;
    onLine?: (line: string) => void;
    /** goes in as the prompt; an argument can hold about 1 MB */ input?: string;
  } = {},
): Promise<ClaudeRun> {
  const t0 = Date.now();
  return new Promise(resolve => {
    const fail = (error: string, ended = false, costUsd = 0) =>
      resolve({ ok: false, ended, text: "", costUsd, turns: 0, error, durationMs: Date.now() - t0 });
    const child = spawn(o.bin ?? "claude", argv, { cwd: o.cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {}); // it may be gone before it has read everything
    child.stdin.end(o.input ?? "");
    let out = "",
      err = "",
      timedOut = false,
      seen = 0;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out += d;
      if (o.onLine) for (let i; (i = out.indexOf("\n", seen)) >= 0; seen = i + 1) o.onLine(out.slice(seen, i));
    });
    child.stderr.on("data", d => (err += d));
    let left = o.timeoutMs ?? 15 * 60_000,
      last = Date.now(); // time the computer spends asleep doesn't count
    const timer = setInterval(() => {
      const t = Date.now();
      left -= Math.min(t - last, 5000);
      last = t;
      if (left <= 0) {
        clearInterval(timer);
        timedOut = true;
        child.kill("SIGTERM");
      }
    }, 1000);
    child.on("error", e => {
      clearInterval(timer);
      fail(`spawn failed: ${e.message}`, true);
    });
    child.on("close", code => {
      clearInterval(timer);
      if (timedOut) {
        return fail("timed out", true, o.lostUsd ?? 0);
      } // what it spent is lost with it
      try {
        const r = parseClaudeOutput(out);
        resolve({
          ...r,
          ok: r.ok && code === 0,
          error: r.error ?? (code ? `exit ${code}: ${err.slice(0, 300)}` : undefined),
          durationMs: Date.now() - t0,
        });
      } catch {
        fail(`unparseable output (exit ${code}): ${(out || err).slice(0, 300)}`);
      }
    });
  });
}
