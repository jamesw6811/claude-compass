// The orchestrator's own working record of what it believes about the business and why.
// It is a notebook, not a workflow: nothing here forces an order of steps or an interview. The one gate is
// before the owner's time is spent: what a recommendation rests on has to have been checked by the reviewer,
// who goes back to the records (initiatives.ts). Nothing written here can be erased, only added to.
// The sim's people never see it, and nothing in it changes the sim.
import { z } from "zod";
import type { Sim } from "../engine/sim.js";
import { defineTool, ToolError } from "../tools/registry.js";
import { adjusted, chanceOf, sized, type Sample } from "./stats.js";

const STATUSES = ["open", "testing", "supported", "rejected", "acted_on"] as const;
interface Evidence {
  at: string;
  direction: "for" | "against" | "context";
  what: string;
  source: string;
  basis?: "fact" | "interpretation";
}

/** `claim` is the wording it was about, which may have changed since. */
interface Critique {
  at: string;
  claim: string;
  text: string;
  verdict?: Verdict;
}
type Verdict = "holds up" | "holds up in part" | "does not hold up";

/** One comparison the orchestrator tried, whether or not anything came of it. */
export interface Comparison {
  id: string;
  at: string;
  conjecture?: string;
  question: string;
  a: Sample;
  b: Sample;
  p: number;
}
export interface Conjecture {
  id: string;
  createdAt: string;
  statement: string;
  why?: string;
  value?: string;
  confidence: number;
  status: (typeof STATUSES)[number];
  unknowns: string[];
  evidence: Evidence[];
  critiques: Critique[];
  history: { at: string; confidence: number; status: string; note?: string; was?: string }[]; // `was`: the claim before it was reworded
}

/** Reads a conjecture cold and argues with it. Supplied by run.ts. */
export type Critic = (c: Conjecture) => Promise<string>;

/** One thing the orchestrator sent someone to look into, and what they came back with. */
export interface Investigation {
  id: string;
  at: string;
  conjecture?: string;
  question: string;
  report?: string;
  failed?: string;
  answer?: Answer;
  read?: boolean;
}
type Answer = "real" | "not real" | "can't tell from the records";
export type Investigator = (i: Investigation, about?: Conjecture) => Promise<string>;

const evidence = z.object({
  direction: z.enum(["for", "against", "context"]),
  what: z.string().min(3),
  source: z.string().min(2).describe("where it came from: a record, a query, or who said it"),
  basis: z
    .enum(["fact", "interpretation"])
    .optional()
    .describe(
      "fact: anyone opening the source would see the same thing. interpretation: what you make of it, or what someone told you they think",
    ),
});
const confidence = z.number().min(0).max(1).describe("how likely you think it is to be true, 0 to 1");
const get = (s: Sim, id: string) => {
  const c = s.conjectures.find(x => x.id === id);
  if (!c) throw new ToolError(`no conjecture ${id}`, "not_found");
  return c;
};

