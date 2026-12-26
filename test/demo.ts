// The demo: taking over as Frank from a saved run, several people at once, codes and keys. Asks Claude nothing.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ClaudeCodeAgent, moveHouse } from "../src/agent/claude-code.js";
import { runWithAgent } from "../src/agent/run.js";
import { StubAgent } from "../src/agent/stub.js";
import { Sandbox } from "../src/apps/sandbox.js";
import { codeForServer, Codes } from "../src/demo/codes.js";
import { Gateway } from "../src/demo/gateway.js";
import { STORIES, tell } from "../src/demo/moments.js";
import { unfit } from "../src/demo/packed.js";
import { demo } from "../src/demo/serve.js";
import { FULL, Sessions } from "../src/demo/sessions.js";
import { StandIn } from "../src/minds/stand-in.js";
import { check, finish } from "./harness.js";

/** Remove what a session left, which may be in several parts. */
const forget = (id: string) => {
  for (const f of readdirSync("runs"))
    if (f.startsWith(`demo-${id}`)) rmSync(`runs/${f}`, { recursive: true, force: true });
};

const dir = mkdtempSync(join(tmpdir(), "demo-")),
  week = "runs/test-demo-week";
rmSync(week, { recursive: true, force: true });
await runWithAgent({
  seed: 7,
  days: 8,
  historyDays: 7,
  stopAfter: 3,
  agent: new StubAgent(),
  voice: new StandIn(),
  baseline: false,
  log: () => {},
  out: week,
});

// codes
const codes = new Codes(join(dir, "codes.json")),
  code = codes.make("Reviewers", 100),
  hash = codes.find(code.toLowerCase().replaceAll("-", " "))!.hash;
codes.use(hash, "a", 30);
codes.use(hash, "b", 20);
codes.use(hash, "a", 45);
check(
  "a code covers every session on it, and only its fingerprint is kept",
  codes.left(hash) === 35 &&
    !readFileSync(join(dir, "codes.json"), "utf8").includes(code) &&
    codes.find("nope") === undefined,
  String(codes.left(hash)),
);

{
  const few = new Codes(join(dir, "few.json"), 60),
    one = few.find(few.make("One", 100))!.hash,
    two = few.find(few.make("Two", 100))!.hash;
  few.use(one, "a", 50);
  let refused = false;
  try {
    few.make("Three", 101);
  } catch {
    refused = true;
  }
  check(
    "all codes together stop at the total, and none can be made for more than $100",
    few.left(two) === 10 && few.left(one) === 10 && refused,
  );
}

{
  const there = new Codes(join(dir, "there.json"), 100),
    first = codeForServer("Reviewers", 80),
    second = codeForServer("Reviewers", 60);
  there.take(first.line);
  const known = there.find(first.code)!.hash;
  there.use(known, "a", 30);
  there.take(first.line); // as after a restart
  const kept = there.left(known);
  there.take(second.line);
  let refused = false;
  try {
    there.take("Reviewers:60:nonsense");
  } catch {
    refused = true;
  }
  check(
    "a server takes a code from its settings, which don't give it away, and a restart or a new code keeps what was used",
    !first.line.includes(first.code) &&
      kept === 50 &&
      !there.find(first.code) &&
      there.left(there.find(second.code)!.hash) === 30 &&
      refused,
    String(kept),
  );
}

