// Checks on what the orchestrator has around it: investigators, code over the records, and runs that are saved and gone on with.
// Run: npm test (nothing here calls Claude)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CheckinContext } from "../src/agent/claude-code.js";
import { runWithAgent } from "../src/agent/run.js";
import { StubAgent } from "../src/agent/stub.js";
import { Tape } from "../src/agent/tape.js";
import { AppPlatform } from "../src/apps/platform.js";
import { Sim } from "../src/engine/sim.js";
import { ordinary, StandIn } from "../src/minds/stand-in.js";
import { ClaudeVoice } from "../src/minds/voice.js";
import { callTool, type Caller } from "../src/tools/registry.js";
import { check, finish } from "./harness.js";

{
  const s = new Sim({ seed: 7, days: 2, historyDays: 28, voice: new StandIn(undefined, true) });
  new AppPlatform(s);
  await s.runHistory();
  const me: Caller = { kind: "orchestrator" },
    sent: Caller = { kind: "helper", who: "investigator" },
    call = (sys: string, name: string, args: object, who: Caller = me) =>
      callTool(s, sys, name, args, who) as Promise<any>,
    no = (p: Promise<unknown>) =>
      p.then(
        () => "",
        e => String((e as Error).message),
      ),
    script = (source: string, who: Caller = me) => call("scripts", "run", { source }, who);
  const jobs = s.stores.fsm.jobs.size,
    counted = await script('return all("fsm.jpm_list_jobs").length;');
  check("a script goes through every page", counted.result === jobs && jobs > 100, `${counted.result} of ${jobs}`);
  check(
    "a script can only read the company's records",
    /can't be used/.test(
      await no(script('return call("chat.chat_postMessage", { channel: "C-general", text: "hi" });')),
    ) &&
      /can't be used/.test(await no(script('return call("conjectures.list");'))) &&
      /failed/.test(await no(script("return nothing.here;"))),
  );
  // its code can't get at this program, the files here or the real date
  const ways = [
    'call.constructor("return process")()',
    '(() => {}).constructor("return process")()',
    'globalThis.constructor.constructor("return process")()',
    '(() => { try { call("nope.nope"); } catch (e) { return e.constructor.constructor("return process")(); } })()',
    '(() => { let f; Error.prepareStackTrace = (_, x) => x; f = new Error("x").stack.map(c => c.getThis && c.getThis()).find(x => x && x.process); return f.process; })()',
    "process.version",
    'require("node:fs")',
    'eval("1")',
  ];
  const got = await Promise.all(
    ways.map(w =>
      script(`const p = ${w}; return "out: " + typeof p;`).then(
        r => String(r.result),
        () => "",
      ),
    ),
  );
  check(
    "a script can't get out of its box",
    (await script('const p = {}; return "out: " + typeof p;')).result === "out: object" &&
      got.every(g => !g || g === "out: undefined"),
    JSON.stringify(got),
  );
  const when = await script(
      "return [new Date().getFullYear(), Date.now() === new Date().getTime(), new Date(2020, 1, 1).getFullYear(), new Date() instanceof Date, Math.random()];",
    ),
    twice = await script(
      "return [new Date().getFullYear(), Date.now() === new Date().getTime(), new Date(2020, 1, 1).getFullYear(), new Date() instanceof Date, Math.random()];",
    );
  check(
    "in a script it's the simulation's time, and chance repeats",
    JSON.stringify(when) === JSON.stringify(twice) &&
      JSON.stringify(when.result.slice(0, 4)) === "[2027,true,2020,true]",
    JSON.stringify(when),
  );
  check(
    "a script may wait on itself, and one that never ends is stopped",
    (await script("return (async () => { await null; return 5; })();")).result === 5 &&
      /never comes/.test(await no(script("return new Promise(() => {});"))) &&
      /timed out/.test(await no(script("while (true) {}"))),
  );
  const app = (name: string, source: string, permissions: string[] = []) =>
    call("apps", "deploy", { name, description: "x", permissions, triggers: [], runsOn: ["every_hour"], source });
  await app(
    "late-fail",
    'export async function run(ctx) { await null; ctx.api.call("fsm.jpm_get_job", { id: "nope" }); }',
    ["fsm.jpm_get_job"],
  );
  await app(
    "counts",
    'let n = 0; export function run(ctx) { n++; ctx.state.set("n", (ctx.state.get("n") ?? 0) + 1); return n + " " + ctx.state.get("n") + " " + ctx.now.slice(0, 4); }',
  );
  await s.runUntil(x => x.minute === 9 * 60 + 15);
  const logs = (name: string) => s.apps!.apps.get(name)!.logs.map(l => l.message);
  check(
    "code that fails after waiting is a crash in its log, not the end of the run",
    s.apps!.apps.get("late-fail")!.usage.crashes >= 2 &&
      logs("late-fail").some(l => /crashed: Error: job nope/.test(l)),
    JSON.stringify(logs("late-fail")),
  );
  check(
    "an app keeps what it remembers from one run to the next",
    logs("counts").some(l => /: 2 2 2027/.test(l)),
    JSON.stringify(logs("counts")),
  );
  s.postChat("D-Compass-sal", "sal", "between us, pineapple");
  const found = { query: "pineapple" };
  check(
    "whoever it sends to look can't read its private chats or change anything",
    (await call("chat", "search_messages", found)).total === 1 &&
      (await call("chat", "search_messages", found, sent)).total === 0 &&
      (await script('return call("chat.search_messages", { query: "pineapple" }).total;', sent)).result === 0 &&
      /only look/.test(await no(call("chat", "chat_postMessage", { channel: "C-general", text: "hi" }, sent))),
  );
  const { id } = await call("conjectures", "propose", {
    statement: "Mondays are slower than other days",
    confidence: 0.4,
  });
  let now = 0,
    most = 0;
  s.investigator = async (i, about) => {
    most = Math.max(most, ++now);
    await new Promise(go => setTimeout(go, 20));
    now--;
    if (i.question.includes("break")) throw new Error("ran out of turns");
    return `Looked at ${about?.id ?? "everything"}.\nAnswer: ${about ? "not real" : "can’t tell from the records"}`;
  };
  const out = await call("conjectures", "investigate", {
      look_into: [
        { conjecture: id, question: "is it so on Mondays?" },
        { question: "read through all of the reviews" },
        { question: "please break on this one" },
      ],
    }),
    { back } = await call("conjectures", "investigation_results", {}),
    again = await call("conjectures", "investigation_results", {});
  check(
    "investigators work at the same time and each comes back once",
    out.sent.length === 3 &&
      most === 3 &&
      back.length === 3 &&
      back[0].answer === "not real" &&
      back[1].answer === "can't tell from the records" &&
      back[2].failed === "ran out of turns" &&
      !again.back.length,
    JSON.stringify(back),
  );
}

