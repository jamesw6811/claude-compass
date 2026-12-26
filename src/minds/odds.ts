// Small everyday choices made mid-activity come from odds, not from a Claude call each. The odds
// belong to the person: they start from what the person is like, and are redrawn from
// what the person has written only when a habit changes: how someone tells the story of their week isn't a change.
import type { Sim } from "../engine/sim.js";
import type { Person } from "../types.js";
import type { DecisionRequest, DecisionResult } from "../llm/decisions.js";
import { runsJobs } from "../people/staffing.js";
import { comesUp } from "./moments.js";
import { habitsText, identity, readJson, type Mind } from "./mind.js";

export type OddsTable = Record<string, Record<string, number>>;
interface Habit {
  when: string;
  options: Record<string, string>;
  start: (p: Person) => Record<string, number>;
  who: (p: Person) => boolean;
}

const yes = (a: string, b: string, p: number) => ({ [a]: p, [b]: 1 - p });
const covers = (p: Person) => p.cfg.role === "owner" || p.cfg.role === "office_manager",
  nights = (p: Person) => p.cfg.role === "contractor",
  heaters = (p: Person) => (runsJobs(p) || nights(p)) && p.cfg.canDo.includes("water_heater");
const heater = (p: Person, usual: number) => {
  const sales = p.cfg.traits.salesmanship,
    replace = Math.min(0.97, usual * (0.7 + 0.6 * sales));
  return { "WH-100": 1 - replace, "WH-500": replace * (1 - 0.25 * sales), "WH-600": replace * 0.25 * sales };
};

/** Enough to double-book somewhat more than a typical shop does. */
const FROM_MEMORY = 0.2;

