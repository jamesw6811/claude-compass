// Frank's page, for a person playing him: what they decide and write is what Frank did. The clock stands still while they
// do, and runs from when they press Play until someone needs Frank again. Meanwhile the page shows every agent at work.
import { existsSync, readFileSync } from "node:fs";
import { bodyOf, isLocal, listen } from "../http.js";
import { createServer, type Server } from "node:http";
import type { Sim } from "../engine/sim.js";
import { ownerUndo, forOwner, partOf } from "./initiatives.js";
import { frankPhone, needsFrank, personDoes, personWrites, reachable, whoPlaysFrank, type Reason } from "./person.js";
import { compare } from "./compare.js";
import { decideOpening, employed, ownerOf } from "../people/staffing.js";
import { ROLES } from "../config.js";
import type { Did } from "../agent/tape.js";
import { dowOfDay, stamp, TICKS_PER_DAY } from "../time.js";
import { companyPage, frankPage } from "../dashboard/pages.js";
import { appsOf, doing, liveAgents, trace } from "../dashboard/activity.js";

/** Positions waiting for the owner's yes: someone gave notice, or Claude proposed a hire. */
const hiringFor = (s: Sim) =>
  s.openings
    .filter(o => o.status === "proposed")
    .map(o => {
      const p = o.replaces ? s.person(o.replaces) : undefined,
        spec = ROLES[o.role];
      return {
        id: o.id,
        role: spec.title,
        why: p ? `${p.cfg.name} ${employed(p) ? "gave notice" : "has left"}.` : o.justification,
        takes: spec.fillDays,
        costs: spec.hireCost,
      };
    });

interface Money {
  spent: number;
  limit?: number;
}

/** How long Claude plays Frank before the clock stops: the end of a working day, of the week, or the whole run. */
type Until = "day" | "week" | "end";
interface Play {
  person: boolean;
  until?: Until;
  /** the clock stays stopped, and Compass answers what they wrote */ talk?: true;
}
/** Something to say to Compass, on a recommendation or project or directly. `part` is what they are replying to. */
interface Say {
  path?: undefined;
  id?: string;
  part?: string;
  text: string;
}
/** Anything else they did while Compass was working. */
interface Later {
  path: string;
  a: Record<string, unknown>;
}
/** What Compass starts on at once, with the clock still stopped. The rest it hears with the next thing it's told. */
const STARTS = ["delegate", "answer"];
const asked = (a: Record<string, unknown>): Play => ({
  person: a.as !== "claude",
  until: a.until === "day" || a.until === "week" ? a.until : "end",
});
interface PageOptions {
  run: string;
  replay: () => unknown;
  decided?: () => void;
  money?: () => Money;
  /** a saved run is being played again first */ loading?: boolean;
  /** the replay of the run they took over from */ recorded?: string;
  /** keeps what they do, so they can go on after the program stopped */ kept?: SavedAnswers;
}
interface SavedAnswers {
  did(what: string, a: Record<string, unknown>): void;
  /** what they did next at this moment, when it is being played again */ next(): Did | undefined;
  replaying(): boolean;
  /** it has all been played again; from here on it's live */ live(): void;
}
const EVENING = 18 * 4; // ticks into a day

export class OwnerPage {
  busy = true;
  port = 0;
  private loading: boolean;
  private starting = false;
  private stopping = false;
  private why = "";
  private because: Reason[] = []; // who needs him, when that is why the clock stopped
  private until?: number;
  private since = Date.now();
  private returned = false;
  talking = false; // Compass is answering in a chat, with the clock stopped
  private queue: (Say | Later)[] = []; // written while it was answering
  private trouble = "";
  chatted = false; // they wrote something that wants an answer, and didn't only decide
  private seen = new Set<string>(); // what he has left for later
  private wroteCompass = false; // whether Compass has a message from him
  private from?: number; // when they took over, in minutes
  private waiting?: (next: Play) => void;
  private server!: Server;

  private constructor(
    private sim: Sim,
    private o: PageOptions,
  ) {
    this.loading = !!o.loading;
  }

