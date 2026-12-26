// A whole run with a stand-in agent: check-ins, wake-ups, the recording, and how Claude Code is started.
// Run: npm test, or this file on its own (nothing here calls Claude)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ORCHESTRATOR_BRIEF, HARNESS_SYSTEMS, PLAIN_BRIEF } from "../src/agent/brief.js";
import { ClaudeCodeAgent, readable } from "../src/agent/claude-code.js";
import { runWithAgent } from "../src/agent/run.js";
import { StubAgent } from "../src/agent/stub.js";
import { childEnv, parseClaudeOutput } from "../src/llm/claude-cli.js";
import { ordinary, StandIn } from "../src/minds/stand-in.js";
import "../src/tools/defs.js";
import { callTool } from "../src/tools/registry.js";
import { check, finish } from "./harness.js";

const dir = mkdtempSync(join(tmpdir(), "run-"));

// ---- a run with an agent: HTTP MCP + stub agent ----
{
  const stub = new StubAgent(),
    frankWrites = (who: string, text: string, system: string) =>
      who === "frank" && /Claude|Compass/i.test(text)
        ? [{ tool: "message", to: "Compass", text: "Thanks, looking now" }]
        : ordinary(who, text, system);
  stub.askWakeAt = "2027-01-05T10:15";
  const works = new Set<string>(),
    runCheckin = stub.runCheckin.bind(stub);
  stub.runCheckin = (p, ctx) => {
    works.add(ctx.workdir);
    return runCheckin(p, ctx);
  };
  const { sim: as, report } = await runWithAgent({
    seed: 11,
    days: 3,
    agent: stub,
    voice: new StandIn(frankWrites),
    out: `${dir}/run`,
    log: () => {},
    baseline: true,
  });
  check(
    "agent: scheduled check-ins ran (3/weekday + weekend)",
    stub.checkins.length >= 9,
    String(stub.checkins.length),
  );
  check(
    "agent: every check-in succeeded over HTTP (clock tools hidden)",
    !readFileSync(`${dir}/run/checkins.jsonl`, "utf8").includes('"ok":false'),
  );
  check(
    "agent: woke up when Frank replied",
    stub.checkins.some(p => p.includes("someone messaged you") && p.includes("message from frank")),
  );
  check(
    "agent: woke up when it asked to",
    stub.checkins.some(p => p.includes("10:15") && p.includes("you asked to be woken: check the board")),
  );
  check(
    "agent: notes persisted between check-ins",
    readFileSync(`${dir}/run/workspace/NOTES.md`, "utf8").split("\n").length > 8,
  );
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: [...works][0],
    encoding: "utf8",
  });
  check(
    "agent: works in one folder outside any git repo, so our commit messages can't give the problems away",
    works.size === 1 && git.status !== 0,
    `${[...works]} ${git.stdout}`,
  );
  const asksUnopened = stub.checkins.map(p => /Records you have never opened: (.*)/.exec(p)?.[1]);
  check(
    "agent: once a morning it hears which records it never opened, and nothing more",
    asksUnopened[0] === undefined &&
      asksUnopened.filter(Boolean).length === 2 &&
      !/conjectures|initiatives|sim\./.test(asksUnopened.join()),
    JSON.stringify(asksUnopened),
  );
  check(
    "agent: its actions reached the sim",
    as.stores.chat.messages.some(m => m.user === "Compass") && as.toolCalls.some(t => t.caller === "Compass"),
  );
  const replay = JSON.parse(readFileSync(`${dir}/run/replay.json`, "utf8"));
  check(
    "dashboard: the replay holds the whole run",
    !replay.live &&
      replay.now === 3 * 1440 &&
      replay.jobs.length === as.stores.fsm.jobs.size &&
      replay.chat.length === as.stores.chat.messages.length &&
      replay.checkins.length === stub.checkins.length &&
      replay.frames.length > 50 &&
      !/"t":null/.test(JSON.stringify(replay)),
  );
  check(
    "dashboard: records are in time order and Claude's posts land inside a check-in",
    ["chat", "phone", "jobs", "tools", "frames"].every(k =>
      replay[k].every((x: { t: number }, i: number, a: { t: number }[]) => !i || a[i - 1].t <= x.t),
    ) &&
      replay.chat
        .filter((m: { user: string }) => m.user === "Compass")
        .every((m: { t: number }) => replay.checkins.some((c: { t: number }) => m.t >= c.t && m.t <= c.t + 41)),
  );
  check(
    "dashboard: recommendations are recorded as they change",
    replay.desk.length >= as.initiatives.length &&
      as.initiatives.every(
        i => replay.desk.filter((x: { id: string }) => x.id === i.id).at(-1)?.state.stage === i.stage,
      ) &&
      replay.desk.every((x: { t: number }, n: number, a: { t: number }[]) => !n || a[n - 1].t <= x.t),
  );
  check("agent: report has a same-seed baseline delta", !!(report as { delta?: unknown }).delta);
  const cc = new ClaudeCodeAgent({});
  const ctx = {
    workdir: ".",
    mcpConfigPath: "m.json",
    briefPath: "b.md",
    baseUrl: "",
    first: true,
  };
  const a1 = cc.args("x", ctx),
    a2 = cc.args("y", { ...ctx, first: false });
  {
    check(
      "agent: the orchestrator gets the writing advice once, and the plain version gets none",
      ORCHESTRATOR_BRIEF.split("# Communicating clearly").length === 2 &&
        !PLAIN_BRIEF.includes("Communicating clearly") &&
        !a1.includes("--plugin-dir"),
    );
  }
  check(
    "agent: claude runs sandboxed (restricted, no shell/web, strict MCP)",
    ["--restricted", "--strict-mcp-config", "dontAsk", "Bash", "WebFetch"].every(f => a1.includes(f)) &&
      !a1.includes("mcp__sim__step"),
  );
  {
    const out = `${dir}/plain`,
      p = await runWithAgent({
        plain: true,
        voice: new StandIn(),
        seed: 3,
        days: 1,
        historyDays: 0,
        out,
        agent: new StubAgent(),
        baseline: false,
        critic: false,
        log: () => {},
      });
    const b = new ClaudeCodeAgent({ without: HARNESS_SYSTEMS }).args("x", ctx),
      brief = readFileSync(`${out}/brief.md`, "utf8"),
      servers = Object.keys(JSON.parse(readFileSync(`${out}/mcp.json`, "utf8")).mcpServers);
    check(
      "agent: plain Claude gets the same systems and none of the harness",
      HARNESS_SYSTEMS.every(h => !servers.includes(h) && !b.includes(`mcp__${h}`)) &&
        servers.includes("handbook") &&
        b.includes("mcp__handbook") &&
        !/conjecture|recommend/i.test(brief) &&
        !p.sim.requireDelegation,
    );
  }
  const result = {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "hi",
    total_cost_usd: 0.12,
    num_turns: 3,
    session_id: "s",
  };
  check(
    "claude cli: reads cost and text from object and array output",
    [
      JSON.stringify(result),
      '[claude-code:unrecognized_model] {"model":"x"}\n' + JSON.stringify([{ type: "system" }, result]),
    ].every(o => {
      const r = parseClaudeOutput(o);
      return r.ok && r.costUsd === 0.12 && r.text === "hi";
    }),
  );
  check(
    "claude cli: reads the result out of a stream of messages, whatever order its fields come in",
    (() => {
      const { type, ...rest } = result as { type: string },
        r = parseClaudeOutput(
          [
            { type: "system" },
            { type: "assistant", message: { content: [{ type: "text", text: '"result"' }] } },
            { ...rest, type },
          ]
            .map(m => JSON.stringify(m))
            .join("\n") + "\n",
        );
      return r.ok && r.costUsd === 0.12;
    })(),
  );
  check(
    "claude cli: an error result is a failure",
    !parseClaudeOutput(JSON.stringify([{ ...result, is_error: true, result: "Not logged in" }])).ok,
  );
  const env = childEnv({ CLAUDECODE: "1", CLAUDE_CODE_SIMPLE: "1", PATH: "/bin" });
  check(
    "claude cli: child ignores the parent session and local memory",
    !env.CLAUDE_CODE_SIMPLE &&
      env.PATH === "/bin" &&
      env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === "1" &&
      env.CLAUDE_CODE_DISABLE_CLAUDE_MDS === "1",
  );
  check(
    "agent: a check-in has a limit on steps, and is never told an amount of money",
    cc.args("x", ctx).includes("--max-turns") && !cc.args("x", ctx).includes("--max-budget-usd"),
  );
  {
    const j = (o: unknown) => JSON.stringify(o);
    const r = readable([
      j({ type: "user", message: { content: "It is Mon 2027-02-01T07:00" } }),
      j({ type: "assistant", message: { content: [{ type: "tool_use", name: "fsm", input: { id: 4 } }] } }),
      j({
        type: "user",
        message: { content: [{ type: "tool_result", content: [{ type: "text", text: "exact $418.20" }] }] },
      }),
      j({ type: "user", isCompactSummary: true, message: { content: "a summary" } }),
    ]);
    check(
      "agent: its history is word for word and leaves the summary out",
      r.includes("exact $418.20") && r.includes('{"id":4}') && !r.includes("a summary"),
    );
  }
  check(
    "agent: same-day check-ins resume the session",
    a1.includes("--session-id") &&
      a2.includes("--resume") &&
      a2[a2.indexOf("--resume") + 1] === a1[a1.indexOf("--session-id") + 1],
  );
}
{
  const stub = new StubAgent();
  await runWithAgent({
    ...{ seed: 7, days: 1, historyDays: 28, agent: stub, voice: new StandIn(), out: `${dir}/desk`, log: () => {} },
    baseline: false,
  });
  check(
    "agent: hears what Frank decided as soon as he has gone through the page, and the last fixed check-in is at three",
    stub.checkins.some(p => /T12:45 .*has gone through your page and decided[^]*Frank on R1/.test(p)) &&
      /T15:00 /.test(stub.checkins.at(-1)!),
    stub.checkins.map(p => /It is .*/.exec(p)?.[0]).join(" | "),
  );
}
// ---- when the money is gone, and what a helper can reach ----
{
  const costly = new StubAgent(),
    runCheckin = costly.runCheckin.bind(costly);
  let tools: string[] = [],
    turnedDown = "";
  costly.runCheckin = async (p, ctx) => {
    if (!tools.length) {
      const helper = new Client({ name: "test", version: "0" });
      await helper.connect(new StreamableHTTPClientTransport(new URL(`${ctx.baseUrl}/mcp/chat/investigator/I1`)));
      tools = (await helper.listTools()).tools.map(t => t.name);
      const r = await helper.callTool({
        name: "chat_postMessage",
        arguments: { channel: "C-general", text: "a helper wrote this" },
      });
      turnedDown = r.isError ? JSON.stringify(r.content) : "";
      await helper.close();
    }
    return { ...(await runCheckin(p, ctx)), costUsd: 1 };
  };
  const limited = {
    seed: 11,
    days: 2,
    agent: costly,
    voice: new StandIn(),
    out: `${dir}/budget`,
    log: () => {},
    baseline: false,
  };
  const stopped = await runWithAgent({ ...limited, totalBudgetUsd: 2 }).then(
      () => "",
      e => String(e),
    ),
    whole = readFileSync(`${dir}/budget/checkins.jsonl`, "utf8").trim().split("\n");
  check(
    "agent: a run that has spent its money stops between two check-ins",
    /stops at its last save/.test(stopped) && whole.length === 2 && whole.every(l => JSON.parse(l).ok),
    `${stopped} ${whole.length}`,
  );
  const { sim } = await runWithAgent({ ...limited, voice: new StandIn(), out: `${dir}/no-limit` });
  check(
    "agent: a helper can read the chat and can't write in it",
    tools.includes("conversations_history") &&
      !tools.includes("chat_postMessage") &&
      !!turnedDown &&
      !sim.stores.chat.messages.some(m => m.text === "a helper wrote this"),
    `${tools} ${turnedDown}`,
  );
  check(
    "agent: with Compass, a change needs the owner's yes in a real run",
    await Promise.resolve(callTool(sim, "phone", "recording_set", { enabled: true }, { kind: "orchestrator" })).then(
      () => false,
      e => (e as { code?: string }).code === "not_delegated",
    ),
  );
}
rmSync(dir, { recursive: true });
finish("run");
