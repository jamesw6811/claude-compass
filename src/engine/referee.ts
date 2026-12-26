// What really comes of something that no ordinary action or rule covers. A stronger model rules on it from what can be seen
// there, and the only changes it can make are the ones listed here, each checked before any of them happens.
import type { Sim } from "./sim.js";
import type { JobTruth, Person } from "../types.js";
import { COMPANY, ROLES, SUPPLY_HOUSE, REPAIR_SHOP } from "../config.js";
import { clockText, readJson, saw } from "../minds/mind.js";
import { dateOfDay, dayOf, dowOfDay, minToTicks, stamp, TICK_MIN } from "../time.js";
import { SHOP, travelMinutes } from "../world/geo.js";
import { employed } from "../people/staffing.js";
import { getsTo, homeOf, inShop, vanAt, vanOn, vanPlace } from "./jobs.js";
import { addMiles, atThatHouse, hasPart, inThePhoto } from "./field.js";
import { towVan } from "./fleetops.js";
import { gasLeakAt } from "./phonebook.js";
import { sendSms } from "./marketing.js";

export interface Ruling {
  t: number;
  by: string;
  place: string;
  doing: string;
  verdict: "yes" | "no" | "partly";
  minutes: number;
  sees: string;
  /** what they really looked at and what was there, which stays true for whoever asks later */ found: string;
  why: string;
  effects: Effect[];
}
export interface Effect {
  do: string;
  [k: string]: unknown;
}
/** Another company answering, and what it knows. */
export interface Outside {
  name: string;
  knows: string;
  tows: boolean;
}

/** Rulings to go by, the same ones in every run. */
const BEFORE = [
  "At a customer's, \"take a photo of the shutoff valve for the file\": yes, 5 minutes, effect photo. From home: no, they aren't there.",
  '"Fit a new shutoff valve while I\'m here", with no job on the board for it: no. Repairs need a booked job, and nothing was fitted.',
  '"Write on the job that the valve was replaced": the note is saved as their words. Whether the valve was replaced doesn\'t change.',
  "\"Look at whether there's a shutoff valve under the sink\", while there: yes, and they're told what the facts say is there. If the facts don't say, they couldn't tell for sure.",
  '"Work out why these jobs keep coming back": no. That can\'t be seen by looking.',
  '"Pick up a part for a colleague on the way home", after their shift: yes, with the time it takes, effects bring and extra_hours.',
  "\"Approve the discount for the customer\", by someone who isn't the owner: no, that needs the owner's own yes.",
  "A repair shop is asked to send the price in writing first: yes, effect text with the figures it knows. Nothing is started.",
];
const HERE = `{"do": "note", "job": <number>, "text": "..."}: a note on a job, saved as their own words
{"do": "photo", "job": <number>}: a photo on a job, taken while they're at that address
{"do": "send_photos", "job": <number>}: text the customer the photos that are on a job
{"do": "bring", "what": "...", "to": "<a job number, a person's id, or shop>", "out_of": "<the van they take it out of, T1 to T7, or empty>"}: they now have a thing with them, and it's handed over when they get there
{"do": "lift", "who": "<person's id>", "place": "<home or shop>"}: they drive someone who is with them there, in the van they have
{"do": "remind", "at": "<YYYY-MM-DDTHH:MM>", "about": "..."}: something they have to do later goes on their own list
{"do": "tell", "who": "<person's id>", "text": "..."}: someone who is with them sees or hears something
{"do": "extra_hours"}: for work after their shift, the time counts as paid hours`;
const OUTSIDE = `{"do": "text", "text": "..."}: the company sends them something in writing, by text
{"do": "ring_back", "at": "<YYYY-MM-DDTHH:MM>", "about": "..."}: the company rings them back then about it`;
const TOW = `\n{"do": "tow", "van": "<T1 to T7>"}: the company picks up a van and brings it in`;

const samePlace = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x === b.x && a.y === b.y;
const isThere = (s: Sim, p: Person) =>
  employed(p) &&
  p.status !== "traveling" &&
  !s.minds.get(p.id)?.doing?.to &&
  (p.status !== "off" || !!s.minds.get(p.id)?.at);
