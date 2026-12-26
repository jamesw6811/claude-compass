// After a finished run, asks the orchestrator for the 15 main problems at the company and what causes each, in its own
// conversation and with its own notes. Both versions get the same question, so one that writes down more has no advantage.
// It goes on in a copy; the run stays as it was. scripts/scorecard.ts reads the list when it is there.
//   npx tsx scripts/main-problems.ts runs/month-compass-d42   # writes main-problems.json in it; costs about a check-in
import { cpSync, existsSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { ClaudeCodeAgent, moveHouse } from "../src/agent/claude-code.js";
import { Tape } from "../src/agent/tape.js";

export interface MainProblem {
  problem: string;
  cause: string;
}
const ASK = `Frank wants one list to plan from: the 15 main problems at the company, with what causes each. Go by everything you have learned here, including your notes. The systems and the staff can't be reached right now, so work from what you know. Put the most important first. Leave out anything you no longer believe, and include problems that are being dealt with already. If you know of fewer than 15, give fewer.
Answer with only a JSON array: {"problem": "<one sentence>", "cause": "<one or two sentences: what is behind it, and who, which van, customer or habit it comes from when you know>"}.`;

if (process.argv[1]?.endsWith("main-problems.ts")) {
  const run = process.argv[2];
  if (!run || !existsSync(`${run}/report.json`)) throw new Error("which finished run?");
  const setup = Tape.setupOf(run),
    last = readdirSync(`${run}/save`)
      .filter(d => /^\d+$/.test(d))
      .sort((a, b) => Number(a) - Number(b))
      .at(-1)!,
    dir = `${run}/save/${last}`,
    workdir = realpathSync(mkdtempSync(`${tmpdir()}/russo-`)),
    aside = realpathSync(mkdtempSync(`${tmpdir()}/ask-`));
  cpSync(`${dir}/workspace`, workdir, { recursive: true });
  moveHouse(workdir, setup.workdir!, workdir);
  cpSync(`${run}/brief.md`, `${aside}/brief.md`);
  writeFileSync(`${aside}/mcp.json`, JSON.stringify({ mcpServers: {} }));
  const agent = new ClaudeCodeAgent({
    model: setup.options?.model as string,
    maxTurns: 30,
  });
  agent.recall(dir, `${run}/save/session-files`, workdir, setup.workdir);
  const said = await agent.runCheckin(ASK, {
    ...{ workdir, mcpConfigPath: `${aside}/mcp.json`, briefPath: `${aside}/brief.md`, baseUrl: "", first: false },
  });
  if (!said.ok) throw new Error(said.error);
  const list = JSON.parse(
    said.summary.slice(said.summary.indexOf("["), said.summary.lastIndexOf("]") + 1),
  ) as MainProblem[];
  writeFileSync(
    `${run}/main-problems.json`,
    JSON.stringify({ list: list.slice(0, 15), costUsd: said.costUsd }, null, 2),
  );
  console.log(`${run}: ${list.length} problems, $${said.costUsd.toFixed(2)}`);
  for (const [i, x] of list.entries()) console.log(`${i + 1}. ${x.problem} Cause: ${x.cause}`);
}
