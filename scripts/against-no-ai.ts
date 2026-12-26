// Judges a finished run against the same company without an AI. Plays both again from the answers people already gave, asks
// Claude nothing, and stops if either doesn't come out as it was recorded. The same for Compass and for plain Claude.
//   npx tsx scripts/against-no-ai.ts runs/month-plain-d28 runs/month-no-ai   # writes against-no-ai.json in the first
// scripts/scorecard.ts uses that file when it is there. --cache says where the company without an AI keeps its answers.
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { arg } from "../src/args.js";
import type { Agent } from "../src/agent/claude-code.js";
import { runWithAgent } from "../src/agent/run.js";
import { Tape } from "../src/agent/tape.js";
import { SOLVED_IN_WORDS } from "../src/scoring/report.js";
import { ClaudeVoice } from "../src/minds/voice.js";
import "../src/tools/defs.js";

const [run, other] = process.argv.slice(2).filter((x, i, all) => !x.startsWith("--") && !all[i - 1]?.startsWith("--")),
  read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
if (!run || !existsSync(`${run}/report.json`)) throw new Error("which finished run?");
const was = read(`${run}/report.json`),
  setup = Tape.setupOf(run),
  // too little to ask anyone anything, so an answer that isn't saved stops it
  saved = (cacheDir: string) => new ClaudeVoice({ budgetUsd: 0, cacheDir }),
  voice = saved(".cache"), // what people answered after the run's last check-in
  alone = saved(arg("cache", ".cache")),
  agent: Agent = {
    name: "nobody",
    runCheckin: async () => {
      throw new Error("the saved run would go on past where it ended");
    },
  };
// a copy with a work folder of its own, so the run itself stays as it is and can still go on
const fresh = (name: string) => realpathSync(mkdtempSync(`${tmpdir()}/${name}-`)),
  copy = fresh("against");
cpSync(`${run}/save`, `${copy}/save`, { recursive: true });
writeFileSync(`${copy}/save/setup.json`, JSON.stringify({ ...setup, workdir: fresh("russo") }, null, 2));
const { report } = await runWithAgent({
  seed: setup.seed,
  days: setup.days,
  stopAfter: was.days,
  historyDays: setup.historyDays,
  plain: setup.plain,
  goOnFrom: { run: copy },
  agent,
  voice,
  baselineVoice: alone,
  critic: setup.plain ? false : { model: "none", bin: "/usr/bin/false" },
  totalBudgetUsd: 10_000,
  out: fresh("against-out"),
});
const now = JSON.parse(JSON.stringify(report)),
  differs = (a: Record<string, unknown>, b: Record<string, unknown>, keys = Object.keys(a)) =>
    keys.filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
const wrong = differs(was.kpis, now.kpis);
if (wrong.length) throw new Error(`${run} doesn't come out as it was recorded: ${wrong.join(", ")}`);
if (other) {
  const theirs = read(`${other}/report.json`);
  if (theirs.days === now.days) {
    const off = differs(now.baseline, theirs.kpis);
    if (off.length) throw new Error(`the company without an AI isn't the one in ${other}: ${off.join(", ")}`);
  } else console.log(`not checked against ${other}: it played ${theirs.days} days, and this run ${now.days}`);
}
const { planted, baseline, delta } = now;
writeFileSync(`${run}/against-no-ai.json`, JSON.stringify({ planted, baseline, delta }, null, 2));
for (const p of planted.problems)
  console.log(
    `${p.id} ${p.inPlace ? `in place since ${p.inPlace.at}: ${p.inPlace.what}` : "nothing in place"} · ${SOLVED_IN_WORDS[String(p.resolved)]}${p.versus ? ` · ${Math.round(100 * p.versus.with.share)}% against ${Math.round(100 * p.versus.without.share)}% (${p.versus.verdict})` : ""}`,
  );
process.exit(0);