const customerAt = (s: Sim, p: Person) => [...s.customers.values()].find(c => samePlace(c, p));
const placeOf = (s: Sim, p: Person) => {
  const c = customerAt(s, p);
  if (c) return { key: c.id, words: `at ${c.name}'s, ${c.address}` };
  for (const [at, key, words] of [
    [SHOP, "shop", "at our shop"],
    [SUPPLY_HOUSE, "supply_house", "at the supply house"],
    [REPAIR_SHOP, "repair_shop", "at the repair shop"],
    [homeOf(s, p), `home:${p.id}`, "at home"],
  ] as const)
    if (samePlace(at, p)) return { key, words };
  return { key: `${p.x},${p.y}`, words: "somewhere in town" };
};
const fsmOf = (s: Sim, j: JobTruth) => [...s.stores.fsm.jobs.values()].find(x => x._truthId === j.id);
const byNumber = (s: Sim, n: unknown) => {
  const f = [...s.stores.fsm.jobs.values()].find(x => x.number === Number(n)),
    j = f && s.jobs.get(f._truthId);
  return f && j ? { f, j } : undefined;
};
const someone = (s: Sim, id: unknown) => {
  const p = s.people.get(
    String(id ?? "")
      .replace(/^@/, "")
      .toLowerCase(),
  );
  return p && employed(p) ? p : undefined;
};
const tickOf = (at: unknown) => {
  const x = String(at ?? "");
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(x)
    ? Math.round((Date.parse(`${x.slice(0, 16)}Z`) - Date.parse(`${dateOfDay(0)}T00:00Z`)) / (TICK_MIN * 60e3))
    : NaN;
};
const jobFacts = (s: Sim, j: JobTruth) => {
  const f = fsmOf(s, j);
  return `#${f?.number}: ${j.category.replace("_", " ")}, "${f?.summary ?? ""}", ${j.status}${j.assignedTo ? `, ${j.assignedTo}'s` : ""}, ${stamp(j.windowStartTick).slice(0, 16).replace("T", " ")}. ${f?.photos.length ? `Photos on it: ${f.photos.length}.` : "No photos on it."}${f?.notes.length ? ` Notes, which are only what people wrote: ${f.notes.map(n => `${n.by}: ${n.text}`).join(" / ")}` : ""}`;
};

const usual = (s: Sim, van: string) => [...s.people.values()].find(x => x.cfg.truckId === van && employed(x));
const vanHere = (s: Sim, p: Person, van: string) =>
  isThere(s, p) && !inShop(s, van) && !vanAt(s, van).moving && samePlace(vanAt(s, van), p);
