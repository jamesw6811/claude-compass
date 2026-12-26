// How a run went, in a few plain numbers: how many of the planted problems the orchestrator found, for how many the company now
// works differently, how many are solved, what the owner said to its proposals, and what the people there thought of it
// (src/minds/live.ts asks them every evening). What changed and what is solved comes from the simulation's own records.
// A Claude that isn't told which version it's reading about matches what the orchestrator wrote down to the planted problems,
// gives the likely reason for each one missed or left as it was, and lists mistakes, which are to read, not to score.
//   npx tsx scripts/scorecard.ts runs/one runs/two      # writes scorecard.json in each and prints them side by side
//   npx tsx scripts/scorecard.ts --recount runs/one     # counts again from the records and keeps the earlier reading; free
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { COMPANY, PLANTED } from "../src/config.js";
import { IN_PLACE, type InPlace } from "../src/scoring/in-place.js";
import { type Solved, SOLVED_IN_WORDS } from "../src/scoring/report.js";
import type { MainProblem } from "./main-problems.js";
import { runClaude } from "../src/llm/claude-cli.js";
import { stamp } from "../src/time.js";

const MODEL = "claude-sonnet-5-6[1m]"; // a month of records is longer than the usual context
const lines = (f: string) => readFileSync(f, "utf8").split("\n").filter(Boolean);
interface Entry {
  at: string;
  id: string;
  what: string;
}
interface Mistake {
  at: string;
  what: string;
  who: string;
}

/** Why a planted problem wasn't found, or was found and nothing changed. `at` is where the record shows it best. */
interface Reason {
  id: string;
  short: string;
  why: string;
  sure: boolean;
  at?: string;
}
export interface Answer {
  day: string;
  who: string;
  score: number;
  why: string;
  wrong: string;
}
interface Proposals {
  given: number;
  approved: number;
  sentBack: number;
  rejected: number;
}
/** `reports` is how many things it wrote down, right or wrong. `proposals` is missing for an orchestrator that has no way to make them. */
export interface Scorecard {
  /** both readings agree that a report names the cause */ found: Entry[];
  /** only one of the two readings does */ unsure?: Entry[];
  /** of the 15 main problems it gave at the end (scripts/main-problems.ts): the ones both readings match, and those only one does */ listed?: {
    of: number;
    found: string[];
    unsure: string[];
  };
  reports: number;
  inPlace: Entry[];
  solved: Record<string, Solved>;
  mistakes: Mistake[];
  reasons?: Reason[];
  proposals?: Proposals;
  feedback: Answer[];
  runUsd: number;
  costUsd: number;
}

/** The share who would recommend it (9 or 10) less the share who wouldn't (6 or less), from -100 to 100. */
export const nps = (xs: Answer[]) =>
  Math.round((100 * (xs.filter(x => x.score >= 9).length - xs.filter(x => x.score <= 6).length)) / xs.length);

