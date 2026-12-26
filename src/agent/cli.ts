// Starts a run from the command line.
//
//   npm run agent -- --seed 7 --days 10                      # Claude Code headless as the orchestrator
//   npm run agent -- --seed 7 --days 3 --agent stub          # tries the plumbing, asks Claude nothing
//   npm run agent -- --seed 7 --days 28 --stop-after 1 --out runs/one          # play the first day of 28 and save it there
//   npm run agent -- --continue runs/one --stop-after 5 --out runs/five        # go on from it
//   npm run agent -- --seed 7 --owner me                     # you play Frank, at http://localhost:4800
//   npm run agent -- --continue runs/one --at 2027-02-02T10:30 --owner me --more-budget 20 --no-baseline --out runs/mine   # take over as Frank there
import { ClaudeVoice } from "../minds/voice.js";
import { StandIn } from "../minds/stand-in.js";
import { HARNESS_SYSTEMS } from "./brief.js";
import { ClaudeCodeAgent, type Agent } from "./claude-code.js";
import { runWithAgent } from "./run.js";
import { StubAgent } from "./stub.js";
import { Tape } from "./tape.js";

const argv = process.argv.slice(2);
const KEPT = ["model", "max-turns", "budget", "people-budget-usd"]; // a run that goes on uses the same ones unless told otherwise
let kept: Record<string, string> = {};
const arg = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : (kept[k] ?? d);
};
// a mistyped option would otherwise quietly leave a costly run on its defaults
const SWITCHES = ["plain", "no-baseline"],
  KNOWN = [
    "seed",
    "days",
    "agent",
    "owner",
    "owner-port",
    "out",
    "continue",
    "at",
    "stop-after",
    "model",
    "max-turns",
    "people-budget-usd",
    "cache",
    "history",
    "max-extra",
    "max-self-wakes",
    "budget",
    "more-budget",
    "port",
  ];
for (let i = 0; i < argv.length; i++) {
  const k = argv[i].replace(/^--/, "");
  if (!argv[i].startsWith("--") || !(SWITCHES.includes(k) || (KNOWN.includes(k) && argv[i + 1] !== undefined)))
    throw new Error(`don't know what to do with "${argv[i]}"`);
  if (KNOWN.includes(k)) i++;
}
const from = arg("continue"),
  setup = from ? Tape.setupOf(from) : undefined;
kept = setup?.options ?? {};
const model = arg("model", "claude-sonnet-5-6");
const seed = setup?.seed ?? Number(arg("seed", "7")),
  days = setup?.days ?? Number(arg("days", "91"));
const agentKind = arg("agent", "claude"),
  plain = setup?.plain ?? argv.includes("--plain");
const agent: Agent =
  agentKind === "stub"
    ? new StubAgent()
    : new ClaudeCodeAgent({
        without: plain ? HARNESS_SYSTEMS : undefined,
        model,
        maxTurns: Number(arg("max-turns", "40")),
      });
const more = arg("more-budget") ? Number(arg("more-budget")) : undefined; // people share it with the orchestrator, and the clock stops before it runs out
const voice =
  agentKind === "stub"
    ? new StandIn()
    : new ClaudeVoice({
        budgetUsd: more === undefined ? Number(arg("people-budget-usd", "2")) : more + 5,
        cacheDir: arg("cache"),
      });
const res = await runWithAgent({
  plain,
  seed,
  days,
  stopAfter: arg("stop-after") ? Number(arg("stop-after")) : undefined,
  goOnFrom: from ? { run: from, at: arg("at") } : undefined,
  historyDays: Number(arg("history", "28")),
  agent,
  voice,
  baselineVoice: voice instanceof ClaudeVoice ? voice.alongside() : undefined,
  out: arg("out", `runs/agent-seed${seed}-${agentKind}`)!,
  ownerPort: arg("owner") === "me" ? Number(arg("owner-port", "4800")) : undefined,
  maxExtraPerDay: Number(arg("max-extra", "4")),
  maxSelfWakesPerDay: Number(arg("max-self-wakes", "3")),
  critic: agentKind === "stub" ? false : { model },
  baseline: !argv.includes("--no-baseline"),
  moreBudgetUsd: more,
  totalBudgetUsd: arg("budget") ? Number(arg("budget")) : 50,
  port: Number(arg("port", "0")),
  options: Object.fromEntries(KEPT.flatMap(k => (arg(k) === undefined ? [] : [[k, arg(k)!]]))),
});
const k = (res.report as { kpis: { netMargin: number; revenue: number } }).kpis;
console.log(
  `done: ${res.sim.activeDays} days, net ${(k.netMargin * 100).toFixed(1)}%, revenue $${k.revenue.toLocaleString()}, delta ${JSON.stringify((res.report as { delta?: unknown }).delta)}`,
);
console.log(
  `see ${arg("out", `runs/agent-seed${seed}-${agentKind}`)}/ (report.json, conjectures.md, checkins.jsonl, chat.txt, workspace/NOTES.md)`,
);
