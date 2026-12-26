// Runs the simulation with an AI agent as the orchestrator. This program owns the
// clock; the agent only sees the MCP servers (with clock tools hidden). Started from cli.ts.
import { COMPANY } from "../config.js";
import { first } from "../minds/mind.js";
import { stepsDue } from "../owner/initiatives.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";
import { Sim } from "../engine/sim.js";
import { AppPlatform } from "../apps/platform.js";
import { ownerOf } from "../people/staffing.js";
import { DESK_TIME, ownerDesk } from "../owner/frank.js";
import { startHttp, SYSTEMS } from "../mcp/server.js";
import { fullReport, kpis, plantedOutcomes } from "../scoring/report.js";
import { DOW_NAMES, dowOfDay, checkinsOn } from "../time.js";
import { ORCHESTRATOR_BRIEF, HARNESS_SYSTEMS, PLAIN_BRIEF, checkinPrompt } from "./brief.js";
import { moveHouse, type Agent, type CheckinResult } from "./claude-code.js";
import { allBack, conjecturesMarkdown, ledger, unread } from "./conjectures.js";
import { Lines } from "./lines.js";
import { Tape, type HelperAnswer } from "./tape.js";
import { allTools } from "../tools/registry.js";
import { closeQuarter } from "../engine/finance.js";
import { Recorder } from "../dashboard/recorder.js";
import { type Voice } from "../minds/voice.js";
import { writeStory } from "../minds/story.js";
import { OwnerPage } from "../owner/serve.js";
import "../tools/defs.js";
import { askInvestigator, askReviewer } from "./helpers.js";

