// Recommendations for the owner, and the projects they turn into. One record lives through
// both halves: Claude proposes it, the owner questions, changes, declines or delegates it, and
// once delegated the same record tracks the work.
// What needs the owner's yes, and what a yes covers, is in permissions.ts.
import { z } from "zod";
import type { Sim } from "../engine/sim.js";
import { saw, type Mind, first } from "../minds/mind.js";
import { ownerOf } from "../people/staffing.js";
import { dmId } from "../systems/stores.js";
import { checkReviewed } from "../agent/conjectures.js";
import { defineTool, ToolError } from "../tools/registry.js";
import { ONGOING, checkTargets } from "./permissions.js";

const STAGES = [
  "proposed",
  "changes_requested",
  "active",
  "paused",
  "done",
  "declined",
  "withdrawn",
  "stopped",
] as const;
type Stage = (typeof STAGES)[number];

/** Words the owner reads. They see a page, not the systems behind it or the order it was written in, so a record's code or "the drafts above" means nothing to them. */
const CODE =
    /\b(?:(?:rv|est|pc|job|cust|inv)_[\w-]*\d[\w-]*|(?:BILL|CUST|CALL|INV|PTO|PR|TS|OP|J)-\w*\d\w*|TX\d+|[RHI]\d{1,2}|C1\d{4})\b/,
  POINTING =
    /\b(?:drafts?|lists?|listed|shown|details?|items?|options?|comments?|notes?|texts?|wording|messages?|repl(?:y|ies)|see|as|described|mentioned|written|quoted) (?:above|below)\b/i;
export function unclear(text: string) {
  const code = CODE.exec(text)?.[0],
    points = POINTING.exec(text)?.[0];
  return code
    ? `the owner can't look up "${code}". Name it the way they'd know it: the customer, the person, the date, or what it's about`
    : points
      ? `"${points}" points at something that isn't there on the owner's page. Say what it is, or put it in this field`
      : undefined;
}

/** A claim is linked to the evidence for it inside the sentence: [three messages](1) opens the first piece. */
const LINK = /\[([^[\]]+)\]\((\d+)\)/g;
/** The text as it reads, for anywhere a link can't be opened. */
export const plain = (text: string) => text.replace(LINK, "$1");
const linksIn = (text: string) => [...text.matchAll(LINK)].map(m => Number(m[2]));

/** What a text links to, written out for a reader who can't press anything. */
export const behind = (i: { evidence: Evidence[] }, text: string) =>
  [...new Set(linksIn(text))].flatMap(n => (i.evidence[n - 1] ? [evidenceText(i.evidence[n - 1])] : []));
export const evidenceText = (e: Evidence) => `${e.point} (${e.source})${e.quote ? ` "${e.quote}"` : ""}`;

/** The first sentence of a text. The client view cuts it the same way for the lines under a project's title. */
export const opening = (text: string) =>
  plain(text)
    .trim()
    .split(/(?<=[.!?]["”]?)(?<!\b(?:[A-Z]|St|Mrs?|Ms|Dr)\.)\s+(?=[A-Z"“])/)[0]
    .replace(/\.$/, "");
const words = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .superRefine((t, ctx) => {
      const message = unclear(t);
      if (message) ctx.addIssue({ code: "custom", message });
    });

const permission = z.object({
  action: z
    .enum([
      "handbook.write",
      "apps.deploy",
      "phone.recording_set",
      "hr.shift_set",
      "phone.send_sms",
      "fsm.accounting_send_invoice",
      "reviews.reply",
      "fsm.dispatch",
      "fleet.service_book",
      "fsm.crm_merge_customers",
      "apps.remove",
    ])
    .describe("fsm.dispatch covers assigning, reordering, moving and booking jobs"),
  target: z
    .string()
    .describe(
      "the page title or app name exactly as you'll pass it; 'call recording', 'texting customers', 'sending invoices', 'review replies', 'job schedule' or 'duplicate customers' (merging their records) for those; the van's id for a shop visit; for a change of hours, the id and the exact hours as in 'denise 08:30-17:00', plus the days if they change",
    ),
  plainly: words(5, 130).describe(
    "what this lets you do and what for, such as which customers you'd text about what. Keep to it: a yes covers this purpose only. For work that comes up again and again, ask for a standing yes: say what you'd decide yourself and where you'd stop",
  ),
});
export type Permission = z.infer<typeof permission> & {
  /** the owner took it back after the project ended */ off?: true;
};
const due = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2}|ongoing)$/)
  .describe('the date it should be done by, or "ongoing" for something without an end');
const evidence = z.object({
  point: words(8, 200).describe("one fact"),
  source: words(3, 120).describe(
    'where it comes from: who said it, how and when ("Maya, by chat on Tuesday"), or which records and dates',
  ),
  quote: z.string().min(3).max(400).optional().describe("their exact words, copied, when someone said or wrote it"),
  records: z
    .enum(["phone", "quotes", "invoices", "books", "jobs", "vans", "reviews", "timesheets"])
    .optional()
    .describe("which records to open when the owner wants to see for themselves"),
});
type Evidence = z.infer<typeof evidence>;
const LINKED =
  'Link each claim to its evidence on the words it supports, as in "Maya left [three messages](1)", where 1 is the first piece in `evidence`';
const more = z
  .array(evidence)
  .optional()
  .describe("new pieces your text links to. Their numbers follow on from the ones already there");