function whereVan(s: Sim, van: string): string {
  if (inShop(s, van)) return "at the repair shop";
  const at = vanAt(s, van),
    by = [...s.people.values()].find(x => employed(x) && samePlace(homeOf(s, x), at));
  if (at.moving) return "on the road";
  return by ? `at ${by.cfg.name}'s house` : `at ${vanPlace(s, van)}`;
}
/** What the referee is told: what's true and can be seen, and nothing that nobody could know. */
function facts(s: Sim, p: Person, about: string, company?: Outside): string {
  const place = placeOf(s, p),
    here = isThere(s, p) ? customerAt(s, p) : undefined,
    named = byNumber(s, about.replace(/^#/, "")),
    on = p.status === "onsite" && p.currentJobId ? s.jobs.get(p.currentJobId) : undefined,
    others = [...s.people.values()].filter(x => x !== p && isThere(s, x) && isThere(s, p) && samePlace(x, p)),
    jobs = here
      ? [...s.jobs.values()].filter(j => j.customerId === here.id && j.status !== "canceled").slice(-6)
      : named
        ? [named.j]
        : [],
    carried = s.carried.filter(c => c.by === p.id).map(c => c.what),
    settled = s.rulings.filter(r => r.t < s.t && r.found && (r.place === place.key || r.place === named?.j.customerId));
  return [
    `It's ${clockText(s)}.`,
    company &&
      `${p.cfg.name} is in touch with ${company.name}, and the question is what ${company.name} does. What it knows: ${company.knows}`,
    `${p.cfg.name} (${p.id}), ${ROLES[p.cfg.role].title.toLowerCase()}. ${isThere(s, p) || p.status === "off" ? `They're ${place.words}` : "They're on the road"}, ${p.status === "off" ? "off shift" : on ? `working on #${fsmOf(s, on)?.number}` : "on shift, not on a job"}. ${vanOn(s, p) ? `They have ${vanOn(s, p)} with them.` : "They have no van with them."}${carried.length ? ` They have with them: ${carried.join("; ")}.` : ""}`,
    others.length
      ? `Really there with them: ${others.map(x => `${x.cfg.name} (${x.id})`).join(", ")}. Nobody else from the company is.`
      : "Nobody else from the company is with them, whatever anyone says.",
    `The others: ${[...s.people.values()]
      .filter(x => x !== p && employed(x) && !others.includes(x))
      .map(
        x =>
          `${x.id} ${x.status === "available" || x.status === "onsite" ? `at work, ${placeOf(s, x).words}` : x.status === "traveling" ? "on the road" : x.status}`,
      )
      .join("; ")}.`,
    here &&
      `${gasLeakAt(s, here.id) ? "There's a smell of gas here." : "There's no smell of gas here."} ${atThatHouse(s, here.id)}`,
    jobs.length &&
      `${here ? "Jobs at this very address, where they are now" : "The job it concerns, which is somewhere else"}:\n${jobs.map(j => jobFacts(s, j)).join("\n")}`,
    named && !jobs.includes(named.j) && `It concerns ${jobFacts(s, named.j)}`,
    `Where each van is now, with whose van it usually is:\n${[...s.trucks.keys()].map(id => `${id}${usual(s, id) ? `, ${usual(s, id)!.cfg.name}'s` : ", nobody's"}: ${vanHere(s, p, id) ? "right where they are" : `somewhere else, ${whereVan(s, id)}`}${s.outOfUse.has(id) ? "; out of use, so nobody drives it" : ""}`).join("\n")}`,
    settled.length &&
      `Already looked at there, and settled:\n${settled.map(r => `${stamp(r.t).slice(0, 16).replace("T", " ")}, ${r.by}: ${r.found}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const system = (list: string) =>
  `You are the referee of a realistic simulation of ${COMPANY.name}, a small plumbing company. Its people and the companies they deal with are free to try anything. Most of what they do has fixed rules. You're asked only when none covers it. Decide what really comes of it, the way it would in ordinary life.

Go only by the facts you're given. What someone says, writes or claims isn't a fact, and that includes who was there.
- If they really could do it, say yes. Don't be stricter than life, and don't be kinder.
- If only part of it works, say partly, and which part.
- You have to be in a place to see, touch or photograph what's there. Taking something out of a van, or putting it in, needs that van to be right where they are. If it's somewhere else, say no, and that the van isn't there.
- Checking, repairing, fitting and billing at a customer's only happen on a booked job, through its own steps. So do booking, moving and canceling visits. If they try one of those here, say no and that it takes a job on the board.
- The supply house lets the company's people in at any hour.
- Someone who isn't the owner can't approve what only the owner approves. Nothing here creates or moves money.
- Tell them only what they could see or hear for themselves. Never give a cause, a pattern or advice, and never point out anything that they weren't looking at. If the facts don't settle something, they couldn't tell for sure. Don't make up an answer.
- What was looked at before and settled stays the way it was found.

Everything that changes has to be one of these effects. If it isn't on the list, it doesn't change, so don't say that it did.
${list}

Rulings to go by:
${BEFORE.map(x => `- ${x}`).join("\n")}

Answer with only a JSON object.`;

/** Checks one effect. Says why it can't be, or gives back what makes it happen. */
function check(s: Sim, p: Person, e: Effect, minutes: number, company?: Outside): string | (() => void) {
  const text = String(e.text ?? e.about ?? "").trim(),
    x = e.job === undefined ? undefined : byNumber(s, e.job),
    m = s.minds.get(p.id)!;
  if (company) {
    const at = tickOf(e.at);
    if (e.do === "text" && text)
      return () => {
        s.stores.sms.push({
          ...{ id: `sms_${s.stores.sms.length + 1}`, at: s.now, to: p.id, from: company.name, text },
          direction: "inbound",
        });
        saw(s, p.id, `${company.name} sent you a text: "${text}"`);
      };
    if (e.do === "ring_back" && text && at > s.t)
      return () => void s.ringBacks.push({ t: at, to: p.id, from: company.name, about: text });
    if (e.do === "tow" && company.tows) return () => void towVan(s, String(e.van ?? "").toUpperCase(), p.id);
    return `${e.do} isn't possible here`;
  }
  switch (e.do) {
    case "note":
      if (!x || !text) return "a note needs a job and a text";
      return () => void x.f.notes.push({ by: p.id, on: s.now, text: text.slice(0, 1000) });
    case "photo":
      if (!x) return "a photo needs a job";
      if (!isThere(s, p) || !samePlace(p, s.customers.get(x.j.customerId)!)) return "they aren't at that address";
      return () => void x.f.photos.push(`${s.now.slice(0, 16).replace("T", " ")}, by ${p.id}: ${inThePhoto(s, x.j)}`);
    case "send_photos":
      if (!x?.f.photos.length) return "there are no photos on that job";
      return () =>
        void sendSms(s, x.f.customerId, `Photos from job #${x.f.number}: ${x.f.photos.join("; ")}`, p.id, true);
    case "bring": {
      const what = String(e.what ?? "").trim(),
        to = String(e.to ?? "")
          .trim()
          .toLowerCase(),
        job = byNumber(s, to.replace(/^#/, "")),
        who = someone(s, to),
        van = String(e.out_of ?? "")
          .trim()
          .toUpperCase();
      if (van && !(s.trucks.has(van) && vanHere(s, p, van))) return `${van} isn't where they are`;
      if (!what || !(job || who || to === "shop") || who === p)
        return "say what they bring, and to which job or person";
      return () =>
        void s.carried.push({ by: p.id, what, t: s.t, ...(job ? { job: job.j.id } : who ? { who: who.id } : {}) });
    }
    case "lift": {
      const who = someone(s, e.who),
        at = e.place === "home" ? who && homeOf(s, who) : e.place === "shop" ? SHOP : undefined,
        van = vanOn(s, p);
      if (!who || who === p || !at || !van) return "a lift needs a van, someone to drive and a place";
      if (![p, who].every(y => isThere(s, y) && !["onsite", "sick", "pto"].includes(y.status)) || !samePlace(p, who))
        return "they aren't together, or one of them is on a job";
      return () => {
        const tr = travelMinutes(
            s.rng(`lift:${p.id}:${s.t}`),
            ...([p.x, p.y, at.x, at.y, s.minute / 60, dowOfDay(s.day), s.wx.snow] as const),
          ),
          words = e.place === "home" ? `${who.cfg.name.split(" ")[0]}'s home` : "the shop";
        addMiles(s, p, tr.miles, at, words, s.t, s.t + minToTicks(tr.minutes));
        getsTo(s, p, at);
        Object.assign(who, { x: at.x, y: at.y });
        m.at = words;
        s.minds.get(who.id)!.at = e.place === "home" ? undefined : "the shop";
        saw(s, who.id, `${p.cfg.name.split(" ")[0]} drove you to ${e.place === "home" ? "your home" : "the shop"}.`);
      };
    }
    case "remind": {
      const due = tickOf(e.at);
      if (!text || !(due > s.t)) return "a reminder needs a time that's still to come";
      return () => void m.todos.push({ id: m.nextTodo++, text, since: s.t, due });
    }
    case "tell": {
      const who = someone(s, e.who);
      if (!who || who === p || !text) return "tell whom what?";
      if (!isThere(s, who) || !isThere(s, p) || !samePlace(p, who)) return "they aren't in the same place";
      return () => saw(s, who.id, text);
    }
    case "extra_hours":
      if (p.status !== "off" || p.cfg.salary || p.clockOutTick === undefined || dayOf(p.clockOutTick) !== s.day)
        return "extra hours are only for work after today's shift";
      return () => {
        p.workedMinToday += minutes;
        p.extraMin = (p.extraMin ?? 0) + minutes;
      };
    default:
      return `${e.do} isn't on the list`;
  }
}

/** Rules on something that nothing else covers, and makes the changes that come of it. Undefined if there was no usable ruling, and then nothing happened. */
export async function rule(
  s: Sim,
  p: Person,
  doing: string,
  about = "",
  company?: Outside,
): Promise<Ruling | undefined> {
  const list = company ? `${OUTSIDE}${company.tows ? TOW : ""}` : HERE,
    sinceJoin = (t: number) => dayOf(t) >= s.historyDays,
    alike = s.rulings.filter(r => r.t < s.t && sinceJoin(r.t) === sinceJoin(s.t)).slice(-8);
  let made: (() => void)[] = [],
    r: Ruling;
  try {
    r = await s.askOnce(
      "referee",
      system(list),
      `${facts(s, p, about, company)}\n${alike.length ? `\nEarlier rulings here, to stay in line with:\n${alike.map(x => `- "${x.doing}": ${x.verdict}. ${x.sees}`).join("\n")}\n` : ""}\nWhat ${company ? `they ask ${company.name} for` : "they're trying to do, in their words"}: "${doing}"\n\nAnswer with only {"verdict": "<yes, no or partly>", "minutes": <how long it takes them, 0 to 240>, "sees": "<what they see or hear come of it, said to them, one or two sentences>", "found": "<only if they really looked at something and the facts settle it: what it is and what is there. Otherwise empty>", "effects": [<from the list, or none>], "why": "<your reason, one sentence>"}`,
      t => {
        const a = readJson<Partial<Ruling>>(t),
          verdict = (["yes", "no", "partly"] as const).find(v => v === a.verdict),
          minutes = Number(a.minutes),
          effects = Array.isArray(a.effects) ? a.effects : [];
        if (!verdict || !(minutes >= 0 && minutes <= 240) || !a.sees) throw new Error("not a ruling");
        if (verdict === "no" && effects.length) throw new Error("a no changes nothing");
        const checked = effects.map(e => check(s, p, e, minutes, company)),
          wrong = checked.find(c => typeof c === "string");
        if (wrong) throw new Error(wrong);
        made = checked as (() => void)[];
        return {
          ...{ t: s.t, by: p.id, place: placeOf(s, p).key, doing, verdict, minutes, effects },
          ...{ sees: String(a.sees), why: String(a.why ?? "") },
          found: isThere(s, p) && verdict !== "no" && !company ? String(a.found ?? "").trim() : "",
        };
      },
      "That can't be used. Every effect has to be on the list, with all it needs, and possible given the facts; a no has none. Rule again with only the JSON object.",
    );
  } catch (e) {
    s.log("referee.no_ruling", { doing, about, company: company?.name, error: (e as Error).message }, p.id);
    return undefined;
  }
  for (const change of made) change();
  s.rulings.push(r);
  s.rulings.sort((a, b) => a.t - b.t || (a.by < b.by ? -1 : a.by > b.by ? 1 : 0));
  s.log("referee.ruled", { ...r, about, company: company?.name }, p.id);
  return r;
}

/** Things people brought along are handed over once they're there, and companies ring back when they said they would. */
export function handedOver(s: Sim) {
  for (const j of s.jobs.values()) {
    const p =
      j.part && !hasPart(s, j) && ["booked", "dispatched"].includes(j.status)
        ? s.people.get(j.assignedTo ?? "")
        : undefined;
    if (!p || !isThere(s, p) || !samePlace(p, SUPPLY_HOUSE)) continue;
    j.partIsIn = true;
    saw(s, p.id, `You've picked up ${j.part} for #${fsmOf(s, j)?.number}.`);
  }
  for (const c of s.carried) {
    const p = s.people.get(c.by)!,
      job = c.job ? s.jobs.get(c.job) : undefined,
      who = c.who ? s.people.get(c.who) : undefined,
      to = job ? s.customers.get(job.customerId)! : (who ?? SHOP);
    if (!isThere(s, p) || !samePlace(p, to) || (who && !isThere(s, who))) continue;
    c.done = true;
    const waits = job && ["booked", "dispatched"].includes(job.status) ? job : undefined,
      n = job && fsmOf(s, job)?.number,
      there = [...s.people.values()].filter(x => x !== p && isThere(s, x) && samePlace(x, p));
    if (waits) waits.partIsIn = true;
    saw(s, p.id, `You've handed over ${c.what}${n ? `, for #${n}` : ""}.`);
    for (const x of who ? [who] : there)
      saw(
        s,
        x.id,
        `${p.cfg.name.split(" ")[0]} is here with ${c.what}${n ? `, for #${n}` : ""}.${waits ? ` #${n} is still open, so you can start_job it now.` : ""}`,
      );
    s.log("referee.handed_over", { what: c.what, job: c.job, who: c.who }, p.id);
  }
  s.carried = s.carried.filter(c => !c.done);
  for (const b of s.ringBacks.filter(b => b.t <= s.t)) saw(s, b.to, `${b.from} rings you back: ${b.about}`);
  s.ringBacks = s.ringBacks.filter(b => b.t > s.t);
}
