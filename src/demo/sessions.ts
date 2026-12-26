// Everyone who takes over as Frank gets a run of their own: a separate process that goes on from the recorded week in its
// own folders. With an API key to pay with, that process never has the key, only an address of ours that adds it
// (gateway.ts), and nothing else of what this program was started with. Where this program may, it also runs each session
// as a user of its own, so that one can't read another's files or ours.
// A session nobody looks at is put away, and goes on from its last save when they come back, also after a restart.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chownSync,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import type { Codes } from "./codes.js";
import { Gateway } from "./gateway.js";

interface State {
  spent?: number;
  loading?: boolean;
  busy?: boolean;
  [k: string]: unknown;
}

/** What is written down about a session. A visitor's own key never is, so a session on one ends with this program. */
interface SavedSession {
  id: string;
  user: number;
  at: string;
  limit: number;
  code?: string;
  /** its latest folder; each time it goes on it gets a new one */ part: number;
  /** the latest one that had caught up with where they were, to go on from */ ready?: number;
  spent: number;
  seenAt: number;
  over?: string;
}
interface Session extends SavedSession {
  key?: string;
  /** when its page last asked, even from a tab out of sight */ openAt: number;
  child?: ChildProcess;
  line?: string;
  home?: string;
  port?: number;
  /** what it had cost when this process started */ before?: number;
  last: State;
  /** why Claude isn't answering, when it isn't */ trouble?: { at: number; what: string };
}
interface Payer {
  /** an access code's fingerprint */ code?: string;
  key?: string;
  limitUsd: number;
}
export interface SessionOptions {
  week: string;
  codes: Codes;
  /** pays for access codes; without one, whatever this computer's Claude Code is signed in to does */ key?: string;
  /** each session as a user of its own; only root can */ apart?: boolean;
  /** awake at once */ most?: number;
  /** more for the run's command line, for tests */ extra?: string[];
  checkMs?: number;
  goneMs?: number;
  closedMs?: number;
}
const FIRST_USER = 20_000,
  IDLE = 45 * 60e3, // a session nobody looks at is put away after this long
  GONE = 2 * 60e3, // or after this long, if someone else needs the place
  CLOSED = 10 * 60e3, // time that is running stops this long after its page was closed
  AWAY = 2 * 3600e3, // or this long after anyone looked at it, if the page is still open somewhere
  KEEP = 14 * 24 * 3600e3; // and can be woken again until this long after

export const FULL =
  "Every place in the live simulation is taken right now. A place often opens up within a few minutes, so please try again soon. You can still look through the recording.";

/** Time is stopped in good order while there's still this much left, because a request that might not fit isn't sent. */
const margin = (limit: number) => Math.min(3, limit / 5);

export class Sessions {
  private all = new Map<string, Session>();
  private timer: NodeJS.Timeout;
  private gateway: Gateway;
  private ready: Promise<unknown>;

  constructor(private o: SessionOptions) {
    this.gateway = new Gateway();
    this.ready = this.gateway.open();
    this.timer = setInterval(() => void this.check().catch(e => console.error(e)), o.checkMs ?? 3000);
    this.timer.unref();
    mkdirSync("runs", { recursive: true });
    for (const f of readdirSync("runs"))
      if (/^demo-[0-9a-f]{24}\.json$/.test(f)) {
        const k = JSON.parse(readFileSync(`runs/${f}`, "utf8")) as SavedSession;
        this.all.set(k.id, {
          ...k,
          openAt: k.seenAt,
          ...(k.over || k.code
            ? {}
            : {
                over: "The server restarted. Your API key is never saved, so this session has ended. You can start again from any moment.",
              }),
          last: { loading: true },
        });
      }
  }

  /** A session someone is looking at, or whose page is open somewhere out of sight. */
  get(id: string, looking = true) {
    const s = this.all.get(id);
    if (s) s.openAt = Date.now();
    if (s && looking) {
      s.seenAt = Date.now();
      if (!s.child && !s.over && !this.leaving.has(id)) this.wake(s);
    }
    return s;
  }

  private room() {
    return [...this.all.values()].filter(s => s.child).length < (this.o.most ?? 6);
  }

  /** Makes room for someone else by putting away whoever has been gone the longest. False if everyone is still there. */
  private async makeRoom() {
    const gone = [...this.all.values()]
      .filter(s => s.child && (s.line || s.code) && Date.now() - s.seenAt > (this.o.goneMs ?? GONE))
      .sort((a, b) => a.seenAt - b.seenAt);
    for (const s of gone) {
      const seen = s.seenAt,
        { busy, loading } = await this.state(s);
      if (this.room()) return true;
      if (busy || loading || !s.child || s.seenAt !== seen) continue; // time is running in it, or they just came back
      await this.sleep(s);
      return true;
    }
    return false;
  }

  private folder(s: SavedSession, part = s.part) {
    return `runs/demo-${s.id}${part > 1 ? `-${part}` : ""}`;
  }