  static async open(sim: Sim, port: number, o: PageOptions) {
    const p = new OwnerPage(sim, o);
    p.server = createServer(async (req, res) => {
      const send = (code: number, body: unknown, type = "application/json") =>
        res
          .writeHead(code, { "content-type": type, "cache-control": "no-store" })
          .end(typeof body === "string" ? body : JSON.stringify(body));
      const host = req.headers.host ?? "",
        path = (req.url ?? "/").split("?")[0],
        html = "text/html; charset=utf-8";
      if (!isLocal(host)) return send(403, { error: "local only" });
      try {
        if (req.method === "GET") {
          if (path === "/") return send(200, frankPage(), html);
          if (path === "/state") return send(200, p.state());
          if (path === "/compare")
            return p.comparable()
              ? send(200, compare(o.replay() as never, JSON.parse(readFileSync(o.recorded!, "utf8")), p.from!))
              : send(404, { error: "There's nothing to compare yet." });
          if (path === "/company/") return send(200, companyPage(), html);
          if (path === "/company/runs") return send(200, [{ id: "live", at: sim.t * 1000 + sim.toolCalls.length + 1 }]);
          if (path === "/company/run/live") return send(200, o.replay());
          if (path === "/company/apps/live" && existsSync(`runs/${o.run}/save/journal.jsonl`))
            return send(200, appsOf(`runs/${o.run}`));
          const seen = /^\/(?:company\/)?agents\/[^/]+(?:\/([^/]+))?$/.exec(path),
            found =
              seen && existsSync(`runs/${o.run}/save/journal.jsonl`)
                ? seen[1]
                  ? trace(`runs/${o.run}`, decodeURIComponent(seen[1]))
                  : p.agents()
                : undefined;
          return found ? send(200, found) : send(404, { error: "not found" });
        }
        if (
          req.method !== "POST" ||
          !req.headers["content-type"]?.startsWith("application/json") ||
          (req.headers.origin && req.headers.origin !== `http://${host}`)
        )
          return send(404, { error: "not found" });
        const body = await bodyOf(req, 50_000);
        if (!body) return send(413, { error: "too long" });
        const a = JSON.parse(body.toString());
        if (path === "/stop") {
          if (p.busy && !p.loading) p.stopping = true;
          return send(200, p.state());
        }
        if (!["/play", "/act", "/undo", "/message", "/say", "/talk"].includes(path))
          return send(404, { error: "not found" });
        const chat = path === "/say" || path === "/talk";
        if (chat && sim.inHistory) return send(409, { error: "Compass hasn't started work yet." });
        if (chat && p.broke())
          return send(409, { error: "You have reached the spending limit, so Compass can't answer." });
        if (path === "/say" && p.talking) {
          p.queue.push(p.sayable(a));
          return send(200, p.state());
        }
        if (p.talking && (path === "/act" || path === "/message")) {
          p.later({ path, a });
          return send(200, p.state());
        }
        if (p.busy || !p.waiting)
          return send(409, {
            error: p.talking
              ? "Compass is still working on its answer. You can do this when it has finished."
              : "Simulated time is running. Press Stop first.",
          });
        p.trouble = "";
        if (path === "/play") {
          if (p.broke())
            return send(409, { error: "You have reached the spending limit, so simulated time can't continue." });
          const go = p.waiting;
          p.waiting = undefined;
          p.busy = true;
          o.kept?.did(path, a);
          go(asked(a));
        } else if (chat) {
          if (path === "/say") p.say(p.sayable(a));
          if (!p.said()) return send(409, { error: "Compass has already answered." });
          p.talk();
        } else {
          p.does(path, a);
          o.kept?.did(path, a);
          if (path === "/act" && STARTS.includes(a.do) && !p.broke()) p.talk();
        }
        send(200, p.state());
      } catch (e) {
        send(400, { error: (e as Error).message });
      }
    });
    p.port = await listen(p.server, port);
    return p;
  }

  private does(what: string, a: any) {
    if (what === "/undo") ownerUndo(this.sim);
    else if (what === "/message") {
      personWrites(this.sim, String(a.to), String(a.text ?? ""));
      if (a.to === this.sim.ai || this.sim.namesAI(String(a.text ?? ""))) this.wroteCompass = true;
    } else if (a.do === "hiring") decideOpening(this.sim, String(a.id), a.yes === true);
    else personDoes(this.sim, a);
  }

