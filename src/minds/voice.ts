// What answers for the people who work here: Claude, through the signed-in Claude Code CLI.
// Each person's life at the company is one conversation held by one running process, so everything they were
// told is still in front of them, and nothing has to start up again for each turn.
// Every answer is saved under everything said before it, so a run replays exactly, and one that was
// stopped picks up where it left off. An outage is waited out.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Lines } from "../agent/lines.js";
import { SIGNED_OUT, childEnv, withoutAccountEmail } from "../llm/claude-cli.js";

export interface Turn {
  said: string;
  answer: string;
}
export interface Voice {
  /** The next thing said in a conversation. `id` names it, `turns` is all of it so far. */
  converse(id: string, system: string, turns: Turn[], text: string): Promise<string>;
  /** Ask someone something off to the side: they answer with the whole conversation in mind, but it never becomes part of it. Can be asked of a saved run too. `ending`: that conversation is about to end anyway, so ask in it, which spares reading it all again. */
  aside(id: string, system: string, turns: Turn[], text: string, ending?: boolean): Promise<string>;
  /** The last few things someone said were no use, so don't give them again when the same is asked in another run. */
  forget?(id: string): void;
  /** That conversation is over. */
  hangUp(id: string): void;
  stats(): Record<string, number>;
  /** While a saved run is played again, nobody should have to be asked anything new. */
  savedOnly?: boolean;
  /** Keep every answer with the run, in order, so it can be played again even after the questions are worded differently. `from` holds the answers of the run being played again. */
  keepWith?(file: string, from?: string): Lines;
  /** A file to note every question and answer in as it happens. */
  liveAt?: string;
}

const PEOPLE_MODEL = process.env.PLUMBSIM_MODEL_PEOPLE ?? "claude-haiku-5-5";
/** Whoever decides what comes of things no rule covers has to weigh the facts, so it's a stronger model, and it may think first. */
const REFEREE_MODEL = process.env.PLUMBSIM_MODEL_REFEREE ?? "claude-sonnet-5-6";
const isReferee = (id: string) => id.startsWith("referee#"),
  modelFor = (id: string) => (isReferee(id) ? REFEREE_MODEL : PEOPLE_MODEL);
const sleep = (ms: number) => new Promise(go => setTimeout(go, ms));

const ASIDE = ", aside",
  hash = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 16);
interface Heard {
  text: string;
  cost: number;
  tool: object;
}

/** One running conversation. */
class Line {
  told = 0; // how many turns it has heard
  private cost = 0;
  private buf = "";
  private err = "";
  private done?: { ok: (x: Heard) => void; no: (e: Error) => void };
  private child: ChildProcess;

