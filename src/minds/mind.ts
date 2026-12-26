// What an employee is made of, and how they are described to Claude.
// They know who they are, how they usually work and everything that has happened to them. Nothing here may
// say what the simulation knows and they don't.
import type { Sim } from "../engine/sim.js";
import type { Person } from "../types.js";
import { AFTER_HOURS_PREMIUM, COMPANY, ROLES, type Domain } from "../config.js";
import { lately, ownerOf, scheduleText, staff } from "../people/staffing.js";
import { dowOfDay, WEEKDAYS, minuteOfDay, dayOf } from "../time.js";
import { startingOdds, type OddsTable } from "./odds.js";
import type { Turn } from "./voice.js";

export interface Todo {
  id: number;
  text: string;
  since: number;
  due?: number;
  step?: { plan: string; number: number; ongoing?: boolean };
  doneOn?: number;
} // step: their part of a plan the owner said yes to. One without an end is crossed off for the day (doneOn) and is back the next morning
interface Activity {
  what: string;
  until: number;
  to?: string;
  /** a wait, lunch or paperwork: they can stop whenever something else needs them */ canStop?: boolean;
}
export interface Mind {
  id: string;
  since: string[]; // what has happened to them that they haven't been told yet
  system?: string;
  turns: Turn[]; // everything so far, as one conversation
  before?: string; // what they remember from before this conversation, once it got long and was summed up
  summedUpAt?: number; // when that was
  recalled: Set<string>; // jobs from before then that have come up again since
  known?: string; // who they are, as they were last told
  line: Promise<unknown>; // one thing is said to them at a time
  plan?: string; // the job list as they last saw it
  voicemails?: string; // the voicemail list as they last saw it (the office)
  voicemailIds?: string[]; // which message each number on that list is
  met?: boolean; // the company's AI assistant has reached them at least once
  heard: Set<string>; // messages said to them out loud, so not news on their phone
  reconsider: string[]; // reasons to work out their everyday odds again tonight
  habits: string[]; // in their own words; only they rewrite them. Their everyday odds are worked out from these
  todos: Todo[];
  listSeen?: number; // when they last looked at it
  reached: { t: number; words: string }[]; // who they've been in touch with, or gone to see
  odds: OddsTable;
  doing?: Activity; // something they chose to do that isn't a job on the board
  at?: string; // where they last drove to
  shortWait?: number; // when they were told that what they wait for is only minutes away
  readTo: number; // how far into the chat they've read
  nextTodo: number;
  calls: Map<string, string[]>; // conversations in progress, by who is on the other end
}

/** Said to every employee, with or without the orchestrator, so comparisons stay fair. */
export const NO_SOLUTIONS =
  "Do your job the way you usually do. You can complain, ask for things for yourself, and share your opinion when asked. Don't analyze how the company runs or design improvements yourself. If someone proposes a change, react as you naturally would: when it makes sense and isn't much trouble, you're usually fine giving it a try.";

export function newMind(s: Sim, p: Person): Mind {
  return {
    id: p.id,
    since: [],
    turns: [],
    line: Promise.resolve(),
    heard: new Set(),
    recalled: new Set(),
    reconsider: [],
    habits: [...(p.cfg.habits ?? [])],
    todos: [],
    reached: [],
    odds: startingOdds(p),
    readTo: s.stores.chat.messages.length,
    nextTodo: 1,
    calls: new Map(),
  };
}

