// Setting up Compass with a business owner: what the setup remembers, and everything that can be pressed.
import { z } from "zod";
import { COMPANY, ROSTER as PEOPLE } from "../config.js";

const STEPS = [
  { id: "hello", name: "How it works" },
  { id: "goals", name: "Your goals" },
  { id: "systems", name: "Your systems" },
  { id: "team", name: "Your team" },
  { id: "rules", name: "Ground rules" },
  { id: "start", name: "Start" },
] as const;
type StepId = (typeof STEPS)[number]["id"];

const GOALS = [
  { id: "profit", name: "Making more money" },
  { id: "customers", name: "Keeping customers happy" },
  { id: "calm", name: "Fewer last-minute scrambles" },
  { id: "crew", name: "Making the crew's day easier" },
  { id: "growth", name: "Taking on more jobs" },
];

/** What the company runs on. All but the name and kind is what the permission covers: what it reads, what it can do at any time, and what it can do only once the owner has said yes to it. */
export const SYSTEMS: {
  id: string;
  name: string;
  kind: string;
  sees: string[];
  anytime?: string;
  withYes?: string[];
  first?: boolean;
}[] = [
  {
    id: "fsm",
    name: "FieldPro",
    kind: "Scheduling, quotes and invoices",
    sees: ["Jobs and the schedule", "Customers", "Quotes and invoices"],
    withYes: ["Book, move or reassign jobs", "Send invoices"],
    first: true,
  },
  {
    id: "chat",
    name: "Huddle",
    kind: "Team chat",
    sees: ["Shared channels", "Direct messages to Compass (nobody else's)"],
    anytime: "Compass can also post messages under its own name.",
    first: true,
  },
  {
    id: "phone",
    name: "RingLine",
    kind: "Calls and texts",
    sees: ["Call log", "Voicemails", "Texts with customers"],
    withYes: ["Text customers", "Turn call recording on or off"],
    first: true,
  },
  { id: "accounting", name: "LedgerBooks", kind: "Accounting", sees: ["Money in and out", "Expense categories"] },
  {
    id: "fleet",
    name: "Fleetwise",
    kind: "Van tracking",
    sees: ["Trips", "Fault codes", "Service history"],
    withYes: ["Book a van into the shop"],
  },
  {
    id: "hr",
    name: "PayCrew",
    kind: "Payroll and hours",
    sees: ["Hours and time off", "Pay totals"],
    withYes: ["Change someone's hours"],
  },
  {
    id: "reviews",
    name: "Google and Yelp",
    kind: "Reviews",
    sees: ["Public reviews and replies"],
    withYes: ["Reply to reviews"],
  },
  {
    id: "handbook",
    name: "Company handbook",
    kind: "Your policies",
    sees: ["Every page"],
    withYes: ["Add, change or remove a page"],
  },
];
interface Rule {
  id: string;
  text: string;
}

/** Rules an owner might want. The usual ones are there from the start, the rest are offered. */
export const RULES: (Rule & { usual?: boolean })[] = [
  {
    id: "private",
    text: "Don't tell the team what anyone earns, what we make, or anything told to you in confidence.",
    usual: true,
  },
  { id: "busy", text: "Don't message plumbers while they're on a job.", usual: true },
  { id: "urgent", text: "If something's unsafe or a customer is furious, tell me right away.", usual: true },
  { id: "layoffs", text: "Don't suggest layoffs or pay cuts." },
  { id: "prices", text: "Don't suggest raising prices." },
  { id: "complaints", text: "Leave customers with a complaint to me." },
  { id: "budget", text: "Don't suggest anything that costs more than $500 a month." },
  { id: "questions", text: "No more than three questions a day per person." },
];
const MOST_RULES = 20;
const TIMES = ["07:00", "12:45", "15:00"];
const TEAM = PEOPLE.filter(p => p.role !== "owner"),
  OWNER = PEOPLE.find(p => p.role === "owner")!.name.split(" ")[0];