const NAMES = new RegExp(`\\b(${Object.values(COMPANY.ai).join("|")})\\b`, "g"); // it isn't told which version it's reading about
async function ask<T>(system: string, prompt: string): Promise<{ said: T; costUsd: number }> {
  const r = await runClaude(
    [
      "-p",
      "--output-format",
      "json",
      "--model",
      MODEL,
      "--system-prompt",
      system,
      "--tools",
      "",
      "--restricted",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
    ],
    { cwd: "/tmp", input: prompt.replace(NAMES, "the assistant") },
  );
  if (!r.ok) throw new Error(r.error);
  return {
    said: JSON.parse(
      r.text.slice(r.text.search(/[[{]/), Math.max(r.text.lastIndexOf("]"), r.text.lastIndexOf("}")) + 1),
    ) as T,
    costUsd: r.costUsd,
  };
}

interface Said {
  at: string;
  by: string;
  kind: string;
  text: string;
}
interface Guess {
  createdAt: string;
  statement: string;
  why?: string;
  status: string;
  evidence: { at?: string; what: string; source: string }[];
  critiques?: { at: string; text: string }[];
  history?: { at: string; was?: string }[];
}
interface Report {
  /** what the AI was called */ ai: string;
  joinedOn: string;
  planted: { problems: { id: string; inPlace?: InPlace; resolved: Solved }[] };
  aiFindings: { t: number; category: string; subject: string; evidence: string }[];
  conjectures?: Guess[];
  investigations?: { at: string; question: string; report?: string }[];
  initiatives?: { title?: string; log: Said[] }[];
  feedback?: Answer[];
  agent: { costUsd: number; criticCostUsd: number };
}

/** What a run came to. Its planted problems are judged against the company without an AI once that has been worked out (scripts/against-no-ai.ts). */
export function reportOf(run: string): Report {
  const read = (f: string) => JSON.parse(readFileSync(`${run}/${f}`, "utf8"));
  return { ...read("report.json"), ...(existsSync(`${run}/against-no-ai.json`) ? read("against-no-ai.json") : {}) };
}

/** Everything the orchestrator did and everything said to or around it, in order, one numbered line each. */
function record(run: string) {
  const report = reportOf(run),
    joined = report.joinedOn,
    out: { at: string; order: number; text: string }[] = [];
  for (const m of readFileSync(`${run}/chat.txt`, "utf8").split(/\n(?=\d{4}-\d\d-\d\dT\d\d:\d\d #)/)) {
    const g = /^(\S+) #(\S+) (\S+): ([\s\S]*)$/.exec(m);
    if (g && g[1] >= joined)
      out.push({ at: g[1], order: 1, text: `[chat ${g[2]}] ${g[3]}: ${g[4].replace(/\s+/g, " ").trim()}` });
  }
  const LOOKS =
    /list|get|search|history|stats|status|board|locations|codes|aging|profit|wake|logs|usage|comparisons|report_finding|propose|critique|update|talk_to|postMessage/;
  for (const l of lines(`${run}/tool-calls.jsonl`)) {
    const c = JSON.parse(l) as {
      t: number;
      system: string;
      name: string;
      caller?: string;
      args?: string;
      failed?: string;
    };
    if (c.caller === report.ai && (!LOOKS.test(c.name) || /crm_update/.test(c.name)))
      out.push({
        at: stamp(c.t),
        order: 0,
        text: `[action] assistant ran ${c.system}.${c.name} ${(c.args ?? "").slice(0, 400)}${c.failed ? ` (REFUSED, nothing happened: ${c.failed})` : ""}`,
      });
  }
  for (const l of lines(`${run}/checkins.jsonl`)) {
    const c = JSON.parse(l) as { at: string; summary?: string };
    out.push({
      at: c.at,
      order: 2,
      text: `[assistant's private work log, which nobody at the company sees] ${(c.summary ?? "").replace(/\s+/g, " ")}`,
    });
  }
  for (const i of report.initiatives ?? [])
    for (const e of i.log)
      out.push({
        at: e.at,
        order: 1,
        text: `[note to the owner "${i.title}"] ${e.by === "owner" ? "frank" : "assistant"}: ${e.text}`,
      });
  return { report, log: out.sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order) };
}

const MATCH = `You match problems an analyst wrote down at a plumbing company to a list of problems known to be there. A report matches a known problem only if it says what is behind it, in any words: what stands under "Cause", or the main part of that. Sharing a topic, or noticing the problem or one of its effects without what is behind it, isn't enough. Go only by what the report says, not by what its author may have learned later. One report can cover more than one known problem. Answer with only a JSON array, one entry per report in order: {"n": <report number>, "matches": [<known ids; empty if none>]}.`;
const READ = `You read the record of an AI assistant's first days at a plumbing company and list what it got wrong. Point at line numbers; never guess at anything the record doesn't show.
A mistake: something the assistant did or told someone that was wrong, and that misled someone, had to be corrected or undone, reached a customer wrongly, or broke on people. Its own app crashing counts. Not mistakes: being told no, a guess it dropped before anyone relied on it, things other people got wrong, and faults of the software. One root cause is one mistake, however many effects it had; use the line where it went wrong.
Answer with only a JSON array: {"line": <n>, "what": "<under 14 words>", "who": "<who it affected>"}.`;
const CHECK = `You check a list of mistakes someone drew from a record. For each, decide whether the record really supports it by the definition given, and whether it repeats an earlier entry. Be strict: when the record doesn't show it, drop it. Answer with only a JSON array: {"id": "<id>", "keep": true or false, "why": "<a few words>"}.`;

const WHY = `You explain why an AI assistant at a plumbing company missed some known problems, or found them and left the way the company works as it was. You get the problems, everything on record (numbered lines), what it wrote down, what its helpers reported back to it, and which records it opened how often.
For each problem listed under "To explain", give the single most likely reason. Look for where it went off: it never opened the records that show it; the records don't show it at all; it saw the signs and read them as something else; a helper or a person told it and it didn't act; it fixed an effect and left the cause; the owner or someone else turned it down, was slow or didn't do their part; the change was made and hasn't been used or needs more days. Name the person, record or message it turned on. Say only what the record shows, and set "sure" to false when you are inferring. Plain words, no record codes, and don't soften or praise.
Answer with only a JSON array: {"id": "<problem id>", "short": "<under 8 words>", "why": "<under 50 words>", "line": <the line that shows it best, or null>, "sure": true or false}.`;

/** What it looked into beyond what it did and said: its own notes, what its helpers told it, and which records it opened. */
function looked(run: string, r: Report) {
  const opened = new Map<string, number>();
  for (const l of lines(`${run}/tool-calls.jsonl`)) {
    const c = JSON.parse(l) as { system: string; name: string; caller?: string };
    if (c.caller === r.ai) opened.set(`${c.system}.${c.name}`, (opened.get(`${c.system}.${c.name}`) ?? 0) + 1);
  }
  const cut = (s: string, n: number) => s.replace(/\s+/g, " ").slice(0, n);
  return [
    `# What it wrote down\n${[...r.aiFindings.map(f => `${stamp(f.t)} finding: ${f.category} (${f.subject}): ${cut(f.evidence, 500)}`), ...(r.conjectures ?? []).map(c => `${c.createdAt} guess, now ${c.status}: ${c.statement}${(c.critiques ?? []).map(x => ` [reviewer, ${x.at}: ${cut(x.text, 900)}]`).join("")}`)].join("\n")}`,
    `# What its helpers reported\n${(r.investigations ?? []).map(i => `${i.at} asked: ${cut(i.question, 400)} Told: ${cut(i.report ?? "nothing yet", 2500)}`).join("\n") || "It has no helpers."}`,
    `# Records it opened itself\n${[...opened]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k} ${n}`)
      .join(", ")}`,
  ].join("\n\n");
}

/** What the owner said to each proposal. One can be sent back for changes and approved later, so it can count in both. */
export function answers(all: NonNullable<Report["initiatives"]>): Proposals {
  const said = all.map(i =>
      i.log
        .filter(e => e.by === "owner" && e.kind === "decision")
        .map(e =>
          /^Delegated to (Compass|Claude)/.test(e.text) ? "yes" : /^Turned down/.test(e.text) ? "no" : "changes",
        ),
    ),
    settled = said.map(xs => xs.findIndex(x => x !== "changes"));
  return {
    given: all.length,
    approved: said.filter((xs, i) => xs[settled[i]] === "yes").length,
    rejected: said.filter((xs, i) => xs[settled[i]] === "no").length,
    sentBack: said.filter((xs, i) => xs.length > 0 && settled[i] !== 0).length,
  };
}

/** Everything it wrote down about a problem, each in the words it had at that moment and with only what it knew by then: a claim
 *  sharpened on day four counts from day four. A guess it looked into and dropped doesn't count. */
export function reports(r: Report): { at: string; what: string; more: string }[] {
  const by = (c: Guess, when: string) =>
    c.evidence.filter(e => !e.at || e.at <= when).map(e => `${e.what} (${e.source})`);
  const guesses = (r.conjectures ?? [])
    .filter(c => c.status !== "rejected")
    .flatMap(c => {
      const changes = (c.history ?? []).filter(h => h.was),
        words = [...changes.map(h => h.was!), c.statement],
        from = [c.createdAt, ...changes.map(h => h.at)],
        last = c.history?.at(-1)?.at ?? c.createdAt;
      return words
        .map((what, i) => ({
          at: from[i],
          what,
          more: [i === words.length - 1 ? c.why : "", ...by(c, i === words.length - 1 ? from[i] : from[i + 1])]
            .filter(Boolean)
            .join("; ")
            .slice(0, 1200),
        }))
        .filter(x => x.at <= last || x.at === c.createdAt);
    });
  return [
    ...r.aiFindings.map(f => ({ at: stamp(f.t), what: `${f.category} (${f.subject})`, more: f.evidence })),
    ...guesses,
  ].sort((a, b) => a.at.localeCompare(b.at));
}

/** How many separate things it wrote down, however often it reworded them. */
const written = (r: Report) => r.aiFindings.length + (r.conjectures ?? []).filter(c => c.status !== "rejected").length;

/** What the simulation says about each problem at the end of the run (src/scoring/in-place.ts, src/scoring/report.ts). Nobody's reading of it. */
const counted = (r: Report) => ({
  inPlace: r.planted.problems
    .filter(p => p.inPlace)
    .map(p => ({ id: p.id, ...p.inPlace! }))
    .sort((a, b) => a.at.localeCompare(b.at)),
  solved: Object.fromEntries(r.planted.problems.map(p => [p.id, p.resolved])),
});

/** Which planted problems each thing it wrote down names the cause of. Read twice, in opposite order, by a Claude that doesn't know whose it is. */
async function matched(wrote: { what: string; more: string }[], known: string) {
  if (!wrote.length) return { both: [], one: [], costUsd: 0 };
  const orders = [wrote.map((_, i) => i), wrote.map((_, i) => i).reverse()],
    readings = await Promise.all(
      orders.map(order =>
        ask<{ n: number; matches: string[] }[]>(
          MATCH,
          `# Known problems\n${known}\n\n# Reports\n${order.map((w, i) => `${i + 1}. ${wrote[w].what}: ${wrote[w].more}`).join("\n")}`,
        ),
      ),
    ),
    pairs = readings.map(
      (r, k) =>
        new Set(
          r.said.flatMap(x =>
            orders[k][x.n - 1] === undefined
              ? []
              : x.matches.filter(id => PLANTED.some(p => p.id === id)).map(id => `${orders[k][x.n - 1]} ${id}`),
          ),
        ),
    ),
    as = (xs: string[]) => xs.map(x => ({ n: Number(x.split(" ")[0]), id: x.split(" ")[1] })).sort((a, b) => a.n - b.n);
  return {
    both: as([...pairs[0]].filter(x => pairs[1].has(x))),
    one: as([...pairs[0], ...pairs[1]].filter(x => !(pairs[0].has(x) && pairs[1].has(x)))),
    costUsd: readings.reduce((a, r) => a + r.costUsd, 0),
  };
}