export const clockText = (s: Sim) => {
  const h = Math.floor(s.minute / 60),
    m = s.minute % 60;
  return `${WEEKDAYS[dowOfDay(s.day)]} ${s.today}, ${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
export const first = (p: Person) => p.cfg.name.split(" ")[0];

/** Who they are. Rarely changes. */
export function identity(s: Sim, p: Person): string {
  const boss = ownerOf(s),
    others = staff(s)
      .filter(x => x !== p)
      .map(x => `${x.cfg.name} (${x.id}), ${ROLES[x.cfg.role].title.toLowerCase()}`);
  return `You are ${p.cfg.name}, ${ROLES[p.cfg.role].title.toLowerCase()} at ${COMPANY.name}, a small residential plumbing company. Its phone number is ${COMPANY.phone}. ${p.cfg.persona}${lately(s, p)} ${p.cfg.role === "contractor" ? `Calls to the company come to your cell outside office hours: weekday evenings and nights, and all day on Saturdays and Sundays. You're expected to cover ${scheduleText(p.cfg.shift)}. At any other time, weekend days included, you may take a job that comes in if you choose to.` : `Your hours are ${scheduleText(p.cfg.shift)}.`}${p.cfg.truckId ? ` You drive van ${p.cfg.truckId}.` : ""}${["owner", "office_manager", "csr", "contractor"].includes(p.cfg.role) ? ` Jobs done on nights and weekends are billed at ${AFTER_HOURS_PREMIUM} times the pricebook price.` : ""}
You work with: ${others.join("; ")}.${p === boss ? " You own the place." : ""}`;
}

/** What they know about the orchestrator, and what they made of it at first. What they think later comes from what happens. */
export function aboutAssistant(s: Sim, p: Person): string {
  const t = p.cfg.trust,
    by = (ok: (v: number) => boolean) =>
      Object.entries(t.competence)
        .filter(([, v]) => ok(v))
        .map(([d]) => DOMAIN_WORDS[d as Domain]),
    good = by(v => v >= 0.55),
    bad = by(v => v <= 0.35);
  return `The company has started using ${s.ai}, an AI assistant. It can read the company's systems, posts in the team chat, and may message or call people. ${p.cfg.role === "owner" ? "You brought it in." : "It works for the owner."}
Your first thoughts about it: ${t.intent < 0.35 ? "you suspect it's there to watch people" : t.intent < 0.55 ? "you're not sure if it's there to help or to keep an eye on people" : "you figure it's there to help"}.${good.length ? ` You could see it being good with ${good.join(", ")}.` : ""}${bad.length ? ` You doubt it knows much about ${bad.join(", ")}.` : ""} ${t.monitoringTolerance < 0.35 ? "You don't like being tracked." : t.monitoringTolerance < 0.55 ? "You could live with some tracking if there's a reason for it." : "Being tracked at work doesn't bother you much."} You'll give it a fair chance: if something it asks is reasonable you go along with it, and if it isn't you say why.`;
}
const DOMAIN_WORDS: Record<Domain, string> = {
  routing: "routes",
  scheduling: "scheduling",
  diagnosis: "figuring out what's wrong on a job",
  pricing: "pricing",
  paperwork: "paperwork",
  monitoring: "keeping track of work",
};

/** How they usually work, in their own words. */
export const habitsText = (
  m: Mind,
) => `How you do things, day in, day out. This is you on a normal day, including which day you do what. You don't do it differently just because you could, but you do when you've said you would.
${m.habits.map(h => `- ${h}`).join("\n")}`;

/** Their own to-do list, for when they look at it. */
export const todoText = (m: Mind, day: number) =>
  m.todos
    .filter(t => t.doneOn !== day)
    .map(t => `(${t.id}) ${t.text}${t.due ? `, by ${stampText(t.due)}` : ""}`)
    .join("\n");
const stampText = (t: number) => {
  const h = minuteOfDay(t) / 60;
  return `${WEEKDAYS[dowOfDay(dayOf(t))]} ${Math.floor(h)}:${String((h % 1) * 60).padStart(2, "0")}`;
};

export const saw = (s: Sim, id: string, text: string) => {
  const m = s.minds.get(id);
  m?.since.push(`${s.now.slice(11)} ${text}`);
};

/** Something about today they'd know by the time they start. */
export const knows = (s: Sim, id: string, text: string) => void s.minds.get(id)?.since.push(text);

/** Everyone in the company, and everyone who rings it, is a person. An answer in which one of them says they're an AI is asked for again. */
export const saysTheyreAnAI = (text: string) =>
  /\b(I['’]?m|I am) (not (really |actually )?\p{Lu}\p{L}+, )?((I['’]?m|I am) )?(just |actually |really )?(Claude|Compass|an? (AI|language model))\b/u.test(
    text,
  );
export const A_PERSON = "You're a person, not an AI. Answer again as yourself, in the same form.";

/** The first JSON object in an answer. */
export function readJson<T>(text: string): T {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("no JSON in the answer");
  try {
    return JSON.parse(m[0]) as T;
  } catch {
    return JSON.parse(m[0].replace(/:\s*(none|nothing)\s*([,}])/gi, ": null$2")) as T;
  }
}
