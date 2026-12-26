// Who is doing what in a run, and how each of them got there: the orchestrator, everyone it sent to look, and the people who
// work there. Read from the files a run writes as it goes, so it can be opened at any moment and never slows the run down.
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { ROSTER } from "../config.js";
import type { Setup } from "../agent/tape.js";

/** One thing an agent was told, thought, said or looked up. */
interface Step {
  at?: number;
  kind: "told" | "thinks" | "says" | "does";
  what?: string;
  text: string;
  result?: string;
  failed?: boolean;
}
interface Agent {
  id: string;
  name: string;
  group: "orchestrator" | "helper" | "person";
  role: string;
  state: "working" | "done" | "failed" | "idle";
  line: string;
  since?: number;
  until?: number;
  costUsd?: number;
  steps: number;
}
interface Helper {
  id: string;
  kind: "investigator" | "reviewer";
  about?: string;
  question: string;
  turn: number;
  state: "working" | "done" | "failed";
  since?: number;
  until?: number;
  costUsd?: number;
  report?: string;
  looked: Step[];
}

// files only grow while a run plays, so each is read on from where it was left
const read = new Map<string, { size: number; rest: Buffer; rows: any[] }>();
function lines(f: string): any[] {
  if (!existsSync(f)) return [];
  const size = statSync(f).size;
  let r = read.get(f);
  if (!r || size < r.size) read.set(f, (r = { size: 0, rest: Buffer.alloc(0), rows: [] }));
  if (size > r.size) {
    const more = Buffer.alloc(size - r.size),
      fd = openSync(f, "r");
    try {
      readSync(fd, more, 0, more.length, r.size);
    } finally {
      closeSync(fd);
    }
    const all = Buffer.concat([r.rest, more]),
      end = all.lastIndexOf(10) + 1;
    r.rest = all.subarray(end);
    r.size = size; // the last line may still be being written
    for (const l of all.subarray(0, end).toString("utf8").split("\n"))
      try {
        if (l) r.rows.push(JSON.parse(l));
      } catch {
        /* not ours */
      }
  }
  return r.rows;
}
const short = (x: unknown, n: number) => {
    const t = (typeof x === "string" ? x : (JSON.stringify(x) ?? "")).replace(/\s+/g, " ").trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
  },
  cut = (t: string, n = 12_000) =>
    t.length > n ? `${t.slice(0, n)}\n… ${(t.length - n).toLocaleString("en-US")} more characters` : t;
export const savedRuns = () =>
  (existsSync("runs") ? readdirSync("runs") : []).filter(d => existsSync(`runs/${d}/save/journal.jsonl`));
/** Below, `run` is the folder of a run. */
const over = (run: string) => existsSync(`${run}/report.json`),
  setupOf = (run: string) => JSON.parse(readFileSync(`${run}/save/setup.json`, "utf8")) as Setup;

/** The orchestrator's own conversation: as Claude Code is writing it down, or as saved once the run is over. */
function conversation(run: string): string | undefined {
  const saved = readdirSync(`${run}/save`)
    .filter(d => /^\d+$/.test(d))
    .sort()
    .map(d => `${run}/save/${d}/session.jsonl`)
    .concat(`${run}/save/session.jsonl`)
    .filter(f => existsSync(f))
    .at(-1);
  if (over(run) && saved) return saved;
  const dir = `${homedir()}/.claude/projects/${setupOf(run).workdir.replace(/[^a-zA-Z0-9]/g, "-")}`;
  return (
    (existsSync(dir)
      ? readdirSync(dir)
          .filter(f => f.endsWith(".jsonl"))
          .map(f => `${dir}/${f}`)
          .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
      : undefined) ?? saved
  );
}
const tool = (n: string) => n.replace(/^mcp__(\w+?)__/, "$1."),
  plain = (c: unknown): string =>
    typeof c === "string"
      ? c
      : Array.isArray(c)
        ? c.map(b => b.text ?? (b.tool_name ? tool(b.tool_name) : `[${b.type}]`)).join("\n")
        : (JSON.stringify(c) ?? "");

/** A Claude's messages, whether from its saved conversation or printed as it worked. */
function told(rows: any[]): Step[] {
  const steps: Step[] = [],
    open = new Map<string, Step>();
  for (const e of rows) {
    const at = e.wall ?? (e.timestamp ? Date.parse(e.timestamp) : undefined),
      content = e.message?.content;
    if (e.type === "told")
      steps.push(
        { at, kind: "told", what: "Its instructions", text: e.system },
        { at, kind: "told", what: "What it was asked", text: e.prompt },
      );
    for (const b of Array.isArray(content)
      ? content
      : typeof content === "string"
        ? [{ type: "text", text: content }]
        : []) {
      if (b.type === "tool_result") {
        const s = open.get(b.tool_use_id);
        if (s) {
          s.result = plain(b.content);
          s.failed = !!b.is_error;
        }
      } else if (b.type === "tool_use") {
        const s: Step = { at, kind: "does", what: tool(b.name), text: JSON.stringify(b.input) };
        open.set(b.id, s);
        steps.push(s);
      } else if (b.type === "thinking" && b.thinking?.trim())
        steps.push({ at, kind: "thinks", text: b.thinking.trim() });
      else if (b.type === "text" && b.text?.trim() && !e.isMeta)
        steps.push({
          at,
          kind: e.type === "user" ? "told" : "says",
          what: e.type === "user" ? "Message that started its check-in" : undefined,
          text: b.text.trim(),
        });
    }
  }
  return steps;
}