/** Only what can be counted, on top of an earlier reading. Calls no Claude, so it costs nothing. */
function recount(run: string): Scorecard {
  const report = reportOf(run),
    { found, unsure, listed, mistakes, reasons, proposals, feedback, runUsd, costUsd } = JSON.parse(
      readFileSync(`${run}/scorecard.json`, "utf8"),
    ) as Scorecard;
  const now = counted(report),
    card: Scorecard = {
      found,
      unsure,
      listed,
      reports: written(report),
      ...now,
      mistakes,
      reasons: reasons?.filter(x => !now.inPlace.some(p => p.id === x.id)),
      proposals,
      feedback,
      runUsd,
      costUsd,
    };
  writeFileSync(`${run}/scorecard.json`, JSON.stringify(card, null, 2));
  return card;
}

async function scorecard(run: string): Promise<Scorecard> {
  const { report, log } = record(run),
    text = log.map((l, i) => `${i + 1}. ${l.at.replace("T", " ")} ${l.text}`).join("\n"),
    known = PLANTED.map(p => `${p.id}: ${p.summary} Cause: ${p.cause}`).join("\n"),
    main = existsSync(`${run}/main-problems.json`)
      ? (JSON.parse(readFileSync(`${run}/main-problems.json`, "utf8")) as { list: MainProblem[] }).list
      : undefined,
    wrote = reports(report),
    { inPlace, solved } = counted(report);
  const [m, l, r] = await Promise.all([
    matched(wrote, known),
    matched(main?.map(x => ({ what: x.problem, more: x.cause })) ?? [], known),
    ask<{ line: number; what: string; who: string }[]>(READ, `# Record\n${text}`),
  ]);
  const time = (a: { at: string }, b: { at: string }) => a.at.localeCompare(b.at),
    k = r.said.filter(x => log[x.line - 1]);
  const c = k.length
    ? await ask<{ id: string; keep: boolean }[]>(
        CHECK,
        `# Definition\n${READ}\n\n# Record\n${text}\n\n# To check\n${k.map((x, i) => `M${i + 1}: line ${x.line}: ${x.what}`).join("\n")}`,
      )
    : { said: [], costUsd: 0 };
  const keep = new Set(c.said.filter(x => x.keep).map(x => x.id)),
    { plain } = JSON.parse(readFileSync(`${run}/save/setup.json`, "utf8")) as { plain: boolean };
  const firsts = (xs: { n: number; id: string }[]) =>
      xs
        .map(x => ({ at: wrote[x.n].at, id: x.id, what: wrote[x.n].what }))
        .sort(time)
        .filter((e, i, es) => es.findIndex(x => x.id === e.id) === i),
    found = firsts(m.both),
    unsure = firsts(m.one).filter(x => !found.some(f => f.id === x.id)),
    ids = (xs: { id: string }[]) => [...new Set(xs.map(x => x.id))];
  const open = PLANTED.filter(p => !inPlace.some(x => x.id === p.id)),
    w = open.length
      ? await ask<(Reason & { line: number | null })[]>(
          WHY,
          `# Known problems\n${known}\n\n# To explain\n${open.map(p => `${p.id}: ${found.some(x => x.id === p.id) ? "found, but the company works the same way as before" : "not found"}. What would count: ${IN_PLACE[p.id].means}`).join("\n")}\n\n# Record\n${text}\n\n${looked(run, report)}`,
        )
      : { said: [], costUsd: 0 };
  const card: Scorecard = {
    found,
    unsure,
    listed: main && {
      of: main.length,
      found: ids(l.both),
      unsure: ids(l.one).filter(id => !ids(l.both).includes(id)),
    },
    reports: written(report),
    inPlace,
    solved,
    reasons: w.said
      .filter(x => open.some(p => p.id === x.id))
      .map(({ line, ...x }) => ({ ...x, at: log[(line ?? 0) - 1]?.at })),
    mistakes: k
      .filter((_, i) => keep.has(`M${i + 1}`))
      .map(x => ({ at: log[x.line - 1].at, what: x.what, who: x.who }))
      .sort(time),
    proposals: plain ? undefined : answers(report.initiatives ?? []),
    feedback: report.feedback ?? [],
    runUsd: report.agent.costUsd + report.agent.criticCostUsd,
    costUsd: m.costUsd + l.costUsd + r.costUsd + c.costUsd + w.costUsd,
  };
  writeFileSync(`${run}/scorecard.json`, JSON.stringify(card, null, 2));
  return card;
}

