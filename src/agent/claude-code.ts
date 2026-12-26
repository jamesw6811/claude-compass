// Runs the orchestrator in Claude Code. run.ts calls runCheckin() with the sim paused; the agent
// talks to the sim only through the MCP servers over HTTP.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { SYSTEMS } from "../mcp/server.js";
import { patiently, runClaude } from "../llm/claude-cli.js";

export interface CheckinContext {
  workdir: string;
  mcpConfigPath: string;
  briefPath: string;
  baseUrl: string;
  first: boolean;
  /** the company systems it has connected to since this was last cleared */ reached?: Set<string>;
}
export interface CheckinResult {
  ok: boolean;
  costUsd: number;
  turns: number;
  summary: string;
  sessionId?: string;
  error?: string;
  durationMs: number;
}
export interface Agent {
  name: string;
  runCheckin(prompt: string, ctx: CheckinContext): Promise<CheckinResult>;
  /** Keep what it remembers in `dir`, so a later run can pick up from there with `recall`. `files` holds what doesn't change once written. */
  keep?(dir: string, files: string, workdir: string): void;
  recall?(dir: string, files: string, workdir: string, from?: string): void;
}

// ---------------- Claude Code (headless) ----------------
interface ClaudeCodeOptions {
  model?: string;
  maxTurns?: number;
  without?: string[];
}

/** Where Claude Code keeps the conversations held in a folder. */
const conversations = (workdir: string) =>
  `${homedir()}/.claude/projects/${resolve(workdir).replace(/[^a-zA-Z0-9]/g, "-")}`;

/** The last part of a work folder's path is ours alone, and is in every form its path is written in. What comes before it changes too: another computer keeps its folders elsewhere. */
const moved = (t: string, from: string, to: string) => {
  const it = basename(from),
    above = "(?:/[\\w.+-]+)*/";
  return t
    .replace(new RegExp(`${above}\\.claude/projects/[\\w-]*${it}`, "g"), () => conversations(to))
    .replace(new RegExp(`${above}${it}`, "g"), () => to)
    .replaceAll(it, basename(to));
};

/** Everything in `dir` that mentions the folder it was written for mentions `to` instead. */
export function moveHouse(dir: string, from: string, to: string) {
  if (from !== to)
    for (const f of readdirSync(dir, { recursive: true, withFileTypes: true }))
      if (f.isFile()) {
        const p = `${f.parentPath}/${f.name}`,
          was = readFileSync(p, "utf8"),
          now = moved(was, from, to);
        if (now !== was) writeFileSync(p, now);
      }
}

/** One line of a conversation. What it thought is signed word for word, so that stays as it was. */
function movedLine(l: string, from: string, to: string) {
  if (from === to || !l.includes(basename(from))) return l;
  if (!l.includes('thinking"')) return moved(l, from, to);
  const e = JSON.parse(l),
    c = e.message?.content,
    kept = Array.isArray(c) ? c.map(b => (/thinking$/.test(b.type) ? b : undefined)) : [];
  const now = JSON.parse(moved(l, from, to));
  kept.forEach((b, n) => {
    if (b) now.message.content[n] = b;
  });
  return JSON.stringify(now);
}

export class ClaudeCodeAgent implements Agent {
  name = "claude-code";
  private sessionId?: string;
  private kept = { session: "", lines: 0, files: 0 };
  constructor(private o: ClaudeCodeOptions = {}) {}

  /** The exact argv, exposed for tests and for the run log. */
  args(prompt: string, ctx: CheckinContext): string[] {
    const servers = this.systems();
    const a = [
      "-p",
      prompt,
      "--output-format",
      "json",
      "--mcp-config",
      ctx.mcpConfigPath,
      "--strict-mcp-config",
      // evaluation-harness mode: no shell, no web; file tools confined to the working dir (its notes and history/)
      "--restricted",
      "--permission-mode",
      "dontAsk",
      "--allowedTools",
      ...servers.map(s => `mcp__${s}`),
      "Read",
      "Write",
      "Edit",
      "Grep",
      "Glob",
      "--disallowedTools",
      "Bash",
      "WebFetch",
      "WebSearch",
      "--append-system-prompt-file",
      ctx.briefPath,
      "--effort",
      "medium",
      "--max-turns",
      String(this.o.maxTurns ?? 40),
    ];
    if (this.o.model) a.push("--model", this.o.model);
    // no --max-budget-usd: Claude Code shows it after every step, and the orchestrator takes it for all it may ever spend
    if (ctx.first || !this.sessionId) {
      this.sessionId = randomUUID();
      a.push("--session-id", this.sessionId);
    } else a.push("--resume", this.sessionId);
    return a;
  }

  private systems = () => Object.keys(SYSTEMS).filter(s => !this.o.without?.includes(s));