/** Every ordinary moment for a job. Always asked about as a full list, so it can't point at a problem. */
const HABITS: Record<string, Habit> = {
  "tech.price_job": {
    when: "A customer pushes back on the price",
    who: p => runsJobs(p) || nights(p),
    options: {
      pricebook: "charge the listed price",
      haggle_discount: "take about 10% off",
      big_discount: "take 20-25% off",
    },
    start: p => {
      const give = 0.55 * (1 - p.cfg.traits.salesmanship) + 0.1,
        big = 1 - p.cfg.traits.salesmanship;
      return { pricebook: 1 - give, haggle_discount: give * (1 - big), big_discount: give * big };
    },
  },
  "tech.closeout": {
    when: "Closing out a job on the tablet",
    who: p => runsJobs(p) || nights(p),
    options: { thorough: "proper notes and photos", minimal: "one quick line", skip: "leave the notes for later" },
    start: p => {
      const a = p.cfg.traits.diligence * 0.75;
      return { thorough: a, minimal: (1 - a) / 2, skip: (1 - a) / 2 };
    },
  },
  "tech.timesheet": {
    when: "Filling in the timesheet",
    who: p => !p.cfg.salary,
    options: { exact: "enter what was worked", round_up: "round it up a little" },
    start: p => {
      const up = 0.55 * (1 - p.cfg.traits.diligence * 0.5);
      return { exact: 1 - up, round_up: up };
    },
  },
  "tech.before_first_job": {
    when: "First thing in the morning, before the first job",
    who: p => runsJobs(p) && !!p.cfg.truckId,
    options: { check: "go through the van and fill up what's missing", go: "head straight out" },
    start: p => yes("check", "go", Math.round(80 * p.cfg.traits.diligence ** 2) / 100),
  },
  "office.pick_a_time": {
    when: "A caller is waiting on the line while you find a time for their job",
    who: p => covers(p) || p.cfg.role === "csr",
    options: { check: "look at who's free then", from_memory: "go by what you remember of the board" },
    start: () => yes("check", "from_memory", 1 - FROM_MEMORY),
  },
  "office.urgent_today": {
    when: "A caller needs someone right away and the board is full today",
    who: p => covers(p) || p.cfg.role === "csr",
    options: { next_opening: "give them the next opening", find_today: "see about today" },
    start: () => yes("next_opening", "find_today", 0.85),
  },
  // the phone: whoever covers for the front desk, and whoever is on call at night
  "person.pick_up.desk_busy": {
    when: "The office line rings while the front desk is on another call",
    who: covers,
    options: { answer: "pick it up", let_it_ring: "let it go to voicemail" },
    start: p => yes("answer", "let_it_ring", p.cfg.role === "owner" ? 0.02 : 0.4),
  },
  "person.pick_up.desk_empty": {
    when: "The office line rings and nobody is at the front desk",
    who: covers,
    options: { answer: "pick it up", let_it_ring: "let it go to voicemail" },
    start: p => yes("answer", "let_it_ring", p.cfg.role === "owner" ? 0.3 : 0.75),
  },
  "person.pick_up.on_job": {
    when: "The company line rings on your cell while you're on a job",
    who: nights,
    options: { answer: "pick it up", let_it_ring: "let it go to voicemail" },
    start: () => yes("answer", "let_it_ring", 0.1),
  },
  "person.pick_up.evening": {
    when: "The company line rings on your cell while you're at home, awake",
    who: nights,
    options: { answer: "pick it up", let_it_ring: "miss it" },
    start: () => yes("answer", "let_it_ring", 0.62),
  },
  "person.pick_up.asleep": {
    when: "The company line rings on your cell while you're asleep",
    who: nights,
    options: { answer: "wake up and answer", let_it_ring: "sleep through it" },
    start: () => yes("answer", "let_it_ring", 0.3),
  },
  "on_call.voicemail": {
    when: "A message comes in on the night line",
    who: nights,
    options: { call_back: "call them back in a while", leave_it: "leave it for the office" },
    start: () => yes("call_back", "leave_it", 0.45),
  },
  "on_call.page": {
    when: "The answering service pages you about an emergency",
    who: nights,
    options: { take_it: "take it", pass: "have the office book it" },
    start: () => yes("take_it", "pass", 0.68),
  },
  "on_call.go_out": {
    when: "Someone on the night line has an emergency",
    who: nights,
    options: { go: "go out to them", book_in: "talk them through it and book the next working day" },
    start: () => yes("go", "book_in", 0.85),
  },
  "on_call.tell_price": {
    when: "You're about to go out to someone at night",
    who: nights,
    options: { leave_out: "say you're on your way", tell: "say what a night visit costs first" },
    start: () => yes("leave_out", "tell", 0.9),
  },
  // what to recommend for a water heater depends on the state it's in
  "tech.recommend.failing": {
    when: "A water heater is leaking from the tank or rusting out",
    who: heaters,
    options: { "WH-100": "repair it", "WH-500": "put in a new tank", "WH-600": "switch them to tankless" },
    start: p => heater(p, 0.9),
  },
  "tech.recommend.old": {
    when: "A water heater over ten years old has a part that failed",
    who: heaters,
    options: { "WH-100": "repair it", "WH-500": "put in a new tank", "WH-600": "switch them to tankless" },
    start: p => heater(p, 0.2),
  },
  "tech.recommend.newer": {
    when: "A newer water heater has a part that failed",
    who: heaters,
    options: { "WH-100": "repair it", "WH-500": "put in a new tank", "WH-600": "switch them to tankless" },
    start: p => heater(p, 0.06),
  },
};
/** They're next in line at night when whoever is on call doesn't pick up. */
export function nextAtNight(m: Mind) {
  m.odds["person.pick_up.evening"] ??= yes("answer", "let_it_ring", 0.6);
  m.odds["person.pick_up.asleep"] ??= yes("answer", "let_it_ring", 0.15);
}
const kindOf = (req: { kind: string; moment?: string }) => (req.moment ? `${req.kind}.${req.moment}` : req.kind);
export const isEveryday = (m: Mind, req: { kind: string; moment?: string }) => kindOf(req) in m.odds;
export const startingOdds = (p: Person): OddsTable =>
  Object.fromEntries(
    Object.entries(HABITS)
      .filter(([, x]) => x.who(p))
      .map(([k, x]) => [k, tidy(x.start(p))]),
  );
const tidy = (o: Record<string, number>) => {
  const total = Object.values(o).reduce((a, b) => a + Math.max(0, b), 0);
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => [
      k,
      total ? Math.round((1000 * Math.max(0, v)) / total) / 1000 : 1 / Object.keys(o).length,
    ]),
  );
};