// the way out to Claude
{
  const seen: { headers: any; body: string }[] = [];
  let slow = false;
  const claude = createServer(async (q, s) => {
    let body = "";
    for await (const c of q) body += c;
    seen.push({ headers: q.headers, body });
    s.writeHead(200, { "content-type": "text/event-stream" });
    s.write(
      `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 1000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_1h_input_tokens: 2000 }, output_tokens: 1 } } })}\n\n`,
    );
    if (slow) {
      for (let i = 0; i < 10; i++)
        s.write(`data: ${JSON.stringify({ type: "content_block_delta", delta: { text: "x".repeat(100) } })}\n\n`);
      return;
    }
    s.write(`data: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 1000 } })}\n\n`);
    s.end(`data: {"type":"message_stop"}\n\n`);
  });
  await new Promise<void>(go => claude.listen(0, "127.0.0.1", go));
  const g = await new Gateway(`http://127.0.0.1:${(claude.address() as { port: number }).port}`).open();
  let left = 5;
  const name = g.line({
      key: "the-real-key",
      left: () => left,
      spent: x => {
        left -= x;
      },
    }),
    url = g.urlOf(name);
  const ask = (u: string, body: object, signal?: AbortSignal) =>
    fetch(`${u}/v1/messages?beta=true`, {
      method: "POST",
      signal,
      headers: { "x-api-key": "whatever", authorization: "Bearer whatever", "anthropic-beta": "a,b" },
      body: JSON.stringify({ model: "claude-sonnet-5-6", max_tokens: 1000, ...body }),
    });
  const r = await ask(url, {});
  await r.text();
  const cost = (1000 * 2 + 2000 * 4 + 100_000 * 0.1 + 1000 * 10) / 1e6;
  check(
    "the key is added on the way out, and the answer is counted",
    r.status === 200 &&
      seen[0].headers["x-api-key"] === "the-real-key" &&
      !seen[0].headers.authorization &&
      seen[0].headers["anthropic-beta"] === "a,b" &&
      Math.abs(5 - left - cost) < 1e-9,
    `${5 - left} ${cost}`,
  );
  const n = seen.length,
    bad = [
      await ask(url.slice(0, -1) + (url.endsWith("0") ? "1" : "0"), {}),
      await ask(url, { model: "claude-opus-5-6" }),
      await ask(url, { tools: [{ type: "web_search_20260209" }] }),
      await ask(url, { speed: "fast" }),
      await fetch(`${url}/v1/files`),
    ].map(x => x.status);
  check(
    "only what the simulation needs gets through",
    bad.every(c => c === 400 || c === 404) && seen.length === n,
    bad.join(),
  );
  slow = true;
  const was = left,
    stop = new AbortController(),
    half = await ask(url, {}, stop.signal);
  await half.body!.getReader().read();
  stop.abort();
  for (let i = 0; i < 50 && left === was; i++) await new Promise(go => setTimeout(go, 20));
  check("an answer that is broken off is paid for too", left < was, `${left}`);
  slow = false;
  left = 0.005;
  const full = await ask(url, {});
  check(
    "a request that could go over the limit isn't sent",
    full.status === 403 && g.ranOut(name) && seen.length === n + 1,
    `${full.status}`,
  );
  // two sessions on one code: what one may still cost counts for the other, which waits and isn't ended
  left = 0.05;
  slow = true;
  const purse = { key: "k", shared: "code", left: () => left, spent: (x: number) => void (left -= x) },
    [one, two] = [g.line(purse), g.line(purse)],
    hold = new AbortController(),
    first = await ask(g.urlOf(one), { max_tokens: 4000 }, hold.signal),
    second = await ask(g.urlOf(two), { max_tokens: 4000 });
  check(
    "sessions that share a code can't overshoot it together, and waiting doesn't end them",
    first.status === 200 && second.status === 429 && second.headers.get("x-should-retry") === "true" && !g.ranOut(two),
    `${first.status} ${second.status}`,
  );
  hold.abort();
  slow = false;
  left = 5;
  g.cut(name);
  check("a session that has ended can't ask anything", (await ask(url, {})).status === 404);
  g.close();
  claude.closeAllConnections();
  claude.close();
}

// the orchestrator's code can't get out
{
  const tries = {
    "running out of stack":
      "const dig = () => { try { dig(); } catch (e) { out(e); } try { ctx.api.call('x', {}); } catch (e) { out(e); } }; dig();",
    "an import": "import('fs').catch(out);",
    "an import with a gap": "import/* */ ('fs').catch(out);",
    "a refused call": "try { ctx.api.call('no', {}); } catch (e) { out(e); }",
    "the frames of an error":
      "Error.prepareStackTrace = (_, f) => { for (const x of f) for (const y of [x, x.getThis?.(), x.getFunction?.()]) out(y); return ''; }; try { ctx.api.call('no', {}); } catch (e) { e.stack; }",
  };
  for (const [what, code] of Object.entries(tries)) {
    let got = "";
    try {
      const box = new Sandbox({
        file: "a.js",
        now: () => "2027-02-01T08:15",
        random: () => 0.5,
        prelude: `return (ctx) => [{ api: { call: (t, a) => host("call", t, a) } }]`,
        host: (_, a) => {
          if (a[0] === "no") throw new Error("no");
          return 1;
        },
      });
      box.load(
        `let found = "", out = e => { try { if (e.constructor.constructor("return process")().env) found = "out"; } catch {} }; exports.run = ctx => { ${code} }; exports.found = () => found;`,
        500,
      );
      box.call("run", [{}], 3000);
      got = String(box.call("found", [], 100));
    } catch {
      /* refused */
    }
    check(`code can't get out by ${what}`, got === "", got);
  }
  const forever = "{ get() { for (;;); }, getPrototypeOf() { for (;;); } }";
  for (const [what, code] of Object.entries({
    "while loading": `throw new Proxy({}, ${forever});`,
    "in a message": "throw { get message() { for (;;); } };",
    "when called": `exports.run = () => { throw new Proxy({}, ${forever}); };`,
    "in a promise": `exports.run = () => { Promise.reject(new Error("nobody waits")); throw new Error("stopped"); };`,
  })) {
    const began = Date.now(),
      box = new Sandbox({ file: "a.js", now: () => "", random: () => 0, prelude: "return () => []", host: () => 1 });
    let threw = false;
    try {
      box.load(code, 200);
      box.call("run", [], 200);
    } catch {
      threw = true;
    }
    check(`code can't hang or stop us by what it throws ${what}`, threw && Date.now() - began < 2000);
  }
}