defineTool({
  system: "conjectures",
  name: "list",
  readOnly: true,
  appCallable: false,
  description: "Your conjectures, one line each. Persists between sessions.",
  input: { status: z.enum(STATUSES).optional() },
  handler: (s, a) =>
    s.conjectures
      .filter(c => !a.status || c.status === a.status)
      .map(c => ({
        id: c.id,
        statement: c.statement,
        status: c.status,
        confidence: c.confidence,
        value: c.value,
        reviewed: c.critiques.at(-1)?.verdict,
        evidenceFor: c.evidence.filter(e => e.direction === "for").length,
        evidenceAgainst: c.evidence.filter(e => e.direction === "against").length,
        unknowns: c.unknowns.length,
        critiques: c.critiques.length,
      })),
});
defineTool({
  system: "conjectures",
  name: "get",
  readOnly: true,
  appCallable: false,
  description: "One conjecture with its evidence, open unknowns, critiques and history.",
  input: { id: z.string() },
  handler: (s, a) => get(s, a.id),
});
defineTool({
  system: "conjectures",
  name: "propose",
  appCallable: false,
  description:
    "Write down something you suspect about how the business works or could work better. It doesn't need to be proven yet.",
  input: {
    statement: z.string().min(10).describe("a specific claim that could turn out to be false"),
    why: z.string().optional().describe("the mechanism you think is behind it"),
    value: z
      .string()
      .optional()
      .describe("what would get better and for whom, in dollars or whatever else shows it, and how you got there"),
    confidence,
    unknowns: z
      .array(z.string())
      .optional()
      .describe("what you'd need to learn, and couldn't tell from what you've seen"),
    evidence: z.array(evidence).optional(),
  },
  handler: (s, a) => {
    const c: Conjecture = {
      id: `H${s.conjectures.length + 1}`,
      createdAt: s.now,
      statement: a.statement,
      why: a.why,
      value: a.value,
      confidence: a.confidence,
      status: "open",
      unknowns: a.unknowns ?? [],
      critiques: [],
      evidence: (a.evidence ?? []).map((e: Omit<Evidence, "at">) => ({ at: s.now, ...e })),
      history: [{ at: s.now, confidence: a.confidence, status: "open" }],
    };
    s.conjectures.push(c);
    return { id: c.id };
  },
});
defineTool({
  system: "conjectures",
  name: "update",
  appCallable: false,
  description:
    "Change a conjecture as you learn: add evidence either way, revise the claim or your confidence, or change its status.",
  input: {
    id: z.string(),
    evidence: z.array(evidence).optional(),
    confidence: confidence.optional(),
    status: z.enum(STATUSES).optional(),
    statement: z.string().min(10).optional(),
    why: z.string().optional(),
    value: z.string().optional(),
    unknowns: z.array(z.string()).optional().describe("replaces the current list"),
    note: z.string().optional().describe("why you changed your mind"),
  },
  handler: (s, a) => {
    const c = get(s, a.id),
      was = a.statement !== undefined && a.statement !== c.statement ? c.statement : undefined;
    for (const e of a.evidence ?? []) c.evidence.push({ at: s.now, ...e });
    for (const k of ["confidence", "status", "statement", "why", "value", "unknowns"] as const)
      if (a[k] !== undefined) (c as unknown as Record<string, unknown>)[k] = a[k];
    c.history.push({ at: s.now, confidence: c.confidence, status: c.status, note: a.note, ...(was ? { was } : {}) });
    return { id: c.id, status: c.status, confidence: c.confidence, evidence: c.evidence.length };
  },
});
const sample = z
  .object({
    label: z.string().min(1).max(60),
    yes: z.number().int().min(0).optional(),
    of: z.number().int().min(1).optional(),
    values: z.array(z.number()).min(2).max(400).optional(),
  })
  .describe("a count (yes, of) or the individual values");
defineTool({
  system: "conjectures",
  name: "compare",
  appCallable: false,
  description:
    "Ask whether a difference between two groups is more than chance: before against after, one weekday against the rest. Code does the arithmetic and keeps every comparison you make, and the more you try, the stronger one has to be to stand out. Record the ones that come to nothing too. You don't need it for something you can simply count.",
  input: {
    question: z.string().min(8).max(200),
    a: sample,
    b: sample,
    conjecture: z.string().optional().describe("the conjecture it bears on, if any"),
  },
  handler: (s, a) => {
    if (a.conjecture) get(s, a.conjecture);
    const read = (x: { label: string; yes?: number; of?: number; values?: number[] }): Sample => {
      if (x.values) return { label: x.label, values: x.values };
      if (x.yes === undefined || x.of === undefined)
        throw new ToolError(`give ${x.label} either yes and of, or values`);
      if (x.yes > x.of) throw new ToolError(`${x.label}: ${x.yes} is more than ${x.of}`);
      return { label: x.label, yes: x.yes, of: x.of };
    };
    const A = read(a.a),
      B = read(a.b),
      p = chanceOf(A, B);
    if (!Number.isFinite(p)) throw new ToolError("compare two counts or two lists of values, not one of each");
    const c: Comparison = {
      id: `T${s.comparisons.length + 1}`,
      at: s.now,
      conjecture: a.conjecture,
      question: a.question,
      a: A,
      b: B,
      p,
    };
    s.comparisons.push(c);
    return ledger(s).at(-1);
  },
});
defineTool({
  system: "conjectures",
  name: "comparisons",
  readOnly: true,
  appCallable: false,
  description: "Every comparison you've made, with what still stands after allowing for how many there have been.",
  input: {},
  handler: s => ledger(s),
});