  async runCheckin(prompt: string, ctx: CheckinContext): Promise<CheckinResult> {
    ctx.reached?.clear();
    const r = await patiently("orchestrator", async () => {
      const starting = ctx.first || !this.sessionId,
        r = await runClaude(this.args(prompt, ctx), { cwd: ctx.workdir, lostUsd: 2 });
      if (starting && !r.ended && !r.sessionId) this.sessionId = undefined; // there is no such conversation to go back to
      return r;
    });
    if (!r.ended)
      throw new Error(`a check-in broke off halfway, stopping. Go on from the save to do it again. ${r.error}`);
    // a check-in that never got through to the company's systems did nothing, and would be lost without anyone noticing
    const missed = ctx.reached ? this.systems().filter(s => !ctx.reached!.has(s)) : [];
    if (missed.length)
      throw new Error(`a check-in couldn't reach ${missed.join(", ")}, stopping. Go on from the save to do it again.`);
    if (r.sessionId) this.sessionId = r.sessionId;
    this.keepHistory(ctx.workdir);
    return {
      ok: r.ok,
      costUsd: r.costUsd,
      turns: r.turns,
      summary: r.text,
      sessionId: r.sessionId,
      error: r.error,
      durationMs: r.durationMs,
    };
  }

  keep(dir: string, files: string, workdir: string) {
    if (!this.sessionId) return;
    const from = `${conversations(workdir)}/${this.sessionId}`;
    writeFileSync(`${dir}/session.json`, JSON.stringify({ id: this.sessionId, kept: this.kept }));
    if (existsSync(`${from}.jsonl`)) cpSync(`${from}.jsonl`, `${dir}/session.jsonl`);
    if (existsSync(from)) cpSync(from, `${files}/${this.sessionId}`, { recursive: true });
  }

  /** Goes on in a copy of the conversation, so the saved one can be picked up again. */
  recall(dir: string, files: string, workdir: string, from = workdir) {
    const { id, kept } = JSON.parse(readFileSync(`${dir}/session.json`, "utf8")) as {
        id: string;
        kept: { session: string; lines: number; files: number };
      },
      to = conversations(workdir),
      next = randomUUID();
    mkdirSync(to, { recursive: true });
    if (existsSync(files)) {
      cpSync(files, to, { recursive: true });
      moveHouse(to, from, workdir);
    } // long results it may want to open again
    writeFileSync(
      `${to}/${next}.jsonl`,
      readFileSync(`${dir}/session.jsonl`, "utf8")
        .split("\n")
        .map(l => movedLine(l, from, workdir))
        .join("\n")
        .replaceAll(`"sessionId":"${id}"`, `"sessionId":"${next}"`),
    );
    this.sessionId = next;
    this.kept = { ...kept, session: next };
  }

  /** Save this check-in word for word where the orchestrator can search it, since compaction drops details. */
  private keepHistory(workdir: string) {
    const f = `${conversations(workdir)}/${this.sessionId}.jsonl`;
    if (!existsSync(f)) return;
    if (this.kept.session !== this.sessionId) this.kept = { ...this.kept, session: this.sessionId!, lines: 0 };
    const lines = readFileSync(f, "utf8").split("\n").filter(Boolean),
      body = readable(lines.slice(this.kept.lines));
    this.kept.lines = lines.length;
    if (!body.trim()) return;
    const at = body.match(/It is \w+ (\d{4}-\d\d-\d\dT\d\d:\d\d)/)?.[1]?.replace(":", "") ?? "unknown";
    mkdirSync(`${workdir}/history`, { recursive: true });
    writeFileSync(`${workdir}/history/${String(++this.kept.files).padStart(3, "0")}-${at}.md`, body);
  }
}

/** One stretch of a Claude Code transcript as plain text, word for word. */
export function readable(lines: string[]): string {
  const out: string[] = [],
    text = (c: unknown): string =>
      typeof c === "string" ? c : Array.isArray(c) ? c.map(b => b?.text ?? "").join("\n") : "";
  for (const l of lines) {
    let e: { type?: string; isMeta?: boolean; isCompactSummary?: boolean; message?: { content?: unknown } };
    try {
      e = JSON.parse(l);
    } catch {
      continue;
    }
    if ((e.type !== "user" && e.type !== "assistant") || e.isMeta || e.isCompactSummary) continue; // the summary isn't what happened
    const c = e.message?.content,
      blocks = typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
    for (const b of blocks) {
      if (b.type === "text" && b.text?.trim())
        out.push(`${e.type === "user" ? "## Woken with" : "## You wrote"}\n${b.text}`);
      else if (b.type === "tool_use") out.push(`## You called ${b.name}\n${JSON.stringify(b.input)}`);
      else if (b.type === "tool_result") out.push(`## Result\n${text(b.content)}`);
    }
  }
  return out.join("\n\n") + "\n";
}