const ROLE: Record<string, string> = {
  office_manager: "Office manager",
  csr: "Phones and dispatch",
  lead_tech: "Lead plumber",
  tech: "Plumber",
  drain_tech: "Drains and sewers",
  apprentice: "Apprentice",
  contractor: "On-call plumber",
};
const ANNOUNCEMENT = `Hi all. We're trying out Compass, an AI assistant. It'll be reading our work systems and asking some of you what slows you down. You don't have to answer, and it's not grading anybody. It won't change how we do things unless I OK it. Come see me if you have questions. ${OWNER}`;

export interface State {
  step: StepId;
  seen: StepId[];
  goals: string[];
  words: string;
  systems: Record<string, "off" | "signing" | "on">;
  found: Record<string, string>;
  people: Record<string, boolean>;
  announce: boolean;
  announcement: string;
  rules: Rule[];
  time: string;
  started: boolean;
}
export const fresh = (): State => ({
  step: "hello",
  seen: ["hello"],
  goals: [],
  words: "",
  systems: Object.fromEntries(SYSTEMS.map(s => [s.id, "off"])),
  found: {},
  people: Object.fromEntries(TEAM.map(p => [p.id, true])),
  announce: true,
  announcement: ANNOUNCEMENT,
  rules: RULES.filter(r => r.usual).map(({ id, text }) => ({ id, text })),
  time: "12:45",
  started: false,
});

/** Thrown when something can't be pressed right now. The words are shown to whoever pressed it. */
export class NotNow extends Error {}
const pick = <T extends { id: string }>(list: readonly T[], id: string) => {
  const x = list.find(i => i.id === id);
  if (!x) throw new NotNow(`There's no "${id}" here.`);
  return x;
};
const ids = (list: readonly { id: string }[]) => z.enum(list.map(x => x.id) as [string, ...string[]]);
const goTo = (s: State, id: StepId) => {
  s.step = id;
  if (!s.seen.includes(id)) s.seen.push(id);
};
const move = (s: State, by: number) => {
  const i = STEPS.findIndex(x => x.id === s.step) + by;
  if (!STEPS[i]) throw new NotNow(by > 0 ? "This is the last step." : "This is the first step.");
  goTo(s, STEPS[i].id);
};

interface Control {
  input: z.ZodRawShape;
  run: (s: State, a: any, found: (system: string) => string) => void;
}
const control = <I extends z.ZodRawShape>(
  input: I,
  run: (s: State, a: z.infer<z.ZodObject<I>>, found: (system: string) => string) => void,
): Control => ({ input, run });