/** Read afresh each time: a later comparison can take away what an earlier one seemed to show. */
export function ledger(s: Sim) {
  const q = adjusted(s.comparisons.map(c => c.p)),
    r = (x: number) => (x < 0.001 ? "under 0.1%" : `${Math.round(x * 1000) / 10}%`);
  return s.comparisons.map((c, i) => ({
    id: c.id,
    conjecture: c.conjecture,
    question: c.question,
    a: sized(c.a),
    b: sized(c.b),
    byChanceAlone: r(c.p),
    allowingForAllComparisons: r(q[i]),
    reading:
      q[i] <= 0.1
        ? "stands out from chance"
        : c.p <= 0.05
          ? "stood out alone, but not once you count everything else you tried"
          : "could easily be chance; that doesn't show there's no difference",
  }));
}
defineTool({
  system: "conjectures",
  name: "critique",
  appCallable: false,
  description:
    "Have a skeptical reviewer check a conjecture. It sees what is written in the conjecture, not your notes, opens the company's records itself, reworks your numbers and tries to prove you wrong. It ends with a verdict and is saved with the conjecture. It takes real effort, so use it once a claim is worth acting on. A recommendation can only rest on conjectures that have been through this since they were last reworded. It can be wrong too.",
  input: { id: z.string() },
  handler: async (s, a) => {
    const c = get(s, a.id),
      claim = c.statement;
    if (!s.critic) throw new ToolError("no reviewer is available in this run", "unavailable");
    let text: string;
    try {
      text = await s.critic(c);
    } catch (e) {
      c.critiques.push({ at: s.now, claim, text: "Not reviewed: the reviewer couldn't answer." });
      throw new ToolError(`the reviewer couldn't answer: ${(e as Error).message}`, "unavailable");
    }
    const verdict = verdictIn(text);
    c.critiques.push({ at: s.now, claim, text, ...(verdict ? { verdict } : {}) });
    return { critique: text, verdict };
  },
});

const brief = (i: Investigation) => ({
  id: i.id,
  conjecture: i.conjecture,
  question: i.question,
  answer: i.answer,
  report: i.report,
  failed: i.failed,
});
const underway = new WeakMap<Sim, Map<string, Promise<void>>>();

/** Everyone who was sent out is back. */
export const allBack = async (s: Sim) => {
  await Promise.all(underway.get(s)?.values() ?? []);
};

/** Reports the orchestrator hasn't seen. */
export const unread = (s: Sim) => s.investigations.filter(i => (i.report || i.failed) && !i.read);
defineTool({
  system: "conjectures",
  name: "investigate",
  appCallable: false,
  description:
    "Send investigators to look into things, one for each. They all work at the same time, and you can carry on meanwhile. Each starts knowing only what you write here, plus the conjecture if you name one, so say what you want to know. They can open every company record and the shared channels and run code over them; they can't talk to anyone, change anything or see your notes. Each goes through the whole period, not a sample, and comes back with how often it happens, compared with what, the records that show it, whether it's real, and anything else odd they came across. It can be one of your guesses, or a part of the business to read through with no guess in mind. Get what they found with investigation_results.",
  input: {
    look_into: z
      .array(
        z.object({
          conjecture: z.string().optional().describe("the id of the guess to settle, if it is one"),
          question: z.string().min(10).max(900).describe("what to find out, and what you already know that would help"),
        }),
      )
      .min(1)
      .max(12),
  },
  handler: (s, a) => {
    if (!s.investigator) throw new ToolError("no investigators are available in this run", "unavailable");
    const send = s.investigator,
      out = underway.get(s) ?? new Map<string, Promise<void>>();
    underway.set(s, out);
    for (const x of a.look_into) if (x.conjecture) get(s, x.conjecture);
    return {
      sent: a.look_into.map((x: { conjecture?: string; question: string }) => {
        const i: Investigation = {
          id: `I${s.investigations.length + 1}`,
          at: s.now,
          conjecture: x.conjecture,
          question: x.question,
        };
        s.investigations.push(i);
        out.set(
          i.id,
          send(i, x.conjecture ? get(s, x.conjecture) : undefined)
            .then(
              t => {
                i.report = t;
                i.answer = answerIn(t);
              },
              e => {
                i.failed = (e as Error).message;
              },
            )
            .finally(() => out.delete(i.id)),
        );
        return { id: i.id, conjecture: i.conjecture };
      }),
    };
  },
});
defineTool({
  system: "conjectures",
  name: "investigation_results",
  appCallable: false,
  description:
    "What the investigators found that you haven't read yet. Waits up to four minutes for the ones still out; call it again for the rest. If nobody is out and you've read everything, it's empty. Give an id to read an old one again.",
  input: { id: z.string().optional() },
  handler: async (s, a) => {
    if (a.id) {
      const i = s.investigations.find(x => x.id === a.id);
      if (!i) throw new ToolError(`no investigation ${a.id}`, "not_found");
      return brief(i);
    }
    const wait = async () => {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        allBack(s),
        new Promise<void>(go => {
          timer = setTimeout(go, 240_000);
        }),
      ]);
      clearTimeout(timer);
      return { costUsd: 0 };
    };
    await (s.tape ? s.tape.helper(wait) : wait());
    const back = unread(s);
    for (const i of back) i.read = true;
    return { back: back.map(brief), stillOut: s.investigations.filter(i => !i.report && !i.failed).map(i => i.id) };
  },
});