  private keep(s: Session) {
    const { id, user, at, limit, code, part, ready, spent, seenAt, over } = s,
      f = `runs/demo-${id}.json`;
    writeFileSync(`${f}.tmp`, JSON.stringify({ id, user, at, limit, code, part, ready, spent, seenAt, over }), {
      mode: 0o600,
    });
    renameSync(`${f}.tmp`, f);
  }

  /** Each API key has one session awake at a time, so that nobody can take every place. The new one goes first. */
  private others(s: { id?: string; key?: string }) {
    return s.key ? [...this.all.values()].filter(x => x.child && x.key === s.key && x.id !== s.id) : [];
  }

  async start(at: string, by: Payer): Promise<string> {
    while (this.others(by).length) await Promise.all(this.others(by).map(x => this.sleep(x)));
    while (!this.room()) if (!(await this.makeRoom())) throw new Error(FULL);
    const s: Session = {
      id: randomBytes(12).toString("hex"),
      user: Math.max(FIRST_USER, ...[...this.all.values()].map(x => x.user)) + 1,
      at,
      limit: by.limitUsd,
      code: by.code,
      key: by.key,
      part: 0,
      spent: 0,
      seenAt: Date.now(),
      openAt: Date.now(),
      last: { loading: true },
    };
    this.all.set(s.id, s);
    this.launch(s, this.o.week);
    return s.id;
  }

  private wake(s: Session) {
    const wait = this.others(s).length
      ? "Your API key is in use in another session. This one will continue when that one has been closed for a while."
      : !this.room()
        ? "Too many people are using the live simulation right now. Your session will continue when there is room."
        : undefined;
    if (wait) {
      if (!this.room()) void this.makeRoom(); // the page asks again in a moment
      s.last = { ...s.last, loading: true, trouble: wait };
      return;
    }
    if (this.left(s) <= margin(s.limit)) return this.end(s, "You have reached the spending limit.");
    s.last = { ...s.last, loading: true, busy: false };
    delete s.last.trouble;
    this.launch(s, s.ready ? this.folder(s, s.ready) : this.o.week);
  }

  private leaving = new Set<string>();