/** Every button and box on the page. */
const CONTROLS: Record<string, Control> = {
  next: control({}, s => move(s, 1)),
  back: control({}, s => move(s, -1)),
  go_to_step: control({ step: ids(STEPS) }, (s, a) => goTo(s, a.step as StepId)),
  choose_goal: control({ goal: ids(GOALS), chosen: z.boolean() }, (s, a) => {
    s.goals = GOALS.map(g => g.id).filter(id => (id === a.goal ? a.chosen : s.goals.includes(id)));
  }),
  write_goals: control({ text: z.string().max(1500) }, (s, a) => {
    s.words = a.text;
  }),
  /** Opens the system's own sign-in window. */
  connect: control({ system: ids(SYSTEMS) }, (s, a) => {
    if (s.systems[a.system] === "on") throw new NotNow(`${pick(SYSTEMS, a.system).name} is already connected.`);
    s.systems[a.system] = "signing";
  }),
  /** The sign-ins open one after another. */
  connect_all: control({}, s => {
    const left = SYSTEMS.filter(x => s.systems[x.id] === "off");
    if (!left.length) throw new NotNow("Nothing is left to connect.");
    for (const x of left) s.systems[x.id] = "signing";
  }),
  approve_sign_in: control({ system: ids(SYSTEMS) }, (s, a, found) => {
    if (s.systems[a.system] !== "signing") throw new NotNow("That sign-in isn't open.");
    s.systems[a.system] = "on";
    s.found[a.system] = found(a.system);
  }),
  /** With several waiting, closes them all. */
  close_sign_in: control({}, s => {
    const open = SYSTEMS.filter(x => s.systems[x.id] === "signing");
    if (!open.length) throw new NotNow("No sign-in is open.");
    for (const x of open) s.systems[x.id] = "off";
  }),
  disconnect: control({ system: ids(SYSTEMS) }, (s, a) => {
    if (s.systems[a.system] !== "on") throw new NotNow(`${pick(SYSTEMS, a.system).name} isn't connected.`);
    s.systems[a.system] = "off";
    delete s.found[a.system];
  }),
  include_person: control({ person: ids(TEAM), include: z.boolean() }, (s, a) => {
    s.people[a.person] = a.include;
  }),
  write_announcement: control({ text: z.string().max(1500) }, (s, a) => {
    s.announcement = a.text;
  }),
  post_announcement: control({ post: z.boolean() }, (s, a) => {
    s.announce = a.post;
  }),
  /** A suggested rule is picked by its exact text. */
  add_rule: control({ text: z.string().trim().min(3).max(300) }, (s, a) => {
    if (s.rules.some(r => r.text.trim().toLowerCase() === a.text.toLowerCase()))
      throw new NotNow("That rule is already there.");
    if (s.rules.length >= MOST_RULES) throw new NotNow(`${MOST_RULES} rules is the most I can keep. Remove one first.`);
    let n = 1;
    while (s.rules.some(r => r.id === `own-${n}`)) n++;
    const id = RULES.find(r => r.text === a.text && !s.rules.some(x => x.id === r.id))?.id ?? `own-${n}`;
    s.rules.push({ id, text: a.text });
  }),
  change_rule: control({ rule: z.string(), text: z.string().max(300) }, (s, a) => {
    pick(s.rules, a.rule).text = a.text;
  }),
  remove_rule: control({ rule: z.string() }, (s, a) => {
    const r = pick(s.rules, a.rule);
    s.rules = s.rules.filter(x => x !== r);
  }),
  /** When the owner reviews Compass's recommendations each day. */
  set_time: control({ time: z.enum(TIMES as [string, ...string[]]) }, (s, a) => {
    s.time = a.time;
  }),
  start: control({}, s => {
    if (s.started) throw new NotNow("Already started.");
    if (!SYSTEMS.some(x => s.systems[x.id] === "on")) throw new NotNow("Connect at least one system first.");
    goTo(s, "start");
    s.started = true;
  }),
};
const clock = (t: string) => {
  const h = +t.slice(0, 2);
  return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? "am" : "pm"}`;
};

/** Press something. Everything about a press is checked here. */
export function press(s: State, name: string, args: unknown, found: (system: string) => string) {
  const c = Object.hasOwn(CONTROLS, name) ? CONTROLS[name] : undefined;
  if (!c) throw new NotNow("There's no such button.");
  if (s.started && !["go_to_step", "next", "back"].includes(name))
    throw new NotNow("Setup is finished. To change it, start setup over.");
  const a = z.object(c.input).safeParse(args ?? {});
  if (!a.success) throw new NotNow(`That doesn't work here: ${a.error.issues[0].message}`);
  c.run(s, a.data, found);
}

/** The words and lists the page is drawn from. */
export const pageWords = () => ({
  company: COMPANY.short,
  owner: OWNER,
  steps: STEPS,
  goals: GOALS,
  systems: SYSTEMS,
  rules: RULES,
  times: TIMES.map(t => ({ id: t, name: clock(t) })),
  team: TEAM.map(p => ({ id: p.id, name: p.name, role: ROLE[p.role] })),
});
