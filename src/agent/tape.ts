// Saves a run while it plays, so it can go on later from any check-in. Everything the orchestrator did is written down in the
// order it happened. Continuing plays the company again from the start with the answers people already gave, does the same
// things at the same moments without asking Claude anything, and hands over to the real orchestrator where the saved part ends.
import { execFileSync, execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Sim } from "../engine/sim.js";
import { callTool } from "../tools/registry.js";
import type { CheckinResult } from "./claude-code.js";
import { Lines } from "./lines.js";

/** Copies a folder. On a Mac the copy shares its disk space with the original: every day repeats all earlier saves. */
export function copyFolder(from: string, to: string) {
  rmSync(to, { recursive: true, force: true });
  try {
    execFileSync("cp", ["-cR", from, to], { stdio: "ignore" });
  } catch {
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true });
  }
}

export interface HelperAnswer {
  text?: string;
  error?: string;
  costUsd: number;
}
type Entry =
  | { k: "call"; id: number; tool: string; args: unknown }
  | { k: "end"; id: number }
  | {
      k: "looked";
      t: number;
      system: string;
      name: string;
      caller: string;
      args?: string;
      chatSeq?: number;
      by?: string;
    }
  | ({ k: "helper"; id: number } & HelperAnswer)
  | { k: "checkin"; n: number; at: string; reason: string; peopleUsd: number; res: CheckinResult }
  | ({ k: "frank"; at: string } & Did);

/** Something a person playing Frank did on his page. Pressing Play ends what they do in one go. */
export interface Did {
  what: string;
  with: Record<string, unknown>;
}
export interface Setup {
  seed: number;
  days: number;
  historyDays: number;
  plain: boolean;
  workdir: string;
  commit: string;
  settings: Record<string, unknown>;
  options?: Record<string, string>;
  /** a person played Frank in it */ person?: boolean;
  /** when they took over, and the replay of the recording they took over from. What they did after that is saved */ took?: {
    at: string;
    recorded: string;
  };
}

/** These take minutes and change nothing until they are over, so other things may happen meanwhile. */
const SLOW = new Set(["conjectures.critique", "conjectures.investigation_results"]);
const breathe = () => new Promise<void>(go => setImmediate(go));

export class Tape {
  /** what happened, in order */ readonly journal: Lines;
  private n = 0;
  private helpers = 0;
  private turn: Promise<unknown> = Promise.resolve();
  private ahead: Entry[] = []; // saved lines still to be played
  private waiting = new Map<number, (r: HelperAnswer) => void>(); // helpers whose saved answer hasn't come up yet
  /** The folder the orchestrator worked in when this was saved. */
  from?: string;

  private constructor(
    public dir: string,
    public setup: Setup,
  ) {
    this.journal = new Lines(`${dir}/journal.jsonl`);
  }