const content = {
  title: words(4, 90).describe("the problem, named in two to five words. Claim no more than your evidence shows"),
  why: words(20, 900).describe(
    `the problem, under the title: what is happening, who told you and what it has led to. The first sentence says who is affected and what it could cost, and is also shown alone under the title for as long as the project runs. ${LINKED}. An empty line starts a new paragraph`,
  ),
  solution: words(20, 900).describe(
    "the proposed solution: what changes, who does it, and why this over the other ways. The first sentence is also shown alone under the title for as long as the project runs, and the people doing the work are told that sentence. Links work as in `why`",
  ),
  evidence: z
    .array(evidence)
    .min(1)
    .describe(
      "everything that backs up what you say on the page, as many pieces as there are. Each one is linked from the words it supports, and the owner opens it to check",
    ),
  value: z
    .object({
      low: z.number(),
      high: z.number(),
      per: z.enum(["once", "month"]),
      how: words(10, 300)
        .optional()
        .describe("how you got the figure. It opens from the number. Needed whenever there is money in it"),
      also: words(5, 200)
        .optional()
        .describe(
          "what else gets better and for whom: customers who stay, people who are happier at work, less risk. When there's no money in it, this is all the owner sees",
        ),
    })
    .describe(
      "dollars of profit in low and high, 0 to 0 if it isn't about money; then say in `also` what it is about. A good reason doesn't have to be a dollar figure",
    ),
  people: z
    .array(
      z.object({
        who: words(2, 60).describe('a person, or a group such as "the techs" when the same goes for all of them'),
        talked: words(4, 90)
          .optional()
          .describe(
            'how and when you talked: "by chat on Monday". Needed if you fill in learned, view or weighedIn. Leave it out if you haven\'t talked',
          ),
        learned: words(5, 400).optional().describe("what you learned from them. For a group, say who told you"),
        weighedIn: z
          .boolean()
          .optional()
          .describe(
            "for anyone whose work changes: true only if you put this change to them and they answered (for a group, everyone in it), false if not yet. Leave it out for someone who only told you something",
          ),
        view: words(2, 400)
          .optional()
          .describe("what they think of the change, objections included. For a group, say where they disagree"),
      }),
    )
    .max(12)
    .optional()
    .describe(
      "everyone you learned this from, whoever runs this part of the business day to day, and anyone else whose work changes. Settle it with them before you recommend it; the owner sends it back if it's really someone else's to decide",
    ),
  cost: words(2, 160).describe("money, and whose time"),
  doubts: words(10, 400).describe(
    "closed until the owner opens it, and only on a proposal: the weakest part of the case, or what would prove it wrong. The one or two doubts that could change the answer",
  ),
  alternatives: z
    .array(z.object({ option: words(2, 70), whyNot: words(2, 200) }))
    .max(3)
    .describe("include what happens if nothing is done"),
  plan: z
    .array(
      z.object({
        step: words(5, 160),
        who: z
          .string()
          .describe("'claude' or an employee id. Once the owner says yes, it goes on that person's to-do list"),
        due,
      }),
    )
    .min(1)
    .max(6),
  permissions: z
    .array(permission)
    .describe(
      "at the bottom of the proposal, with a box to untick on each: every change you'd make yourself. Anything not listed needs a further yes",
    ),
  measure: z
    .object({
      what: words(3, 90).describe("the thing counted, shown as a heading"),
      unit: z.enum(["count", "dollars", "percent"]),
      baseline: z.number(),
      target: z.number(),
      checkOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .describe(
      "how you'll both know whether it worked. Count the problem itself, such as how many visits run late, and not your own work, such as how many warnings went out. If your change can only make the problem easier to live with, say so in `solution`",
    ),
  conjectures: z
    .array(z.string())
    .optional()
    .describe(
      "needed: ids from your notebook this rests on, each checked with conjectures.critique since you last reworded it. The owner doesn't see your notebook",
    ),
};
const contentShape = z.object(content);

/** What the owner sees to tell how a project is going. Claude picks what suits it, or nothing. */
const progress = z.object({
  show: z
    .enum(["bar", "trend", "list", "nothing"])
    .describe(
      "bar when there is a known number of things to get through, such as 7 of 21 heaters checked. trend when the question is whether something is getting better, with the time before your change included. list for a few things that are each done or not, or for what is still waiting. nothing takes the last one off the page",
    ),
  title: words(3, 90)
    .optional()
    .describe("what it shows, as the heading above it. Say so when it got worse. Needed for all but nothing"),
  done: z.number().int().min(0).optional().describe("bar: how many are done"),
  of: z.number().int().min(1).optional().describe("bar: how many there are in all"),
  unit: z.enum(["count", "dollars", "percent"]).optional().describe("trend: what the values are in"),
  points: z
    .array(z.object({ label: z.string().min(1).max(14), value: z.number().min(0) }))
    .min(2)
    .max(8)
    .optional()
    .describe("trend: oldest first, each with a label and its value. The last one is highlighted"),
  items: z
    .array(
      z.object({
        what: words(2, 120),
        when: words(2, 30).optional().describe("the date it was done or is due, or how long it has waited"),
        done: z.boolean().optional().describe("only when it is something to tick off"),
      }),
    )
    .min(1)
    .max(5)
    .optional()
    .describe("list: the most urgent first"),
  more: z.number().int().min(1).optional().describe("list: how many others there are"),
  basis: words(5, 160)
    .optional()
    .describe("what was counted and what the records can't show, when the owner could misread it"),
});
type Progress = z.infer<typeof progress>;
function checkProgress(p: Progress) {
  const need = {
    bar: ["title", "done", "of"],
    trend: ["title", "unit", "points"],
    list: ["title", "items"],
    nothing: [],
  }[p.show].filter(k => p[k as keyof Progress] === undefined);
  if (need.length) throw new ToolError(`a ${p.show} needs ${need.join(" and ")}`);
  if (p.show === "bar" && p.done! > p.of!) throw new ToolError(`${p.done} done is more than the ${p.of} there are`);
  if ([p.title, p.basis, ...(p.items ?? []).map(x => x.what)].some(t => linksIn(t ?? "").length))
    throw new ToolError("links don't open in `progress`. Put the claim and its link in `note`");
}
type Content = z.infer<typeof contentShape>;
interface Step {
  step: string;
  who: string;
  due?: string;
  status: "todo" | "doing" | "done" | "blocked" | "skipped";
  note?: string;
  doneAt?: string;
}
interface Ask {
  id: string;
  at: string;
  question: string;
  why: string;
  options: string[];
  recommended: string;
  show?: { title: string; text: string }[];
  grants?: Permission;
  answer?: string;
  note?: string;
  answeredAt?: string;
  closed?: string;
  /** how many chat messages there were when it was asked */ chatBefore?: number;
}
interface Entry {
  at: string;
  by: "claude" | "owner" | "staff";
  who?: string;
  kind: "note" | "comment" | "decision" | "change" | "work";
  text: string;
  /** the owner said something of their own here, so they hear what comes of it */ own?: true;
  /** which part of the page the owner was replying to */ about?: { part: string; label: string };
}
export interface Initiative extends Content {
  id: string;
  version: number;
  createdAt: string;
  stage: Stage;
  changed: string[];
  steps: Step[];
  granted: Permission[];
  asks: Ask[];
  log: Entry[];
  readings: { at: string; value: number }[];
  /** how many chat messages there were when this version went up, so a yes in chat can be told from one that came before it */
  chatBefore?: number;
  /* the measure when the project was finished */ limits?: string;
  delegatedAt?: string;
  progress?: Progress & { at: string }; // how it's going, under the title
  update?: { at: string; text: string }; // where it stands, in words
  result?: { at: string; text: string }; // what has come of it so far, at the top of the owner's page
  place?: number;
  readOn?: string; // where it is in line for the owner, and the day they last went through it
  reviewed?: { claim: string; verdict: string }[]; // filled in from the reviewer's own verdicts, not by Claude
  outcome?: { verdict: "worked" | "partly" | "did_not_work" | "too_early"; result: string; learned: string };
}

/** How many new recommendations the owner gets a day. The rest wait in line for the next one. */
const AT_ONCE = 3;

/** The recommendations in front of the owner today: the ones that came back to them, then the next few in line. The client view works it out the same way. */
export function inFront(all: Initiative[], today: string): Initiative[] {
  const waiting = all.filter(i => i.stage === "proposed"),
    read = all.filter(i => i.readOn === today).length;
  return [
    ...waiting.filter(i => i.readOn === today),
    ...waiting
      .filter(i => i.readOn !== today)
      .sort((a, b) => (a.place ?? 0) - (b.place ?? 0))
      .slice(0, Math.max(0, AT_ONCE - read)),
  ];
}
const inLine = (s: Sim) => {
  const front = inFront(s.initiatives, s.today),
    later = s.initiatives
      .filter(i => i.stage === "proposed" && !front.includes(i))
      .sort((a, b) => (a.place ?? 0) - (b.place ?? 0)),
    names = (l: Initiative[]) => l.map(i => `${i.id} ${i.title}`);
  return { ownerGetsNext: names(front), waitingInLine: names(later) };
};

/** Still waiting for the owner: not answered, and not taken back because it was settled some other way. */
export const waitingAsks = (i: Initiative) => i.asks.filter(q => !q.answer && !q.closed);
const get = (s: Sim, id: string) => {
  const i = s.initiatives.find(x => x.id === id);
  if (!i) throw new ToolError(`no recommendation ${id}`, "not_found");
  return i;
};
const say = (s: Sim, i: Initiative, by: Entry["by"], kind: Entry["kind"], text: string, own = false) => {
  text = plain(text);
  i.log.push({ at: s.now, by, kind, text, ...(own ? { own: true as const } : {}) });
  if (by === "owner") s.ownerSaid.push({ id: i.id, title: i.title, text });
};
const running = (i: Initiative) => ["active", "paused"].includes(i.stage),
  open = (x: Step) => !["done", "skipped"].includes(x.status);
const daysLate = (s: Sim, x: Step) =>
  x.due && x.due !== "ongoing" ? Math.round((Date.parse(s.today) - Date.parse(x.due)) / 864e5) : -1;
const stepText = (s: Sim, x: Step, n: number) => {
  const late = daysLate(s, x);
  return `${n + 1}. ${x.who}: ${x.step} [${x.status}${x.due ? (x.due === "ongoing" ? ", ongoing" : `, due ${x.due}${late > 0 ? `, ${late} day${late > 1 ? "s" : ""} late` : late === 0 ? ", today" : ""}`) : ""}]`;
};

/** Steps that should have happened by now and aren't marked done, for Claude to look into. */
export const stepsDue = (s: Sim) =>
  s.initiatives
    .filter(i => i.stage === "active")
    .flatMap(i =>
      i.steps.flatMap((x, n) =>
        open(x) && daysLate(s, x) >= 0 ? [`${i.id} "${i.title}", step ${stepText(s, x, n)}`] : [],
      ),
    );

/** Everyone with a part in the plan gets it on their own to-do list. They do it or they don't. */
function handOut(s: Sim, i: Initiative, from = 0, to: Iterable<Mind> = s.minds.values()) {
  for (const m of to) {
    const p = s.person(m.id),
      owner = p.cfg.role === "owner";
    if (owner && s.ownerIsPerson) continue;
    const mine = i.steps.flatMap((x, n) =>
      n >= from &&
      open(x) &&
      !m.todos.some(t => t.step?.plan === i.id && t.step.number === n + 1) &&
      x.who
        .toLowerCase()
        .split(/[^a-z]+/)
        .includes(m.id)
        ? [
            {
              id: m.nextTodo++,
              text: `${x.step}${x.due && x.due !== "ongoing" ? `, by ${x.due}` : ""} (your part of "${i.title}")`,
              since: s.t,
              step: { plan: i.id, number: n + 1, ...(x.due === "ongoing" ? { ongoing: true } : {}) },
            },
          ]
        : [],
    );
    if (!mine.length) continue;
    m.todos.push(...mine);
    saw(
      s,
      m.id,
      `${owner ? "" : `The boss said yes to "${i.title}": ${opening(i.solution)}. `}On your to-do list now: ${mine.map(t => `(${t.id}) ${t.text}`).join("; ")}`,
    );
  }
}

/** Claude plays the owner again: his parts of the plans a person said yes to in his name go on his list, and what they did comes off it. */
export function handOutToOwner(s: Sim) {
  for (const m of s.minds.values())
    if (s.person(m.id).cfg.role === "owner")
      for (const i of s.initiatives) {
        clearLists(s, i);
        if (running(i)) handOut(s, i, 0, [m]);
      }
}

/** What's settled, or belongs to a project that's over, comes off their lists. */
function clearLists(s: Sim, i: Initiative) {
  for (const m of s.minds.values())
    m.todos = m.todos.filter(t => t.step?.plan !== i.id || (running(i) && open(i.steps[t.step.number - 1])));
}

/** Someone on the team crossed off their part. */
export function staffDid(s: Sim, id: string, number: number, who: string) {
  const i = get(s, id),
    x = i.steps[number - 1];
  if (!running(i) || !x || !open(x)) return;
  x.status = "done";
  x.doneAt = s.now;
  const text = `Done: ${x.step}`,
    name = first(s.person(who));
  i.log.push({ at: s.now, by: "staff", who: name, kind: "work", text });
  s.ownerSaid.push({ id: i.id, title: i.title, text, who: name });
}
const need = (i: Initiative, stages: Stage[], what: string) => {
  if (!stages.includes(i.stage)) throw new ToolError(`${i.id} is ${i.stage}, so you can't ${what}`, "wrong_stage");
};
const linked = (x: Pick<Content, "why" | "solution" | "value" | "people" | "cost" | "doubts" | "alternatives">) =>
  [
    x.why,
    x.solution,
    x.value.how,
    x.value.also,
    x.cost,
    x.doubts,
    ...x.alternatives.map(a => a.whyNot),
    ...(x.people ?? []).flatMap(p => [p.learned, p.view]),
  ].filter(t => t !== undefined);

/** Every link has to open something. */
function checkLinks(texts: (string | undefined)[], have: number) {
  const missing = texts.flatMap(t => linksIn(t ?? "")).find(n => n < 1 || n > have);
  if (missing !== undefined)
    throw new ToolError(
      `a link points at evidence ${missing}, and there ${have === 1 ? "is 1 piece" : `are ${have} pieces`}`,
    );
}
/** Everything that's missing, in one go, so it can all be put right at once. */
function checkCase(s: Sim, c: Content) {
  const texts = linked(c),
    used = new Set(texts.flatMap(linksIn)),
    wrong = [
      ...c.evidence.flatMap((e, n) =>
        used.has(n + 1)
          ? []
          : [
              `nothing links to evidence ${n + 1} ("${e.point}"), so the owner would never see it. Link it from the words it supports, like [these words](${n + 1}), or leave it out`,
            ],
      ),
      complaint(() => checkLinks(texts, c.evidence.length)),
      c.value.high > 0 && !c.value.how && "say in value.how how you got the figure",
      ...(c.people ?? [])
        .filter(p => (p.weighedIn || p.learned || p.view) && !p.talked)
        .map(p => `say in \`talked\` how and when you talked with ${p.who}`),
      complaint(() => checkReviewed(s, c.conjectures)),
    ].filter(x => typeof x === "string");
  if (wrong.length === 1) throw new ToolError(wrong[0]);
  if (wrong.length)
    throw new ToolError(`${wrong.length} things to put right:\n${wrong.map((x, n) => `${n + 1}. ${x}`).join("\n")}`);
}
const complaint = (check: () => unknown): string | undefined => {
  try {
    check();
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    return e.message;
  }
};

/** Evidence that comes up once the work has started. The new pieces are numbered on from the old ones. */
function addEvidence(i: Initiative, added: Evidence[] | undefined, texts: (string | undefined)[]) {
  const had = i.evidence.length,
    used = new Set(texts.flatMap(t => linksIn(t ?? ""))),
    loose = (added ?? []).findIndex((_, n) => !used.has(had + n + 1));
  if (loose >= 0)
    throw new ToolError(
      `${i.id} already has ${had} pieces of evidence, so your new ones start at ${had + 1}. Nothing you wrote links to ${had + loose + 1}`,
    );
  checkLinks(texts, had + (added?.length ?? 0));
  i.evidence.push(...(added ?? []));
}
const PER = { once: "", month: " a month" },
  dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
export const worth = (v: Content["value"]) =>
  [
    v.high > 0 &&
      `${v.low <= 0 ? `Up to ${dollars(v.high)}` : v.low === v.high ? dollars(v.low) : `${dollars(v.low)} to ${dollars(v.high)}`}${PER[v.per]}.`,
    v.also,
  ]
    .filter(Boolean)
    .join(" ") || "Not worked out.";
const amount = (n: number, unit?: string) =>
  unit === "dollars" ? dollars(n) : unit === "percent" ? `${Math.round(n)}%` : n.toLocaleString("en-US");

/** The progress display in words. */
const drawn = (p: Progress) =>
  [
    `[Progress] ${p.title}`,
    p.show === "bar"
      ? `  a bar, ${p.done} of ${p.of}`
      : p.show === "trend"
        ? `  ${p.points!.map(x => `${x.label}: ${amount(x.value, p.unit)}`).join(", ")}`
        : [
            ...p.items!.map(
              x => `  ${x.done === undefined ? "-" : x.done ? "[x]" : "[ ]"} ${x.what}${x.when ? ` (${x.when})` : ""}`,
            ),
            p.more && `  And ${p.more} more`,
          ]
            .filter(Boolean)
            .join("\n"),
    p.basis && `  ${p.basis}`,
  ]
    .filter(Boolean)
    .join("\n");

/** What the owner sees before opening anything, in the order they see it, so Claude can read its own words the way they will. */
function firstLook(i: Initiative) {
  if (running(i))
    return [
      i.title,
      `[Problem] ${opening(i.why)}`,
      `[Solution] ${opening(i.solution)}`,
      i.progress && drawn(i.progress),
      i.result && plain(i.result.text),
      i.update && plain(i.update.text),
      ...waitingAsks(i).map(q =>
        [
          `[Box] ${q.question}`,
          plain(q.why),
          ...(q.show ?? []).map(x => `  ${x.title}\n  "${x.text}"`),
          q.grants && `Picking "${q.recommended}" also lets Compass: ${q.grants.plainly}`,
          q.options.map(o => `(${o})`).join(" "),
        ]
          .filter(Boolean)
          .join("\n"),
      ),
      `[Steps] ${i.steps
        .filter(open)
        .map(x => x.step)
        .join(" ")}`,
      "[Closed until they open it: done steps, project details, conversation]",
    ]
      .filter(Boolean)
      .join("\n");
  return [
    i.title,
    plain(i.why),
    `[Proposed solution] ${plain(i.solution)}`,
    `[Worth] ${plain(worth(i.value))}`,
    `[Cost] ${plain(i.cost)}`,
    "[Closed until they open it: doubts, people, steps, other options, and the evidence behind each link]",
    `[Permissions] ${i.permissions.map(p => p.plainly).join("; ") || "none"}`,
  ].join("\n");
}

// ---------------- Claude's side ----------------
const sys = (
  name: string,
  description: string,
  input: z.ZodRawShape,
  handler: (s: Sim, a: any) => unknown,
  readOnly = false,
) => defineTool({ system: "initiatives", name, description, input, readOnly, appCallable: false, handler });

sys(
  "list",
  "Your recommendations and the projects they became, one line each. Declined ones stay here with the owner's reason.",
  { stage: z.enum(STAGES).optional() },
  (s, a) =>
    s.initiatives
      .filter(i => !a.stage || i.stage === a.stage)
      .map(i => ({
        id: i.id,
        title: i.title,
        stage: i.stage,
        version: i.version,
        stepsDone: `${i.steps.filter(x => x.status === "done").length}/${i.steps.length}`,
        openSteps: running(i) ? i.steps.flatMap((x, n) => (open(x) ? [stepText(s, x, n)] : [])) : undefined,
        waitingOnOwner: i.stage === "proposed" || waitingAsks(i).length > 0,
        openQuestions: running(i)
          ? waitingAsks(i).map(q => `${q.id}, asked ${q.at.replace("T", " ")}: ${q.question}`)
          : undefined,
        lastFromOwner: i.log.filter(e => e.by === "owner").at(-1)?.text,
      })),
  true,
);
sys(
  "get",
  "Everything about one: the case, comments, what you're allowed to do, steps, progress and questions.",
  { id: z.string() },
  (s, a) => get(s, a.id),
  true,
);
sys(
  "recommend",
  `Put a recommendation in front of the owner. They give each one a minute or two. They see the problem, what you'd do about it and why, what it's worth and what it costs. The rest is closed until they open it. The answer shows you what they see first. They get ${AT_ONCE} new ones a day, in one sitting; more than that wait in line, in the order you set with initiatives.line_up.`,
  content,
  (s, a: Content) => {
    checkTargets(s, a.permissions);
    checkCase(s, a);
    const reviewed = checkReviewed(s, a.conjectures);
    const i: Initiative = {
      ...a,
      id: `R${s.initiatives.length + 1}`,
      version: 1,
      createdAt: s.now,
      stage: "proposed",
      changed: [],
      steps: [],
      granted: [],
      asks: [],
      log: [],
      readings: [],
      chatBefore: s.stores.chat.messages.length,
      place: Math.max(0, ...s.initiatives.map(x => x.place ?? 0)) + 1,
      ...(reviewed.length ? { reviewed } : {}),
    };
    s.initiatives.push(i);
    return { id: i.id, ownerSeesFirst: firstLook(i), ...inLine(s) };
  },
);
sys(
  "line_up",
  `Set the order in which the owner gets the recommendations that are waiting. They see ${AT_ONCE} new ones a day.`,
  {
    order: z
      .array(z.string())
      .min(1)
      .describe("ids, the one they should see first at the front; any you leave out come after these"),
  },
  (s, a: { order: string[] }) => {
    const first = [...new Set(a.order)].map(id => get(s, id));
    for (const i of first) need(i, ["proposed", "changes_requested"], "put it in line");
    [
      ...first,
      ...s.initiatives.filter(i => !first.includes(i)).sort((x, y) => (x.place ?? 0) - (y.place ?? 0)),
    ].forEach((i, n) => {
      i.place = n + 1;
    });
    return inLine(s);
  },
);
sys(
  "revise",
  "Change a recommendation that hasn't been delegated yet, for example after the owner asks for changes or you learn something. Send only the parts that change. It goes back to the owner with those parts marked. A list you send replaces the whole list; if that is `evidence`, make sure the numbers in your links still fit.",
  {
    id: z.string(),
    changes: contentShape.partial(),
    whatChanged: words(8, 300).describe("tell the owner what is different and why"),
  },
  (s, a) => {
    const i = get(s, a.id);
    need(
      i,
      ["proposed", "changes_requested"],
      "revise it. The owner approved what they read; use ask to change course",
    );
    const keys = Object.keys(a.changes);
    if (!keys.length) throw new ToolError("no changes given");
    checkTargets(s, a.changes.permissions ?? []);
    checkCase(s, { ...i, ...a.changes });
    const reviewed = checkReviewed(s, a.changes.conjectures ?? i.conjectures);
    Object.assign(i, a.changes);
    if (reviewed.length) i.reviewed = reviewed;
    i.version++;
    i.changed = keys;
    i.chatBefore = s.stores.chat.messages.length;
    i.stage = "proposed";
    say(s, i, "claude", "change", a.whatChanged);
    return { id: i.id, version: i.version, ownerSeesFirst: firstLook(i) };
  },
);
sys(
  "yes_in_chat",
  "Record that the owner said yes in chat to a recommendation that is on their page, so you can start, or to an open question on a running project, which counts as picking the option you recommended. It has to be their own message to you, sent after the recommendation went up or last changed, or after you asked the question. It has to be a clear yes to everything the recommendation would let you do, or to exactly what the question asks. If they said yes to part of it, or to something different, revise it to match and tell them what it says now. They see the yes, in their words, on the page.",
  {
    id: z.string(),
    question: z
      .string()
      .optional()
      .describe("the question's id, such as R1-Q1, if the yes answers an open question on a running project"),
    said: words(1, 400).describe("their words, copied from the chat"),
  },
  (s, a) => {
    const i = get(s, a.id),
      owner = ownerOf(s).id,
      q = a.question === undefined ? undefined : waitingAsks(i).find(x => x.id === a.question);
    if (a.question !== undefined && !q)
      throw new ToolError(`${a.question} isn't waiting for an answer on ${i.id}`, "not_found");
    if (!q && ["active", "paused"].includes(i.stage) && waitingAsks(i).length)
      throw new ToolError(
        `${i.id} has already started. If the yes answers one of its open questions, say which: ${waitingAsks(i)
          .map(x => `${x.id}: ${x.question}`)
          .join("; ")}`,
        "conflict",
      );
    const yes = s.stores.chat.messages
      .slice((q ?? i).chatBefore ?? 0)
      .find(m => m.channel === dmId(s.ai, owner) && m.user === owner && m.text.includes(a.said.trim()));
    if (!q) need(i, ["proposed", "changes_requested"], "start it");
    if (!yes)
      throw new ToolError(
        `there's no message from the owner to you with those words since ${q ? `you asked ${q.id}` : `this version of ${i.id} went up`}`,
        "not_found",
      );
    const text = `In chat: "${yes.text}"`;
    if (q) ownerDoes(s, { do: "answer", id: i.id, ask: q.id, choice: q.recommended, text });
    else ownerDoes(s, { do: "delegate", id: i.id, version: i.version, text });
    return { id: i.id, stage: i.stage, mayNow: i.granted.map(p => p.plainly) };
  },
);
sys(
  "comment",
  "Reply to the owner on a recommendation or project. It goes into the conversation at the bottom of the page, which is closed until they open it. Anything they have to look at in order to answer you goes in initiatives.ask instead.",
  { id: z.string(), text: words(2, 600) },
  (s, a) => {
    say(s, get(s, a.id), "claude", "comment", a.text);
    return { ok: true };
  },
);
sys(
  "withdraw",
  "Take back a recommendation you no longer believe in or that something better replaces.",
  { id: z.string(), reason: z.string().min(5).max(300) },
  (s, a) => {
    const i = get(s, a.id);
    need(i, ["proposed", "changes_requested"], "withdraw it");
    i.stage = "withdrawn";
    say(s, i, "claude", "decision", a.reason);
    return { ok: true };
  },
);
sys(
  "update",
  "Keep a delegated project current: move steps along, add steps, show how it's going, and say where it stands. The answer shows you what the owner sees.",
  {
    id: z.string(),
    steps: z
      .array(
        z.object({
          number: z.number().int().min(1),
          status: z.enum(["todo", "doing", "done", "blocked", "skipped"]),
          note: words(2, 300).optional().describe("where this step is, or what is in the way, under the step"),
        }),
      )
      .optional(),
    addSteps: z
      .array(z.object({ step: words(5, 160), who: z.string(), due }))
      .max(5)
      .optional(),
    progress: progress
      .optional()
      .describe(
        'what the owner sees under the title to tell how it\'s going. Pick the one that answers "is it working?" fastest, and use figures you checked today. It stays until you send a new one, so send a new one whenever the figures change. A bar can start at 0. Otherwise leave it out until you have measured something since the start',
      ),
    note: words(5, 600)
      .optional()
      .describe(
        "where the project stands, near the top of the page: what happened since the last one, what is stuck and what comes next. `progress` is shown above it. It replaces the last one, which stays in the conversation. Link to evidence as in a recommendation",
      ),
    evidence: more,
    result: words(10, 400)
      .optional()
      .describe(
        "what has come of this so far, for the top of the owner's page: what is better now and by how much, next to how it was before. Only what has happened and you have checked, not what you set up or expect. It replaces the last one; leave it out until there is something to tell",
      ),
  },
  (s, a) => {
    const i = get(s, a.id);
    need(i, ["active", "paused"], "track it as a project");
    for (const u of a.steps ?? [])
      if (!i.steps[u.number - 1]) throw new ToolError(`${i.id} has ${i.steps.length} steps, no step ${u.number}`);
    if (a.progress) checkProgress(a.progress);
    addEvidence(i, a.evidence, [a.note, a.result]);
    const reopened = (a.steps ?? []).some(
      (u: { number: number; status: string }) =>
        !open(i.steps[u.number - 1]) && !["done", "skipped"].includes(u.status),
    );
    for (const u of a.steps ?? []) {
      const x = i.steps[u.number - 1];
      x.status = u.status;
      if (u.note) x.note = u.note;
      x.doneAt = u.status === "done" ? s.now : undefined;
    }
    for (const x of a.addSteps ?? []) i.steps.push({ ...x, status: "todo" });
    if (reopened) handOut(s, i);
    else if (a.addSteps?.length) handOut(s, i, i.steps.length - a.addSteps.length);
    clearLists(s, i);
    if (a.progress) i.progress = a.progress.show === "nothing" ? undefined : { ...a.progress, at: s.now };
    if (a.note) {
      i.update = { at: s.now, text: a.note };
      say(s, i, "claude", "work", a.note);
    }
    if (a.result) i.result = { at: s.now, text: a.result };
    return {
      id: i.id,
      ownerSees: firstLook(i),
      steps: i.steps.map((x, n) => `${n + 1}. ${x.step} [${x.status}]`),
      ...(waitingAsks(i).length ? { stillAskingTheOwner: waitingAsks(i).map(q => `${q.id}: ${q.question}`) } : {}),
    };
  },
);
sys(
  "ask",
  "Stop and ask the owner to decide something in a delegated project. Use it when a decision is theirs, for a change of course, and to get permission for an action you weren't given. The question sits alone at the top of the page, so they answer from it and nothing else: whatever they are saying yes to, such as the exact words of a draft, goes in `show`. They can always write back instead of picking, so don't spend an option on that. The answer shows you what they see.",
  {
    id: z.string(),
    question: words(8, 160),
    show: z
      .array(
        z.object({
          title: words(2, 90).describe("what this is, such as who a reply is to and what they complained about"),
          text: words(2, 500).describe("word for word"),
        }),
      )
      .max(6)
      .optional()
      .describe("what the owner has to read in order to answer, shown under the question"),
    why: words(5, 500).describe(
      "what prompted it, what it depends on, what you'd pick, and what happens while you wait. Link to evidence as in a recommendation",
    ),
    evidence: more,
    options: z.array(words(2, 60)).min(2).max(4),
    recommended: z.string().describe("the option you'd pick, word for word"),
    grants: permission.optional().describe("a permission you get only if the owner picks the recommended option"),
  },
  (s, a) => {
    const i = get(s, a.id);
    need(i, ["active", "paused"], "ask about it as a project");
    if (a.grants) checkTargets(s, [a.grants]);
    if (!a.options.includes(a.recommended)) throw new ToolError("recommended must be one of the options");
    addEvidence(i, a.evidence, [a.why]);
    const q: Ask = {
      id: `${i.id}-Q${i.asks.length + 1}`,
      at: s.now,
      question: a.question,
      why: a.why,
      options: a.options,
      recommended: a.recommended,
      ...(a.show?.length ? { show: a.show } : {}),
      grants: a.grants,
      chatBefore: s.stores.chat.messages.length,
    };
    i.asks.push(q);
    return { id: q.id, ownerSees: firstLook(i) };
  },
);
sys(
  "close_question",
  "Take a question off the owner's page because it no longer needs an answer: they answered it by phone or in a message, or things changed. It stays at the top of the page until they answer it or you close it.",
  {
    id: z.string(),
    question: z.string().describe("the question's id, such as R1-Q1"),
    why: words(5, 200).describe("what settled it, shown to the owner"),
  },
  (s, a) => {
    const i = get(s, a.id),
      q = waitingAsks(i).find(x => x.id === a.question);
    if (!q) throw new ToolError(`${a.question} isn't waiting for an answer on ${i.id}`, "not_found");
    q.closed = a.why;
    say(s, i, "claude", "work", `No longer needs your answer: ${q.question} ${a.why}`);
    return { ok: true, stillAskingTheOwner: waitingAsks(i).map(x => `${x.id}: ${x.question}`) };
  },
);
sys(
  "finish",
  "Close a project and say honestly how it turned out against the measure you both agreed on. What it let you do ends with it, changing an app it was for included; only a standing yes to everyday work goes on.",
  {
    id: z.string(),
    verdict: z.enum(["worked", "partly", "did_not_work", "too_early"]),
    final: z
      .number()
      .optional()
      .describe(
        "the measure's value now, in its unit, checked today. The page sets it beside where it started. Needed unless it's too early to tell",
      ),
    result: words(10, 600).describe(
      "what is different now, how it was before, and how you know. Link to evidence as in a recommendation",
    ),
    learned: words(5, 400).describe("what you'd do differently, or what the owner should know for next time"),
    evidence: more,
  },
  (s, a) => {
    const i = get(s, a.id);
    need(i, ["active", "paused"], "finish it");
    if (a.final === undefined && a.verdict !== "too_early")
      throw new ToolError(`give the final number for "${i.measure.what}", which started at ${i.measure.baseline}`);
    addEvidence(i, a.evidence, [a.result, a.learned]);
    if (a.final !== undefined) i.readings.push({ at: s.now, value: a.final });
    i.stage = "done";
    i.outcome = { verdict: a.verdict, result: a.result, learned: a.learned };
    i.result = { at: s.now, text: a.result };
    say(s, i, "claude", "decision", a.result);
    clearLists(s, i);
    return { ok: true };
  },
);

// ---------------- the owner's side ----------------
const text = z.string().trim().max(2000);
const ownerActionSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("comment"), id: z.string(), text: text.min(1), part: z.string().max(40).optional() }),
  z.object({ do: z.literal("request_changes"), id: z.string(), text: text.min(1) }),
  z.object({ do: z.literal("decline"), id: z.string(), text: text.min(1) }),
  z.object({
    do: z.literal("delegate"),
    id: z.string(),
    version: z.number(),
    withhold: z.array(z.number().int()).default([]),
    text: text.optional(),
  }),
  z.object({ do: z.literal("answer"), id: z.string(), ask: z.string(), choice: z.string(), text: text.optional() }),
  z.object({ do: z.literal("step_done"), id: z.string(), number: z.number().int().min(1) }),
  z.object({ do: z.literal("turn_off"), id: z.string(), permission: z.number().int().min(0) }),
  z.object({ do: z.enum(["pause", "resume", "stop"]), id: z.string(), text: text.optional() }),
]);
export type OwnerAction = z.input<typeof ownerActionSchema>;