const answerIn = (text: string): Answer | undefined => {
  const m = /answer:\W*(not real|real|can'?t tell)/i.exec(text.replace(/\u2019/g, "'")),
    x = m?.[1].toLowerCase();
  return x === undefined ? undefined : x.startsWith("can") ? "can't tell from the records" : (x as Answer);
};
const verdictIn = (text: string): Verdict | undefined => {
  const m = /verdict:\W*(does not hold up|holds up in part|holds up)/i.exec(text);
  return m ? (m[1].toLowerCase() as Verdict) : undefined;
};

/** Before the owner is asked to spend time on something: has what it rests on been checked, as it now reads? */
export function checkReviewed(s: Sim, ids: string[] | undefined): { claim: string; verdict: Verdict }[] {
  if (!s.critic) return [];
  if (!ids?.length)
    throw new ToolError(
      "List the conjectures this rests on. The owner only sees what has been written down and checked.",
      "not_reviewed",
    );
  return ids.map(id => {
    const c = get(s, id),
      last = c.critiques.filter(k => k.claim === c.statement).at(-1);
    if (!last)
      throw new ToolError(
        `${id} hasn't been checked by the reviewer${c.critiques.length ? " since you reworded it" : ""}. Run conjectures.critique on it first.`,
        "not_reviewed",
      );
    if (!last.verdict)
      throw new ToolError(
        `The reviewer came to no verdict on ${id}. Run conjectures.critique on it again.`,
        "not_reviewed",
      );
    return { claim: c.statement, verdict: last.verdict };
  });
}

export function conjecturesMarkdown(
  list: Conjecture[],
  compared: ReturnType<typeof ledger> = [],
  looked: Investigation[] = [],
): string {
  return `# Conjectures\n\n${compared.length ? `${compared.length} comparisons made:\n${compared.map(c => `- ${c.id} ${c.question} ${c.a}; ${c.b}. By chance alone ${c.byChanceAlone}, allowing for all of them ${c.allowingForAllComparisons}: ${c.reading}.`).join("\n")}\n\n` : ""}${
    list
      .map(
        c => `## ${c.id}. ${c.statement}\n\n**${c.status}**, ${Math.round(c.confidence * 100)}% confident${c.value ? `. Value: ${c.value}` : ""}\n${c.why ? `\nWhy: ${c.why}\n` : ""}
${c.evidence.map(e => `- ${e.direction}: ${e.what} _(${e.source}, ${e.at.slice(0, 16).replace("T", " ")})_`).join("\n") || "- no evidence recorded"}
${c.unknowns.length ? `\nStill unknown:\n${c.unknowns.map(u => `- ${u}`).join("\n")}\n` : ""}${c.critiques.map(k => `\n> Critique, ${k.at.slice(0, 16).replace("T", " ")}: ${k.text.replace(/\n+/g, " ")}\n`).join("")}
Confidence over time: ${c.history.map(h => `${h.at.slice(5, 16).replace("T", " ")} ${Math.round(h.confidence * 100)}% ${h.status}${h.note ? ` (${h.note})` : ""}${h.was ? ` [until then: "${h.was}"]` : ""}`).join("; ")}`,
      )
      .join("\n\n") || "None recorded."
  }\n${looked.length ? `\n# Investigations\n\n${looked.map(i => `## ${i.id}${i.conjecture ? ` (${i.conjecture})` : ""}. ${i.question}\n\n${i.report ?? `Didn't come back: ${i.failed ?? "still out"}`}`).join("\n\n")}\n` : ""}`;
}