// a conversation moves to another folder, but what was thought in it stays word for word
{
  const from = `${dir}/russo-aaaaaa`,
    to = `${dir}/russo-bbbbbb`,
    kept = join(dir, "kept"),
    files = join(dir, "files"),
    projects = `${homedir()}/.claude/projects/${to.replace(/[^a-zA-Z0-9]/g, "-")}`;
  for (const d of [from, to, kept, files]) mkdirSync(d, { recursive: true });
  const old = "/somewhere/else/T/russo-aaaaaa",
    there = "/Users/x/.claude/projects/-somewhere-else-T-russo-aaaaaa";
  const thought = { type: "thinking", thinking: `look in ${from}`, signature: "s" };
  writeFileSync(
    join(kept, "session.json"),
    JSON.stringify({ id: "old", kept: { session: "old", lines: 2, files: 1 } }),
  );
  writeFileSync(
    join(kept, "session.jsonl"),
    [
      {
        sessionId: "old",
        cwd: from,
        also: [`${old}/NOTES.md`, `${there}/old/tool-results/1.txt`],
        message: { content: `see ${from}/NOTES.md` },
      },
      {
        sessionId: "old",
        cwd: from,
        message: { content: [thought, { type: "tool_use", input: { path: `${from}/NOTES.md` } }] },
      },
    ]
      .map(x => JSON.stringify(x))
      .join("\n") + "\n",
  );
  writeFileSync(join(files, "long.txt"), `from ${from}`);
  const a = new ClaudeCodeAgent();
  a.recall(kept, files, to, from);
  const args = a.args("x", {
      workdir: to,
      mcpConfigPath: "m",
      briefPath: "b",
      baseUrl: "",
      first: false,
    }),
    id = args[args.indexOf("--resume") + 1],
    [one, two] = readFileSync(`${projects}/${id}.jsonl`, "utf8")
      .trim()
      .split("\n")
      .map(l => JSON.parse(l));
  check(
    "a conversation goes on in another folder",
    one.cwd === to &&
      one.sessionId === id &&
      one.message.content === `see ${to}/NOTES.md` &&
      two.message.content[1].input.path === `${to}/NOTES.md` &&
      readFileSync(`${projects}/long.txt`, "utf8") === `from ${to}`,
  );
  check(
    "also from another computer",
    one.also[0] === `${to}/NOTES.md` && one.also[1] === `${projects}/old/tool-results/1.txt`,
    one.also.join(),
  );
  check("what was thought in it isn't touched", JSON.stringify(two.message.content[0]) === JSON.stringify(thought));
  rmSync(projects, { recursive: true, force: true });
  moveHouse(kept, "x", "x");
}

// the moments come from the recording, and what it doesn't have is left out
{
  const rec = JSON.parse(readFileSync(`${week}/replay.json`, "utf8")),
    title = rec.desk[0].state.title,
    app = rec.changes.find((c: any) => c.what.startsWith("App: ")),
    name = app.what.slice(5).replace(/ v\d+$/, ""),
    { stories, missing } = tell(rec, [
      {
        id: "x",
        title: "X",
        about: "",
        end: "It never happened.",
        moments: [
          { what: "asked", see: { project: title, when: "proposed" }, app: name },
          { what: "built", see: { change: app.what }, app: name },
          { what: "never", see: { project: "No such project", when: "active" } },
        ],
      },
      { id: "y", title: "Y", about: "", moments: [{ what: "never", see: { warning: "none" } }] },
      {
        id: "z",
        title: "Z",
        about: "",
        end: "Done.",
        moments: [{ what: "asked", see: { project: title, when: "proposed" } }],
      },
    ]);
  check(
    "only moments that are in the recording are shown, with the app that was on by then, and an ending only if it has them all",
    stories.length === 2 &&
      !stories[0].end &&
      stories[1].end === "Done." &&
      stories[0].moments.length === 2 &&
      stories[0].moments[0].view.t === rec.desk[0].t &&
      !stories[0].moments[0].app &&
      stories[0].moments[1].app?.version === 1 &&
      stories[0].moments[1].app.view.t === app.t &&
      missing.length === 3 &&
      new Set(STORIES.map(s => s.id)).size === STORIES.length,
    JSON.stringify({ stories, missing }),
  );
}