function helpersOf(run: string) {
  const helpers: Helper[] = [],
    byTurn: (Helper | undefined)[] = [];
  let investigations = 0,
    reviews = 0,
    checkins = 0,
    spent = 0;
  const send = (h: Pick<Helper, "id" | "kind" | "about" | "question" | "since">) => {
    const x: Helper = { ...h, turn: byTurn.length, state: "working", looked: [] };
    helpers.push(x);
    byTurn.push(x);
  };
  for (const l of lines(`${run}/save/journal.jsonl`)) {
    if (l.k === "call" && l.tool === "conjectures.investigate")
      for (const x of l.args.look_into)
        send({
          id: `I${++investigations}`,
          kind: "investigator",
          about: x.conjecture,
          question: x.question,
          since: l.wall,
        });
    else if (l.k === "call" && l.tool === "conjectures.critique")
      send({
        id: `V${++reviews}`,
        kind: "reviewer",
        about: l.args.id,
        question: `Try to prove ${l.args.id} wrong`,
        since: l.wall,
      });
    else if (l.k === "call" && l.tool === "conjectures.investigation_results" && !l.args.id)
      byTurn.push(undefined); // waiting for them takes a turn too
    else if (l.k === "helper") {
      const h = byTurn[l.id];
      if (h) {
        h.state = l.text ? "done" : "failed";
        h.report = l.text ?? l.error;
        h.until = l.wall;
        h.costUsd = l.costUsd;
      }
      spent += l.costUsd;
    } else if (l.k === "looked") {
      const working = helpers.filter(h => h.state === "working" && h.kind === l.caller),
        h = l.by ? helpers.find(x => x.id === l.by) : working.length === 1 ? working[0] : undefined;
      h?.looked.push({ at: l.wall, kind: "does", what: `${l.system}.${l.name}`, text: l.args ?? "{}" });
    } else if (l.k === "checkin") {
      checkins = l.n;
      spent += l.res.costUsd;
    }
  }
  return { helpers, checkins, spent };
}
function stepsOf(run: string, h: Helper): Step[] {
  const f = `${run}/helpers/${h.turn}.jsonl`;
  if (existsSync(f)) return told(lines(f));
  return [
    { at: h.since, kind: "told", what: "What it was asked", text: h.question },
    ...h.looked,
    ...(h.report ? [{ at: h.until, kind: "says" as const, text: h.report }] : []),
  ];
}
const saysOf = (id: string) => (l: any) => String(l.who).split("#")[0] === id;

/** What someone was told, then what they thought, said and did about it. */
function personSteps(rows: any[]): Step[] {
  return rows.flatMap((l): Step[] => {
    if (l.system) return [{ at: l.wall, kind: "told", what: "Who they are", text: l.system }];
    if (l.asked) return [{ at: l.wall, kind: "told", what: "What they see", text: l.asked }];
    try {
      const j = JSON.parse(l.answer.slice(l.answer.indexOf("{"), l.answer.lastIndexOf("}") + 1)) as {
        thinking?: string;
        say?: string;
        do?: ({ tool: string } & Record<string, unknown>)[];
      };
      const out: Step[] = [
        ...(j.thinking ? [{ at: l.wall, kind: "thinks" as const, text: j.thinking }] : []),
        ...(j.say ? [{ at: l.wall, kind: "says" as const, text: j.say }] : []),
        ...(j.do ?? []).map(({ tool, ...x }) => ({
          at: l.wall,
          kind: "does" as const,
          what: String(tool).replace(/_/g, " "),
          text: JSON.stringify(x),
        })),
      ];
      return out.length ? out : [{ at: l.wall, kind: "says", text: l.answer }];
    } catch {
      return [{ at: l.wall, kind: "says", text: l.answer }];
    }
  });
}
const args = (t: string) => {
  try {
    return Object.entries(JSON.parse(t) as object)
      .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
      .join(", ");
  } catch {
    return t;
  }
};
const gist = (s?: Step) => (s ? short(s.kind === "does" ? `${s.what} ${args(s.text)}` : s.text, 200) : "");