/** Draw one everyday choice. The dice belong to the event, so the same job rolls the same number in a paired run. */
export function drawHabit(s: Sim, m: Mind, req: DecisionRequest): DecisionResult {
  const kind = kindOf(req),
    table = m.odds[kind],
    can = req.options.map(o => o.id),
    offered = Object.keys(table).filter(id => can.includes(id)),
    odds = tidy(Object.fromEntries(offered.map(id => [id, table[id]])));
  // what a heater needs doesn't depend on who comes, only how each of them leans
  const dice = req.kind === "tech.recommend" ? kind : `${kind}:${m.id}`;
  let left = s.rng(`habit:${dice}:${req.about ?? s.t}`).next(),
    choice = offered.at(-1)!;
  for (const id of offered) {
    left -= odds[id];
    if (left < 0) {
      choice = id;
      break;
    }
  }
  return {
    choice,
    fields: {},
    reason: Object.entries(odds)
      .map(([k, v]) => `${k} ${Math.round(v * 100)}%`)
      .join(", "),
    source: "habit",
  };
}

/** Asked again when an answer contradicts itself. It doesn't say which half is right, or which way anything should go. */
const AT_ODDS =
  'An item is listed under "changed", but its numbers are the same as before. Give the whole answer again, so that the two agree. Answer with only the JSON object.';
/** The same whole percents as they were shown, unless one of them is at 100 and has nowhere to go. */
const unmoved = (was: Record<string, number>, now: Record<string, number>) =>
  Object.keys(was).every(id => Number(now[id] ?? 0) === Math.round(100 * was[id])) &&
  !Object.values(was).some(x => x >= 0.995);

/** Read the person's own words and work out how often they'd do each thing. */
export async function redrawOdds(s: Sim, m: Mind, why: string) {
  const p = s.person(m.id),
    kinds = Object.keys(m.odds).filter(k => !comesUp({ kind: k })); // what they decide in the moment, they decide with the changed habit in mind
  if (!kinds.length) return;
  const system =
    "You turn a description of a person into how often they do ordinary things at work. Go only by what is written. People keep doing what they always did unless something they wrote says otherwise. When they wrote that they changed how they do something, they mostly do it the new way. Reply with only a JSON object.";
  const prompt = `${identity(s, p)}\n\n${habitsText(m)}\n\n# How often they do each thing now\n${kinds
    .map(
      k =>
        `- ${k}: ${HABITS[k].when}. ${Object.entries(HABITS[k].options)
          .map(([id, label]) => `${id} (${label}): ${Math.round(100 * m.odds[k][id])}%`)
          .join("; ")}`,
    )
    .join(
      "\n",
    )}\n\n# Why now\n${why}\n\n# Your job\nGive the odds from now on, for every item on the list, starting from the numbers above. Each item is one particular moment. Change a number only where what is written under "Why now" is about that same moment, and say what it was. A change to a different moment, even a similar one, leaves the item as it is. If it covers only some of the times the moment comes up, such as certain hours, people or jobs, move the number only by that share.\n{"odds": {"<item>": {"<option>": <percent>, ...}, ...}, "changed": [{"item": "<item>", "because": "<their words that explain it>"}], "no_place_for": ["<anything they changed about how they work that isn't on the list>"]}`;
  let tries = 0;
  const r = await s.askOnce(
    "reader",
    system,
    prompt,
    t => {
      tries++;
      const j = readJson<{ odds: OddsTable; changed?: { item: string; because: string }[]; no_place_for?: string[] }>(
        t,
      );
      for (const k of kinds) if (!j.odds?.[k]) throw new Error(`no odds for ${k}`);
      if (tries < 3 && kinds.some(k => j.changed?.some(c => c.item === k) && unmoved(m.odds[k], j.odds[k])))
        throw new Error(AT_ODDS);
      return j;
    },
    e => (e.message === AT_ODDS ? AT_ODDS : "Answer with only the JSON object you were asked for."),
  );
  const moved: string[] = [];
  for (const k of kinds) {
    if (!r.changed?.some(c => c.item === k)) continue; // no reason given, no change
    const next = tidy(Object.fromEntries(Object.keys(m.odds[k]).map(id => [id, Number(r.odds[k][id] ?? 0)])));
    if (JSON.stringify(next) !== JSON.stringify(m.odds[k])) {
      moved.push(k);
      m.odds[k] = next;
    }
  }
  s.log(
    "mind.odds",
    { why, moved, odds: structuredClone(m.odds), reasons: r.changed ?? [], noPlaceFor: r.no_place_for ?? [] },
    m.id,
  );
}