const had = new Set(readdirSync("runs"));
let d2: Awaited<ReturnType<typeof demo>> | undefined, d3: typeof d2;
const at = "2027-01-11T12:30",
  early = "2027-01-07T10:15",
  key = `sk-ant-${"x".repeat(30)}`;
const d = await demo({
  week,
  port: 0,
  codes: join(dir, "codes.json"),
  keyWorks: async k => k === key,
  sessions: { extra: ["--agent", "stub"], checkMs: 300 },
});
let base = `http://127.0.0.1:${d.port}`;
const post = async (path: string, body: unknown, headers = {}) => {
    const r = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    return { code: r.status, ...((await r.json()) as any) };
  },
  state = async (id: string) => (await (await fetch(`${base}/s/${id}/state`)).json()) as any;
const until = async (id: string, ok: (s: any) => boolean) => {
    for (let i = 0; i < 400; i++) {
      const s = await state(id);
      if (ok(s) || s.over) return s;
      await new Promise(go => setTimeout(go, 100));
    }
    throw new Error(`still waiting: ${JSON.stringify(await state(id)).slice(0, 400)}`);
  },
  still = (s: any) => !s.loading && !s.busy;
try {
  const get = async (p: string) => (await fetch(base + p)).status;
  {
    const shown = JSON.parse(readFileSync(`${week}/replay.json`, "utf8"))
        .changes.map((c: any) => c.what)
        .filter((w: string) => w.startsWith("App: ")),
      apps = (await (await fetch(`${base}/week/apps/test-demo-week`)).json()) as any[],
      { codeLines } = new Function(
        `${readFileSync("src/dashboard/shared.js", "utf8")}\n${readFileSync("src/dashboard/code.js", "utf8")}\nreturn { codeLines };`,
      )(),
      read = (l: string[]) =>
        l
          .join("\n")
          .replace(/<\/?i[^>]*>/g, "")
          .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)),
      nasty = 'const a = "<img src=x>"; // </script>\n/* two\nlines */ const r = x / 2 / `${a}\n`, p = /["/]/g;';
    check(
      "the code of every app version can be read, as text",
      shown.length > 0 &&
        apps.map(a => `App: ${a.name} v${a.version}`).join() === shown.join() &&
        [...apps.map(a => a.source), nasty].every(s => read(codeLines(s)) === s) &&
        !/<(?!\/?i\b)/.test(codeLines(nasty).join("")) &&
        codeLines(nasty).length === 4,
      JSON.stringify([shown, apps.map(a => `${a.name} v${a.version}`), codeLines(nasty)]),
    );
  }
  check(
    "anyone can read the documents and the recorded week",
    (await get("/")) === 200 &&
      (await get("/explainer")) === 200 &&
      (await get("/prediction")) === 200 &&
      (await get("/prediction.pdf")) === 200 &&
      (await get("/proposal")) === 200 &&
      (await get("/proposal.pdf")) === 200 &&
      (await get("/alternatives")) === 200 &&
      (await get("/alternatives.pdf")) === 200 &&
      (await get("/onboarding")) === 200 &&
      (await get("/company-map.webp")) === 200 &&
      (await get("/week/")) === 200 &&
      (await get("/week/run/test-demo-week")) === 200 &&
      (await get("/week/agents/test-demo-week")) === 200 &&
      (await get("/week/agents/test-demo-week/orchestrator")) === 200,
  );
  check(
    "taking over needs a code or a key that works",
    (await post("/take-over", { at, code: "AAAA-BBBB-CCCC" })).code === 400 &&
      (await post("/take-over", { at, key: `${key}y`, limit: 5 })).code === 400 &&
      (await post("/take-over", { at, key, limit: 0 })).code === 400 &&
      (await post("/take-over", { at, code }, { origin: "http://example.com" })).code === 404,
  );
  const [mine, theirs] = (
      await Promise.all([post("/take-over", { at, code }), post("/take-over", { at, key, limit: 5 })])
    ).map(r => r.id as string),
    [a, b] = await Promise.all([until(mine, still), until(theirs, still)]);
  check(
    "two people take over at the same moment, each with their own limit",
    a.now === at &&
      b.now === at &&
      a.person &&
      b.person &&
      a.initiatives.length > 0 &&
      a.limit.toFixed(2) === "35.00" &&
      b.limit.toFixed(2) === "5.00" &&
      a.spent === 0,
    `${a.now} ${b.now} ${a.limit} ${b.limit} ${a.over ?? ""}`,
  );
  const dirs = [mine, theirs].map(id => JSON.parse(readFileSync(`runs/demo-${id}/save/setup.json`, "utf8")).workdir);
  check(
    "each works in a folder of its own",
    new Set([...dirs, JSON.parse(readFileSync(`${week}/save/setup.json`, "utf8")).workdir]).size === 3 &&
      dirs.every(x => existsSync(x)),
  );
  {
    const { id } = await post("/take-over", { at: early, key, limit: 5 }),
      s = await until(id, still);
    check(
      "they can take over before Compass joins",
      s.now === early &&
        s.person &&
        !s.joined &&
        /Compass starts work on Monday, January 11/.test(s.why) &&
        !s.to.some((x: any) => x.id === "Compass"),
      `${s.now} ${s.why} ${s.over ?? ""}`,
    );
    await post(`/s/${id}/message`, { to: "priya", text: "How are the phones today?" });
    await post(`/s/${id}/play`, { as: "me" });
    const t = await until(id, still);
    check(
      "and Compass joins on its day",
      t.now >= early && !t.over && (t.joined || /answered you/.test(t.why)),
      `${t.now} ${t.why} ${t.over ?? ""}`,
    );
    if (!t.joined) {
      await post(`/s/${id}/play`, { as: "me" });
      const u = await until(id, still);
      check(
        "time runs on to Compass's first recommendation",
        u.joined && u.now >= "2027-01-11T07:00" && /Compass/.test(u.why),
        `${u.now} ${u.why} ${u.over ?? ""}`,
      );
    }
    const waits = await state(theirs);
    check(
      "a key has one session awake at a time, and the other says so",
      waits.loading && /in use in another session/.test(waits.trouble),
      JSON.stringify(waits.trouble),
    );
    await post(`/s/${id}/play`, { as: "claude", until: "end" });
    await until(id, x => !!x.over);
    check("and goes on where it was afterwards", (await until(theirs, still)).now === at);
    forget(id);
  }
  check(
    "a moment outside the recording is refused",
    (await post("/take-over", { at: "2027-01-01T00:00", key, limit: 5 })).code === 400 &&
      (await post("/take-over", { at: "2028-01-01T00:00", key, limit: 5 })).code === 400,
  );
  check(
    "the key is written nowhere",
    (() => {
      const files = readdirSync("runs", { recursive: true, withFileTypes: true })
        .filter(f => f.isFile() && `${f.parentPath}/${f.name}`.startsWith(`runs/demo-${theirs}`))
        .map(f => `${f.parentPath}/${f.name}`);
      return files.some(f => f.endsWith("/save/setup.json")) && !files.some(f => readFileSync(f, "utf8").includes(key));
    })(),
  );
  check("playing the saved days again isn't charged to the code", codes.left(hash) === 35, String(codes.left(hash)));
  const [it, other] = a.initiatives.filter((i: any) => i.stage === "proposed");
  {
    await post(`/s/${mine}/say`, { id: it.id, part: "solution", text: "What would this cost me?" });
    const s = await until(mine, x => still(x) && !x.unanswered),
      log = s.initiatives.find((i: any) => i.id === it.id).log;
    check(
      "they can chat with Compass while simulated time stays stopped",
      s.now === at &&
        s.person &&
        log.at(-1).by === "claude" &&
        log.at(-2).about.label === "the proposed solution" &&
        s.initiatives.find((i: any) => i.id === it.id).stage === "proposed",
      JSON.stringify(log.slice(-2)),
    );
    await post(`/s/${mine}/say`, { text: "And in general?" });
    const t = await until(mine, x => still(x) && !x.unanswered);
    check(
      "and write to it directly",
      t.now === at && t.messages.at(-1).from === "Compass" && t.messages.at(-2).text === "And in general?",
      JSON.stringify(t.messages.slice(-2)),
    );
  }
  const did = await post(`/s/${mine}/act`, { do: "delegate", id: it.id, version: it.version, text: "Weeknights only" }),
    wrote = await post(`/s/${mine}/message`, { to: "Compass", text: "What would it cost?" });
  check(
    "what one decides isn't in the other's company",
    did.initiatives.find((i: any) => i.id === it.id).stage === "active" &&
      (await state(theirs)).initiatives.find((i: any) => i.id === it.id).stage === "proposed" &&
      did.talking,
  );
  const started = await until(mine, x => still(x) && !x.said);
  check(
    "Compass starts on what they delegate at once, and gets what they write meanwhile",
    started.now === at &&
      started.initiatives.find((i: any) => i.id === it.id).log.some((e: any) => e.by === "claude") &&
      started.messages.some((m: any) => m.from === "frank" && m.text === "What would it cost?") &&
      !wrote.error,
  );
  await post(`/s/${mine}/act`, { do: "request_changes", id: other.id, text: "Start with half the crew" });
  const going = await post(`/s/${mine}/play`, { as: "me" }),
    late = await post(`/s/${mine}/act`, { do: "comment", id: it.id, text: "x" });
  check(
    "nothing can be decided while time runs",
    going.busy && (late.code === 409 || (late.code === 200 && !late.busy)),
    JSON.stringify(late).slice(0, 200),
  );
  const next = await until(mine, still);
  check(
    "it says where that is",
    next.because.every((r: any) => r.what && (r.with || r.id || /hiring/.test(r.what))) && next.because.length > 0,
    JSON.stringify([next.now, next.why, next.because]),
  );
  check(
    "time runs until someone needs Frank",
    !next.over && next.now >= at && /Compass (changed|wrote back|has a question|recommends|answered)/.test(next.why),
    `${next.now} ${next.why} ${next.over}`,
  );
  check(
    "Compass heard about it first",
    readFileSync(`runs/demo-${mine}/checkins.jsonl`, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(l => JSON.parse(l))
      .some(c => c.at === at && /gone through your recommendations/.test(c.reason)),
  );
  check(
    "the agents and the company's records can be watched",
    (await get(`/s/${mine}/agents/x`)) === 200 &&
      (await get(`/s/${mine}/company/`)) === 200 &&
      (await get(`/s/${mine}/company/run/live`)) === 200 &&
      (await get(`/s/${mine}/agents/x/orchestrator`)) === 200,
  );
  await post(`/s/${mine}/play`, { as: "claude", until: "day" });
  const evening = await until(mine, still);
  check(
    "Claude plays Frank to the end of the day and hands back",
    evening.now === `${next.now.slice(0, 10)}T18:00` && !evening.person && /Claude played Frank/.test(evening.why),
    `${evening.now} ${evening.why}`,
  );
  const c = (await (await fetch(`${base}/s/${mine}/compare`)).json()) as any,
    row = c.changed.find((r: any) => r.id === it.id);
  check(
    "it's compared with the recording up to the same moment",
    c.from === at &&
      c.to === evening.now &&
      row?.mine.answers.some((t: string) => /Weeknights only/.test(t)) &&
      !row.recorded.answers.some((t: string) => /Weeknights only/.test(t)) &&
      c.numbers.length === 3 &&
      !a.comparable,
    JSON.stringify(c).slice(0, 600),
  );
  await post(`/s/${mine}/play`, { as: "claude", until: "end" });
  await post(`/s/${mine}/stop`, {});
  const stopped = await until(mine, still);
  check("it can be stopped at any time", !stopped.over && stopped.now > evening.now, `${stopped.now} ${stopped.over}`);
  codes.use(hash, "elsewhere", 100);
  check(
    "a code that is used up stops everyone on it",
    (await post(`/s/${mine}/play`, { as: "me" })).code === 409 &&
      /spending limit, so Compass can't answer/.test((await post(`/s/${mine}/say`, { text: "Hello?" })).error) &&
      (await post("/take-over", { at, code })).code === 400,
  );
  await post(`/s/${theirs}/play`, { as: "claude", until: "end" });
  const end = await until(theirs, s => !!s.over);
  check(
    "it ends on its last day",
    end.over === "The simulation has reached its last day, so this session has ended.",
    end.over,
  );

  // the server stops and starts again
  {
    const again = codes.make("Again", 50);
    const [x, y] = await Promise.all([
      post("/take-over", { at, key, limit: 5 }),
      post("/take-over", { at, code: again }),
    ]).then(r => r.map(z => z.id as string));
    await Promise.all([until(x, still), until(y, still)]);
    const s0 = await state(y),
      p = s0.initiatives.find((i: any) => i.stage === "proposed");
    await post(`/s/${y}/act`, { do: "delegate", id: p.id, version: p.version, text: "Only on Tuesdays" });
    await until(y, still);
    await post(`/s/${y}/message`, { to: "priya", text: "Morning Priya" });
    await post(`/s/${y}/play`, { as: "claude", until: "day" });
    const s1 = await until(y, still);
    await post(`/s/${y}/play`, { as: "claude", until: "day" });
    const s2 = await until(y, still);
    await post(`/s/${y}/act`, { do: "comment", id: p.id, text: "Make it cheaper" });
    await post(`/s/${y}/message`, { to: "Compass", text: "Good work today" });
    await post(`/s/${y}/say`, { id: p.id, part: "all", text: "How is it going?" });
    const answered = await until(y, x => still(x) && !x.unanswered);
    await post(`/s/${y}/say`, { id: p.id, part: "all", text: "And next week?" });
    await until(y, x => still(x) && !x.unanswered);
    await d.close();
    // as if the server had stopped in the middle of the last answer
    const part = JSON.parse(readFileSync(`runs/demo-${y}.json`, "utf8")).part,
      journal = `runs/demo-${y}${part > 1 ? `-${part}` : ""}/save/journal.jsonl`,
      kept = readFileSync(journal, "utf8").split("\n");
    writeFileSync(journal, `${kept.slice(0, kept.map(l => l.includes('"/talk"')).lastIndexOf(true) + 1).join("\n")}\n`);
    const saves = dirname(journal),
      last = readdirSync(saves).filter(f => /^\d+$/.test(f))[0]; // only the latest is kept, and that was the one before
    renameSync(join(saves, last), join(saves, String(Number(last) - 1).padStart(3, "0")));
    const before = structuredClone(answered);
    before.said = true;
    before.initiatives
      .find((i: any) => i.id === p.id)
      .log.push({
        at: answered.now,
        by: "owner",
        kind: "comment",
        text: "And next week?",
        own: true,
        about: { part: "all", label: p.title },
      });
    d2 = await demo({
      week,
      port: 0,
      codes: join(dir, "codes.json"),
      sessions: { extra: ["--agent", "stub"], checkMs: 300 },
    });
    base = `http://127.0.0.1:${d2.port}`;
    check(
      "a session on someone's own key ends with the server, because the key isn't kept",
      /API key is never saved/.test((await state(x)).over),
    );
    const page = await fetch(`${base}/s/${x}/`);
    check(
      "and whoever opens it again reads why, on a page with a way back",
      page.status === 200 && /href="\/"[^]*API key is never saved/.test(await page.text()),
    );
    const after = await until(y, still),
      same = (s: any) => JSON.stringify([s.now, s.initiatives, s.messages, s.said, s.person, s.hiring]);
    check(
      "a session on a code is back where it was, with everything Frank did",
      !after.over &&
        same(after) === same(before) &&
        /back where you left off/.test(after.why) &&
        s1.now < s2.now &&
        s2.now === before.now &&
        /Make it cheaper/.test(same(before)),
      `${before.now} ${after.now} ${after.why} ${after.over ?? ""} ${same(before).length} ${same(after).length}`,
    );
    await post(`/s/${y}/talk`, {});
    const late = await until(y, x => still(x) && !x.unanswered);
    check(
      "a chat cut off in the middle of an answer goes on from the question",
      after.unanswered &&
        late.now === before.now &&
        late.initiatives.find((i: any) => i.id === p.id).log.at(-1).by === "claude",
      `${after.unanswered} ${late.over ?? ""}`,
    );
    const c = (await (await fetch(`${base}/s/${y}/compare`)).json()) as any;
    check(
      "and is still compared from where they took over",
      c.from === at && c.to === before.now,
      JSON.stringify(c).slice(0, 200),
    );
    await post(`/s/${y}/play`, { as: "claude", until: "day" });
    const on = await until(y, still);
    check("and time goes on from there", !on.over && on.now > before.now, `${on.now} ${on.over ?? ""}`);
    [x, y].forEach(forget);
    await d2.close();
  }
  {
    // one place, which two people want
    const gone = 1500,
      wait = () => new Promise(go => setTimeout(go, gone + 300)),
      busyCode = codes.make("One place", 50);
    d3 = await demo({
      week,
      port: 0,
      codes: join(dir, "codes.json"),
      sessions: { extra: ["--agent", "stub"], checkMs: 300, most: 1, goneMs: gone },
    });
    base = `http://127.0.0.1:${d3.port}`;
    const first = (await post("/take-over", { at, code: busyCode })).id as string;
    await until(first, still);
    const refused = await post("/take-over", { at, code: busyCode });
    await wait();
    const second = (await post("/take-over", { at, code: busyCode })).id as string;
    await until(second, still);
    const waiting = await state(first);
    await wait();
    const back = await until(first, still);
    check(
      "when every place is taken, a newcomer gets the place of someone who has gone, who goes on from there when they come back",
      /Every place in the live simulation is taken/.test(refused.error) &&
        !!second &&
        waiting.loading &&
        /when there is room/.test(waiting.trouble) &&
        !back.over &&
        back.now === at,
      JSON.stringify([refused, second, waiting.trouble, back.now, back.over]),
    );
    [first, second].forEach(forget);
  }
  {
    // the page is closed while time is running
    const nap = (ms: number) => new Promise(go => setTimeout(go, ms)),
      sessions = new Sessions({
        week,
        codes,
        extra: ["--agent", "stub"],
        checkMs: 100,
        most: 1,
        goneMs: 300,
        closedMs: 1500,
      }),
      by = { code: codes.find(codes.make("Closed page", 50))!.hash, limitUsd: 50 },
      ready = async (id: string) => {
        for (let i = 0; i < 400; i++) {
          const s = sessions.get(id)!,
            now = await sessions.state(s);
          if (!now.loading) return now;
          await nap(100);
        }
        throw new Error("still loading");
      };
    const first = await sessions.start(at, by);
    await ready(first);
    // the stand-ins finish a month at once, so a clock that runs until it's told to stop takes the place of theirs
    const s = sessions.get(first)! as any,
      real = s.port;
    let busy = true;
    const clock = createServer((req, res) => {
      if (req.url === "/stop") busy = false;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ now: at, busy }));
    });
    await new Promise<void>(go => clock.listen(0, "127.0.0.1", go));
    s.port = (clock.address() as any).port;
    for (let i = 0; i < 25; i++) {
      sessions.get(first, false); // open in a tab out of sight
      await nap(100);
    }
    const hidden = busy,
      full = await sessions.start(at, by).catch(e => e.message);
    await nap(2000);
    const closed = busy;
    s.port = real;
    const second = await sessions.start(at, by);
    await ready(second);
    await nap(500);
    const back = await ready(first);
    check(
      "time goes on in a tab out of sight, stops once the page is closed, and whoever comes back goes on from there",
      hidden && full === FULL && !closed && !back.over && back.now === at,
      JSON.stringify([hidden, full, closed, back.now, back.over]),
    );
    clock.close();
    await sessions.close();
    [first, second].forEach(forget);
  }
  for (const id of [mine, theirs]) {
    forget(id);
  }
} catch (e) {
  check("the demo runs", false, String((e as Error).stack));
} finally {
  await d.close();
  await d2?.close();
  await d3?.close();
  for (const f of readdirSync("runs")) if (/^demo-[0-9a-f]{24}\.json$/.test(f) && !had.has(f)) rmSync(`runs/${f}`);
}
// ---- what is put online has nothing private in it ----
{
  const from = join(dir, "saved"),
    pack = (thought: string, to: string) => {
      for (const d of ["helpers", "save/0001/workspace"]) mkdirSync(join(from, d), { recursive: true });
      writeFileSync(join(from, "save/setup.json"), JSON.stringify({ workdir: `${homedir()}/T/russo-abc123` }));
      writeFileSync(join(from, "save/0001/session.json"), "{}");
      writeFileSync(join(from, "save/0001/session.jsonl"), `${JSON.stringify({ said: thought })}\n`);
      return spawnSync(process.execPath, ["--import", "tsx", "scripts/pack-recording.ts", from, join(dir, to)], {
        encoding: "utf8",
      });
    };
  const fine = pack(`look in ${homedir()}/notes`, "packed"),
    key = pack("the key is sk-ant-not-a-real-one", "refused");
  check(
    "packing a recording takes out this computer's folders, and stops at a key",
    fine.status === 0 &&
      readFileSync(join(dir, "packed/save/session.jsonl"), "utf8").includes("/home/demo/notes") &&
      key.status === 1 &&
      /an address or key/.test(key.stderr),
    `${fine.status} ${fine.stderr} | ${key.status} ${key.stderr}`.slice(0, 600),
  );
  const theirs = "Pat.Example77@mail.org",
    told = pack(
      `The user's email address is ${theirs}. Send it to ${theirs.toLowerCase()}, that's pat.example77 at mail dot org`,
      "told",
    ),
    kept = readFileSync(join(dir, "told/save/session.jsonl"), "utf8"),
    ok = unfit(join(dir, "told"));
  writeFileSync(join(dir, "told/late.txt"), "added by hand");
  check(
    "an account's email address is taken out however it's written, and only a packed recording that nobody changed can go online",
    told.status === 0 &&
      !/pat\.example77|mail\.org/i.test(kept) &&
      !ok.length &&
      /added after it was packed/.test(unfit(join(dir, "told")).join()) &&
      /wasn't made by/.test(unfit(from).join()),
    `${told.stderr} ${kept} ${ok.join()}`.slice(0, 600),
  );
}
finish("demo");