  private launch(s: Session, from: string) {
    const key = s.key ?? this.o.key,
      out = this.folder(s, ++s.part),
      env: NodeJS.ProcessEnv = key ? {} : { ...process.env },
      own = this.o.apart ? { uid: s.user, gid: s.user } : {};
    s.spent ||= s.code ? this.o.codes.usedBy(s.code, s.id) : 0;
    s.before = s.spent;
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true, mode: 0o700 });
    if (key) {
      const home = (s.home = realpathSync(mkdtempSync(`${tmpdir()}/demo-`)));
      s.line = this.gateway.line({
        key,
        shared: s.code,
        left: () => this.left(s),
        spent: usd => {
          s.spent += usd;
          if (s.code) this.o.codes.use(s.code, s.id, s.spent);
        },
      });
      for (const k of ["PATH", "LANG", "TZ", "NODE_ENV", "PLUMBSIM_MODEL_PEOPLE", "PLUMBSIM_MODEL_REFEREE"])
        if (process.env[k] !== undefined) env[k] = process.env[k];
      // tools are looked up as they're needed, as with api.anthropic.com itself, and nothing else on the internet is asked anything
      Object.assign(env, {
        HOME: home,
        TMPDIR: home,
        ANTHROPIC_API_KEY: "added-on-the-way-out",
        ENABLE_TOOL_SEARCH: "true",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
      });
    }
    if (this.o.apart) {
      chownSync(s.home!, s.user, s.user);
      chownSync(out, s.user, s.user);
    }
    const args = [
      ...process.execArgv,
      "src/agent/cli.ts",
      "--continue",
      from,
      "--at",
      s.at,
      "--owner",
      "me",
      "--owner-port",
      "0",
      "--more-budget",
      (s.limit - s.spent).toFixed(2),
      "--no-baseline",
      "--cache",
      `${out}/cache`,
      "--out",
      out,
      ...(this.o.extra ?? []),
    ];
    const child = (s.child = spawn(process.execPath, args, {
      env: key ? { ...env, ANTHROPIC_BASE_URL: this.gateway.urlOf(s.line!) } : env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
      ...own,
    }));
    s.port = undefined;
    this.keep(s);
    const log = createWriteStream(`runs/demo-${s.id}.log`, { flags: "a", mode: 0o600 }).on("error", () => {}); // a full disk must not stop everyone
    let tail = "",
      err = "";
    child.stdout!.setEncoding("utf8").on("data", (d: string) => {
      log.write(d);
      s.trouble = undefined;
      tail = (tail + d).slice(-2000);
      s.port ??= Number(/http:\/\/localhost:(\d+)/.exec(tail)?.[1]) || undefined;
    });
    child.stderr!.setEncoding("utf8").on("data", (d: string) => {
      log.write(d);
      err = (err + d).slice(-4000);
      if (/to try again: /.test(d))
        s.trouble = {
          at: Date.now(),
          what: /credit|billing/i.test(d)
            ? "The Claude account that pays for this session is out of credit."
            : "Claude isn't answering right now. The simulation will keep trying.",
        };
    });
    const gone = (code: number | null) => {
      log.end();
      if (s.child !== child) return;
      const out = this.gateway.ranOut(s.line ?? "");
      s.child = s.port = undefined;
      if (s.line) this.gateway.cut(s.line);
      if (s.home) rmSync(s.home, { recursive: true, force: true });
      s.line = s.home = undefined;
      this.end(
        s,
        out
          ? "You have reached the spending limit."
          : code === 0
            ? "The simulation has reached its last day, so this session has ended."
            : /signed out|log ?in|authenticat/i.test(err)
              ? "Anthropic didn't accept the API key for this session, so the simulation stopped."
              : "Something went wrong, so the simulation stopped. You can start again from any moment.",
      );
    };
    child.on("error", () => gone(null));
    child.on("close", gone);
  }

  private end(s: Session, why: string) {
    s.over ??= why;
    s.key = undefined;
    this.keep(s);
  }

  /** Stops a session and everything it started. Its folder stays, to go on from. */
  private async sleep(s: Session) {
    const c = s.child;
    if (!c) return;
    this.leaving.add(s.id);
    s.child = s.port = undefined;
    const over = new Promise(go => c.once("close", go));
    if (s.line) this.gateway.cut(s.line);
    s.line = undefined;
    const kill = (sig: NodeJS.Signals) => {
      try {
        process.kill(-c.pid!, sig);
      } catch {
        /* already gone */
      }
    };
    kill("SIGTERM");
    const late = setTimeout(() => kill("SIGKILL"), 5000);
    await over;
    clearTimeout(late);
    kill("SIGKILL");
    if (s.home) rmSync(s.home, { recursive: true, force: true });
    s.home = undefined;
    this.leaving.delete(s.id);
    if (!s.over) this.keep(s);
  }

  /** What the session's own page says, or the last it said. */
  async state(s: Session): Promise<State> {
    const child = s.child;
    if (s.port && !s.over)
      try {
        const r = await fetch(`http://127.0.0.1:${s.port}/state`, { signal: AbortSignal.timeout(20_000) });
        if (r.ok && s.child === child) s.last = (await r.json()) as State;
      } catch {
        /* busy, or just ended: the last one will do */
      }
    if (s.child && !s.last.loading && s.port) {
      if (s.ready !== s.part) {
        // it is where it was, so what it went on from can go
        for (let part = s.ready ?? 1; part < s.part; part++)
          rmSync(this.folder(s, part), { recursive: true, force: true });
        s.ready = s.part;
        this.keep(s);
      }
      if (s.line) s.last = { ...s.last, spent: s.spent, limit: s.limit };
      else if (s.last.spent !== undefined) {
        s.spent = s.before! + s.last.spent;
        if (s.code) this.o.codes.use(s.code, s.id, s.spent);
      }
    }
    const last = s.child && !s.last.loading ? { ...s.last, spent: s.spent, limit: s.limit } : s.last; // of the whole session, however often it was put away
    return s.over
      ? { ...last, loading: false, busy: false, over: s.over }
      : {
          ...last,
          ...(last.loading && s.part === 1 ? { goal: s.at } : {}),
          ...(s.trouble && Date.now() - s.trouble.at < 300_000 ? { trouble: s.trouble.what } : {}),
        };
  }

  /** Stops everyone whose money has run out, and puts away sessions nobody is looking at. */
  private async check() {
    for (const s of this.all.values()) {
      const away = Date.now() - s.seenAt;
      if (!s.child) {
        if (away > KEEP) this.forget(s);
        continue;
      }
      if (s.over) continue;
      if (this.gateway.ranOut(s.line ?? "")) {
        this.end(s, "You have reached the spending limit.");
        await this.sleep(s);
        continue;
      } // or everyone would keep asking
      const st = await this.state(s);
      if (!s.child || st.loading) continue;
      if (st.busy && (!this.canPlay(s) || away > AWAY || Date.now() - s.openAt > (this.o.closedMs ?? CLOSED)))
        await this.post(s, "stop");
      else if (!st.busy && away > IDLE) {
        if (s.line || s.code) await this.sleep(s);
      }
    }
  }

  private forget(s: Session) {
    this.all.delete(s.id);
    for (const f of readdirSync("runs"))
      if (f.startsWith(`demo-${s.id}`)) rmSync(`runs/${f}`, { recursive: true, force: true });
  }

  private left(s: Session) {
    return Math.min(s.limit - s.spent, s.code ? this.o.codes.left(s.code) : Infinity);
  }

  /** True if there is money left to go on with. A code can be shared by several sessions. */
  canPlay(s: Session) {
    return this.left(s) > margin(s.limit);
  }

  private post(s: Session, path: string) {
    return fetch(`http://127.0.0.1:${s.port}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(20_000),
    }).catch(() => {});
  }

  /** Everyone's session is put away. */
  async close() {
    clearInterval(this.timer);
    await this.ready;
    await Promise.all([...this.all.values()].map(s => this.sleep(s)));
    this.gateway.close();
  }
}