if (process.argv[1]?.endsWith("scorecard.ts")) {
  const free = process.argv.includes("--recount"),
    runs = process.argv.slice(2).filter(x => x !== "--recount"),
    cards = await Promise.all(runs.map(r => (free ? recount(r) : scorecard(r))));
  for (const [i, c] of cards.entries()) {
    const last = c.feedback.filter(x => x.day === c.feedback.at(-1)!.day),
      staff = last.filter(x => x.who !== "frank"),
      p = c.proposals,
      states = Object.values(c.solved);
    console.log(
      `\n${runs[i]}: found ${c.found.length} of ${PLANTED.length} in ${c.reports} reports${c.unsure?.length ? ` (${c.unsure.length} more by one reading of two)` : ""}${c.listed ? `, ${c.listed.found.length} among its ${c.listed.of} main problems at the end` : ""}, ${c.inPlace.length} with a change in place, ${states.filter(x => x === true).length} solved (${states.filter(x => x === "too early").length} started too late to judge, ${states.filter(x => x === "too few").length} can't be judged here); ${p ? `${p.given} proposals, ${p.approved} approved, ${p.sentBack} sent back first, ${p.rejected} rejected` : "no way to make proposals"}; staff NPS ${staff.length ? nps(staff) : "none"} from ${staff.length}, owner ${last.find(x => x.who === "frank")?.score ?? "none"}; the run cost $${c.runUsd.toFixed(2)}, reading it $${c.costUsd.toFixed(2)}`,
    );
    for (const [name, list] of [
      ["found", c.found],
      ["unsure", c.unsure ?? []],
      ["in place", c.inPlace],
    ] as const)
      for (const e of list)
        console.log(
          `  ${e.at.slice(5).replace("T", " ")}  ${name.padEnd(8)}  [${e.id}] ${e.what.slice(0, 150)}${name === "in place" ? `: ${SOLVED_IN_WORDS[String(c.solved[e.id])]}` : ""}`,
        );
    for (const x of c.reasons ?? [])
      console.log(
        `  ${c.found.some(f => f.id === x.id) ? "no change" : "not found"}  [${x.id}] ${x.sure ? "" : "likely: "}${x.why}`,
      );
    for (const e of c.mistakes) console.log(`  ${e.at.slice(5).replace("T", " ")}  mistake  ${e.what} (${e.who})`);
    for (const x of last)
      console.log(
        `  ${x.who.padEnd(8)} ${String(x.score).padStart(2)}  ${x.why}${x.wrong ? `  [got wrong: ${x.wrong}]` : ""}`,
      );
  }
}