/** What the owner is replying to: a short name for the page, and in full for Claude. `part` is where on the page they opened the chat. */
export function partOf(i: Initiative, part: string): { label: string; full: string } {
  const [kind, which] = part.split(" "),
    version = `version ${i.version} of the recommendation`,
    quoted = (label: string, what: string, text?: string) =>
      text === undefined ? undefined : { label, full: `${what}: "${text}"` };
  const parts: Record<string, () => { label: string; full: string } | undefined> = {
    all: () => ({ label: i.title, full: i.delegatedAt ? "the project as a whole" : version }),
    why: () => quoted("the problem", `the problem, in ${version}`, i.why),
    solution: () => quoted("the proposed solution", `the proposed solution, in ${version}`, i.solution),
    update: () => quoted("the latest update", "your latest update", i.update?.text),
    result: () => quoted("the results so far", "your results so far", i.result?.text),
    ask: () => {
      const q = i.asks.find(x => x.id === which);
      return (
        q && {
          label: q.question,
          full: `your question ${q.id}: "${q.question}" You explained: "${q.why}" The options were: ${q.options.map(o => `"${o}"${o === q.recommended ? " (your pick)" : ""}`).join(", ")}. The question is ${q.answer ? "answered" : q.closed ? "closed" : "still open"}`,
        }
      );
    },
    other: () => {
      const a = i.alternatives?.[Number(which)];
      return (
        a && {
          label: a.option,
          full: `another option in ${version}: "${a.option}" You left it out because: "${a.whyNot}"`,
        }
      );
    },
    said: () => {
      const e = i.log[Number(which)];
      return (
        e && quoted(e.text, `${e.by === "claude" ? "your" : `${e.who ?? "their own"}'s`} message from ${e.at}`, e.text)
      );
    },
  };
  const found = parts[kind]?.();
  if (!found) throw new ToolError("That part of the page has changed. Open the chat again.", "stale");
  return found;
}

/** Everything the owner can do, whether that is the simulated Frank or a person using the page. */
export function ownerDoes(s: Sim, input: OwnerAction) {
  const a = ownerActionSchema.parse(input),
    i = get(s, a.id),
    log = (kind: Entry["kind"], t: string) => say(s, i, "owner", kind, t, "text" in a && !!a.text);
  const undecided: Stage[] = ["proposed", "changes_requested"],
    before = structuredClone(i),
    said = s.ownerSaid.length,
    lists = new Map([...s.minds.values()].map(m => [m.id, structuredClone({ todos: m.todos, since: m.since })]));
  switch (a.do) {
    case "comment": {
      const about = a.part ? partOf(i, a.part) : undefined;
      log("comment", a.text);
      if (about) {
        i.log.at(-1)!.about = { part: a.part!, label: about.label };
        s.ownerSaid.at(-1)!.about = about.full;
      }
      break;
    }
    case "request_changes":
      need(i, undecided, "ask for changes to it");
      i.stage = "changes_requested";
      i.readOn = s.today;
      log("decision", a.text);
      break;
    case "decline":
      need(i, undecided, "turn it down");
      i.stage = "declined";
      i.readOn = s.today;
      log("decision", `Turned down: ${a.text}`);
      break;
    case "delegate": {
      need(i, undecided, "delegate it");
      if (a.version !== i.version)
        throw new ToolError(`This changed since you opened it. Read version ${i.version} first.`, "stale");
      i.granted = i.permissions.filter((_, n) => !a.withhold.includes(n));
      i.readOn = s.today;
      i.stage = "active";
      i.delegatedAt = s.now;
      i.limits = a.text || undefined;
      i.steps = i.plan.map(p => ({ ...p, status: "todo" as const }));
      const held = i.permissions.filter((_, n) => a.withhold.includes(n)).map(p => p.plainly);
      log(
        "decision",
        [`Delegated to Compass.`, a.text, held.length && `Ask me first before you: ${held.join("; ")}`]
          .filter(Boolean)
          .join(" "),
      );
      handOut(s, i);
      break;
    }
    case "answer": {
      const q = i.asks.find(x => x.id === a.ask);
      if (!q || q.answer || q.closed) throw new ToolError("that question isn't open");
      if (!q.options.includes(a.choice)) throw new ToolError("pick one of the options");
      q.answer = a.choice;
      q.note = a.text || undefined;
      q.answeredAt = s.now;
      if (q.grants && a.choice === q.recommended) i.granted.push(q.grants);
      log("decision", `${q.question} ${a.choice}.${a.text ? ` ${a.text}` : ""}`);
      break;
    }
    case "step_done": {
      need(i, ["active", "paused"], "update its steps");
      const x = i.steps[a.number - 1];
      if (!x) throw new ToolError("no such step");
      x.status = "done";
      x.doneAt = s.now;
      log("work", `Done: ${x.step}`);
      break;
    }
    case "turn_off": {
      need(i, ["done"], "turn off what it still allows");
      const p = i.granted[a.permission];
      if (!p || p.off || !ONGOING[p.action]) throw new ToolError("that isn't something it still allows");
      p.off = true;
      log("decision", `No longer allowed: ${p.plainly}`);
      break;
    }
    case "pause":
      need(i, ["active"], "pause it");
      i.stage = "paused";
      log("decision", `Paused.${a.text ? ` ${a.text}` : ""}`);
      break;
    case "resume":
      need(i, ["paused"], "resume it");
      i.stage = "active";
      log("decision", `Resumed.${a.text ? ` ${a.text}` : ""}`);
      break;
    case "stop":
      need(i, ["active", "paused", "done"], "stop it");
      i.stage = "stopped";
      clearLists(s, i);
      log("decision", `Stopped.${a.text ? ` ${a.text}` : ""}`);
      break;
  }
  s.ownerUndo = { did: DID[a.do], before, said, lists };
  return i;
}
export const DID: Record<OwnerAction["do"], string> = {
  comment: "Comment sent.",
  request_changes: "Changes requested.",
  decline: "Turned down.",
  delegate: "Delegated to Compass.",
  answer: "Answer sent.",
  step_done: "Marked done.",
  turn_off: "Turned off.",
  pause: "Paused.",
  resume: "Resumed.",
  stop: "Stopped.",
};

/** Take back the owner's last step, and what it put on people's lists. Only possible until Claude has been told about it; the clock stands still until then. */
export function ownerUndo(s: Sim) {
  const u = s.ownerUndo;
  if (!u || s.ownerHeard > u.said)
    throw new ToolError("There's nothing to undo. Claude has already seen it.", "too_late");
  s.initiatives[s.initiatives.findIndex(i => i.id === u.before.id)] = u.before;
  s.ownerSaid.length = u.said;
  s.ownerUndo = undefined;
  for (const m of s.minds.values()) {
    const was = u.lists.get(m.id);
    if (was) {
      m.todos = was.todos;
      m.since = was.since;
    }
  }
}

/** Only what the owner may see: no notebook, and nothing of the simulation's hidden truth. */
export const forOwner = ({ conjectures: _private, ...i }: Initiative) => i;