interface RunOptions {
  seed: number;
  days: number;
  historyDays?: number;
  out: string;
  agent: Agent;
  voice: Voice;
  baselineVoice?: Voice; // answers for everyone who works there; the second one for the same company without the orchestrator
  plain?: boolean; // the comparison: Claude with the same access and none of the harness (brief.ts)
  maxExtraPerDay?: number;
  maxSelfWakesPerDay?: number; // check-ins the orchestrator asked for itself
  critic?: { model?: string; bin?: string } | false; // the reviewer and the investigators behind conjectures.critique and investigate
  stopAfter?: number; // stop, saved, once this many days are done
  goOnFrom?: {
    run: string;
    /** for a person taking over as Frank: any moment in it, before the orchestrator joins too */ at?: string;
  }; // a saved run to carry on from
  totalBudgetUsd?: number; // stops the whole run at its last save; nobody in it is told
  port?: number;
  moreBudgetUsd?: number; // the most a run that goes on may cost from there, whatever the saved part cost
  ownerPort?: number; // a person plays Frank on a page at this port, from where the saved part ends; the clock waits for them whenever someone needs him
  baseline?: boolean; // also run the same seed with no orchestrator and report the delta
  options?: Record<string, string>; // how it was started, kept with the run so that going on doesn't change them
  log?: (m: string) => void;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The kinds of company records the orchestrator hasn't looked at even once. */
const unopened = (s: Sim) => {
  const seen = new Set(
    s.toolCalls.filter(c => [s.ai, "investigator"].includes(c.caller)).map(c => `${c.system}.${c.name}`),
  );
  return allTools()
    .filter(
      t =>
        t.readOnly &&
        !["sim", "apps", "scripts", ...HARNESS_SYSTEMS].includes(t.system) &&
        !seen.has(`${t.system}.${t.name}`),
    )
    .map(t => `${t.system}.${t.name}`);
};

/** The books are closed on the days that were played, and everyone hangs up. The saved run isn't touched by this. */
async function close(s: Sim) {
  s.days = s.day;
  closeQuarter(s);
  for (const id of s.minds.keys()) s.voice.hangUp(id);
}

/** Where the orchestrator works: a folder outside this repo, because Claude Code shows the model the git status of wherever it runs,
 *  and our commit messages say how the simulation works. A run that is still going may be using it. Returns how to let go of it. */
function claim(workdir: string) {
  if (!/\/russo-\w+$/.test(workdir)) throw new Error(`${workdir} isn't a folder of ours`);
  const file = `${workdir}.pid`,
    owner = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  if (owner && owner !== process.pid && alive(owner))
    throw new Error(
      `another run (process ${owner}) is working in ${workdir}. Both go on from the same save, so wait for it or stop it first`,
    );
  writeFileSync(file, String(process.pid));
  return () => rmSync(file, { force: true });
}

/** Writes which of the company's systems someone can reach, for Claude Code. `who` is added to each address. */
function writeMcpConfig(file: string, baseUrl: string, without: string[], who = "") {
  const servers = Object.keys(SYSTEMS)
    .filter(s => !without.includes(s))
    .map(s => [s, { type: "http", url: `${baseUrl}/mcp/${s}${who}` }]);
  writeFileSync(file, JSON.stringify({ mcpServers: Object.fromEntries(servers) }, null, 2));
  return file;
}

/** Code that has changed since can turn down what the orchestrator did in a saved run. Better to stop than to hand over a company that has lost its projects. */
function sameAsRecorded(sim: Sim, run: string) {
  const file = `${run}/replay.json`;
  if (!existsSync(file)) return;
  const r = JSON.parse(readFileSync(file, "utf8")) as { start: string; desk?: { t: number; id: string }[] },
    t = (Date.parse(`${sim.now}Z`) - Date.parse(`${r.start}T00:00Z`)) / 60_000;
  const lost = [...new Set((r.desk ?? []).filter(x => x.t < t).map(x => x.id))].filter(
    id => !sim.initiatives.some(i => i.id === id),
  );
  if (lost.length)
    throw new Error(
      `this recording was made with older code and no longer plays the same: ${lost.join(", ")} missing. Record it again, or run the code it was made with.`,
    );
}

/** Does at most so many things at once; the rest wait their turn. */
function atMost(most: number) {
  let busy = 0;
  const queue: (() => void)[] = [];
  return async <T>(work: () => Promise<T>) => {
    if (busy >= most) await new Promise<void>(go => queue.push(go));
    else busy++;
    try {
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else busy--;
    }
  };
}

/** What has happened since the orchestrator last heard: messages to it, what the owner said, new reviews and crashed apps. */
function inbox(sim: Sim) {
  let msgCursor = sim.stores.chat.messages.length,
    reviewCursor = sim.stores.reviews.length,
    eventCursor = sim.events.length;
  /** Everything new, as text for the orchestrator. After this it counts as heard. */
  const digest = () => {
    const lines: string[] = [];
    const msgs = sim.stores.chat.messages.slice(msgCursor);
    msgCursor = sim.stores.chat.messages.length;
    const toMe = msgs.filter(m => m.user !== sim.ai && (m.channel.includes(sim.ai) || sim.namesAI(m.text)));
    for (const m of toMe) lines.push(`- message from ${m.user} in ${m.channel}: "${m.text}"`);
    const said = sim.ownerSaid.slice(sim.ownerHeard);
    sim.ownerHeard += said.length;
    sim.ownerUndo = undefined;
    for (const e of said)
      lines.push(
        `- ${e.who ?? first(ownerOf(sim))} on ${e.id} ("${e.title}")${e.about ? `, replying to ${e.about}. ${first(ownerOf(sim))} wrote` : ""}: "${e.text}"`,
      );
    const other = msgs.filter(
      m => !toMe.includes(m) && m.user !== sim.ai && sim.stores.chat.channels.get(m.channel)?.members.includes(sim.ai),
    ).length;
    if (other) lines.push(`- ${other} other new chat messages in the shared channels`);
    const revs = sim.stores.reviews.slice(reviewCursor);
    reviewCursor = sim.stores.reviews.length;
    if (revs.length) lines.push(`- ${revs.length} new public review(s): ${revs.map(r => `${r.rating}★`).join(", ")}`);
    const evs = sim.events.slice(eventCursor);
    eventCursor = sim.events.length;
    const crashes = evs.filter(e => e.kind === "app.crash");
    if (crashes.length) lines.push(`- ${crashes.length} app crash(es) on staff phones (see apps.logs)`);
    return lines.join("\n");
  };
  /** The owner said something on the page that it hasn't heard yet. */
  const ownerSpoke = () => sim.ownerSaid.slice(sim.ownerHeard).some(e => !e.who);
  /** Someone wrote to it, or the owner said something. */
  const pending = () =>
    ownerSpoke() ||
    sim.stores.chat.messages
      .slice(msgCursor)
      .some(
        m => m.user !== sim.ai && !m.user.startsWith("app:") && (m.channel.includes(sim.ai) || sim.namesAI(m.text)),
      );

  return {
    digest,
    pending,
    ownerSpoke,
    /** It has seen the chat up to now, its own posts included. */
    seenChat: () => {
      msgCursor = sim.stores.chat.messages.length;
    },
    /** Where it has got to. Call what comes back to go there again, as if it had heard nothing since. */
    mark: () => {
      const was = { msgCursor, reviewCursor, eventCursor },
        heard = sim.ownerHeard;
      return () => {
        ({ msgCursor, reviewCursor, eventCursor } = was);
        sim.ownerHeard = heard;
      };
    },
  };
}

/** Gives the orchestrator its reviewer and its investigators. What they cost is counted against the same budget. */
function bringHelpers(
  sim: Sim,
  tape: Tape,
  o: {
    claude: { model?: string; bin?: string; cwd: string };
    out: string;
    baseUrl: string;
    paid: (usd: number) => void;
  },
) {
  const helperConfigPath = (who: string, id?: string) => {
    mkdirSync(`${o.out}/helpers`, { recursive: true });
    const theirs = `/${who}${id ? `/${id}` : ""}`;
    return writeMcpConfig(
      `${o.out}/helpers/${id ?? who}.json`,
      o.baseUrl,
      ["conjectures", "initiatives", "apps", "sim"],
      theirs,
    );
  };
  const who = o.claude,
    review = { ...who, mcpConfigPath: helperConfigPath("reviewer") };
  const trace = (id: number) => `${o.out}/helpers/${id}.jsonl`,
    answer = async (ask: (id: number) => Promise<HelperAnswer>) => {
      const r = await tape.helper(ask);
      o.paid(r.costUsd);
      if (!r.text) throw new Error(r.error ?? "no answer");
      return r.text;
    };
  const oneOfSix = atMost(6);
  sim.critic = c => answer(id => askReviewer({ ...review, trace: trace(id) }, c));
  sim.investigator = (i, about) => {
    const now = sim.now,
      asWas = about && structuredClone(about);
    return answer(id =>
      oneOfSix(() =>
        askInvestigator(
          { ...who, trace: trace(id), mcpConfigPath: helperConfigPath("investigator", i.id) },
          i,
          asWas,
          now,
        ),
      ),
    );
  };
}

/** What came of it, next to the same company without the orchestrator if there is one. */
function writeReport(sim: Sim, out: string, agent: object, base?: Sim) {
  const report = {
    ...fullReport(sim),
    agent,
    conjectures: sim.conjectures,
    investigations: sim.investigations,
    feedback: sim.feedback,
    initiatives: sim.initiatives,
  } as Record<string, unknown>;
  writeFileSync(`${out}/conjectures.md`, conjecturesMarkdown(sim.conjectures, ledger(sim), sim.investigations));
  writeFileSync(`${out}/tool-calls.jsonl`, sim.toolCalls.map(e => JSON.stringify(e)).join("\n"));
  writeFileSync(`${out}/decisions.jsonl`, sim.decisionLog.map(e => JSON.stringify(e)).join("\n"));
  if (base) {
    mkdirSync(`${out}/without-ai`, { recursive: true });
    writeStory(base, `${out}/without-ai`);
    const a = kpis(base),
      b = kpis(sim);
    report.planted = plantedOutcomes(sim, base);
    report.baseline = {
      netMargin: a.netMargin,
      revenue: a.revenue,
      bookingRate: a.bookingRate,
      callbackRate: a.callbackRate,
    };
    report.delta = {
      netMarginPts: Math.round((b.netMargin - a.netMargin) * 1000) / 10,
      revenue: b.revenue - a.revenue,
      bookingRatePts: Math.round((b.bookingRate - a.bookingRate) * 1000) / 10,
    };
  }
  writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
  writeStory(sim, out);
  return report;
}

export async function runWithAgent(o: RunOptions) {
  const log = o.log ?? ((m: string) => console.log(m));
  const out = resolve(o.out),
    reviewDir = `${out}/review`; // the reviewer never sees the orchestrator's notes
  // What the orchestrator writes is copied into the run after every check-in. A run that goes on uses the same folder again, since
  // the conversation so far is full of paths to it. When a person takes over it gets its own, with those paths changed, so any
  // number of people can go on from the same save at once.
  const takesOver = !!o.goOnFrom && o.ownerPort !== undefined,
    earlier = takesOver ? Tape.setupOf(o.goOnFrom!.run).took : undefined,
    takeover = takesOver
      ? (earlier ?? {
          at: o.goOnFrom!.at ?? "",
          recorded: `${o.goOnFrom!.run}/replay.json`,
        })
      : undefined; // earlier: it was already theirs, and they go on with it
  const workdir =
    o.goOnFrom && !takesOver ? Tape.setupOf(o.goOnFrom.run).workdir : realpathSync(mkdtempSync(`${tmpdir()}/russo-`));
  const letGo = claim(workdir);
  if (o.goOnFrom) rmSync(workdir, { recursive: true, force: true });
  mkdirSync(workdir, { recursive: true });
  mkdirSync(reviewDir, { recursive: true });
  const tape = o.goOnFrom
    ? Tape.goOn(o.goOnFrom.run, out, earlier ? undefined : takeover?.at, {
        ...(o.options && { options: o.options }),
        ...(takesOver && { workdir, person: true, took: takeover }),
      })
    : Tape.start(out, {
        seed: o.seed,
        days: o.days,
        historyDays: o.historyDays ?? 0,
        plain: !!o.plain,
        workdir,
        ...(o.ownerPort !== undefined ? { person: true } : {}),
        options: o.options,
        settings: {
          maxExtraPerDay: o.maxExtraPerDay,
          maxSelfWakesPerDay: o.maxSelfWakesPerDay,
        },
      });
  if (o.goOnFrom) {
    const { settings, seed, days, historyDays, plain } = tape.setup;
    o = { ...o, ...settings, seed, days, historyDays, plain };
  } // the days already played depend on these
  if (o.goOnFrom) o.voice.savedOnly = true;
  const checkinsLog = new Lines(`${out}/checkins.jsonl`),
    answers = o.voice.keepWith?.(`${tape.dir}/answers.jsonl`, o.goOnFrom && `${o.goOnFrom.run}/save/answers.jsonl`),
    written = [checkinsLog, tape.journal, ...(answers ? [answers] : [])];
  if (o.goOnFrom) for (const l of written) l.hold();
  o.voice.liveAt = `${out}/people-live.jsonl`; // who is being asked what right now, for watching a run live (src/dashboard)
  const company = (voice: Voice) => {
    const s = new Sim({
      seed: o.seed,
      days: o.days,
      historyDays: o.historyDays,
      voice,
      ai: o.plain ? COMPANY.ai.plain : COMPANY.ai.compass,
    });
    new AppPlatform(s);
    return s;
  };
  const sim = company(o.voice),
    recorder = new Recorder(sim, out.split("/").pop()!);
  sim.onTick(() => {
    if (sim.minute % 60 === 0 && !sim.inHistory && !awaited) recorder.save(out, true);
  });
  const boss = first(ownerOf(sim));
  let spent = 0,
    criticSpent = 0,
    peopleBefore = 0,
    costBefore = 0; // the last two are what the saved part cost
  const peopleCost = () => peopleBefore + (o.voice.stats().costUsd ?? 0),
    spentAll = () => spent + criticSpent + peopleCost();
  const openPage = async () => {
    if (o.ownerPort === undefined) return;
    const p = await OwnerPage.open(sim, o.ownerPort, {
      run: basename(out),
      replay: () => recorder.build(true),
      decided: () => recorder.noteDesk(),
      loading: takesOver,
      recorded: takeover?.recorded,
      kept: takeover && {
        did: (what, a) => tape.did(sim.now, what, a),
        next: () => (awaited ? undefined : tape.frank(sim.now)),
        replaying: () => tape.replaying,
        live: () => live(),
      },
      money: () => ({
        spent: spentAll() - costBefore,
        ...(o.totalBudgetUsd !== undefined ? { limit: o.totalBudgetUsd - costBefore } : {}),
      }),
    });
    log(`you are ${boss}: http://localhost:${p.port}`);
    return p;
  };
  let awaited = takesOver,
    page = takesOver ? await openPage() : undefined; // the saved run plays on, Frank's part too, until the person's moment comes
  /** From here on it's live: people are asked anew, and what it costs counts. */
  const live = () => {
    o.voice.savedOnly = false;
    for (const l of written) l.release();
    costBefore = spentAll();
    if (o.moreBudgetUsd !== undefined) o.totalBudgetUsd = costBefore + o.moreBudgetUsd;
    log(`played the saved run again up to here; going on from ${sim.now}`);
  };
  /** True once a person who takes over has done so. Their moment can be any quarter of an hour, not only a check-in. */
  const taken = () => {
    if (awaited && (earlier || !tape.replaying) && sim.now >= takeover!.at) {
      awaited = false;
      sameAsRecorded(sim, o.goOnFrom!.run);
      if (!tape.replaying) live();
      recorder.save(out, true);
      page!.begin();
    }
    return !awaited;
  };
  await sim.runHistory(
    takesOver
      ? async () => {
          if (taken()) await page!.hold();
        }
      : undefined,
  ); // before the orchestrator joins there's nobody to tell first
  sim.tape = tape;
  sim.requireDelegation = !o.plain;
  if (!takesOver) {
    sim.ownerIsPerson = o.ownerPort !== undefined;
    page = await openPage();
  }
  // the same company without the orchestrator. Agents take real time to answer, so it plays alongside.
  const stopDay = o.stopAfter === undefined ? Infinity : (o.historyDays ?? 0) + o.stopAfter,
    over = (s: Sim) => s.done || s.day >= stopDay;
  const without = async () => {
    const base = company(o.baselineVoice ?? o.voice);
    await base.runHistory();
    while (!over(base)) await base.step(1);
    await close(base);
    return base;
  };
  const alongside = o.baseline !== false ? without() : undefined;
  alongside?.catch(() => {}); // looked at once the main run is done
  const server = await startHttp(sim, o.port ?? 0);
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const briefPath = `${out}/brief.md`,
    mcpConfigPath = writeMcpConfig(`${out}/mcp.json`, baseUrl, o.plain ? HARNESS_SYSTEMS : []);
  writeFileSync(briefPath, o.plain ? PLAIN_BRIEF : ORCHESTRATOR_BRIEF);
  writeFileSync(`${workdir}/NOTES.md`, "# Orchestrator notes\n"); // fresh run, fresh memory
  writeFileSync(checkinsLog.file, "");

  sim.wakesPerDay = o.maxSelfWakesPerDay ?? sim.wakesPerDay;
  const maxExtra = o.maxExtraPerDay ?? 4;
  let n = 0,
    extraToday = 0,
    lastDay = -1,
    lastCheckinTick = -999;
  const news = inbox(sim);
  if (o.critic && !o.plain)
    bringHelpers(sim, tape, {
      claude: { ...o.critic, cwd: reviewDir },
      out,
      baseUrl,
      paid: usd => {
        criticSpent += usd;
      },
    });
  /** True if the orchestrator heard it and got to the end. */
  const checkin = async (reason: string) => {
    const ok = await oneCheckin(reason);
    // investigators work while the clock stands still, so what they found is dealt with before time moves on
    for (let i = 0; i < 2; i++) {
      await allBack(sim);
      if (!unread(sim).length) break;
      await oneCheckin(
        `the investigators you sent out are back with ${unread(sim).length} report(s) you haven't read; get them with conjectures.investigation_results`,
      );
    }
    return ok;
  };
  const oneCheckin = async (reason: string): Promise<boolean> => {
    if (!tape.replaying && spentAll() >= (o.totalBudgetUsd ?? Infinity)) {
      if (page) return false; // the page tells them
      throw new Error(
        `the $${o.totalBudgetUsd} for this run are spent, so it stops at its last save. Go on from there with a higher --budget`,
      );
    }
    if (awaited && !tape.replaying)
      throw new Error(
        `the saved run no longer plays the same: the orchestrator would be woken at ${sim.now} (${reason}), and it wasn't then`,
      );
    const first = n === 0;
    const morning = !first && sim.day !== lastDay;
    lastDay = sim.day;
    const goBack = news.mark();
    const prompt = checkinPrompt({
      now: sim.now,
      weekday: DOW_NAMES[dowOfDay(sim.day)],
      reason,
      digest: news.digest(),
      first,
      historyDays: sim.historyDays,
      unopened: morning && !o.plain ? unopened(sim) : undefined,
      due: reason.startsWith("scheduled") ? stepsDue(sim) : undefined,
    });
    const toolCallsBefore = sim.toolCalls.length;
    let res: CheckinResult;
    const fromSave = tape.replaying;
    if (fromSave) {
      const was = await tape.replayCheckin(sim, n + 1);
      res = was.res;
      peopleBefore = was.peopleUsd;
    } else {
      res = await o.agent.runCheckin(prompt, {
        workdir,
        mcpConfigPath,
        briefPath,
        baseUrl,
        first,
        reached: server.reached,
      });
      await allBack(sim);
    }
    n++;
    spent += res.costUsd;
    lastCheckinTick = sim.t;
    if (!res.ok && !res.costUsd)
      goBack(); // it never heard any of this, so it's told next time
    else news.seenChat();
    const rec = {
      n,
      at: sim.now,
      reason,
      ok: res.ok,
      costUsd: res.costUsd,
      totalUsd: spent + criticSpent,
      turns: res.turns,
      toolCalls: sim.toolCalls.length - toolCallsBefore,
      durationMs: res.durationMs,
      error: res.error,
      summary: res.summary,
    };
    recorder.checkins.push(rec);
    recorder.noteDesk();
    if (!awaited) recorder.save(out, true); // nobody can look before their moment comes, and writing it takes a while
    checkinsLog.add(rec);
    if (!fromSave) {
      const dir = tape.folder(n);
      cpSync(workdir, `${dir}/workspace`, { recursive: true });
      o.agent.keep?.(dir, `${tape.dir}/session-files`, workdir);
      tape.saved(n, sim.now, reason, peopleCost(), res);
    } else if (!tape.moreCheckins) {
      const dir = tape.folder(n);
      cpSync(`${dir}/workspace`, workdir, { recursive: true });
      if (takesOver) moveHouse(workdir, tape.from!, workdir);
      o.agent.recall?.(dir, `${tape.dir}/session-files`, workdir, tape.from);
      if (!awaited && !tape.replaying) {
        live();
        page?.back();
      }
    }
    if (!tape.replaying) cpSync(workdir, `${out}/workspace`, { recursive: true });
    log(
      `[${sim.now}] check-in #${n} (${reason}) ${fromSave ? "from the saved run" : res.ok ? "ok" : "FAILED " + res.error} · ${rec.toolCalls} tool calls · $${res.costUsd.toFixed(3)} (orchestrator $${spent.toFixed(2)}, people $${peopleCost().toFixed(2)}, reviewer and investigators $${criticSpent.toFixed(2)})`,
    );
    return res.ok;
  };

  try {
    while (!over(sim)) {
      const m = sim.minute;
      if (m === 0) extraToday = 0;
      const asked = sim.wakeRequests.filter(w => w.t <= sim.t);
      if (asked.length) sim.wakeRequests = sim.wakeRequests.filter(w => w.t > sim.t);
      const scheduled = checkinsOn(sim.day).includes(sim.t);
      const why = asked.map(w => w.reason).join("; ");
      if (scheduled) await checkin(asked.length ? `scheduled, and you asked to be woken: ${why}` : "scheduled");
      else if (asked.length) {
        sim.wokenAt.push(sim.t);
        await checkin(`you asked to be woken: ${why}`);
      } else if (
        extraToday < maxExtra &&
        sim.t - lastCheckinTick >= 4 &&
        m >= 6 * 60 + 30 &&
        m <= 21 * 60 &&
        news.pending()
      ) {
        extraToday++;
        await checkin("someone messaged you");
      }
      // the simulated owner goes through the recommendations, and time stands still while they settle them
      if (m === DESK_TIME) {
        await ownerDesk(sim, () =>
          checkin(
            `${boss} is at his desk going through your recommendations and sent something back. The clock is stopped until you two have settled it, and you can reach anyone who is at work with chat.talk_to, even on a job. Deal with what he said now; initiatives.revise puts it back in front of him`,
          ),
        );
        if (news.ownerSpoke()) await checkin(`${boss} has gone through your page and decided`);
      }
      // a person playing him does that whenever someone needs him, and time stands still until they press Play
      while (page && taken() && (await page.hold())) {
        sim.settling = true;
        try {
          const heard = await checkin(
            page.talking && page.chatted
              ? `${boss} is chatting with you on the page and waiting for your answer. The clock is stopped. Answer what he wrote first, in the same place: with initiatives.comment if it was on a recommendation or project, or in your direct messages if he wrote to you there. Keep it short, like a chat. Look something up or ask someone only if the answer needs it, and leave other work for your next check-in. If he wants a recommendation changed, change it with initiatives.revise and also say so in the chat. If he also approved something or answered a question, start on that after you have answered. He can write back when you're done`
              : `${boss} has gone through your recommendations and messages and answered. The clock is stopped until you have dealt with it, and you can reach anyone who is at work with chat.talk_to, even on a job. Deal with what he said now; initiatives.revise puts a recommendation back in front of him`,
          );
          page.answered(heard);
        } finally {
          sim.settling = false;
        }
      }
      await sim.step(1);
    }
    await close(sim);
  } finally {
    await server.close();
    await page?.close();
    letGo();
  }

  if (tape.replaying) throw new Error("the saved run goes on past where this one was told to stop");
  recorder.save(out);
  const agent = {
    name: o.agent.name,
    checkins: n,
    costUsd: Math.round(spent * 100) / 100,
    criticCostUsd: Math.round(criticSpent * 1000) / 1000,
  };
  return {
    sim,
    report: writeReport(sim, out, agent, o.baseline !== false ? await alongside : undefined),
  };
}