  /** `once`: only one question will be asked, so keeping the conversation cached would cost more than it saves. */
  constructor(system: string, once = false, referee = false) {
    this.child = spawn(
      "claude",
      [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        referee ? REFEREE_MODEL : PEOPLE_MODEL,
        "--effort",
        referee ? "medium" : "low",
        "--system-prompt",
        system,
        "--tools",
        "",
        "--restricted",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
      ],
      {
        cwd: tmpdir(),
        env: {
          ...childEnv(),
          ...(referee ? {} : { MAX_THINKING_TOKENS: "0" }),
          ...(once ? { DISABLE_PROMPT_CACHING: "1" } : {}),
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    this.child.stdin!.on("error", () => {});
    this.child.stderr!.on("data", d => (this.err = (this.err + d).slice(-400)));
    this.child.stdout!.on("data", d => {
      this.buf += d;
      for (let n; (n = this.buf.indexOf("\n")) >= 0;) {
        const l = this.buf.slice(0, n);
        this.buf = this.buf.slice(n + 1);
        this.heard(l);
      }
    });
    this.child.on("error", e => this.fail(e.message));
    this.child.on("close", code => this.fail(`stopped (exit ${code}) ${this.err}`));
  }

  private heard(l: string) {
    let j: {
      type?: string;
      result?: string;
      is_error?: boolean;
      subtype?: string;
      total_cost_usd?: number;
      duration_ms?: number;
      duration_api_ms?: number;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };
    try {
      j = JSON.parse(l);
    } catch {
      return;
    }
    if (j.type !== "result") return;
    if (j.is_error || j.subtype !== "success") return this.fail(j.result || j.subtype || "error");
    const cost = (j.total_cost_usd ?? 0) - this.cost;
    this.cost = j.total_cost_usd ?? 0;
    this.told++;
    const d = this.done;
    this.done = undefined;
    d?.ok({ text: j.result ?? "", cost, tool: { ms: j.duration_ms, apiMs: j.duration_api_ms, ...j.usage } });
  }

  private fail(why: string) {
    const d = this.done;
    this.done = undefined;
    d?.no(new Error(why.slice(0, 300)));
  }

  say(text: string, patience: number): Promise<Heard> {
    return new Promise((ok, no) => {
      const timer = setTimeout(() => this.fail(`no answer in ${patience} seconds ${this.err}`), patience * 1000);
      this.done = {
        ok: x => {
          clearTimeout(timer);
          ok(x);
        },
        no: e => {
          clearTimeout(timer);
          no(e);
        },
      };
      this.child.stdin!.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
    });
  }

  close() {
    this.child.stdin!.end();
    this.child.kill("SIGTERM");
  }
}

export class ClaudeVoice implements Voice {
  savedOnly = false;
  liveAt?: string;
  private introduced = new Set<string>();
  private kept?: Lines;
  private script = new Map<string, { h: string; a: string }[]>();
  private lines = new Map<string, Line>();
  private saved = new Map<string, string>();
  private given = new Map<string, string[]>(); // where the last three answers of each person are kept
  private asking = new Map<string, Promise<string>>(); // being answered right now
  private path: string;
  private n = { calls: 0, replayed: 0, waits: 0, starts: 0, costUsd: 0, seconds: 0 };

  constructor(private o: { budgetUsd?: number; cacheDir?: string } = {}) {
    const dir = o.cacheDir ?? ".cache";
    mkdirSync(dir, { recursive: true });
    this.path = `${dir}/people.jsonl`;
    if (existsSync(this.path))
      for (const l of readFileSync(this.path, "utf8").split("\n"))
        if (l.trim()) {
          const { k, a } = JSON.parse(l) as { k: string; a: string | null };
          if (a === null) this.saved.delete(k);
          else this.saved.set(k, a);
        }
  }

  /** For a second company playing at the same time: its own conversations, but the same saved answers and budget. Asked the
   *  very same thing, both get the same answer, so the two only part ways where something is different. */
  alongside(): ClaudeVoice {
    const v = Object.create(ClaudeVoice.prototype) as ClaudeVoice;
    Object.assign(v, this);
    v.lines = new Map();
    v.savedOnly = false;
    v.liveAt = undefined;
    v.kept = undefined;
    v.script = new Map();
    v.given = new Map();
    return v;
  }

  keepWith(file: string, from?: string) {
    const kept = (this.kept = new Lines(file));
    this.script = new Map();
    if (from && existsSync(from))
      for (const l of readFileSync(from, "utf8").split("\n"))
        if (l) {
          const { who, h, a } = JSON.parse(l) as { who: string; h: string; a: string };
          this.script.set(who, [...(this.script.get(who) ?? []), { h, a }]);
        }
    return kept;
  }

  /** What they answered last time: to this very question if it was asked, or else to whatever came next. */
  private lastTime(id: string, h: string) {
    const q = this.savedOnly ? this.script.get(id) : undefined;
    return q?.length
      ? q.splice(
          Math.max(
            0,
            q.findIndex(x => x.h === h),
          ),
          1,
        )[0].a
      : undefined;
  }

  async converse(id: string, system: string, turns: Turn[], text: string): Promise<string> {
    const h = hash(text),
      before = this.lastTime(id, h),
      a = before ?? (await this.hear(id, system, turns, text));
    if (before !== undefined) this.n.replayed++;
    this.kept?.add({ who: id, h, a });
    return a;
  }

  async aside(id: string, system: string, turns: Turn[], text: string, ending = false): Promise<string> {
    const own = ending ? id : `${id}${ASIDE}`,
      kept = `${id}${ASIDE}`,
      h = hash(text),
      before = this.lastTime(kept, h);
    if (before !== undefined) this.n.replayed++;
    try {
      const a = before ?? (await this.hear(own, system, turns, text, true));
      this.kept?.add({ who: kept, h, a });
      return a;
    } finally {
      this.hangUp(own);
    }
  }

  private async hear(id: string, system: string, turns: Turn[], text: string, anyTime = false): Promise<string> {
    const h = createHash("sha256").update(`${modelFor(id)}\n${system}`);
    for (const t of turns) h.update(`\n>${t.said}\n<${t.answer}`);
    const k = h.update(`\n>${text}`).digest("hex"),
      hit = this.saved.get(k);
    this.given.set(id, [...(this.given.get(id) ?? []), k].slice(-3));
    if (hit !== undefined) {
      this.n.replayed++;
      return hit;
    }
    if (this.savedOnly && !anyTime)
      throw new Error(
        `${id} would have to be asked something new while a saved run is played again, so it no longer plays the same. The people or the simulation have changed since it was saved, or its saved answers are missing`,
      );
    const already = this.asking.get(k);
    if (already) {
      this.n.replayed++;
      return already;
    }
    const answer = this.answer(id, system, turns, text, k),
      live = (x: object) => {
        if (this.liveAt) appendFileSync(this.liveAt, JSON.stringify({ wall: Date.now(), who: id, ...x }) + "\n");
      };
    this.asking.set(k, answer);
    if (this.liveAt && !this.introduced.has(id)) {
      this.introduced.add(id);
      live({ system });
    }
    live({ asked: text });
    try {
      const a = await answer;
      live({ answer: a });
      return a;
    } finally {
      this.asking.delete(k);
    }
  }

  private async answer(id: string, system: string, turns: Turn[], text: string, k: string): Promise<string> {
    if (this.n.costUsd >= (this.o.budgetUsd ?? Infinity))
      throw new Error(`the budget of $${this.o.budgetUsd} is used up; answers so far are saved`);
    let since: number | undefined; // when it first couldn't be reached
    for (let wait = 2, tries = 0; ; wait = Math.min(120, wait * 2), tries++) {
      let line = this.lines.get(id);
      if (line && line.told !== turns.length) {
        line.close();
        line = undefined;
      }
      // joining a conversation part way through (a restarted run, or after an outage): hand over what was said
      const joining = !line && turns.length > 0;
      if (!line) {
        this.lines.set(id, (line = new Line(system, id.endsWith(ASIDE), isReferee(id))));
        this.n.starts++;
      }
      const t0 = Date.now();
      try {
        const said = await line.say(
          joining
            ? `Everything so far, for reference. "Told" is what you were told and "you" is what you answered.\n\n${turns.map(t => `Told: ${t.said}\nYou: ${t.answer}`).join("\n\n")}\n\nNow:\n${text}`
            : text,
          isReferee(id) ? 120 : Math.min(90, 20 + 20 * tries),
        ); // answers take a second or two; one that hangs is asked again soon
        const r = { ...said, text: withoutAccountEmail(said.text) };
        line.told = turns.length + 1;
        this.n.calls++;
        this.n.costUsd += r.cost;
        this.n.seconds += (Date.now() - t0) / 1000;
        this.saved.set(k, r.text);
        appendFileSync(this.path, JSON.stringify({ k, who: id, a: r.text }) + "\n");
        return r.text;
      } catch (e) {
        const why = (e as Error).message;
        line.close();
        this.lines.delete(id);
        if (SIGNED_OUT.test(why))
          throw new Error(
            `Claude is signed out, stopping. Run "claude auth login", then start again; answers so far are saved. ${why}`,
          );
        since ??= Date.now();
        if (Date.now() - since > 6 * 3600e3) throw e; // hours without an answer: something else is wrong
        this.n.waits++;
        console.error(`[people] ${id} is waiting ${wait}s to try again: ${why.slice(0, 140)}`);
        await sleep(wait * 1000);
      }
    }
  }

  forget(id: string) {
    for (const k of this.given.get(id) ?? [])
      if (this.saved.delete(k)) appendFileSync(this.path, JSON.stringify({ k, a: null }) + "\n");
  }

  hangUp(id: string) {
    this.given.delete(id);
    this.lines.get(id)?.close();
    this.lines.delete(id);
  }

  stats() {
    return { ...this.n, costUsd: Math.round(this.n.costUsd * 1e4) / 1e4, seconds: Math.round(this.n.seconds) };
  }
}