/** Everyone who works there, whoever was hired along the way included. */
const peopleIn = (rows: any[]): { id: string; name: string; role: string }[] => [
  ...ROSTER,
  ...[...new Set(rows.map(l => String(l.who).split("#")[0]))]
    .filter(id => /^[a-z]+$/.test(id) && !ROSTER.some(r => r.id === id))
    .map(id => ({ id, name: cap(id), role: "new hire" })),
];
const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
export function liveAgents(run: string) {
  const setup = setupOf(run),
    done = over(run),
    { helpers, checkins, spent } = helpersOf(run),
    file = conversation(run),
    mine = file ? told(lines(file)) : [],
    staff = lines(`${run}/people-live.jsonl`);
  const latest = Math.max(
      ...[`${run}/save/journal.jsonl`, `${run}/people-live.jsonl`, file].map(f =>
        f && existsSync(f) ? statSync(f).mtimeMs : 0,
      ),
    ),
    playing = !done && Date.now() - latest < 15 * 60_000;
  const now = mine.reduce<string | undefined>(
    (x, s) => (s.kind === "told" ? (/It is (?:\w{3} )?(\d{4}-\d\d-\d\dT\d\d:\d\d)/.exec(s.text)?.[1] ?? x) : x),
    undefined,
  );
  const agents: Agent[] = [
    {
      id: "orchestrator",
      name: setup.plain ? "Plain Claude" : "Orchestrator",
      group: "orchestrator",
      role: "Main agent",
      state: playing ? "working" : "idle",
      line: gist(mine.at(-1)),
      steps: mine.length,
    },
    ...helpers.map((h): Agent => {
      const s = stepsOf(run, h);
      return {
        id: h.id,
        name: `${h.id}${h.about ? ` on ${h.about}` : ""}`,
        group: "helper",
        role: h.kind === "reviewer" ? "Reviewer" : "Investigator",
        state: h.state === "working" && !playing ? "failed" : h.state,
        line: h.question,
        since: h.since,
        until: h.until,
        costUsd: h.costUsd,
        steps: s.length + (h.report ? 1 : 0),
      };
    }),
    ...peopleIn(staff).map((r): Agent => {
      const rows = staff.filter(saysOf(r.id)),
        last = rows.at(-1);
      return {
        id: r.id,
        name: r.name,
        group: "person",
        role: String(r.role).replace(/_/g, " "),
        state: playing && last?.asked ? "working" : "idle",
        since: last?.wall,
        line: gist(personSteps(rows.filter(l => l.answer).slice(-1)).at(0)),
        steps: rows.length,
      };
    }),
  ];
  return { plain: !!setup.plain, done, playing, now, checkins, spent, agents };
}
/** Every version of every app that was turned on in a run, in order, with the code that ran. */
export function appsOf(run: string): { name: string; version: number; description: string; source: string }[] {
  const file = conversation(run),
    refused = (file ? told(lines(file)) : [])
      .filter(s => s.what === "apps.deploy" && s.failed)
      .map(s => JSON.parse(s.text) as { name: string; source: string }),
    versions = new Map<string, number>();
  return lines(`${run}/save/journal.jsonl`)
    .filter(l => l.k === "call" && l.tool === "apps.deploy")
    .flatMap(({ args: { name, description, source } }) => {
      const no = refused.findIndex(x => x.name === name && x.source === source);
      if (no >= 0) {
        refused.splice(no, 1); // it didn't compile, or was turned down
        return [];
      }
      const version = (versions.get(name) ?? 0) + 1;
      versions.set(name, version);
      return [{ name, version, description, source }];
    });
}
export function trace(run: string, id: string): { id: string; steps: Step[] } | undefined {
  const cutAll = (s: Step[]) =>
    s.map(x => ({ ...x, text: cut(x.text, 40_000), ...(x.result !== undefined ? { result: cut(x.result) } : {}) }));
  if (id === "orchestrator") {
    const f = conversation(run);
    return { id, steps: cutAll(f ? told(lines(f)) : []) };
  }
  const h = helpersOf(run).helpers.find(x => x.id === id);
  if (h)
    return {
      id,
      steps: cutAll(stepsOf(run, h)),
    };
  return peopleIn(lines(`${run}/people-live.jsonl`)).some(r => r.id === id)
    ? { id, steps: cutAll(personSteps(lines(`${run}/people-live.jsonl`).filter(saysOf(id)))) }
    : undefined;
}

const DOES: Record<string, string> = {
  phone: "Checking the phone records",
  fsm: "Checking the schedule and jobs",
  accounting: "Checking the books",
  fleet: "Checking the vans",
  hr: "Checking the employee records",
  reviews: "Reading the reviews",
  handbook: "Reading the handbook",
  apps: "Working on an app",
  initiatives: "Updating the page",
  conjectures: "Checking its notes",
  chat: "Reading its messages",
};
/** What the orchestrator is doing right now, in a few words. */
export function doing(run: string): string {
  const file = existsSync(`${run}/save`) ? conversation(run) : undefined,
    last = file ? told(lines(file)).at(-1) : undefined;
  if (last?.kind !== "does") return "";
  if (/ToolSearch/.test(last.what!)) return "";
  if (last.what === "initiatives.comment" || (/chat_postMessage$/.test(last.what!) && /"frank"/.test(last.text)))
    return "Writing its answer";
  const who = /talk_to$/.test(last.what!) && /"person":"@?([a-z]+)"/.exec(last.text)?.[1];
  return who ? `Talking to ${cap(who)}` : (DOES[last.what!.split(".")[0]] ?? "Working");
}