// a saved run goes on as if it had never stopped, from its end or from any check-in
{
  const dir = mkdtempSync(join(tmpdir(), "saved-")),
    bin = join(dir, "helper");
  writeFileSync(
    bin,
    `#!/usr/bin/env node\nconst t=Math.random()*60;setTimeout(()=>console.log(JSON.stringify({type:"result",subtype:"success",result:"Took "+t+"\\nAnswer: real",total_cost_usd:0.01})),t)`,
  );
  chmodSync(bin, 0o755);
  /** Talks, writes things down and sends people out, several at once, the way the real one does. */
  class Busy extends StubAgent {
    recalled = "";
    async runCheckin(prompt: string, ctx: CheckinContext) {
      const say = async (sys: string, name: string, args: object) => {
        const c = new Client({ name: "x", version: "0" });
        await c.connect(new StreamableHTTPClientTransport(new URL(`${ctx.baseUrl}/mcp/${sys}`)));
        await c.callTool({ name, arguments: args as Record<string, unknown> });
        await c.close();
      };
      this.checkins.push(prompt);
      await Promise.all([
        say("chat", "talk_to", { person: "priya", message: "How is it going?" }),
        say("chat", "chat_postMessage", { channel: "C-general", text: "Hello all" }),
        say("chat", "talk_to", { person: "denise", message: "Anything in your way?" }),
        say("fsm", "dispatch_board", {}),
        say("conjectures", "propose", { statement: "Something is off somewhere in here", confidence: 0.3 }),
      ]);
      await say("conjectures", "investigate", {
        look_into: [{ conjecture: "H1", question: "is it really so?" }, { question: "what else is there?" }],
      });
      if (this.checkins.length % 2)
        await Promise.all([
          say("conjectures", "investigation_results", {}),
          say("chat", "chat_postMessage", { channel: "C-general", text: "Waiting to hear" }),
        ]);
      writeFileSync(join(ctx.workdir, "mine.txt"), "x");
      return { ok: true, costUsd: 0.5, turns: 1, summary: "ok", durationMs: 1 };
    }
    keep() {}
    recall(d: string) {
      this.recalled = d;
    }
  }
  const go = async (name: string, o: object) => {
    const agent = new Busy(),
      r = await runWithAgent({
        seed: 11,
        days: 4,
        historyDays: 7,
        agent,
        voice: new StandIn(undefined, true),
        baseline: false,
        log: () => {},
        out: join(dir, name),
        critic: { bin },
        ...o,
      });
    return { sim: r.sim, agent, spent: (r.report.agent as { costUsd: number }).costUsd };
  };
  const life = (s: Sim) =>
      JSON.stringify([
        s.events,
        s.stores.chat.messages,
        s.conjectures,
        s.investigations,
        s.toolCalls,
        [...s.minds.values()].map(m => m.turns),
      ]),
    from = (run: string) => ({ run: join(dir, run) });
  const one = await go("one", { stopAfter: 1 }),
    more = await go("more", { stopAfter: 2, goOnFrom: from("one") });
  const [same, twice] = [
    await go("same", { stopAfter: 1, goOnFrom: from("one") }),
    await go("twice", { stopAfter: 2, goOnFrom: from("more") }),
  ];
  {
    const start = (...a: string[]) =>
        spawnSync("npx", ["tsx", "src/agent/cli.ts", "--agent", "stub", "--no-baseline", ...a], {
          encoding: "utf8",
        }),
      a = join(dir, "cli"),
      b = join(dir, "cli-on"),
      first = start(
        "--days",
        "3",
        "--history",
        "0",
        "--stop-after",
        "1",
        "--budget",
        "7",
        "--max-turns",
        "90",
        "--out",
        a,
      ),
      next = start("--continue", a, "--stop-after", "2", "--max-turns", "80", "--out", b),
      kept = existsSync(`${b}/save/setup.json`) && JSON.parse(readFileSync(`${b}/save/setup.json`, "utf8")).options;
    check(
      "going on keeps the options a run was started with, unless told otherwise",
      kept?.budget === "7" && kept["max-turns"] === "80",
      `${JSON.stringify(kept)} ${first.stderr.slice(-300)} ${next.stderr.slice(-300)}`,
    );
  }
  const ran = one.agent.checkins.length;
  check(
    "a saved run plays again exactly, without asking the orchestrator anything",
    ran >= 3 && same.agent.checkins.length === 0 && life(same.sim) === life(one.sim),
    `${ran} ${same.agent.checkins.length}`,
  );
  check(
    "it goes on from its end",
    more.sim.day === one.sim.day + 1 &&
      more.agent.checkins.length > 0 &&
      more.sim.conjectures.length > one.sim.conjectures.length &&
      more.spent > one.spent &&
      more.agent.recalled.endsWith(String(ran).padStart(3, "0")),
    more.agent.recalled,
  );
  check(
    "and a run that went on can be gone on from again",
    twice.agent.checkins.length === 0 && life(twice.sim) === life(more.sim),
  );
  {
    const lock = `${join(dir, "one")}`,
      w = `${Tape.setupOf(lock).workdir}.pid`;
    writeFileSync(w, String(process.ppid));
    const stopped = await go("clash", { stopAfter: 1, goOnFrom: from("one") }).then(
      () => "",
      e => String(e.message),
    );
    writeFileSync(w, "999999");
    const stale = await go("stale", { stopAfter: 1, goOnFrom: from("one") });
    check(
      "two runs can't work in the same folder, and one that died doesn't block the next",
      /is working in/.test(stopped) && life(stale.sim) === life(one.sim),
      stopped,
    );
  }
  {
    class Deaf extends Busy {
      deaf = true;
      async runCheckin(p: string, c: CheckinContext) {
        if (this.deaf && /message from priya/.test(p)) {
          this.deaf = false;
          this.checkins.push(`LOST ${p}`);
          return { ok: false, costUsd: 0, turns: 0, summary: "", durationMs: 1, error: "overloaded" };
        }
        return super.runCheckin(p, c);
      }
    }
    const agent = new Deaf(),
      r = await runWithAgent({
        seed: 11,
        days: 4,
        historyDays: 7,
        stopAfter: 1,
        agent,
        voice: new StandIn(
          (who, text, system) =>
            who === "priya" && /Hello all/.test(text)
              ? [{ tool: "message", to: "Compass", text: "Can you look at the Tuesday board?" }]
              : ordinary(who, text, system),
          true,
        ),
        baseline: false,
        log: () => {},
        out: join(dir, "deaf"),
        critic: { bin },
      }),
      lost = agent.checkins.find(p => p.startsWith("LOST"))!,
      next = agent.checkins[agent.checkins.indexOf(lost) + 1];
    check(
      "what a failed check-in would have told it is in the next one",
      !!r && !!lost && /look at the Tuesday board/.test(next),
      `${lost} | ${next}`.slice(0, 600),
    );
  }
  {
    const f = join(dir, "answers.jsonl"),
      asked = (v: InstanceType<typeof ClaudeVoice>, q: string) => v.converse("frank", "You are Frank.", [], q);
    writeFileSync(f, "");
    const h = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 16);
    writeFileSync(
      f,
      [
        ["old wording", "one"],
        ["same question", "two"],
      ]
        .map(([q, a]) => JSON.stringify({ who: "frank", h: h(q), a }))
        .join("\n"),
    );
    const v = new ClaudeVoice({ cacheDir: join(dir, "none") });
    v.savedOnly = true;
    v.keepWith(join(dir, "kept.jsonl"), f);
    check(
      "a saved run keeps its answers when a question is reworded",
      (await asked(v, "new wording")) === "one" && (await asked(v, "same question")) === "two",
    );
    const broke = await asked(new ClaudeVoice({ cacheDir: join(dir, "none"), budgetUsd: 0 }), "hello").then(
      () => "answered",
      e => String(e),
    );
    check(
      "nobody at the company is asked anything once their budget is used up",
      /budget of \$0 is used up/.test(broke),
      broke,
    );
  }
  check(
    "what investigators found is dealt with before time moves on",
    one.agent.checkins.some(p => p.includes("investigators you sent out are back")) &&
      one.sim.investigations.filter(i => i.report).length >= 4,
    `${one.agent.checkins.length} ${JSON.stringify(one.sim.investigations).slice(0, 600)}`,
  );
}
{
  // everyone uses the AI's own name in each version, and nothing before its first day depends on which one it is
  const told: Record<string, string[]> = {},
    runs: Record<string, any> = {};
  for (const plain of [false, true]) {
    const v = new StandIn(undefined, true),
      out = mkdtempSync(join(tmpdir(), "names-"));
    const { sim } = await runWithAgent({
      seed: 11,
      days: 2,
      historyDays: 7,
      plain,
      agent: new StubAgent(),
      voice: v,
      baseline: false,
      out,
      log: () => {},
    });
    told[sim.ai] = v.heard.map(h => `${h.id}: ${h.text}`);
    runs[sim.ai] = {
      sim,
      replay: JSON.parse(readFileSync(`${out}/replay.json`, "utf8")),
      report: readFileSync(`${out}/report.json`, "utf8"),
    };
  }
  const { Compass: a, Claude: b } = told,
    apart = a.findIndex((x, i) => x !== b[i]),
    named = (l: string[]) => l.findIndex(x => /Compass|Claude/i.test(x));
  check(
    "names: the month before is the same for both versions, word for word, and names neither",
    apart > 200 && named(a) >= apart && named(b) >= apart,
    `${apart} of ${a.length}: ${a[apart]?.slice(0, 200)} | ${b[apart]?.slice(0, 200)}`,
  );
  check(
    "names: afterwards people read about Compass in one version and Claude in the other",
    a.some(x => x.includes("started using Compass")) &&
      b.some(x => x.includes("started using Claude")) &&
      !a.some(x => /\bClaude\b/.test(x)) &&
      !b.some(x => /started using Compass|private, Compass|Compass \(the/.test(x)),
  );
  const systems = (x: string) => [...runs[x].sim.minds.values()].map((m: any) => `${m.id}: ${m.system}`).join("\n");
  check(
    "names: what each person is told about their job is the same for both, and names neither",
    systems("Compass") === systems("Claude") &&
      !/Compass|Claude|undefined/.test(systems("Compass")) &&
      systems("Compass").length > 11_000,
    String(systems("Compass").length),
  );
  const { sim, replay, report } = runs.Claude;
  check(
    "names: the records and the page's data carry the name too",
    replay.ai === "Claude" &&
      JSON.parse(report).ai === "Claude" &&
      sim.toolCalls.some((c: any) => c.caller === "Claude") &&
      !sim.toolCalls.some((c: any) => c.caller === "Compass") &&
      sim.namesAI("ask claude about it") &&
      sim.namesAI("@Claude can you look?") &&
      !sim.namesAI("Claudette called"),
  );
}

finish("orchestrator");