  /** Lets Compass deal with what they said, while the clock stays stopped. */
  private talk() {
    const go = this.waiting!;
    this.waiting = undefined;
    this.busy = this.talking = true;
    this.o.kept?.did("/talk", {});
    go({ person: true, talk: true });
  }

  private later(x: Later) {
    const i = this.sim.initiatives.find(x2 => x2.id === x.a.id);
    if (x.a.do === "delegate" && i && x.a.version !== i.version)
      throw new Error(`This changed since you opened it. Read version ${i.version} first.`);
    this.queue.push(x);
  }

  private sayable(a: any): Say {
    const text = String(a.text ?? "").trim();
    if (!text) throw new Error("Write a message first.");
    if (text.length > 2000) throw new Error("That message is too long.");
    if (a.id === undefined) return { text };
    const i = this.sim.initiatives.find(x => x.id === a.id);
    if (!i) throw new Error("That recommendation isn't there.");
    const part = String(a.part ?? "all");
    partOf(i, part);
    return { id: i.id, part, text };
  }

  /** Their message in a chat, as if they had sent it any other way. */
  private say({ id, part, text }: Say) {
    const [what, a] = id ? ["/act", { do: "comment", id, part, text }] : ["/message", { to: this.sim.ai, text }];
    this.does(what as string, a);
    this.o.kept?.did(what as string, a as Record<string, unknown>);
  }

  /** Compass has come back from a chat, or never got the message. */
  answered(ok: boolean) {
    if (this.talking && !ok)
      this.trouble = "Compass stopped before it finished. Send another message to continue the conversation.";
  }

  private money(): Money {
    return this.loading ? { spent: 0 } : (this.o.money?.() ?? { spent: 0 });
  } // the saved part was paid for already

  private broke() {
    const { spent, limit } = this.money();
    return limit !== undefined && limit - spent < 0.05;
  }

  /** Nobody is at work while the clock stands still. */
  private agents() {
    const l = liveAgents(`runs/${this.o.run}`);
    return this.busy
      ? l
      : { ...l, playing: false, agents: l.agents.map(a => (a.state === "working" ? { ...a, state: "idle" } : a)) };
  }

  private state() {
    const s = this.sim,
      people = [...s.people.values()],
      first = (p: (typeof people)[number]) => p.cfg.name.split(" ")[0];
    return {
      run: this.o.run,
      now: s.now,
      mode: "live",
      joined: !s.inHistory,
      joins: stamp(s.joinTick),
      loading: this.loading,
      busy: this.busy,
      stopping: this.stopping,
      talking: this.talking,
      doing: this.talking ? doing(`runs/${this.o.run}`) : undefined,
      queued: this.queue.map(x =>
        x.path !== undefined
          ? { act: true, id: x.a.id, to: x.a.to, text: x.a.text }
          : { id: x.id, part: x.part, text: x.text },
      ),
      chatTrouble: this.trouble || undefined,
      unanswered: this.unanswered(),
      why: this.why,
      because: this.because,
      since: this.since,
      person: s.ownerIsPerson || this.loading,
      initiatives: this.loading ? [] : s.initiatives.map(forOwner),
      hiring: this.loading ? [] : hiringFor(s),
      undo: s.ownerUndo?.did,
      said: this.said(),
      people: Object.fromEntries(people.map(p => [p.id, first(p)])),
      vans: Object.fromEntries(people.filter(p => p.cfg.truckId).map(p => [p.cfg.truckId, `${first(p)}'s van`])),
      owner: ownerOf(s).id,
      ai: s.ai,
      messages: this.loading ? [] : frankPhone(s),
      to: reachable(s),
      comparable: this.comparable(),
      ...this.money(),
    };
  }

  /** Time has gone on since they took over from a recording. */
  private comparable() {
    return this.from !== undefined && !!this.o.recorded && existsSync(this.o.recorded) && this.sim.t * 15 > this.from;
  }