  static start(out: string, setup: Omit<Setup, "commit"> & { commit?: string }): Tape {
    let commit = "unknown";
    try {
      commit = execSync("git rev-parse HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      /* not in a checkout */
    }
    const t = new Tape(`${out}/save`, { commit, ...setup });
    mkdirSync(t.dir, { recursive: true });
    writeFileSync(`${t.dir}/setup.json`, JSON.stringify(t.setup, null, 2));
    writeFileSync(t.journal.file, "");
    return t;
  }

  static setupOf(run: string): Setup {
    const f = `${run}/save/setup.json`;
    if (!existsSync(f)) throw new Error(`${run} wasn't saved, so it can't go on`);
    return JSON.parse(readFileSync(f, "utf8")) as Setup;
  }

  /** Carry on from `run` in a new folder, after its last check-in or the last one by the moment `by`; the saved one is left as it is. */
  static goOn(run: string, out: string, by?: string, change: Partial<Setup> = {}): Tape {
    const was = Tape.setupOf(run);
    if (was.person && !was.took)
      throw new Error(
        `a person played Frank in ${run}, and what they decided isn't saved, so it can't be played again`,
      );
    if (existsSync(`${out}/save`)) throw new Error(`${out} already holds a saved run; pick another folder`);
    const t = Tape.start(out, { ...was, ...change }),
      lines = readFileSync(`${run}/save/journal.jsonl`, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(l => JSON.parse(l) as Entry);
    const done = lines.reduce(
        (x, l, i) => ((l.k === "checkin" && (by === undefined || l.at <= by)) || (l.k === "frank" && was.took) ? i : x),
        -1,
      ),
      end = lines[done];
    // they press Play or ask for an answer again themselves, so that nothing runs with nobody there
    const last = end?.k === "frank" && ["/play", "/talk"].includes(end.what) ? done - 1 : done;
    if (last < 0 && by === undefined && !was.took) throw new Error(`no check-in to go on from in ${run}`);
    t.ahead = lines.slice(0, last + 1);
    t.from = was.workdir;
    const checkins = t.ahead.filter(l => l.k === "checkin");
    for (const l of t.setup.person ? checkins.slice(-1) : checkins)
      (copyFolder(`${run}/save/${folderName(l.n)}`, `${t.dir}/${folderName(l.n)}`),
        unpack(run, `${t.dir}/${folderName(l.n)}`));
    if (existsSync(`${run}/helpers`)) copyFolder(`${run}/helpers`, `${out}/helpers`); // how helpers and staff got there, for the dashboard
    const until = (lines[last] as { wall?: number } | undefined)?.wall;
    if (until && existsSync(`${run}/people-live.jsonl`))
      writeFileSync(
        `${out}/people-live.jsonl`,
        readFileSync(`${run}/people-live.jsonl`, "utf8")
          .split("\n")
          .filter(l => l && JSON.parse(l).wall <= until)
          .map(l => `${l}\n`)
          .join(""),
      );
    if (existsSync(`${run}/save/session-files`)) copyFolder(`${run}/save/session-files`, `${t.dir}/session-files`);
    return t;
  }

  get replaying() {
    return this.ahead.length > 0;
  }

  /** Whether the orchestrator does more in what is still to be played. */
  get moreCheckins() {
    return this.ahead.some(l => l.k === "checkin");
  }

  /** The next thing the person playing Frank did, if that comes next and was at this moment. */
  frank(now: string): Did | undefined {
    const l = this.ahead[0];
    if (l?.k !== "frank" || l.at !== now) return undefined;
    this.ahead.shift();
    this.write(l);
    return l;
  }

  did(at: string, what: string, a: Record<string, unknown>) {
    this.write({ k: "frank", at, what, with: a });
  }

  /** Where what the orchestrator had written and remembered at that check-in is kept. */
  folder(n: number) {
    const d = `${this.dir}/${folderName(n)}`;
    mkdirSync(d, { recursive: true });
    return d;
  }

  private write(l: Entry) {
    this.journal.add({ wall: Date.now(), ...l });
  } // when it really happened, for watching a run live

  /** Things that change something go one at a time, so they can be done again in the same order. */
  async run<T>(tool: string, readOnly: boolean, args: unknown, go: () => T | Promise<T>): Promise<T> {
    const act = async () => {
      const id = this.n++;
      if (!this.replaying) this.write({ k: "call", id, tool, args });
      try {
        return await go();
      } finally {
        if (!this.replaying) this.write({ k: "end", id });
      }
    };
    if (readOnly || SLOW.has(tool) || this.replaying) return act();
    const mine = this.turn.then(act);
    this.turn = mine.catch(() => {});
    return mine;
  }

  looked(c: Sim["toolCalls"][number]) {
    if (!this.replaying) this.write({ k: "looked", ...c });
  }

  /** A reviewer or investigator at work. Its answer is saved, and not asked for again. */
  async helper(ask: (id: number) => Promise<HelperAnswer>): Promise<HelperAnswer> {
    const id = this.helpers++;
    if (this.replaying) return new Promise(ok => this.waiting.set(id, ok));
    const r = await ask(id).catch(e => ({ error: (e as Error).message, costUsd: 0 }));
    this.write({ k: "helper", id, ...r });
    return r;
  }

  saved(n: number, at: string, reason: string, peopleUsd: number, res: CheckinResult) {
    this.write({ k: "checkin", n, at, reason, peopleUsd, res });
    if (this.setup.person)
      for (let i = n - 1; i > 0 && existsSync(`${this.dir}/${folderName(i)}`); i--)
        rmSync(`${this.dir}/${folderName(i)}`, { recursive: true });
  } // theirs only ever goes on from the end

  /** Do again what was done at the next saved check-in. */
  async replayCheckin(s: Sim, n: number): Promise<{ res: CheckinResult; peopleUsd: number }> {
    const going = new Map<number, Promise<unknown>>();
    for (let l = this.ahead[0]; l; l = this.ahead[0]) {
      this.write(l);
      if (l.k === "checkin") {
        if (l.n !== n || l.at !== s.now)
          throw new Error(
            `the saved run no longer plays the same: check-in ${l.n} was at ${l.at}, now it's ${n} at ${s.now}. It was saved at commit ${this.setup.commit.slice(0, 7)}`,
          );
        await Promise.all(going.values());
        this.ahead.shift();
        return { res: l.res, peopleUsd: l.peopleUsd };
      }
      if (l.k === "call") {
        const [system, name] = l.tool.split(".");
        going.set(
          l.id,
          callTool(s, system, name, l.args, { kind: "orchestrator" }).catch(() => {}),
        );
        await breathe();
      } else if (l.k === "end") {
        await going.get(l.id);
        going.delete(l.id);
      } else if (l.k === "looked") {
        const { k: _, wall: _w, ...c } = l as typeof l & { wall?: number };
        s.toolCalls.push(c);
      } else if (l.k === "frank")
        throw new Error(
          `the saved run no longer plays the same: at ${s.now} the orchestrator was woken where Frank did something`,
        );
      else {
        this.waiting.get(l.id)?.({ text: l.text, error: l.error, costUsd: l.costUsd });
        this.waiting.delete(l.id);
        await breathe();
      }
      this.ahead.shift();
    }
    throw new Error("the saved run stops in the middle of a check-in");
  }
}
const folderName = (n: number) => String(n).padStart(3, "0");

/** A recording packed for the demo keeps the orchestrator's conversation once, with how long it was at each check-in, and each file it wrote once, with which ones there were (scripts/pack-recording.ts). */
function unpack(run: string, dir: string) {
  const whole = `${run}/save/session.jsonl`;
  if (!existsSync(whole) || !existsSync(`${dir}/session.json`)) return;
  const { lines, files } = JSON.parse(readFileSync(`${dir}/session.json`, "utf8")) as {
    lines: number;
    files: Record<string, string>;
  };
  mkdirSync(`${dir}/workspace`, { recursive: true });
  for (const [f, copy] of Object.entries(files)) cpSync(`${run}/save/files/${copy}`, `${dir}/workspace/${f}`);
  writeFileSync(
    `${dir}/session.jsonl`,
    readFileSync(whole, "utf8")
      .split("\n")
      .slice(0, lines)
      .map(l => `${l}\n`)
      .join(""),
  );
}