  /** Have they written to Compass in a chat without an answer yet? */
  private unanswered() {
    return this.wroteCompass || this.sim.ownerSaid.slice(this.sim.ownerHeard).some(e => e.about);
  }

  /** Is there something from Frank that Compass hasn't heard yet? */
  private said() {
    return this.wroteCompass || this.sim.ownerSaid.slice(this.sim.ownerHeard).some(e => !e.who);
  }

  /** The person takes over here. What they did since may still have to be played again. */
  begin() {
    this.loading = !!this.o.kept?.replaying();
    this.from = this.sim.t * 15;
    this.starting = true;
    whoPlaysFrank(this.sim, true);
  }

  /** They are back where they were when the program stopped. The clock waits for them. */
  back() {
    this.loading = false;
    this.stopping = this.returned = true;
  }

  /** Stops the clock if someone needs Frank, until the person presses Play. True if they said something Compass should answer first. */
  async hold(): Promise<boolean> {
    const s = this.sim,
      fresh = [...needsFrank(s)].filter(([k]) => !this.seen.has(k)),
      kept = this.o.kept;
    let next: Play | undefined,
      done = kept?.next(); // what the person did here in the saved part, one step at a time
    if (!done && kept?.replaying()) return false;
    const chatted = this.talking;
    this.talking = false;
    while (done) {
      if (done.what === "/play") next = asked(done.with);
      else if (done.what === "/talk") next = { person: true, talk: true };
      else this.does(done.what, done.with);
      if (!next && !kept!.replaying()) {
        kept!.live();
        this.back();
      }
      done = next ? undefined : kept!.next();
    }
    if (!next && this.queue.length) {
      for (const x of this.queue.splice(0))
        try {
          if (x.path === undefined) this.say(x);
          else {
            this.does(x.path, x.a);
            kept?.did(x.path, x.a);
          }
        } catch (e) {
          if (x.path === undefined)
            this.say({ ...x, part: "all" }); // what they were replying to has gone
          else this.trouble = `One of your answers no longer applies. ${(e as Error).message}`;
        }
      if (this.said() && !this.broke()) {
        kept?.did("/talk", {});
        next = { person: true, talk: true };
      }
    }
    if (next) this.why = "";
    else if (this.broke()) this.why = "You have reached the spending limit.";
    else if (chatted && !this.returned) this.why = "";
    else if (this.starting)
      this.why = s.inHistory
        ? `Compass starts work on ${new Date(`${stamp(s.joinTick).slice(0, 10)}T12:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}. Until then, you can send messages to the employees and press Play to start simulated time.`
        : "Answer Compass's recommendations and send messages, then press Play to start simulated time. You don't have to answer everything now.";
    else if (this.stopping) this.why = this.returned ? "You're back where you left off." : "";
    else if (this.until !== undefined && s.t >= this.until)
      this.why = "Claude played Frank until now. You can take over again, or let Claude continue.";
    else if (s.ownerIsPerson && fresh.length) {
      this.because = fresh.map(([, r]) => r);
      this.why = `${this.because.map(r => r.what).join(". ")}.`;
    } else return false;
    this.starting = this.stopping = this.returned = this.busy = false;
    this.until = undefined;
    next ??= await new Promise<Play>(go => {
      this.waiting = go;
    });
    const told = this.said();
    this.chatted = this.unanswered();
    this.busy = true;
    this.talking = !!next.talk;
    if (!next.talk) for (const k of needsFrank(s).keys()) this.seen.add(k); // what he leaves unanswered doesn't stop the clock again
    this.wroteCompass = false;
    s.ownerUndo = undefined;
    this.o.decided?.();
    if (!next.talk) this.since = Date.now();
    this.why = "";
    this.because = [];
    whoPlaysFrank(s, next.person);
    if (!next.person && next.until !== "end") {
      let day = s.t % TICKS_PER_DAY < EVENING ? s.day : s.day + 1;
      if (next.until === "week") while (dowOfDay(day) !== 4) day++;
      this.until = day * TICKS_PER_DAY + EVENING;
    }
    return told;
  }

  close() {
    return new Promise<void>(r => {
      this.server.closeAllConnections();
      this.server.close(() => r());
    });
  }
}
