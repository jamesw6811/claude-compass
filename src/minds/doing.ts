// What people can do. It depends on their job and never on what someone just said to them, so the
// list can't hint at an answer. The agent says what they try; this decides what happens.
import { rule } from "../engine/referee.js";
import type { Sim } from "../engine/sim.js";
import type { CustomerTruth, JobTruth, Person } from "../types.js";
import {
  AFTER_HOURS_PREMIUM,
  COMPANY,
  PRICEBOOK,
  priceItem,
  ROLES,
  SUPPLY_HOUSE,
  REPAIR_SHOP,
  VENDORS,
  type Role,
  PRICES_CHANGE,
  REASONS,
  VISITS,
  KINDS_MEAN,
  VISITS_MEAN,
} from "../config.js";
import {
  askCompany,
  companyFor,
  lineChecked,
  companyListed,
  COMPANIES,
  textCompany,
  vendorNamed,
  type About,
  type Firm,
} from "../engine/phonebook.js";
import { SAYS_WHEN, sendSms } from "../engine/marketing.js";
import {
  addressOnFile,
  callBack,
  callEnded,
  crmLookup,
  deskMessages,
  rings,
  strangersWhoRang,
  street,
  unansweredCall,
  whoRang,
  dealtWith,
  lineBusy,
  settled,
} from "../engine/calls.js";
import {
  bookedMin,
  bookingPool,
  heldOn,
  jobsOn,
  windowsFor,
  canDo,
  cancel,
  createJob,
  doesNot,
  findSlot,
  cutShort,
  moveJob,
  offJobs,
  offRoute,
  openVisits,
  slotAt,
  slotNow,
  vanPlace,
  vanAt,
  vansHere,
  vanToFetch,
  alreadyHas,
  rideOf,
  ridingWith,
  takeOver,
  fsmJob,
  homeOf,
  freeWindows,
  openings,
  takeVan,
  getsTo,
  vanOn,
} from "../engine/jobs.js";
import {
  beingRebuilt,
  cancelService,
  priceWaits,
  rebuildOf,
  sayYes,
  scheduleService,
  towVan,
} from "../engine/fleetops.js";
import { duty, employed, openPosition, ownerOf, proposeHire, roleFrom, runsJobs, worksOn } from "../people/staffing.js";
import { unreachable } from "../people/conversation.js";
import { PM_ID, customerPersona, formatPhone } from "../world/customers.js";
import { SHOP, travelMinutes } from "../world/geo.js";
import {
  dateOfDay,
  dayAndTime,
  dayOf,
  dowOfDay,
  minToTicks,
  minuteOfDay,
  stamp,
  tickAt,
  START_DATE,
  DAY_MS,
  weekday,
  dayOfDate,
  TICKS_PER_DAY,
} from "../time.js";
import { ABOUT_A_QUOTE, bookedByHand, correctBill, followUpQuote, sendInvoice, writeQuote } from "../engine/office.js";
import {
  ask,
  breakOff,
  catchUp,
  changeHabit,
  chatLine,
  comeBack,
  crossOff,
  goingHome,
  inMiddleOf,
  learned,
  occupy,
} from "./live.js";
import { clockText, first, readJson, saw, todoText, type Mind } from "./mind.js";
import { writePage } from "../people/policies.js";
import {
  addMiles,
  bookedFor,
  breakdownCheck,
  dropJob,
  markDone,
  holdJob,
  hasPart,
  earlierJob,
  fieldState,
  inThePhoto,
  scheduleAfterHours,
  GAS_OR_ELECTRIC,
  goNow,
  setsOff,
} from "../engine/field.js";
import { dmId, type FsmCustomer, type Hold } from "../systems/stores.js";
import { fillsNow } from "../engine/restock.js";
import { nextAtNight } from "./odds.js";

export interface Action {
  tool: string;
  [k: string]: unknown;
}
interface Outcome {
  result: string;
  /** it found something out, so they get another turn */ learned?: boolean;
  /** it takes time; they're busy until it's over */ started?: boolean;
  /** it didn't happen, so they hear that before anything they meant to do next */ failed?: boolean;
}
interface Tool {
  name: string;
  how: string;
  /** they hear of it when there's a use for it */ later?: boolean;
  who?: Role[];
  run: (s: Sim, m: Mind, p: Person, a: Action) => Promise<Outcome> | Outcome;
}

const str = (x: unknown) => (x === undefined || x === null ? "" : String(x)).trim(),
  usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const no = (result: string): Outcome => ({ result, learned: true }),
  cant = (result: string): Outcome => ({ result, learned: true, failed: true });
const hm = (t: number) => {
  const h = minuteOfDay(t) / 60;
  return `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
};

// ---------------- the job list ----------------
const status = (j: JobTruth) =>
  ({
    booked: "not started",
    dispatched: "not started",
    traveling: "on the way",
    onsite: "there now",
    completed: "done",
    canceled: "canceled",
  })[j.status];
/** A job on one line. With the day, for one that is looked up by itself. */
const jobLine = (s: Sim, j: JobTruth, withDay = false) => {
  const c = s.customers.get(j.customerId)!,
    fj = fsmJob(s, j.id);
  return `#${fj?.number} ${withDay ? dayAndTime(j.windowStartTick) : hm(j.windowStartTick)}-${hm(j.windowEndTick)} ${(j.symptom ?? fj?.summary ?? j.category.replace("_", " ")).replace(/\byou fixed\b/, "we fixed")}, ${c.name}, ${street(addressOnFile(s, c, j.id))}${j.callbackOfJobId ? `, return visit${s.jobs.get(j.callbackOfJobId)?.assignedTo && s.people.has(s.jobs.get(j.callbackOfJobId)!.assignedTo!) ? `, ${first(s.person(s.jobs.get(j.callbackOfJobId)!.assignedTo!))} did the first one` : ""}` : ""} ${j.part ? `, to fit ${j.part} (${hasPart(s, j) ? "on the van" : "not on the van"})` : ""} [${j.onHold !== undefined && j.status === "booked" ? "started, on hold" : status(j)}]`;
};

/** They don't turn up before the customer expects them, so say when they'll go. */
export const leaving = (s: Sim, p: Person, j: JobTruth) => {
  const at = setsOff(s, p, j),
    t = (x: number) => stamp(x).slice(11, 16),
    van = vanOn(s, p);
  return at <= s.t
    ? `You set off now${van ? `, driving ${van}` : ""}.`
    : `The customer expects you from ${t(j.windowStartTick)}, so you set off around ${t(at)}${van ? ` in ${van}` : ""}.`;
};
/** The next job at this customer's that nobody has started and this person could do. */
const openAt = (s: Sim, p: Person, c: CustomerTruth) =>
  [...s.jobs.values()]
    .filter(
      j =>
        j.customerId === c.id && ["booked", "dispatched"].includes(j.status) && canDo(p, j.category) && !!j.assignedTo,
    )
    .sort((a, b) => a.windowStartTick - b.windowStartTick)[0];
const atTheirs = (s: Sim, p: Person, j: JobTruth) => {
  const c = s.customers.get(j.customerId)!;
  return p.x === c.x && p.y === c.y;
};
/** They drove to a customer's where there's a job they could do today, and haven't begun. */
export const notStarted = (s: Sim, p: Person) =>
  s.minds.get(p.id)?.at
    ? [...s.jobs.values()].find(
        j =>
          dayOf(j.windowStartTick) === s.day &&
          j.status === "booked" &&
          atTheirs(s, p, j) &&
          openAt(s, p, s.customers.get(j.customerId)!) === j,
      )
    : undefined;
/** They're at a customer's where nobody has a job open, under way or finished today, so nothing has been done about whatever is wrong. */
export const noJobHere = (s: Sim, p: Person): boolean =>
  !["traveling", "onsite", "sick", "pto", "quit"].includes(p.status) &&
  !!s.minds.get(p.id)?.at &&
  [...s.customers.values()].some(c => c.x === p.x && c.y === p.y && !openAt(s, p, c)) &&
  ![...s.jobs.values()].some(
    j =>
      (j.status === "onsite" || (j.status === "completed" && j.endTick !== undefined && dayOf(j.endTick) === s.day)) &&
      atTheirs(s, p, j),
  );
/** They're still where they finished a job today, with nothing else booked there. */
export const finishedHere = (s: Sim, p: Person): boolean =>
  !["traveling", "onsite", "sick", "pto", "quit"].includes(p.status) &&
  !openVisitHere(s, p) &&
  [...s.jobs.values()].some(
    j => j.status === "completed" && j.endTick !== undefined && dayOf(j.endTick) === s.day && atTheirs(s, p, j),
  );
const openVisitHere = (s: Sim, p: Person) =>
  [...s.customers.values()].some(c => c.x === p.x && c.y === p.y && openAt(s, p, c));
/** They're at a customer's whose open job is booked for another day, and could do it now. */
export const aheadOfTime = (s: Sim, p: Person): JobTruth | undefined => {
  const here = s.minds.get(p.id)?.at
    ? [...s.customers.values()].filter(c => c.x === p.x && c.y === p.y).map(c => openAt(s, p, c))
    : [];
  return here.find(j => j && j.status === "booked" && dayOf(j.windowStartTick) > s.day);
};
export const dayPlan = (s: Sim, p: Person): string => {
  const lead = p.cfg.ridesWith ? s.people.get(p.cfg.ridesWith) : undefined;
  if (lead && employed(lead) && ["sick", "pto"].includes(lead.status))
    return `You ride with ${first(lead)}, who's off today, so there's nobody to ride with.`;
  if (lead && employed(lead))
    return `You ride with ${first(lead)}, so ${first(lead)}'s jobs are yours today:\n${dayPlan(s, lead)}`;
  const order = s.routes.get(p.id) ?? [],
    js = jobsOn(s, p.id, s.day).sort((a, b) => (order.indexOf(a.id) + 1 || 99) - (order.indexOf(b.id) + 1 || 99));
  return js.map(j => `${jobLine(s, j)}${notesBefore(s, j)}`).join("\n") || "No jobs of your own on the board.";
};
/** What others wrote on a job that hasn't been started, for whoever is going there. */
const notesBefore = (s: Sim, j: JobTruth) => {
  const notes = ["booked", "dispatched", "traveling"].includes(j.status) ? (fsmJob(s, j.id)?.notes ?? []) : [];
  return notes.length
    ? `. Notes: ${notes
        .slice(-3)
        .map(n => `${n.by}: ${n.text.slice(0, 300)}`)
        .join(" / ")}`
    : "";
};
/** Someone whose call nobody answered, whether or not they left a message. */
const missedFrom = (s: Sim, number: string) => {
  const c = whoRang(s, number);
  return c && unansweredCall(s, c.id);
};
/** By job number, or by the number of its bill, which is what the billing software shows. */
const byNumber = (s: Sim, n: unknown) => {
  const no = str(n).replace("#", ""),
    f =
      [...s.stores.fsm.jobs.values()].find(x => x.number === Number(no)) ??
      s.stores.fsm.jobs.get([...s.stores.fsm.invoices.values()].find(i => billNo(i) === no)?.jobId ?? "");
  return f && { f, j: s.jobs.get(f._truthId)! };
};

/** The number the customer and the billing software know a bill by. */
const billNo = (i: { id: string }) => i.id.replace(/\D/g, "");
const truthOf = (s: Sim, c: { id: string }) => s.customers.get(s.stores.crmTruth.get(c.id)!);
/** The office's customer list is messy ("Taylor, Andrew", "Michelle ampbell"), so go by the words in the name as written and by who it really is. */
const customersNamed = (s: Sim, name: string) => {
  const words = name
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
    has = (n: string) => words.length > 0 && words.every(w => n.toLowerCase().includes(w));
  return [...s.stores.fsm.customers.values()].filter(c => has(c.name) || has(truthOf(s, c)?.name ?? ""));
};
const nameIn = (said: string) => said.split(/[,;(#\d]| at /)[0];
/** Did they give this address? */
const saysAddress = (said: string, ...addresses: (string | undefined)[]) =>
  addresses.some(
    a =>
      a &&
      ` ${said.toLowerCase()}`
        .split(street(a).toLowerCase())
        .slice(0, -1)
        .some(x => !/\d$/.test(x)),
  );
/** The one they've pinned down with a job number or a street address, as you would when two people share a name. */
const pinnedDown = (s: Sim, said: string) => {
  const job = (said.match(/\b\d{5}\b/g) ?? []).map(n => byNumber(s, n)).find(Boolean);
  if (job) return s.stores.fsm.customers.get(job.f.customerId);
  if (!/\d/.test(said)) return;
  const at = (c: FsmCustomer) => saysAddress(said, c.address, truthOf(s, c)?.address);
  return nameIn(said).trim()
    ? customersNamed(s, nameIn(said)).find(at)
    : [...s.stores.fsm.customers.values()].find(c => !c.mergedInto && at(c));
};
/** The customers of that name whom they, or the one they ride with, still have to see today. */
const ownToday = (s: Sim, p: Person, said: string): FsmCustomer[] => {
  const words = (n: string) =>
      n
        .toLowerCase()
        .split(/[^\p{L}']+/u)
        .filter(Boolean),
    asked = words(said);
  if (!asked.length || /\d/.test(said)) return [];
  const theirs = [p.id, p.cfg.ridesWith]
    .flatMap(id => (id ? jobsOn(s, id, s.day) : []))
    .filter(j => j.status !== "completed" && asked.every(w => words(s.customers.get(j.customerId)!.name).includes(w)));
  return [
    ...new Map(theirs.map(j => [j.customerId, s.stores.fsm.customers.get(fsmJob(s, j.id)!.customerId)!])).values(),
  ];
};
/** Who a name means: the customer they still have to see today, or else someone on file, or someone who rang and isn't yet. Two people can share a name, and whoever says it without more means the one there's something going on with: the job or the call closest to now. */
const whoTheyMean = (s: Sim, said: string, p?: Person): { file?: FsmCustomer; stranger?: CustomerTruth } => {
  const file = pinnedDown(s, said);
  if (file) return { file };
  const own = p ? ownToday(s, p, said) : [];
  if (own.length === 1) return { file: own[0] };
  const rang = strangersWhoRang(s, nameIn(said)),
    there = rang.find(c => saysAddress(said, c.address));
  if (there) return { stranger: there };
  const calls = (who?: string) => s.calls.filter(x => x.customerId === who && x.t <= s.t).map(x => x.t),
    away = (times: number[]) => Math.min(1e9, ...times.map(t => Math.abs(t - s.t))),
    all = customersNamed(s, said),
    ranked = (all.length ? all : customersNamed(s, nameIn(said)))
      .map(c => ({
        c,
        away: away([
          ...[...s.stores.fsm.jobs.values()]
            .filter(j => j.customerId === c.id && j.status !== "Canceled")
            .map(j => s.jobs.get(j._truthId)!.windowStartTick),
          ...calls(s.stores.crmTruth.get(c.id)),
        ]),
      }))
      .sort((a, b) => a.away - b.away || b.c.createdOn.localeCompare(a.c.createdOn));
  return rang.length && !(ranked[0]?.away <= away(calls(rang[0].id))) ? { stranger: rang[0] } : { file: ranked[0]?.c };
};
const STOP_FIRST =
  " To go somewhere else first, stop here: hold_job if you'll carry on with it later, drop_job if you're handing it back to the office.";
/** They're driving somewhere of their own choosing or back to the shop, so they can still turn round. */
const turning = (s: Sim, p: Person, m: Mind) => {
  const van = vanOn(s, p);
  return (
    (!!m.doing?.to || (p.status === "available" && (fieldState(p).returnTick ?? 0) > s.t)) &&
    !!van &&
    (s.trucks.get(van)!.trip?.until ?? 0) > s.t
  );
};
const turnRound = (s: Sim, p: Person, m: Mind) => {
  if (!turning(s, p, m)) return;
  cutShort(s, p);
  m.doing = m.at = undefined;
  Object.assign(fieldState(p), { atShop: false, returnTick: undefined, goingHome: false, readyTick: s.t });
};
/** Only a name, and it fits several customers: who they are, with their numbers, so whoever is calling picks one. */
const severalFit = (s: Sim, said: string, p: Person): string | undefined => {
  const words = said.trim().toLowerCase().split(/\s+/),
    own = ownToday(s, p, said);
  if (own.length > 1)
    return `You have more than one ${said.trim()} to see today: ${own.map(c => `${c.name}, ${street(c.address)}`).join("; ")}. Say which one, by full name and address.`;
  if (own.length || /\d/.test(said) || said.trim().length < 2) return;
  const has = (n: string) => {
      const theirs = n.toLowerCase().split(/[^\p{L}']+/u);
      return words.every(w => theirs.includes(w));
    },
    known = new Set(s.stores.crmTruth.values()),
    fit = [
      ...new Set([
        ...s.calls
          .filter(x => x.customerId && x.t <= s.t && x.t > s.t - 14 * TICKS_PER_DAY)
          .map(x => s.customers.get(x.customerId!)!)
          .reverse(),
        ...[...known].map(id => s.customers.get(id)!),
      ]),
    ].filter(c => c && has(c.name));
  if (fit.length < 2) return;
  return `Several customers are called ${said.trim()}: ${fit
    .slice(0, 8)
    .map(c => `${c.name}, ${street(c.address)}, ${formatPhone(c.phone)}`)
    .join(
      "; ",
    )}${fit.length > 8 ? `; and ${fit.length - 8} more` : ""}. Say which one, by full name and address or by phone number.`;
};
/** The one with that phone number. */
const byPhone = (s: Sim, said: string): ReturnType<typeof whoTheyMean> | undefined => {
  if (!isPhone(said)) return;
  const c = whoRang(s, said),
    file = c && [...s.stores.fsm.customers.values()].filter(f => !f.mergedInto && truthOf(s, f)?.id === c.id).at(-1);
  return file ? { file } : c && s.calls.some(x => x.customerId === c.id && x.t <= s.t) ? { stranger: c } : {};
};
/** A whole phone number and no words, except for what it is. */
const isPhone = (said: string) =>
  /^[\d\s()+.-]+$/.test(said.replace(/^(customer|phone|number|call)\b/i, "")) &&
  [7, 10, 11].includes(said.replace(/\D/g, "").length);
/** The others by that name, so nobody takes one for the other. */
const namesakes = (s: Sim, c: { id: string; name: string }) => {
  const them = truthOf(s, c) ?? c,
    same = (n?: string) => n?.toLowerCase() === them.name.toLowerCase();
  return [
    ...new Set([
      ...[...s.stores.fsm.customers.values()]
        .filter(x => truthOf(s, x)?.id !== them.id && (same(x.name) || same(truthOf(s, x)?.name)))
        .map(x => street(x.address)),
      ...strangersWhoRang(s, them.name)
        .filter(x => x.id !== them.id)
        .map(x => `${street(x.address)} (rang lately, not in the system yet)`),
    ]),
  ];
};
/** Which of the people by that name it was, when there are more. */
const whichOne = (s: Sim, c: { id: string; name: string; address: string }, asked: string, didnt: string) => {
  const others = namesakes(s, c),
    named = saysAddress(asked, c.address) || /\b\d{5}\b/.test(asked);
  return others.length
    ? {
        at: ` at ${street(c.address)}${named ? ", as you asked" : ""}`,
        others: ` (Another customer has the same name, at ${others.join(" and at ")}. ${didnt})`,
      }
    : { at: "", others: "" };
};
const alsoNamed = (s: Sim, c: { id: string; name: string }) => {
  const at = namesakes(s, c);
  return at.length
    ? ` There's also a ${(truthOf(s, c) ?? c).name} at ${at.join(" and at ")}, someone else; give the address or a job number to mean them.`
    : "";
};
/** Their record. Someone who has rung and isn't in the system yet is put in it, the way a new caller is when they're booked. */
const onFile = (s: Sim, name: string, by: Person) => {
  const { file, stranger } = whoTheyMean(s, name, by);
  return file ?? (stranger && s.stores.fsm.customers.get(crmLookup(s, stranger, by)));
};
const person = (s: Sim, x: unknown) => {
  const q = str(x).replace(/^@/, "").toLowerCase();
  return [...s.people.values()].find(
    p => employed(p) && (p.id === q || p.cfg.name.toLowerCase() === q || p.cfg.name.toLowerCase().split(" ")[0] === q),
  );
};

/** What has been paid on a job, one line for each payment. */
const paidOn = (s: Sim, j: JobTruth) => {
  const id = fsmJob(s, j.id)?.invoiceId,
    all = (id && s.stores.fsm.invoices.get(id)?.payments) || [];
  return all
    .map(
      x => `${x.amount < 0 ? `${usd(-x.amount)} refunded` : `${usd(x.amount)} by ${x.method}`} on ${x.on.slice(0, 10)}`,
    )
    .join(" and ");
};

/** Urgent ones first, then the newest. */
const voicemails = (s: Sim) =>
  s.voicemailQueue
    .map(id => s.calls.find(c => c.id === id)!)
    .sort((a, b) => Number(b.urgency === "emergency") - Number(a.urgency === "emergency") || b.t - a.t);
const drafts = (s: Sim) => {
  const all = [...s.stores.fsm.invoices.values()].filter(i => i.status === "Draft" && i.total > 0),
    noted = (i: { jobId: string }) => s.stores.fsm.jobs.get(i.jobId)!.notes.length > 0;
  return { ready: all.filter(noted), bare: all.filter(i => !noted(i)) };
};

// ---------------- looking things up ----------------
const BOOKS: Role[] = ["owner", "office_manager"],
  OFFICE: Role[] = [...BOOKS, "csr"];

const forwarding = (s: Sim) => {
  const pol = s.stores.policy,
    on = duty(s, "on_call"),
    from = `${Math.floor(pol.forward_from / 60)}:${String(pol.forward_from % 60).padStart(2, "0")}`,
    next = pol.night_backup ? s.people.get(pol.night_backup) : undefined;
  return `${pol.after_hours_answering_service ? "Night Owl Answering picks up nights and weekends and pages whoever is on call." : `Nights and weekends ring ${on ? first(on) : "nobody"}${next ? `, and then ${first(next)} if there's no answer` : ", and nobody after that"}.`} On weekdays, calls nobody at the shop picks up ${pol.forward_from < 17 * 60 ? `ring ${on ? first(on) : "nobody"} from ${from}` : "go to voicemail until 17:00"}.`;
};
/** Reading the list also settles which number is which for them, until they next read it. */
export const voicemailsFor = (s: Sim, m: Mind) => {
  m.voicemailIds = voicemails(s).map(c => c.id);
  return voicemailList(s);
};
export const voicemailList = (s: Sim) =>
  voicemails(s)
    .map(
      (c, n) =>
        `${n + 1}. ${c.gist}, ${dayAndTime(c.t)}${c.urgency === "emergency" ? ", urgent" : ""}${c.customerId ? `, from ${formatPhone(s.customers.get(c.customerId)!.phone)}` : ""}${c.awaitsTime ? ` (${first(s.person(c.awaitsTime.by))} ${c.answered ? "talked to them" : "rang them back"} ${dayAndTime(c.awaitsTime.t)}: they're waiting to hear a time)` : ""}`,
    )
    .slice(0, 12)
    .join("\n") + (s.voicemailQueue.length > 12 ? `\nand ${s.voicemailQueue.length - 12} more` : "") || "None waiting.";
/** A date in whatever form they wrote it. Not a number if it isn't one. */
const dayWritten = (date: string) => Math.round((Date.parse(date) - START_DATE.getTime()) / DAY_MS);
const dayAsked = (s: Sim, a: string) => {
  const d = /\d{4}-\d\d-\d\d/.exec(a)?.[0];
  return d ? dayOfDate(d) : s.day + (/tomorrow/i.test(a) ? 1 : 0);
};
const localNumber = (phone: string) => phone.replace(/\D/g, "").replace(/^(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
/** Other records the software has for the same person, which nobody has merged. */
const records = (s: Sim, c: FsmCustomer) =>
  [...s.stores.fsm.customers.values()]
    .filter(x => x.id !== c.id && !x.mergedInto && truthOf(s, x)?.id === truthOf(s, c)?.id)
    .map(x => {
      const theirs = [...s.stores.fsm.jobs.values()].filter(j => j.customerId === x.id).slice(-4);
      return ` There's another record for them, ${x.name} at ${street(x.address)}, with ${theirs.length ? `job ${theirs.map(j => `#${j.number}`).join(", ")}` : "no jobs"}.`;
    })
    .join("");
const wordsIn = (a: string) =>
  a
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(w => w.length > 2 && !/^(the|handbook|company|for|about|list|page|pages)$/.test(w));
const pagesOn = (s: Sim, a: string) =>
  s.stores.handbook.filter(p => wordsIn(a).some(w => `${p.title} ${p.text}`.toLowerCase().includes(w)));
const LOOK: {
  what: string;
  who?: Role[];
  /** works, but they'd have to think of it */ unsaid?: boolean;
  find: (s: Sim, p: Person, about: string) => string;
}[] = [
  {
    what: "my jobs (today, tomorrow, or another day, written year-month-day)",
    find: (s, p, a) => {
      const day = dayAsked(s, a),
        when = day === s.day ? "Today" : day === s.day + 1 ? "Tomorrow" : dateOfDay(day),
        js = jobsOn(s, p.id, day);
      return js.length ? `${when}:\n${js.map(j => jobLine(s, j)).join("\n")}` : `${when}: nothing booked for you.`;
    },
  },
  {
    what: "job (a job number)",
    find: (s, _p, a) => {
      const x = byNumber(s, a.match(/\d{5}/)?.[0]);
      if (!x) return "No job with that number.";
      const inv = x.f.invoiceId ? s.stores.fsm.invoices.get(x.f.invoiceId) : undefined;
      const parts = x.j.status === "completed" && x.j.partsCost > 0 ? ` Parts cost us ${usd(x.j.partsCost)}.` : "";
      const moved = x.f.firstAppointment
        ? ` The customer was first given ${weekday(x.f.firstAppointment.start)} ${x.f.firstAppointment.start.slice(5, 16).replace("T", " ")}; moved ${x.f.timesMoved === 1 ? "once" : `${x.f.timesMoved} times`} since.`
        : "";
      return `${jobLine(s, x.j, true)}.${moved} Tech: ${x.f.technicianIds.join(", ")}. Notes: ${x.f.notes.map(n => `${n.by}: ${n.text}`).join(" / ") || "none"}.${x.f.photos.length ? ` Photos: ${x.f.photos.join("; ")}.` : ""}${inv ? ` Invoice ${billNo(inv)}, ${usd(inv.total)}${inv.discount ? `, ${usd(inv.discount)} off` : ""}, ${inv.sentOn ? `sent ${inv.sentOn.slice(0, 10)}${inv.sentBy ? ` by ${inv.sentBy}` : ""}, ` : ""}${inv.status.toLowerCase()}. ${paidOn(s, x.j) ? `Payments: ${paidOn(s, x.j)}.` : "No payments."}` : ""}${parts}`;
    },
  },
  {
    what: "customer (a name or a phone number)",
    find: (s, p, a) => {
      const q = a.replace(/^customer\s*/i, ""),
        { file: c, stranger } = byPhone(s, q) ?? whoTheyMean(s, q, p),
        same = customersNamed(s, q),
        rang = stranger && s.calls.filter(x => x.customerId === stranger.id && x.t <= s.t).at(-1);
      if (stranger && rang)
        return `${stranger.name}, ${street(stranger.address)}, isn't in the system yet. They rang on ${dayAndTime(rang.t)}: ${rang.gist}. Booking a job for them, or adding a note on them, puts them in.${alsoNamed(s, stranger)}`;
      if (!c) return "Nobody by that name in the system.";
      if (!q.trim().includes(" ") && same.length > 1)
        return `${same.length} by that name: ${same
          .slice(0, 12)
          .map(x => x.name)
          .join(", ")}. Which one?`;
      const js = [...s.stores.fsm.jobs.values()].filter(j => j.customerId === c.id).slice(-6);
      return `${c.name}, ${c.address}${c.phones.length ? `, ${c.phones.join(" or ")}` : ""}.${alsoNamed(s, c)} Notes: ${c.notes || "none"}. Recent jobs: ${js.map(j => `#${j.number} ${weekday(j.appointment.start)} ${j.appointment.start.slice(5, 10)} ${j.jobType}, "${(s.jobs.get(j._truthId)?.symptom ?? j.summary).slice(0, 80)}" (${j.status.toLowerCase()}, ${j.technicianIds.join(", ")})`).join("; ") || "none"}.${records(s, c)}`;
    },
  },
  {
    what: "prices",
    find: () =>
      `${PRICEBOOK.map(p => `${p.name} ${usd(p.price)}${p.code === "SV-100" ? " (not charged when the repair goes ahead)" : ""}`).join("; ")}. Jobs on nights and weekends are ${AFTER_HOURS_PREMIUM} times these prices. ${PRICES_CHANGE}`,
  },
  {
    what: "the board (everyone's jobs and free arrival windows today, or on another day, written year-month-day)",
    who: OFFICE,
    find: (s, _p, a) => {
      const day = dayAsked(s, a),
        off = [...s.people.values()].filter(
          p => employed(p) && (p.ptoDays.has(day) || (day <= s.day && p.sickDays.has(day))),
        );
      return (
        [...s.people.values()]
          .filter(p => employed(p) && jobsOn(s, p.id, day).length)
          .map(
            p =>
              `${first(p)}: ${jobsOn(s, p.id, day)
                .map(j => jobLine(s, j))
                .join(" | ")}`,
          )
          .join("\n") || "Nothing on the board."
      )
        .concat(
          day < s.day
            ? ""
            : `\nFree windows: ${
                bookingPool(s)
                  .map(p => ({ p, free: freeWindows(s, p, day) }))
                  .filter(x => x.free.length)
                  .map(x => `${first(x.p)} ${x.free.map(h => `${h}:00`).join(", ")}`)
                  .join("; ") || "none"
              }.`,
        )
        .concat(
          heldOn(s, day)
            .map(h => `\nHeld: ${first(s.person(h.who))} ${h.hour}:00${h.why ? ` (${h.why})` : ""}.`)
            .join(""),
        )
        .concat(off.length ? `\nOff that day: ${off.map(first).join(", ")}.` : "");
    },
  },
  {
    what: "the phone log (today's, or a date)",
    who: OFFICE,
    find: (s, _p, a) => {
      const day = Math.min(s.day, dayAsked(s, a)),
        date = dateOfDay(day);
      const c = s.stores.phone.records.filter(
        r => r.direction === "inbound" && !r.to.includes("desk phone") && r.startedAt.startsWith(date),
      );
      return `${c.length} calls in ${day === s.day ? "so far today" : `on ${date}`}, ${c.filter(r => r.disposition === "answered").length} answered, ${c.filter(r => r.disposition === "voicemail").length} left a voicemail.${s.calls
        .filter(x => x.customerId && x.intent !== "spam" && !x.desk && dayOf(x.t) === day && x.t <= s.t)
        .map(
          x =>
            `\n${stamp(x.t).slice(11, 16)} ${s.customers.get(x.customerId!)!.name.split(" (")[0]}, ${street(addressOnFile(s, s.customers.get(x.customerId!)!, x.jobId))}, ${localNumber(s.customers.get(x.customerId!)!.phone)}: ${x.gist}${x.jobId ? ` [job #${fsmJob(s, x.jobId)?.number}]` : x.answered ? " [answered]" : x.returnedCallTick !== undefined ? " [called back]" : " [missed]"}`,
        )
        .join("")}`;
    },
  },
  {
    what: "the books (this month so far)",
    who: BOOKS,
    find: s => {
      const m = s.today.slice(0, 7),
        inv = [...s.stores.fsm.invoices.values()],
        made = inv.filter(i => i.createdOn.startsWith(m)).reduce((a, i) => a + i.total, 0),
        owed = inv.filter(i => i.balance > 0).reduce((a, i) => a + i.balance, 0),
        out = -s.stores.acct.txns.filter(t => t.date.startsWith(m) && t.amount < 0).reduce((a, t) => a + t.amount, 0);
      return `Billed ${usd(made)} this month. Customers owe ${usd(owed)}. Paid out ${usd(out)} this month.`;
    },
  },
  {
    what: "reviews (the latest)",
    who: OFFICE,
    find: s =>
      s.stores.reviews
        .slice(-5)
        .map(r => `${r.rating} stars, ${r.author}: ${r.text}`)
        .join("\n"),
  },
  {
    what: "open quotes",
    who: OFFICE,
    find: s => {
      const q = [...s.stores.fsm.quotes.values()].filter(q => q.status === "Open");
      return q.length
        ? `${q.length} open. ${q
            .slice(-15)
            .map(
              q =>
                `${s.stores.fsm.customers.get(q.customerId)?.name} ${usd(q.total)} (${q.createdOn.slice(5, 10)}, ${q.createdBy})`,
            )
            .join("; ")}`
        : "None open.";
    },
  },
  {
    what: "unpaid invoices (sent and not paid yet, or a customer's name)",
    who: ["owner", "office_manager", "csr"],
    find: (s, _p, q) => {
      const of = q
          .replace(/^.*?unpaid (invoices?|bills?)/i, "")
          .replace(/[^\p{L}\d' -]/gu, "")
          .replace(/^\s*(for|of|from)\s+/i, "")
          .trim()
          .toLowerCase(),
        open = [...s.stores.fsm.invoices.values()]
          .map(i => ({
            i,
            f: s.stores.fsm.jobs.get(i.jobId),
            left: i.balance,
          }))
          .filter(({ i, left }) => i.sentOn && !i.paidOn && left > 0.5)
          .map(x => ({ ...x, name: s.stores.fsm.customers.get(x.i.customerId)?.name ?? "" }))
          .sort((a, b) => (a.i.sentOn! < b.i.sentOn! ? -1 : 1)),
        some = of ? open.filter(x => x.name.toLowerCase().includes(of)) : open;
      if (!some.length)
        return of
          ? `No sent bill for "${of}" is unpaid. ${open.length} are in all.`
          : "Every bill that was sent is paid.";
      return `${some.length} sent and not paid, ${usd(some.reduce((a, x) => a + x.left, 0))}, oldest first${some.length > 60 ? `, the first 60` : ""}: ${some
        .slice(0, 60)
        .map(x => `${x.name} #${x.f?.number} (invoice ${billNo(x.i)}) ${usd(x.left)}, sent ${x.i.sentOn!.slice(0, 10)}`)
        .join("; ")}.`;
    },
  },
  {
    what: "invoices to send",
    who: OFFICE,
    find: s => {
      const { ready, bare } = drafts(s);
      const list = ready
        .slice(-40)
        .map(
          i =>
            `#${s.stores.fsm.jobs.get(i.jobId)!.number} (invoice ${billNo(i)}) ${s.stores.fsm.customers.get(i.customerId)?.name} ${usd(i.total)}`,
        )
        .join(", ");
      return `${ready.length} finished jobs are ready to invoice, ${usd(ready.reduce((a, i) => a + i.total, 0))}${list ? `: ${list}` : ""}. ${bare.length} more have no job notes yet${
        bare.length
          ? `: ${bare
              .slice(-15)
              .map(i => {
                const f = s.stores.fsm.jobs.get(i.jobId)!;
                return `#${f.number} (${f.technicianIds[0]})`;
              })
              .join(", ")}`
          : ""
      }.`;
    },
  },
  { what: "desk (the voicemail on your desk phone)", who: ["owner"], unsaid: true, find: s => deskMessages(s) },
  {
    what: "booking lengths (how long the board books each kind of job for)",
    who: OFFICE,
    find: s => KINDS.map(k => `${k.replace("_", " ")} ${bookedMin(s, k)} minutes`).join(", "),
  },
  { what: "call forwarding (when the company line rings on, and to whom)", who: BOOKS, find: s => forwarding(s) },
  { what: "voicemails waiting", who: OFFICE, find: (s, p) => voicemailsFor(s, s.minds.get(p.id)!) },
  {
    what: "the handbook (a word to search for, or nothing for a list of pages)",
    find: (s, _p, a) => {
      const all = s.stores.handbook,
        words = wordsIn(a),
        hits = pagesOn(s, a);
      return !all.length
        ? "Nothing in it yet."
        : hits.length
          ? hits.map(p => `${p.title}: ${p.text}`).join("\n\n")
          : `${words.length ? "Nothing about that. " : ""}Pages: ${all.map(p => p.title).join("; ")}`;
    },
  },
  { what: "my to-do list", find: (s, p) => todoText(s.minds.get(p.id)!, s.day) || "Nothing on it." },
];

// ---------------- talking ----------------
/** Where one visit stands, as the customer sees it. */
function asTheySeeIt(s: Sim, j: JobTruth, theirs: JobTruth[]): string {
  const what = j.symptom ?? j.category.replace("_", " "),
    who = j.assignedTo ? first(s.person(j.assignedTo)) : "someone",
    due = stamp(j.windowStartTick).slice(0, 16).replace("T", " "),
    quote = [...s.stores.fsm.quotes.values()].find(
      q => q.status === "Accepted" && j.followUpOf && s.stores.fsm.jobs.get(q.jobId)?._truthId === j.followUpOf,
    ),
    agreed = quote
      ? `, to do the work they quoted you ${usd(quote.total)} for (${quote.items.map(i => i.description.toLowerCase()).join(" and ")}), which you've said yes to`
      : "";
  if (j.status === "canceled") return `${what}, canceled`;
  if (j.status === "onsite")
    return `${what}: ${who} got to your place at ${hm(j.arriveTick!)} today, you let them in, and they're working on it right now`;
  if (j.status === "traveling") return `${what}: booked for ${due}${agreed}, and ${who} is on the way to you`;
  const night =
    j.afterHours && j.chargedPrice > 0
      ? `, at their night price${j.toldRate ? ", which they'd told you on the phone before they came" : ", which nobody had mentioned before they came"}`
      : "";
  if (j.status !== "completed") return `${what}, booked for ${due}${agreed}`;
  const on = stamp(j.endTick!).slice(0, 10);
  if (j.quotedOnly || j.declinedWork)
    return `${what}: ${who} came on ${on} and gave you a price for the work, which hasn't been done yet`;
  const did = j.priceItemCodes.map(c => priceItem(c).name.toLowerCase()).join(" and ");
  return `${what}, ${j.onlyCheck ? "checked" : "fixed"} on ${on}${did ? ` (${did}, as they wrote it up)` : ""}${night}${theirs.some(x => x.callbackOfJobId === j.id) ? "" : " and fine since"}`;
}
/** What Halsey's office can tell a plumber about getting in. */
const HALSEY_ACCESS =
  " Every one of your buildings has a key box by the front door, code 4417, and the main water shutoff is in the basement next to the meter. You tell them when they ask, and they never need to wait for anyone to be let in.";
const NO_ANSWER = "didn't pick up.";
async function callCustomer(
  s: Sim,
  p: Person,
  c: CustomerTruth,
  say: string,
  tries: string[],
  a: Action,
): Promise<Outcome> {
  const failed = tries.filter(x => x.endsWith(NO_ANSWER)).length,
    thread = tries.slice(tries.map(x => x.endsWith(NO_ANSWER)).lastIndexOf(true) + 1); // they never heard what was said to a ringing phone
  const theirs = [...s.jobs.values()].filter(j => j.customerId === c.id && j.createdTick > s.t - 60 * TICKS_PER_DAY),
    late = theirs.filter(j => j.arriveTick !== undefined && j.arriveTick > j.windowEndTick).length,
    today = theirs.find(
      j => dayOf(j.windowStartTick) === s.day && ["booked", "dispatched", "traveling"].includes(j.status),
    );
  const paid = theirs
    .slice(-3)
    .map(j => paidOn(s, j))
    .filter(Boolean);
  const quotes = [...s.stores.fsm.quotes.values()].filter(
    q => q.status === "Open" && s.stores.crmTruth.get(q.customerId) === c.id,
  );
  const texts = s.stores.sms
      .filter(x => x.direction === "outbound" && s.smsTruth.get(x.id) === c.id && !s.notNoticed.has(x.id))
      .slice(-3)
      .map(x => `on ${x.at.slice(0, 16).replace("T", " at ")}: "${x.text}"`),
    coming = theirs.some(j => j.status === "booked" && j.windowStartTick > s.t);
  const missed = unansweredCall(s, c.id),
    wanted = missed && wantsVisit(missed),
    since = missed && theirs.some(j => j.status === "booked" && j.createdTick >= missed.t), // someone has booked them in meanwhile
    aboutThat =
      wanted && !since && !today && !thread.length && (OFFICE.includes(p.cfg.role) || duty(s, "on_call") === p);
  if (aboutThat && !thenWhat(a)) return cant(THEN);
  if (!thread.length && s.rng(`callout:${c.id}:${s.t}${failed ? `:${failed}` : ""}`).chance(0.3)) {
    rings(s, p, c, false);
    return no(`${c.name} ${NO_ANSWER}`);
  }
  const rang = s.calls
    .filter(x => x !== missed && x.customerId === c.id && x.t > s.t - 60 * TICKS_PER_DAY && x.t <= s.t)
    .slice(-6);
  if (aboutThat) return rungBack(s, p, missed!, thenWhat(a) === "ask_first"); // it's about why they rang
  s.onThePhone.set(c.id, { t: s.t, by: p.id });
  if (!thread.length) rings(s, p, c, true);
  let mixedUp = 0;
  const r = await s.askOnce(
    `customer:${c.id}`,
    `You are ${customerPersona(c)} You are a customer of ${COMPANY.name}. They call and text; they don't use email, so don't ask for one. Talk like a real person on the phone. Don't invent past events. Answer with only a JSON object.`,
    `# What you know\nYour address is ${street(c.address)}.${c.id === PM_ID ? HALSEY_ACCESS : ""} In the last two months they did ${theirs.filter(j => j.status === "completed").length} jobs for you; ${late} started late and ${theirs.filter(j => j.callbackOfJobId).length} were return visits because something wasn't right.${
      theirs.length
        ? ` Most recent: ${theirs
            .filter(
              (j, i) => i >= theirs.length - 3 || ["booked", "dispatched", "traveling", "onsite"].includes(j.status),
            )
            .map(j => asTheySeeIt(s, j, theirs))
            .join("; ")}.`
        : ""
    }${paid.length ? ` For those, your statement shows you paid them ${paid.join(", ")}, and nothing else.` : theirs.some(j => j.status === "completed") ? " You haven't paid them anything for those yet." : ""} Today is ${s.today}.${missed ? ` You rang them on ${stamp(missed.t).slice(0, 16).replace("T", " at ")} about this: ${missed.gist}. ${missed.voicemail ? "You left a message and nobody" : "Nobody picked up or"} has got back to you${wanted ? ", so you may still need them, or may have found someone else" : ""}.` : ""}${rang.length ? ` ${missed ? "Before that you" : "You"} rang them ${rang.length > 1 ? "more than once" : "once"} in the last two months: ${rang.map(x => `on ${stamp(x.t).slice(0, 16).replace("T", " at ")} about this: ${x.gist}. ${callEnded(x)}`).join(" Then ")}` : ""}${!missed && rang.length && !coming && !today && settled(rang.at(-1)!) ? " That's still settled: it hasn't come back, and you don't need them for it." : ""} Nothing else is wrong at your place; if they mention a problem you don't have, say so.${today ? ` They're due at your place today between ${hm(today.windowStartTick)} and ${hm(today.windowEndTick)}.` : ""}${quotes.map(q => ` On ${q.createdOn.slice(0, 10)} they quoted you $${q.total.toLocaleString("en-US")} for ${q.items.map(i => i.description.toLowerCase()).join(" and ")}, and ${q._yes ? "you've told them to go ahead" : "you said you'd think about it"}.`).join("")}${texts.length ? ` They've texted you ${texts.join("; ")}.` : ""}\n\n${thread.length ? `# So far\n${thread.join("\n")}\n\n` : ""}# ${p.cfg.name}, ${p.cfg.role === "owner" ? "the owner" : ROLES[p.cfg.role].title.toLowerCase()}, is on the phone and says\n${say}${[say, ...thread, ...texts].some(x => GAS_OR_ELECTRIC.test(x)) ? "\n\nYou have a look at the water heater while you're on the phone: the label says it runs on gas." : ""}\n\n{"say": "<what you say back>", "feels": "better|same|worse", "hang_up": <true if you're done>${quotes.length > 1 ? `, "goes_ahead": [<the price of each quote you now tell them to do the work for>]` : quotes.length ? `, "goes_ahead": <true only if you now tell them to do the quoted work>` : ""}${!coming && !today ? `, "visit_agreed": <true only if you've now agreed that they come to your place>` : ""}${coming ? `, "move_visit": <true only if you're the one asking them to come at another time than booked>` : ""}${c.id === PM_ID && p.cfg.role === "owner" ? `, "in_general": <true only if they rang about how you're being looked after as a customer, not about one visit, repair, price or bill>` : ""}}`,
    t => {
      const a = readJson<{
        say?: string;
        feels?: string;
        hang_up?: boolean;
        goes_ahead?: unknown;
        move_visit?: boolean;
        visit_agreed?: boolean;
        in_general?: boolean;
      }>(t);
      // they sometimes answer as whoever rang them
      if (
        !mixedUp++ &&
        new RegExp(
          `^((hi|hey|hello|thanks|ok|okay|morning|good morning)\\W+)?${c.name.split(" ")[0]}\\s*[,.!?]`,
          "i",
        ).test(str(a.say))
      )
        throw new Error("that was the other side of the call");
      return a;
    },
    `You're ${c.name.split(" (")[0]}, the customer, and ${first(p)} is the one who rang. Say what you say back to them. Answer with only the JSON object you were asked for.`,
  );
  if (today && SAYS_WHEN.test(say)) today.omwSent = true; // they know when to expect someone
  const wonOver = r.in_general === true && r.feels === "better";
  if (wonOver) {
    // it buys goodwill, once in a while; how their jobs go is still down to the service they get
    if ((s.flags.halseyCalled ?? -99) < s.day - 10) {
      s.pm.satisfaction = Math.min(1, s.pm.satisfaction + 0.15);
      s.flags.halseyCalled = s.day;
    }
  }
  if (coming && r.move_visit === true) s.askedToMove.set(c.id, s.t);
  const prices = (Array.isArray(r.goes_ahead) ? r.goes_ahead : []).map(x => Number(String(x).replace(/[^\d.]/g, "")));
  for (const q of quotes) {
    const yes = quotes.length > 1 ? prices.includes(q.total) : r.goes_ahead === true;
    if ((yes || ABOUT_A_QUOTE.test(say)) && !q.followUps.length) followUpQuote(s, q.id, p.id);
    if (yes) {
      q._weighed = "asked";
      q._yes = true;
    }
  }
  s.log("mind.customer_call", { customer: c.id, feels: r.feels, wonOver }, p.id);
  if (r.visit_agreed === true) s.agreedVisit.set(c.id, s.t);
  return {
    result: `${c.name.split(" (")[0]}: "${str(r.say)}"${r.hang_up ? " (hung up)" : ""}`,
    learned: true,
  };
}

const asCaller = (p: Person) => ({ id: p.id, name: p.cfg.name, job: ROLES[p.cfg.role].title.toLowerCase() });
/** What someone here hears back from another company. */
async function callCompany(
  s: Sim,
  p: Person,
  firm: Firm,
  say: string,
  thread: string[],
  about: About,
): Promise<Outcome> {
  const r = await askCompany(s, asCaller(p), firm, say, thread, about);
  return { result: `${firm.name}: "${r.say}"${r.hungUp ? " (hung up)" : ""}`, learned: true };
}
const DAY_FOR_VAN =
  'You haven\'t rung them yet. Say in "day" what this call does about the van in "about": the date to book it in or move its visit to, like "2027-02-03", "call_off" to call its visit off, "tow_now" to have their truck pick it up right away where it stands, for $125, or "none" when you only want to ask or tell them something.';
/** A visit booked, moved or called off on the phone, or a tow sent for, there and then. Says what became of it, or that the call changes nothing. */
function visitByPhone(s: Sim, p: Person, van: string, day: string): { ok: boolean; message: string } | undefined {
  if (day === "none") return;
  if (day === "call_off") return cancelService(s, van);
  if (day === "tow_now") return towVan(s, van, p.id);
  const to = dayWritten(day),
    was = s.serviceAppointments.find(x => x.vehicleId === van && !x.done && x.day > s.day)?.day;
  if (was === to) return { ok: true, message: `${van} is booked in on ${dateOfDay(to)}, as it already was` };
  if (was !== undefined) cancelService(s, van);
  const out = scheduleService(s, van, to, p.id);
  if (!out.ok && was !== undefined) {
    scheduleService(s, van, was, p.id);
    return { ok: false, message: `${out.message}. It stays booked in on ${dateOfDay(was)}` };
  }
  return out;
}
const PUT_VAN_DOWN =
  ' To book a day, put it in the van records: {"tool": "book_van", "van": "<T1 to T7>", "date": "<YYYY-MM-DD>"}';
const bookingHint = (p: Person, firm: Firm) =>
  firm.takesVans &&
  mayUse(
    TOOLS.find(t => t.name === "book_van")!,
    p,
  )
    ? PUT_VAN_DOWN
    : firm.takesVans
      ? " To book a day for a van, ring them with call_company."
      : "";

/** What became of a voicemail that isn't waiting any more. */
const sinceThen = (s: Sim, call: Sim["calls"][number]) => {
  const back = s.rangBack.get(call.id),
    visit = call.customerId ? openVisits(s, call.customerId)[0] : undefined;
  if (back)
    return `${first(s.person(back.by))} rang them back ${dayAndTime(back.t)}. How it ended, as ${first(s.person(back.by))} heard it: ${back.how}`;
  return `That one has been dealt with since.${visit ? ` They're on the board: ${jobLine(s, visit, true)}.` : ""}`;
};
/** Who else on the list can still be rung this quarter hour, so two people don't go down it side by side. */
const othersWaiting = (s: Sim, m: Mind, not: string) => {
  const list = m.voicemailIds ?? voicemails(s).map(c => c.id),
    free = voicemails(s).flatMap(x => {
      const c = x.customerId && x.customerId !== not ? s.customers.get(x.customerId) : undefined;
      return c && s.onThePhone.get(c.id)?.t !== s.t
        ? [
            `${c.name.split(" (")[0]} (${list.includes(x.id) ? `number ${list.indexOf(x.id) + 1}` : formatPhone(c.phone)})`,
          ]
        : [];
    });
  return free.length
    ? ` Nobody is ringing these from the voicemail list right now: ${free.slice(0, 5).join(", ")}.`
    : "";
};
const wantsVisit = (call: Sim["calls"][number]) => ["new_job", "callback"].includes(call.intent);
/** What to do with a caller who still needs a visit once they've been rung back. */
const thenWhat = (a: Action) => ["book_it", "ask_first"].find(x => x === a.then);
const THEN =
  'You haven\'t rung them. They rang us about needing a visit. Say in "then" what happens if they still do: book_it to book them in during the call, or ask_first to take the details and book it later.';
/** Ringing back a caller takes a few minutes, so there's time for another in the same quarter of an hour. */
async function rungBack(s: Sim, p: Person, call: Sim["calls"][number], askFirst: boolean): Promise<Outcome> {
  const result = await callBack(s, p, call, askFirst);
  spendMinutes(s, p, 5);
  return { result, learned: true };
}
const spendMinutes = (s: Sim, p: Person, min: number) => s.heldMin.set(p.id, (s.heldMin.get(p.id) ?? 0) + min);

const isAssistant = (who: string) => /^@?(compass|claude)$/i.test(who.trim()),
  IN_CHAT = "It has no phone number. Message it in chat.";
/** What time can simply go by with. Anything that would change something needs an action of its own. */
const SPENT_ON = ["lunch", "break", "paperwork", "waiting", "tidying", "restocking the van", "planning"];
const KINDS = ["drain", "leak", "toilet", "fixture", "water_heater", "frozen_pipe", "sewer", "gas", "diagnostic"];
const HOUSE_RULES = "House rules";
const AGAIN = 'book it again with "separate": true.';
const TOOLS: Tool[] = [
  {
    name: "message",
    how: '{"tool": "message", "to": "<person\'s id, or #general, #dispatch, #techs, #office>", "text": "..."}: send a chat message',
    run: (s, _m, p, a) => {
      const to = str(a.to),
        text = str(a.text).slice(0, 600);
      if (!text) return no("Nothing to send.");
      const who = person(s, to),
        claude =
          to.replace(/^@/, "").toLowerCase() === s.ai.toLowerCase() &&
          s.stores.chat.messages.some(
            x => x.user === s.ai && s.stores.chat.channels.get(x.channel)!.members.includes(p.id),
          ),
        ch = who ? dmId(p.id, who.id) : claude ? dmId(s.ai, p.id) : `C-${to.replace(/^#|^C-/g, "")}`;
      if (claude && !s.stores.chat.channels.has(ch))
        s.stores.chat.channels.set(ch, {
          id: ch,
          name: [p.id, s.ai].sort().join(","),
          members: [s.ai, p.id].sort(),
          is_dm: true,
        });
      if (who === p) return no("That's you.");
      if (!who && !s.stores.chat.channels.get(ch)?.members.includes(p.id))
        return no(`There's no person or channel "${to}" you can write to.`);
      s.postChat(ch, p.id, text);
      return { result: "sent" };
    },
  },
  {
    name: "call",
    how: '{"tool": "call", "who": "<person\'s id, a customer\'s name or a phone number>", "say": "..."}: phone someone who works here or a customer; use it again with the same person to keep talking. For a customer whose call nobody answered, add "then": "<book_it or ask_first>", as with return_voicemail. For 911, the gas company or any other company, use call_company. To talk to someone face to face, use call; it counts as talking in person',
    run: async (s, m, p, a) => {
      const say = str(a.say),
        who = person(s, a.who),
        rang = who || pinnedDown(s, str(a.who)) ? undefined : whoRang(s, str(a.who)),
        { file: fc, stranger } = who || rang ? {} : whoTheyMean(s, str(a.who), p);
      if (!say) return no("Say something.");
      const goesOn = m.calls.has(rang?.id ?? fc?.id ?? stranger?.id ?? ""), // still talking to the one they rang
        several = who || goesOn ? undefined : severalFit(s, str(a.who), p);
      if (several) return cant(`You haven't rung anyone. ${several}`);
      if (!who && !rang && !fc && !stranger && isAssistant(str(a.who))) return no(IN_CHAT);
      if (!who && !rang && !fc && !stranger)
        return no(
          companyFor(str(a.who))
            ? "Use call_company to ring them."
            : /^[\d\s()+.-]{7,}$/.test(str(a.who))
              ? str(a.who).replace(/\D/g, "").slice(-10) === COMPANY.phone.replace(/\D/g, "") && lineChecked(s)
                ? "Nobody picks up. You hear the greeting, as your office last recorded it, and then it takes a message."
                : "It rings out. Nobody picks up, and there's no voicemail."
              : `You don't have a number for "${str(a.who)}".`,
        );
      const key = who?.id ?? rang?.id ?? fc?.id ?? stranger!.id,
        thread = m.calls.get(key) ?? [],
        heard = (result: string) => {
          thread.push(`You: ${say}`, result);
          m.calls.set(key, thread);
          spendMinutes(s, p, 3);
        };
      if (rang || fc || stranger) {
        const c = rang ?? stranger ?? s.customers.get(s.stores.crmTruth.get(fc!.id)!)!,
          busy = lineBusy(s, p, c.id);
        if (busy) return no(`${busy}${othersWaiting(s, m, c.id)}`);
        const out = await callCustomer(s, p, c, say, thread, a);
        if (out.failed) return out;
        heard(out.result);
        const which = whichOne(s, c, str(a.who), "You didn't ring them.");
        return which.others ? { ...out, result: `You rang ${c.name}${which.at}.${which.others} ${out.result}` } : out;
      }
      if (who === p) return no("That's you.");
      const why = unreachable(s, who!, true);
      if (why) return no(`No answer. ${why}.`);
      const theirs = s.minds.get(who!.id)!,
        r = await ask(
          s,
          theirs,
          () =>
            `${catchUp(s, theirs, false)}It's ${clockText(s)}. ${thread.length ? `${p.cfg.name}, still on the phone` : `${p.cfg.name} calls you`}: "${say}"\n\nAnswer the way you would out loud, with only {"say": "<what you say back>", "hang_up": <true if you need to get off the phone>}`,
          t => {
            const j = readJson<{ say?: string; hang_up?: boolean }>(t);
            if (!str(j.say)) throw new Error("say something");
            return j;
          },
        );
      const line = `${first(who!)}: "${str(r.say)}"${r.hang_up ? " (hung up)" : ""}`;
      thread.push(line);
      m.calls.set(key, thread);
      spendMinutes(s, p, 3);
      spendMinutes(s, who!, 3);
      s.log("mind.phone", { from: p.id, to: who!.id, say, reply: str(r.say) }, p.id);
      return { result: line, learned: true };
    },
  },
  {
    name: "call_company",
    how: `{"tool": "call_company", "company": "<one of: ${COMPANIES.map(f => f.name).join(", ")}>", "reason": "<one of: ${REASONS.join(", ")}>", "about": "<the job number or the customer's name whose address it concerns, a van like T1, or empty>", "say": "...", "go_ahead": <true only when you're saying yes to the price the repair shop gave for the van in "about">}: phone another company; use it again with the same company to keep talking`,
    run: async (s, m, p, a) => {
      const firm = companyListed(str(a.company)),
        reason = REASONS.find(r => r === str(a.reason)),
        say = str(a.say);
      if (!say) return no("Say something.");
      if (!firm) return cant(`Pick the company from the list: ${COMPANIES.map(f => f.name).join(", ")}.`);
      if (!reason) return cant(`Pick the reason from the list: ${REASONS.join(", ")}.`);
      const it = str(a.about),
        job = byNumber(s, it)?.j,
        { file, stranger } = it && !job ? whoTheyMean(s, it, p) : {},
        c = job
          ? s.customers.get(job.customerId)
          : (stranger ??
            (file && truthOf(s, file)) ??
            [...s.customers.values()].find(x => street(x.address).toLowerCase() === street(it).toLowerCase())),
        place = c ? street(c.address) : it.toLowerCase() === "shop" ? "our shop" : undefined;
      if (firm.crew?.comesFor.includes(reason) && !place)
        return cant(
          'They need to know where to go. Put the job number or the customer\'s name in "about", or "shop" for our own place.',
        );
      const van = s.trucks.has(it.toUpperCase()) ? it : undefined;
      if (a.go_ahead === true && firm.takesVans) {
        const id = (van ?? "").toUpperCase();
        if (!priceWaits(s, id))
          return cant(
            `You haven't rung them yet. The repair shop isn't waiting for anyone's yes to a price${id ? ` for ${id}` : ""}, so leave out "go_ahead".${id && beingRebuilt(s, id) ? ` ${rebuildOf(s, id)}.` : ""} ${DAY_FOR_VAN.replace("You haven't rung them yet. ", "")}`,
          );
        if (p !== ownerOf(s)) return cant(`That price needs ${first(ownerOf(s))}'s own yes.`);
        sayYes(s, id);
      }
      const asksDay = firm.takesVans && a.go_ahead !== true,
        day = str(a.day);
      if (asksDay && !["none", "call_off", "tow_now"].includes(day) && !(dayWritten(day) >= s.day))
        return cant(DAY_FOR_VAN);
      if (asksDay && day !== "none" && !van)
        return cant('You haven\'t rung them yet. They need to know which van. Put it in "about", like T1.');
      const visit = asksDay ? visitByPhone(s, p, (van ?? "").toUpperCase(), day) : undefined,
        thread = m.calls.get(firm.name) ?? [],
        out = await callCompany(s, p, firm, say, thread, { reason, place, customer: c?.id, van, visit });
      if (visit) out.result += ` ${visit.ok ? "Done" : "Not done"}: ${visit.message}.`;
      thread.push(`You: ${say}`, out.result);
      m.calls.set(firm.name, thread);
      spendMinutes(s, p, 3);
      return out;
    },
  },
  {
    name: "text",
    how: '{"tool": "text", "who": "<a customer\'s name or phone number, or a company, like the parts supplier>", "text": "..."}: text a customer or another company. Customers don\'t text back, but you can assume they got it. For people who work here, use message',
    run: async (s, _m, p, a) => {
      const text = str(a.text).slice(0, 480),
        to = str(a.who) || str(a.to),
        rang = pinnedDown(s, to) ? undefined : whoRang(s, to),
        { file, stranger } = rang ? {} : whoTheyMean(s, to, p);
      if (!text) return no("Nothing to send.");
      if (person(s, to)) return no("They work here, so use message.");
      const several = severalFit(s, to, p);
      if (several) return cant(`Nothing was sent. ${several}`);
      const c = rang ?? stranger;
      if (file || c) {
        sendSms(s, file?.id ?? c!.phone, text, p.id);
        const them = file ?? c!,
          which = whichOne(s, them, to, "They didn't get it.");
        return { result: `Sent to ${them.name}${which.at}.${which.others}` };
      }
      const firm = companyFor(to);
      if (!firm) return no(isAssistant(to) ? IN_CHAT : `You don't have a number for "${to}".`);
      if (firm.crew) return no(`There's no texting ${firm.name}. Call them.`);
      return {
        result: `${firm.name} texts back: "${await textCompany(s, asCaller(p), firm, text)}"${bookingHint(p, firm)}`,
        learned: true,
      };
    },
  },
  {
    name: "search_chat",
    how: '{"tool": "search_chat", "words": "..."}: scroll back through old messages, in channels and private chats you were part of',
    run: (s, m, _p, a) => {
      const q = str(a.words)
          .toLowerCase()
          .split(/\s+/)
          .filter(w => w.length > 2 || /\d/.test(w)),
        mine = new Set([...s.stores.chat.channels.values()].filter(c => c.members.includes(m.id)).map(c => c.id));
      const hits = q.length
        ? s.stores.chat.messages
            .filter(x => mine.has(x.channel) && q.every(w => x.text.toLowerCase().includes(w)))
            .slice(-8)
        : [];
      return {
        result: hits.map(x => `${x.ts.slice(5, 10)} ${chatLine(s, x, m.id)}`).join("\n") || "Nothing came up.",
        learned: true,
      };
    },
  },
  {
    name: "look_up",
    how: '{"tool": "look_up", "what": "..."}: check something: LOOKUPS',
    run: (s, _m, p, a) => {
      const { tool: _, why: _w, ...rest } = a as Record<string, unknown>,
        q = Object.values(rest).map(str).join(" ").trim(); // the number or name sometimes comes in a field of its own
      if (/\bboard\b/i.test(q) && !OFFICE.includes(p.cfg.role))
        return { result: "The board is the office's. You can look up your own jobs.", learned: true };
      const can = LOOK.filter(l => !l.who || l.who.includes(p.cfg.role)),
        handbook = can.find(l => /handbook/.test(l.what))!,
        page = s.stores.handbook.find(x => q.toLowerCase().includes(x.title.toLowerCase())),
        hit =
          ((/handbook/i.test(q) || page) && handbook) ||
          (isPhone(q) && can.find(l => /^customer/.test(l.what))) ||
          can.find(l => {
            const key = l.what
              .split(" (")[0]
              .replace(/^(the|our|my) /, "")
              .toLowerCase();
            return q
              .toLowerCase()
              .includes(["phone", "unpaid"].includes(key.split(" ")[0]) ? key.split(" ")[0] : key.split("'")[0]);
          });
      const inHandbook = !hit && s.stores.handbook.filter(x => wordsIn(q).some(w => x.title.toLowerCase().includes(w)));
      return {
        result: hit
          ? page && hit === handbook
            ? `${page.title}: ${page.text}`
            : hit.find(s, p, q)
          : inHandbook && inHandbook.length
            ? `In the handbook. ${inHandbook.map(x => `${x.title}: ${x.text}`).join("\n\n")}`
            : `You can look up: ${can
                .filter(l => !l.unsaid)
                .map(l => l.what)
                .join("; ")}.`,
        learned: true,
      };
    },
  },
  {
    name: "start_job",
    how: '{"tool": "start_job", "number": <job number>}: head to that job from your list next, instead of the first one',
    who: ["owner", "lead_tech", "tech", "drain_tech"],
    run: (s, m, p, a) => {
      const x = byNumber(s, a.number),
        by = x?.j.status === "onsite" && x.j.assignedTo !== p.id ? s.people.get(x.j.assignedTo!) : undefined;
      // whoever comes to take over a job that's under way picks it up where it is
      if (x && by && atTheirs(s, p, x.j) && canDo(p, x.j.category) && !inMiddleOf(s, m)) {
        holdJob(s, by);
        saw(s, by.id, `${first(p)} has taken over #${x.f.number} from you.`);
      }
      const there = x && openAt(s, p, s.customers.get(x.j.customerId)!) === x.j && atTheirs(s, p, x.j);
      if (
        !x ||
        !["booked", "dispatched"].includes(x.j.status) ||
        !(there || (s.routes.get(p.id) ?? []).includes(x.j.id))
      )
        return cant("That's not an open job on your list today.");
      breakOff(s, p, m);
      const mid = turning(s, p, m) ? undefined : inMiddleOf(s, m);
      if (mid) return cant(`${mid}${p.status === "onsite" ? STOP_FIRST : ""}`);
      if (p.cfg.truckId && !there && !vanOn(s, p))
        return cant(`You have no van to go there in.${vansHere(s, p) && ` ${vansHere(s, p)}.`}`);
      turnRound(s, p, m);
      if (!(s.routes.get(p.id) ?? []).includes(x.j.id)) takeOver(s, p, x.j);
      const r = s.routes.get(p.id)!;
      s.routes.set(p.id, [x.j.id, ...r.filter(id => id !== x.j.id)]);
      fieldState(p).chosen = x.j.id;
      goNow(x.j);
      s.stayPut.delete(p.id);
      return {
        result: `#${x.f.number} is next.${x.j.part ? ` It's to fit ${x.j.part}, which ${hasPart(s, x.j) ? "is" : "isn't"} on your van.` : ""} ${leaving(s, p, x.j)}`,
        started: true,
      };
    },
  },
  {
    name: "hold_job",
    how: '{"tool": "hold_job"}: stop where you are with the job you\'re on and leave it open. Nothing more gets done, finished or charged until you start_job it again, later today or another day. Your other jobs go on',
    who: ["owner", "lead_tech", "tech", "drain_tech"],
    run: (s, _m, p) =>
      p.status === "onsite" ? { result: holdJob(s, p), learned: true } : cant("You're not working on a job right now."),
  },
  {
    name: "drop_job",
    how: '{"tool": "drop_job", "why": "..."}: give up on the job you\'re on and hand it back to the office. What you started doesn\'t count and nothing is charged. It goes to the next opening from tomorrow, with whoever is free, unless the office moves it to today. To stop only for a while and carry on yourself, use hold_job',
    who: ["owner", "lead_tech", "tech", "drain_tech"],
    run: (s, _m, p, a) => {
      if (p.status !== "onsite") {
        // one they haven't started can go straight to a colleague
        const to = person(s, a.to),
          x = byNumber(s, a.number);
        if (!to || !x || x.j.assignedTo !== p.id)
          return cant(
            'You\'re not on a job, so there\'s nothing to walk away from. To give one of yours that hasn\'t started to a colleague, add "number" and "to".',
          );
        const wrong = moveJob(s, p, x.f.number, { who: to.id });
        return wrong ? cant(`That doesn't work: ${wrong}.`) : { result: `#${x.f.number} is ${first(to)}'s now.` };
      }
      const what = dropJob(s, p, str(a.why));
      saw(s, p.id, what);
      return { result: what };
    },
  },
  {
    name: "mark_done",
    how: '{"tool": "mark_done", "number": <job number>, "did": "<the work that was done, as it should stand in the notes>"}: put right a visit that was marked as unfinished by mistake, when the work was really done. It closes the job and makes up the bill',
    who: ["owner", "office_manager", "csr", "lead_tech", "tech", "drain_tech", "contractor"],
    run: async (s, _m, p, a) => {
      const x = byNumber(s, a.number),
        did = str(a.did);
      if (!x) return cant("No job with that number.");
      if (!did) return cant("Say what work was done.");
      const wrong = await markDone(s, x.j, p, did.slice(0, 1000));
      return wrong
        ? cant(`That doesn't work: ${wrong}.`)
        : {
            result: `#${x.f.number} is closed, and the bill is ${x.j.chargedPrice ? `${usd(x.j.chargedPrice)}, still to be sent` : "$0"}.`,
          };
    },
  },
  {
    name: "job_note",
    how: '{"tool": "job_note", "number": <job number>, "text": "...", "photo": <true to take a photo there and put it on the job, only while you\'re at that address>}: add to a job\'s notes',
    run: (s, m, p, a) => {
      const x = byNumber(s, a.number),
        text = str(a.text);
      if (!x || !text) return cant("No job with that number.");
      const c = s.customers.get(x.j.customerId)!,
        there = p.status !== "traveling" && !m.doing?.to && p.x === c.x && p.y === c.y;
      if (a.photo === true && !there) return cant("You can only take a photo there, and you're somewhere else.");
      x.f.notes.push({ by: p.id, on: s.now, text: text.slice(0, 1000) });
      if (a.photo !== true) return { result: "saved" };
      const shows = `${s.now.slice(0, 16).replace("T", " ")}, by ${p.id}: ${inThePhoto(s, x.j)}`;
      x.f.photos.push(shows);
      return { result: `saved, with a photo. It shows what's there (${shows})` };
    },
  },
  {
    name: "customer_note",
    how: '{"tool": "customer_note", "customer": "<name>", "text": "..."}: add to the notes we keep on a customer',
    run: (s, _m, p, a) => {
      const c = onFile(s, str(a.customer), p),
        text = str(a.text);
      if (!c || !text) return cant("Nobody by that name in the system.");
      c.notes = `${c.notes}${c.notes ? " | " : ""}${s.today} ${text}`.slice(-600);
      return { result: "saved" };
    },
  },
  {
    name: "correct_customer",
    how: '{"tool": "correct_customer", "customer": "<name, address or phone number as it is on file>", "name": "<the right name, if that\'s wrong>", "phone": "<the right number, if that\'s wrong>", "address": "<the right address, if that\'s wrong>"}: put right what we have on file for a customer',
    who: OFFICE,
    run: (s, _m, p, a) => {
      const c = byPhone(s, str(a.customer))?.file ?? onFile(s, str(a.customer), p),
        [name, phone, address] = [str(a.name), str(a.phone), str(a.address)];
      if (!c) return cant("Nobody by that name in the system.");
      if (!name && !phone && !address) return cant("Say what the right name, phone number or address is.");
      if (phone && phone.replace(/\D/g, "").length < 7) return cant("That isn't a whole phone number.");
      if (name) c.name = name;
      if (phone) c.phones = [phone];
      if (address) c.address = address;
      return { result: `On file now: ${c.name}, ${c.address}, ${c.phones.join(" or ") || "no phone number"}.` };
    },
  },
  {
    name: "move_job",
    how: '{"tool": "move_job", "number": <job number>, "to": "<person\'s id, if someone else should do it>", "time": "<when the new arrival window starts, like 14:00, or now, for someone who\'s there already or free to go, if the time changes>", "date": "<like 2027-02-03, if the day changes>"}: change who does a job that hasn\'t started, or when, today included. The customer is told a new time',
    who: OFFICE,
    run: (s, _m, p, a) => {
      const x = byNumber(s, a.number),
        to = str(a.to) ? person(s, a.to) : undefined,
        now = str(a.time).toLowerCase() === "now",
        time = /^(\d{1,2}):00$/.exec(str(a.time)),
        day = now ? s.day : str(a.date) ? dayWritten(str(a.date)) : undefined;
      if (!x || (str(a.to) && !to)) return cant("No such job or person.");
      if (str(a.time) && !time && !now)
        return cant("Arrival windows start on the hour, written like 14:00, or say now.");
      if (day !== undefined && !(day >= s.day)) return cant("Pick a day from today on.");
      if (!to && !time && day === undefined) return cant("Say who should do it, or when.");
      // one that's under way stops where it is, and the other person carries on from there
      const on = x.j.status === "onsite" ? s.people.get(x.j.assignedTo!) : undefined;
      let stop: (() => void) | undefined;
      if (on && to && to !== on && (!time || tickAt(s.day, Number(time[1])) <= s.t) && (day ?? s.day) === s.day) {
        stop = () => {
          holdJob(s, on);
          saw(s, on.id, `#${x.f.number} is ${first(to)}'s now, so you've stopped where you were with it.`);
        };
      }
      const wrong = moveJob(s, p, x.f.number, {
        who: to?.id,
        day,
        hour: time ? Number(time[1]) : undefined,
        now,
        stop,
      });
      if (wrong)
        return cant(
          `That doesn't work: ${wrong}.${x.j.status === "booked" ? openings(s, x.j.category, day ?? dayOf(x.j.windowStartTick), time ? Number(time[1]) : undefined, to ?? s.people.get(x.j.assignedTo ?? "")) : ""}`,
        );
      const clash = alreadyHas(s, x.j);
      return {
        result: `#${x.f.number} is ${first(s.person(x.j.assignedTo!))}'s${time || day !== undefined ? `, ${dayAndTime(x.j.windowStartTick)}-${hm(x.j.windowEndTick)} now, and the customer knows` : " now"}${clash ? `. ${clash}` : ""}`,
      };
    },
  },
  {
    name: "cancel_job",
    how: '{"tool": "cancel_job", "number": <job number>, "why": "..."}: take a job that hasn\'t started off the board for good. The customer isn\'t told, so someone has to ring them',
    who: OFFICE,
    run: (s, _m, _p, a) => {
      const x = byNumber(s, a.number);
      if (!x) return cant("No job with that number.");
      if (x.j.status === "canceled") return cant("It's already off the board.");
      if (x.j.status !== "booked") return cant("It has already started, or it's over.");
      offRoute(s, x.j.assignedTo, x.j.id);
      cancel(s, x.j, str(a.why) || "canceled by the office");
      return { result: `#${x.f.number} is off the board. The customer hasn't been told.` };
    },
  },
  {
    name: "book_job",
    how: `{"tool": "book_job", "customer": "<their name, and their address if two people share it>", "kind": "<${KINDS.join(", ")}>", "visit": "<${VISITS.join(", ")}>", "what": "<what's wrong or what to look at, in a few words>", "urgent": <true or false>, "to": "<person's id, if it should be someone in particular>", "time": "<when the arrival window starts, like 14:00, or now, for the person in \"to\" when they're there already or free to go>", "date": "<another day, written year-month-day>", "again_for": "<the earlier job's number, for a return_visit, finish_earlier or inspect_our_work>", "part": "<the part it's for, if it's a return_visit or finish_earlier to fit one, or empty>"}: put a new job on the board. The visit is one of these. ${VISITS_MEAN}. Leave out time and date for the next opening. New callers you talk to on the phone are booked during the call, so this is for anything else`,
    who: OFFICE,
    run: async (s, _m, p, a) => {
      const c = onFile(s, str(a.customer), p),
        kind = str(a.kind).toLowerCase().replace(/[ -]/g, "_"),
        what = str(a.what),
        visit = VISITS.find(v => v === str(a.visit)),
        to = str(a.to) ? person(s, a.to) : undefined,
        now = str(a.time).toLowerCase() === "now",
        time = /^(\d{1,2}):00$/.exec(str(a.time)),
        day = str(a.date) && !now ? dayWritten(str(a.date)) : undefined;
      if (!c) return cant("Nobody by that name in the system.");
      if (!KINDS.includes(kind)) return cant(`What kind of work is it? One of: ${KINDS.join(", ")}. ${KINDS_MEAN}.`);
      if (!visit) return cant(`What is the visit for? One of these. ${VISITS_MEAN}.`);
      if (!what) return cant("Say what's wrong or what to look at.");
      if (str(a.to) && !(to && bookingPool(s).includes(to))) return cant("They don't run jobs.");
      if (now && !to) return cant('Say in "to" who does it now.');
      if (str(a.time) && !time && !now) return cant("Arrival windows start on the hour, written like 14:00.");
      if (day !== undefined && !(day >= s.day)) return cant("Pick a day from today on.");
      const who = s.stores.crmTruth.get(c.id)!,
        separate = String(a.separate) === "true",
        already = () => {
          const open = openVisits(s, who),
            same = open.find(j => j.category === kind);
          if (same && !(who === PM_ID && separate))
            return `They already have that on the board: ${jobLine(s, same, true)}.${who === PM_ID ? ` If this is another unit, ${AGAIN}` : ""}`;
          if (!same && open.length && !separate && who !== PM_ID)
            return `They already have a visit on the board: ${jobLine(s, open[0], true)}. If this is something else, ${AGAIN}`;
          return undefined;
        };
      const taken = already();
      if (taken) return cant(taken);
      const earlier = earlierJob(s, visit, a.again_for, who),
        back = visit === "return_visit";
      if (typeof earlier === "string") return cant(`That doesn't work: ${earlier}.`);
      const urgency = a.urgent === true ? "emergency" : "soon",
        picked = now
          ? slotNow(s, kind, to!, undefined, a.urgent === true)
          : time && slotAt(s, kind, day ?? s.day, Number(time[1]), to),
        rightAway = !now && a.urgent === true && (day ?? s.day) === s.day && typeof picked === "string",
        slot =
          picked && !rightAway
            ? picked
            : findSlot(
                s,
                kind,
                urgency,
                day !== undefined && day > s.day ? tickAt(day, 6) : s.t,
                day !== undefined ? 0 : 10,
                to?.id,
                undefined,
                false,
                !!to,
              );
      if (!slot)
        return cant(
          to
            ? `${first(to)} has no opening then: they're off, done for the day, or every arrival window left is taken. Give a "time" to book a full hour later today.${openings(s, kind, day ?? s.day, undefined, to)}`
            : `Nobody who does that work has an opening then.${openings(s, kind, day ?? s.day)}`,
        );
      if (typeof slot === "string")
        return cant(
          `That doesn't work: ${slot}.${openings(s, kind, day ?? s.day, time ? Number(time[1]) : undefined, to)}`,
        );
      if (to && slot.techId !== to.id) return cant(`${doesNot(to, kind, first(to))}.`);
      const j = createJob(s, {
        customerId: who,
        fsmCustomerId: c.id,
        category: kind,
        urgency,
        slot,
        afterHours: false,
        createdBy: p.id,
        summary: what.slice(0, 60),
        callbackOf: back ? earlier!.id : undefined,
      });
      if (!back) bookedByHand(s, j);
      dealtWith(s, j.customerId);
      j.symptom = what;
      bookedFor(s, j, visit, earlier);
      if (earlier && visit !== "inspect_our_work" && str(a.part)) j.part = str(a.part).slice(0, 60);
      if (now) {
        s.stayPut.delete(to!.id);
        s.routes.set(to!.id, [j.id, ...(s.routes.get(to!.id) ?? []).filter(id => id !== j.id)]);
        fieldState(to!).chosen = j.id;
        saw(
          s,
          to!.id,
          `The office has booked #${fsmJob(s, j.id)!.number} for you, starting now: ${what}, at ${street(c.address)}.`,
        );
      }
      return {
        result: `Booked: #${fsmJob(s, j.id)!.number} for ${c.name} at ${street(c.address)}, ${first(s.person(slot.techId))}, ${stamp(slot.startTick).slice(0, 10)} ${hm(slot.startTick)}-${hm(slot.endTick)}`,
      };
    },
  },
  {
    name: "return_voicemail",
    how: '{"tool": "return_voicemail", "number": <number on the voicemail list>, "then": "<book_it or ask_first>"}: call that one back; one at a time. If they still need us, book_it books them in during the call. ask_first only takes the details, for when you want to ask someone before you book: they stay on the list and wait to hear a time',
    who: OFFICE,
    run: async (s, m, p, a) => {
      const said = str(a.number).replace(/\D/g, ""),
        id = (m.voicemailIds ?? voicemails(s).map(c => c.id))[Number(a.number) - 1],
        call =
          said.length >= 7 // the caller's own number does too
            ? ([...voicemails(s), ...s.calls.filter(c => c.voicemail).reverse()].find(
                c => c.customerId && s.customers.get(c.customerId)!.phone.endsWith(said.slice(-10)),
              ) ?? missedFrom(s, said))
            : s.calls.find(c => c.id === id);
      if (!call && said.length >= 7)
        return cant(
          'Nobody with that phone number is waiting to hear back. To ring a phone number, use call, with the number in "who".',
        );
      if (!call) return cant(`There's no voicemail by that number. ${s.voicemailQueue.length} waiting.`);
      const busy = call.customerId && lineBusy(s, p, call.customerId);
      if (busy) return no(`${busy}${othersWaiting(s, m, call.customerId!)}`);
      if (!s.voicemailQueue.includes(call.id) && !(call.customerId && unansweredCall(s, call.customerId) === call))
        return cant(sinceThen(s, call));
      const then = wantsVisit(call) ? thenWhat(a) : "book_it";
      if (!then) return cant(THEN);
      return rungBack(s, p, call, then === "ask_first");
    },
  },
  {
    name: "send_copy",
    how: '{"tool": "send_copy", "number": <job number>}: text a customer a copy of a job\'s bill, a receipt if it\'s paid, or the quote if that\'s what came of it',
    who: OFFICE,
    run: (s, _m, p, a) => {
      const x = byNumber(s, a.number),
        inv = x?.f.invoiceId ? s.stores.fsm.invoices.get(x.f.invoiceId) : undefined,
        quote = [...s.stores.fsm.quotes.values()].find(q => q.jobId === x?.f.id);
      if (!x || !inv) return cant("There's nothing to send for that job yet.");
      const lines = (items: { description: string }[]) => items.map(i => i.description.toLowerCase()).join(" and "),
        what = [
          quote && `the quote for ${lines(quote.items)}, ${usd(quote.total)}`,
          inv.payments.length
            ? `a receipt for #${x.f.number} (${lines(inv.items)}), ${paidOn(s, x.j)}`
            : inv.status !== "Draft" &&
              `a copy of the bill for #${x.f.number} (${lines(inv.items)}), ${usd(inv.total)}`,
        ]
          .filter(Boolean)
          .join(" and ");
      if (!what) return cant("That bill hasn't gone out yet. send_invoices sends it.");
      sendSms(s, x.f.customerId, `Here is ${what}.`, p.id, true);
      s.log("copy.sent", { job: x.j.id, what }, p.id);
      return { result: `Sent them ${what}.` };
    },
  },
  {
    name: "correct_bill",
    how: '{"tool": "correct_bill", "number": <job number>, "new_total": <dollars, 0 to cancel it>, "why": "..."}: lower a bill that was wrong. If they already paid more than that, the difference is refunded',
    who: OFFICE,
    run: (s, _m, p, a) => {
      const x = byNumber(s, a.number),
        inv = x?.f.invoiceId ? s.stores.fsm.invoices.get(x.f.invoiceId) : undefined,
        total = Number(String(a.new_total ?? "").replace(/[$,]/g, "") || NaN);
      if (!x || !inv) return cant("There's no bill for that job.");
      if (!(total >= 0 && total < inv.total)) return cant(`The bill is ${usd(inv.total)}. Say a lower total.`);
      if (!str(a.why)) return cant("Say why.");
      const back = correctBill(s, inv, total, p.id, str(a.why));
      return {
        result: `The bill for #${x.f.number} is ${usd(total)} now.${back ? ` ${usd(back)} is going back to them.` : ""}`,
      };
    },
  },
  {
    name: "write_quote",
    how: '{"tool": "write_quote", "number": <job number>, "work": ["<item as it\'s named in the pricebook>"]}: write or correct the quote from a visit where the customer is still thinking about the work. Quotes only take pricebook work, at its prices. For a finished job, correct_bill can lower the bill. They get it with send_copy',
    who: [...OFFICE, "lead_tech", "tech", "drain_tech"],
    run: (s, _m, p, a) => {
      const x = byNumber(s, a.number),
        named = (Array.isArray(a.work) ? a.work : str(a.work).split(/[;,]/))
          .map(w => str(w).toLowerCase())
          .filter(Boolean),
        items = named.map(w =>
          PRICEBOOK.find(
            i => i.code.toLowerCase() === w || i.name.toLowerCase() === w || i.name.toLowerCase().includes(w),
          ),
        );
      if (!x) return cant("No job with that number.");
      if (!items.length || items.some(i => !i))
        return cant(`Name the work as the pricebook does: ${PRICEBOOK.map(i => i.name).join("; ")}.`);
      const wrong = writeQuote(s, x.j, [...new Set(items.map(i => i!.code))], p.id);
      if (wrong) return cant(`That doesn't work: ${wrong}.`);
      return {
        result: `The quote from #${x.f.number} is for ${items.map(i => i!.name.toLowerCase()).join(" and ")} now, ${usd(items.reduce((n, i) => n + i!.price, 0))}. The customer hasn't been told.`,
      };
    },
  },
  {
    name: "send_invoices",
    how: '{"tool": "send_invoices", "which": "<all that are ready, or job or invoice numbers>", "except": "<job or invoice numbers to leave out, or empty>"}: send customers their bills; takes a few minutes each',
    who: OFFICE,
    run: (s, m, p, a) => {
      const { ready, bare } = drafts(s),
        jobsIn = (x: unknown) => (str(x).match(/\d{5}/g) ?? []).map(n => byNumber(s, n)?.f.id),
        apart = /except|but not|without|leave out/i.exec(str(a.which)), // "all except #40230" says it in one line
        wanted = jobsIn(apart ? str(a.which).slice(0, apart.index) : a.which),
        left = [...jobsIn(a.except), ...(apart ? jobsIn(str(a.which).slice(apart.index)) : [])],
        n = wanted.length > 0,
        pick = (n ? [...ready, ...bare].filter(i => wanted.includes(i.jobId)) : ready).filter(
          i => !left.includes(i.jobId),
        );
      if (!pick.length) return cant("Nothing there to send.");
      for (const i of pick) sendInvoice(s, i, p.id);
      const min = Math.max(5, pick.length * 4);
      if (min >= 15) occupy(s, p, m, `sending ${pick.length} invoices`, minToTicks(min));
      return {
        result: `Sent ${pick.length}, ${usd(pick.reduce((x, i) => x + i.total, 0))}: ${pick.map(i => `#${s.stores.fsm.jobs.get(i.jobId)!.number} (invoice ${billNo(i)})`).join(", ")}.${n || !bare.length ? "" : ` ${bare.length} have no job notes yet and stayed behind.`}`,
        started: min >= 15,
      };
    },
  },
  {
    name: "go_to",
    how: '{"tool": "go_to", "place": "<shop, home, supply_house, repair_shop, a job number, a customer, or a coworker\'s id to go where they are>", "van": "<the van you drive there, or none to get a lift or a cab and leave the van where it is>", "why": "..."}: go somewhere other than your jobs. Leave out van if you don\'t drive a company van',
    run: (s, m, p, a) => {
      breakOff(s, p, m);
      const place = str(a.place),
        picked = place.toLowerCase().replace(/^the /, "").replace(/[ -]/g, "_"),
        supplies = picked === "supply_house",
        repairs = picked === "repair_shop";
      if (goingHome(s, p)) comeBack(s, p);
      const turns = turning(s, p, m),
        mid = turns ? undefined : inMiddleOf(s, m);
      if (p.status === "onsite" && s.jobs.get(p.currentJobId!)?.supplyRun && supplies)
        return no(
          "That trip is already part of this visit and happens by itself while you work. There's nothing to order or arrange.",
        );
      if (mid) return cant(`${mid}${p.status === "onsite" ? STOP_FIRST : ""}`);
      const said = place.toLowerCase(),
        named = (c: CustomerTruth, jobId?: string) =>
          saysAddress(said, c.address, addressOnFile(s, c, jobId)) ||
          said.includes(c.name.split(" (")[0].toLowerCase()) ||
          c.name.toLowerCase().includes(said);
      const next = (s.routes.get(p.id) ?? [])
        .map(id => s.jobs.get(id)!)
        .find(
          j =>
            ["booked", "dispatched"].includes(j.status) &&
            (named(s.customers.get(j.customerId)!, j.id) || said.includes(String(fsmJob(s, j.id)?.number))),
        );
      const wants = str(a.van).toUpperCase(),
        onFoot = wants === "NONE" || p.cfg.role === "contractor" || (!wants && !vanOn(s, p)); // on call they come in their own car
      if (!onFoot && !wants) return cant(`Say which van you drive there, ${vanOn(s, p)}, or none.`);
      const lead = rideOf(s, p);
      if (lead && lead.status !== "off" && picked === "shop")
        return cant(`You ride with ${first(lead)}, so you get there together. There's nothing to arrange.`);
      if (!onFoot) {
        const wrong = takeVan(s, p, wants);
        if (wrong) return cant(`That doesn't work: ${wrong}.`);
      }
      if (next && !(onFoot && p.cfg.truckId)) {
        turnRound(s, p, m);
        s.stayPut.delete(p.id);
        s.routes.set(p.id, [next.id, ...s.routes.get(p.id)!.filter(id => id !== next.id)]);
        fieldState(p).chosen = next.id;
        goNow(next);
        return { result: `That's your next job. ${leaving(s, p, next)}`, started: true };
      }
      const there = person(s, place),
        c =
          ["shop", "home", "supply_house", "repair_shop"].includes(picked) || there
            ? undefined
            : whoTheyMean(s, place, p).file,
        t = c
          ? s.customers.get(s.stores.crmTruth.get(c.id)!)
          : said.length > 4 && !there
            ? [...s.customers.values()].find(c => named(c))
            : undefined,
        at =
          picked === "shop"
            ? SHOP
            : picked === "home"
              ? homeOf(s, p)
              : supplies
                ? SUPPLY_HOUSE
                : repairs
                  ? REPAIR_SHOP
                  : there
                    ? worksOn(there, s.day)
                      ? { x: there.x, y: there.y }
                      : homeOf(s, there)
                    : t;
      if (!at)
        return cant(
          `You don't know where "${place}" is. It's shop, home, supply_house, repair_shop, a job number, a customer or a coworker.`,
        );
      if (at.x === p.x && at.y === p.y)
        return cant(turns ? "You're on your way there already." : "You're already there.");
      if (
        lead &&
        lead.status !== "off" &&
        t &&
        (s.routes.get(lead.id) ?? []).some(id => s.jobs.get(id)!.customerId === t.id)
      )
        return cant(`You ride with ${first(lead)}, so you get there together. There's nothing to arrange.`);
      const open = t && at === t ? openAt(s, p, t) : undefined;
      if (t && at === t && !open && runsJobs(p) && String(a.anyway) !== "true" && !vanToFetch(s, p, t))
        return cant(
          `There's no job booked at ${t.name.split(" (")[0]}'s. Work there needs a booking from the office first. You haven't left. To go anyway, use go_to again with "anyway": true.`,
        );
      turnRound(s, p, m);
      if (onFoot && p.cfg.truckId) s.vanToday.set(p.id, null);
      s.stayPut.delete(p.id);
      if (open && p.cfg.role === "contractor") {
        takeOver(s, p, open);
        scheduleAfterHours(s, open); // whoever is on call only drives out to do the work
        return { result: `#${fsmJob(s, open.id)?.number} is yours now. ${leaving(s, p, open)}`, started: true };
      }
      const tr = travelMinutes(
          s.rng(`goto:${p.id}:${s.t}`),
          p.x,
          p.y,
          at.x,
          at.y,
          s.minute / 60,
          dowOfDay(s.day),
          s.wx.snow,
        ),
        van = vanOn(s, p);
      const ticks = minToTicks(tr.minutes);
      if (van) addMiles(s, p, tr.miles, at, place, s.t, s.t + ticks);
      if (breakdownCheck(s, p, at))
        return {
          result: `${van} broke down on the way, so you don't get to ${place}. ${rebuildOf(s, van!)}. You don't have to wait with it.`,
          started: true,
        };
      const where =
          at === SHOP
            ? "the shop"
            : supplies
              ? "the supply house"
              : repairs
                ? "the repair shop"
                : there
                  ? `where ${first(there)} was`
                  : t && at === t
                    ? `${t.name.split(" (")[0]}'s`
                    : place,
        along = ridingWith(s, p);
      if (along) saw(s, along.id, `You're in ${van ?? "a cab"} with ${first(p)}, on the way to ${where}.`);
      getsTo(s, p, at);
      fieldState(p).atShop = at === SHOP;
      occupy(
        s,
        p,
        m,
        `${van ? `driving ${van}` : p.cfg.truckId ? "on the way by cab, without a van," : "on the way"} to ${place}${a.why ? ` (${str(a.why)})` : ""}`,
        ticks,
        where,
      );
      return {
        result: `You're on the way${van ? `, driving ${van}` : p.cfg.truckId ? ` by cab. ${p.cfg.truckId} stays where it is` : ""}, about ${Math.round(tr.minutes)} minutes${tr.heldUp ? `, with an accident on the road that costs you ${tr.heldUp} of them` : ""}.${t && at === t ? (open ? ` #${fsmJob(s, open.id)?.number} there hasn't been started; it's down for ${first(s.person(open.assignedTo!))}, ${dayAndTime(open.windowStartTick)}. If you do it yourself, start_job once you're there.` : " There's no job for you there on the board, so nothing gets checked, found, fixed or billed unless the office books one.") : ""}`,
        started: true,
      };
    },
  },
  {
    name: "take_van",
    how: '{"tool": "take_van", "van": "<T1 to T7>"}: use another van today, one that stands where you are and that nobody else is using. Your own stays where it is',
    who: ["owner", "lead_tech", "tech", "drain_tech"],
    run: (s, _m, p, a) => {
      const van = str(a.van).toUpperCase(),
        had = vanOn(s, p);
      if (van === "NONE") {
        if (!had) return cant("You have no van to leave.");
        const at = vanAt(s, had);
        if (at.moving || at.x !== p.x || at.y !== p.y) return cant(`${had} isn't where you are.`);
        s.vanToday.set(p.id, null);
        return { result: `You've left ${had} here with the keys inside. Anyone here without a van can take it.` };
      }
      const wrong = takeVan(s, p, van);
      return wrong ? cant(`That doesn't work: ${wrong}.`) : { result: `You have ${van} now.` };
    },
  },
  {
    name: "spend_time",
    how: `{"tool": "spend_time", "on": "<one of: ${SPENT_ON.join(", ")}>", "minutes": <15 to 240>, "more": "<what exactly, or for whom you're waiting>"}: let time go by where you are. This only takes up the time. It doesn't send, write, check or fix anything`,
    run: (s, m, p, a) => {
      breakOff(s, p, m);
      const mid = inMiddleOf(s, m);
      if (mid) return no(mid);
      const min = Math.max(15, Math.min(240, Number(a.minutes) || 30)),
        on = str(a.on).toLowerCase(),
        what = `${on}${a.more ? ` (${str(a.more)})` : ""}`;
      if (!SPENT_ON.includes(on))
        return cant(
          `Nothing was done, and no time has passed. spend_time is only for ${SPENT_ON.join(", ")}. At a customer's, nothing gets checked, found or fixed without a job on the board: start_job does the work. For anything else that no action covers, use something_else.`,
        );
      // a few minutes' wait can't be told apart from now, and the shortest there is would be the end of their day. Asked again, they get it
      if (
        on === "waiting" &&
        Number(a.minutes) < 15 &&
        p.cfg.role !== "apprentice" &&
        s.t + 1 >= tickAt(s.day, p.cfg.shift.end) &&
        m.shortWait !== s.t
      ) {
        m.shortWait = s.t;
        return cant(
          "No time has passed. That's only a few minutes away, and your day ends soon after, so do now what you were waiting to do. If you'd rather wait, use spend_time again: that takes you to the end of your day.",
        );
      }
      if (on === "lunch") fieldState(p).lunchTaken = true;
      // whoever waits for a moment is back in time for it. An apprentice waits for whoever they ride with, and goes when they go
      const early = on === "waiting" && min % 15 > 0 && p.cfg.role !== "apprentice",
        ticks = early ? Math.floor(min / 15) : minToTicks(min);
      occupy(s, p, m, what, ticks);
      m.doing!.canStop = true;
      const filled = on === "restocking the van" ? fillsNow(s, m, str(a.more), min) : [];
      return {
        result: `${early ? `You're waiting until ${stamp(s.t + ticks).slice(11, 16)}, and then you're free.` : `You're at it for ${min} minutes.`}${filled.length ? ` You go through ${filled.join(" and ")} and fill up what's missing.` : ""}${noJobHere(s, p) ? " That only passes the time: nothing gets checked, found or fixed here. Work needs a job on the board." : finishedHere(s, p) ? " That only passes the time: your job here is finished, and nothing more gets checked, found or fixed without another one on the board." : ""}`,
        started: true,
      };
    },
  },
  {
    name: "something_else",
    how: '{"tool": "something_else", "doing": "<what you do, plainly, and with whom or what>", "about": "<the job number or van it concerns, or empty>"}: only for something you do right now that none of the other actions covers. You find out what comes of it. Repairs, checks, bookings and messages have their own actions',
    run: async (s, m, p, a) => {
      const doing = str(a.doing).slice(0, 400);
      if (!doing) return no("Say what you're doing.");
      breakOff(s, p, m);
      const mid = inMiddleOf(s, m);
      if (mid && p.status !== "onsite") return cant(mid);
      const r = await rule(s, p, doing, str(a.about));
      if (!r) return cant("Nothing came of it, and nothing has changed.");
      // on a job, it's part of the time they're there anyway
      const takes = r.minutes >= 8 && p.status !== "onsite";
      if (takes) occupy(s, p, m, doing, minToTicks(r.minutes));
      return r.verdict === "no" ? cant(r.sees) : { result: r.sees, learned: !takes, started: takes };
    },
  },
  {
    name: "teach",
    how: '{"tool": "teach", "who": "<person\'s id>", "what": "...", "minutes": <30 to 240>}: take someone aside and show them how to do something',
    who: ["owner", "office_manager", "lead_tech", "tech", "drain_tech", "csr"],
    run: (s, m, p, a) => {
      const who = person(s, a.who),
        what = str(a.what),
        theirs = who && s.minds.get(who.id);
      if (!who || !theirs || who === p || !what) return cant("Show who what?");
      breakOff(s, p, m);
      if (inMiddleOf(s, m)) return cant("You're in the middle of something.");
      const busy =
        inMiddleOf(s, theirs) ??
        (who.status === "off" || who.status === "sick" || who.status === "pto" ? "They aren't at work." : undefined);
      if (busy) return cant(`${first(who)} can't right now.`);
      const min = Math.max(30, Math.min(240, Number(a.minutes) || 60));
      occupy(s, p, m, `showing ${first(who)} ${what}`, minToTicks(min));
      occupy(s, who, theirs, `${first(p)} is showing you ${what}`, minToTicks(min));
      saw(s, who.id, `${first(p)} took ${min} minutes to show you ${what}.`);
      learned(s, who, what, p);
      s.log("mind.taught", { who: who.id, what, min }, p.id);
      return { result: `You're showing ${first(who)} for the next ${min} minutes.`, started: true };
    },
  },
  {
    name: "remind_me",
    how: '{"tool": "remind_me", "about": "...", "at": "<2027-02-01T14:00, or leave out for just a to-do>"}: write down something you said you\'d do',
    run: (s, m, _p, a) => {
      const about = str(a.about);
      if (!about) return no("Remind you of what?");
      const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(str(a.at))
        ? Math.round((Date.parse(`${str(a.at).slice(0, 16)}Z`) - Date.parse(`${dateOfDay(0)}T00:00Z`)) / 9e5)
        : undefined;
      m.todos.push({ id: m.nextTodo++, text: about, since: s.t, due: at !== undefined && at > s.t ? at : undefined });
      return {
        result:
          at !== undefined && at <= s.t
            ? "written down as a to-do, but that time has already passed, so nothing will remind you"
            : "written down",
      };
    },
  },
  {
    name: "done_with",
    how: '{"tool": "done_with", "number": <number on your to-do list>}: cross it off',
    run: (s, m, _p, a) =>
      !m.todos.some(t => t.id === Number(a.number))
        ? cant(
            `There's no ${str(a.number) || "such number"} on your list. ${todoText(m, s.day) ? `On it: ${todoText(m, s.day).replace(/\n/g, "; ")}` : "It's empty"}.`,
          )
        : crossOff(
              s,
              m,
              t => t.id === Number(a.number),
              () => a.finished === true,
            ).length
          ? cant("You haven't got hold of them about that yet, so it stays on your list.")
          : {
              result: m.todos.some(t => t.id === Number(a.number))
                ? "crossed off for today. It's back tomorrow, until its date. If there's nothing left to do on it on any later day, send done_with again with \"finished\": true"
                : "crossed off",
            },
  },
  {
    name: "open_app",
    later: true,
    how: '{"tool": "open_app", "name": "<app>"}: open one of the company\'s apps on your phone',
    run: async (s, _m, p, a) => {
      const seen = await s.apps?.openByName(p, str(a.name));
      return seen ? no(seen) : cant("There's no app by that name on your phone.");
    },
  },
  {
    name: "change_habit",
    how: '{"tool": "change_habit", "was": "<word for word, or empty>", "now": "...", "because": "..."}: from now on, do something differently',
    run: (s, m, _p, a) => ({
      result: changeHabit(s, m, str(a.was), str(a.now), str(a.because)) ? "that's how you do it now" : "no change",
    }),
  },
  // what an owner can decide
  {
    name: "tell_everyone_the_rule",
    how: '{"tool": "tell_everyone_the_rule", "rule": "..."}: make something the rule from now on',
    who: ["owner"],
    run: (s, _m, p, a) => {
      const rule = str(a.rule);
      if (!rule) return no("What rule?");
      s.postChat("C-general", p.id, rule);
      const before = s.stores.handbook.find(x => x.title === HOUSE_RULES)?.text;
      writePage(s, HOUSE_RULES, `${before ? `${before}\n` : ""}- ${rule}`.slice(-1500), p.id);
      s.log("mind.rule", { rule }, p.id);
      return { result: "posted in #general and written in the handbook" };
    },
  },
  {
    name: "set_pay",
    how: '{"tool": "set_pay", "who": "<id>", "hourly": <number>}: change someone\'s pay',
    who: ["owner"],
    run: (s, _m, _p, a) => {
      const who = person(s, a.who),
        h = Number(a.hourly);
      if (!who?.cfg.hourly) return no("They aren't paid by the hour.");
      if (!(h >= 15 && h <= 90)) return no("That isn't a sensible wage.");
      const up = h - who.cfg.hourly;
      who.cfg.hourly = h;
      s.stores.hr.employees.get(who.id)!.rate = h;
      who.career.raise += Math.max(0, up);
      who.morale = Math.max(0, Math.min(1, who.morale + Math.max(-0.4, Math.min(0.25, up * 0.1))));
      s.log("mind.pay", { who: who.id, up }, "owner");
      return { result: `${first(who)} makes $${h} an hour now` };
    },
  },
  {
    name: "hire",
    how: '{"tool": "hire", "role": "...", "why": "..."}: start looking for someone; takes weeks and costs money',
    who: ["owner"],
    run: (s, _m, _p, a) => {
      const role = roleFrom(str(a.role));
      if (!role || role === "owner") return no("What kind of job is that?");
      const waiting = s.openings.find(o => o.role === role && o.status === "proposed"),
        looking = s.openings.some(o => o.role === role && o.status === "open");
      if (!waiting && looking) return no(`You're already looking for a ${ROLES[role].title.toLowerCase()}.`);
      const o = waiting ?? proposeHire(s, role, str(a.why) || "the owner decided");
      openPosition(s, o);
      return {
        result: `Looking for a ${ROLES[role].title.toLowerCase()}. Usually takes about ${ROLES[role].fillDays} days.`,
      };
    },
  },
  {
    name: "book_van",
    how: '{"tool": "book_van", "van": "T1", "date": "2027-02-03"}: book a van in for a visit at the repair shop on that day. The van comes back by itself when the work is done, usually the next working day; nobody has to fetch it',
    who: ["owner", "office_manager"],
    run: (s, _m, p, a) => {
      const day = dayWritten(str(a.date));
      if (!(day >= s.day)) return no("Pick a day from today on.");
      return no(scheduleService(s, str(a.van).toUpperCase(), day, p.id).message);
    },
  },
  {
    name: "taking_jobs",
    how: '{"tool": "taking_jobs", "who": "<person\'s id>", "takes": "<yes, no or only_with_someone>"}: say whether someone takes jobs. With no or only_with_someone nobody can book them or give them a job, until you say yes again; with only_with_someone they can still go along on a colleague\'s job',
    who: ["owner", "office_manager"],
    run: (s, _m, p, a) => {
      const who = person(s, a.who),
        takes = str(a.takes);
      if (!who) return cant("There's nobody here by that name.");
      if (!runsJobs(who)) return cant(`${first(who)} doesn't go out on jobs of their own.`);
      if (!["yes", "no", "only_with_someone"].includes(takes))
        return cant('Say yes, no or only_with_someone in "takes".');
      if (takes === "yes") s.offJobs.delete(who.id);
      else s.offJobs.set(who.id, { by: p.id, along: takes === "only_with_someone" });
      const left = [...s.jobs.values()]
        .filter(j => j.assignedTo === who.id && j.status === "booked")
        .map(j => jobLine(s, j, true));
      if (who !== p)
        saw(
          s,
          who.id,
          takes === "yes"
            ? `${first(p)} has you down as taking jobs again.`
            : `${offJobs(s, who)}.${left.length ? " Jobs already on your board stay yours until someone moves them, today's included." : ""}`,
        );
      s.log("person.taking_jobs", { person: who.id, takes }, p.id);
      return no(
        takes === "yes"
          ? `${first(who)} takes jobs again.`
          : `Nobody can give ${first(who)} a job now.${left.length ? ` These are still ${first(who)}'s today and later; move_job gives them to someone else, and any that are left are handed out on the morning they're due:\n${left.join("\n")}` : ""}`,
      );
    },
  },
  {
    name: "forward_calls",
    how: '{"tool": "forward_calls", "from": "<a time on weekdays, 7:30 to 17:00>", "then": "<person\'s id, or nobody>"}: set how the company line is forwarded. From that time a call nobody at the shop picks up rings whoever is on call. "then" is who it rings next at night when they don\'t pick up. Leave out what should stay as it is',
    who: BOOKS,
    run: (s, _m, p, a) => {
      const pol = s.stores.policy,
        time = /^(\d{1,2}):(\d\d)$/.exec(str(a.from)),
        from = time ? Number(time[1]) * 60 + Number(time[2]) : undefined,
        nobody = /^(nobody|none|no one)$/i.test(str(a.then)),
        next = str(a.then) && !nobody ? person(s, a.then) : undefined;
      if (!str(a.from) && !str(a.then)) return cant("Say from when, or who it rings next.");
      if (str(a.from) && !(from! >= 7 * 60 + 30 && from! <= 17 * 60))
        return cant("Give a time from 7:30 to 17:00. After that it's always forwarded.");
      if (str(a.then) && !nobody && !next) return cant("There's nobody here by that name.");
      if (next && next === duty(s, "on_call")) return cant(`${first(next)} is on call, so it rings them first anyway.`);
      if (from !== undefined) pol.forward_from = from;
      if (nobody) pol.night_backup = undefined;
      if (next) {
        pol.night_backup = next.id;
        nextAtNight(s.minds.get(next.id)!);
        if (next !== p)
          saw(
            s,
            next.id,
            `${first(p)} set the company line to ring your cell at night when whoever is on call doesn't pick up.`,
          );
      }
      s.stores.policyHistory.push({
        at: s.now,
        by: p.id,
        change: { forward_from: pol.forward_from, night_backup: pol.night_backup ?? "nobody" },
      });
      s.log("phone.forwarding", { from: pol.forward_from, then: pol.night_backup }, p.id);
      return no(forwarding(s));
    },
  },
  {
    name: "hold_time",
    how: '{"tool": "hold_time", "who": "<person\'s id>", "date": "<year-month-day>", "through": "<last day, year-month-day, for the same time every working day until then, or empty>", "time": "<when the arrival window starts, like 14:00>", "why": "...", "urgent_may_take_it": <true or false>, "free_again_at": "<a time that day from which anyone can have it, like 11:00, or empty>", "let_go": <true to give up a time that was held>}: keep a time on someone\'s board free. Bookings that take the next opening leave it alone, and you can still give it to someone by naming the person and the time',
    who: OFFICE,
    run: (s, _m, p, a) => {
      const who = person(s, a.who),
        from = dayWritten(str(a.date)),
        to = str(a.through) ? dayWritten(str(a.through)) : from,
        hour = Number(/^(\d{1,2}):00$/.exec(str(a.time))?.[1] ?? NaN),
        free = /^(\d{1,2}):(\d\d)$/.exec(str(a.free_again_at));
      if (!who || !bookingPool(s).includes(who)) return cant("Say whose board. It has to be someone who runs jobs.");
      if (!(from >= s.day) || !(to >= from) || to > from + 60)
        return cant("Pick a day from today on, and a last day within two months of it.");
      if (!windowsFor(who).some(([h]) => h === hour))
        return cant(
          `${first(who)}'s windows start at ${windowsFor(who)
            .map(([h]) => `${h}:00`)
            .join(", ")}.`,
        );
      const days = Array.from({ length: to - from + 1 }, (_, n) => from + n).filter(d =>
        who.cfg.shift.days.includes(dowOfDay(d)),
      );
      if (!days.length) return cant(`${first(who)} doesn't work then.`);
      const those = (h: Hold) => h.who === who.id && h.hour === hour && days.includes(h.day),
        at = `${first(who)}'s ${hour}:00 on ${dateOfDay(days[0])}${days.length > 1 ? ` and every working day through ${dateOfDay(days.at(-1)!)}` : ""}`,
        had = s.stores.holds.some(those);
      s.stores.holds = s.stores.holds.filter(h => !those(h));
      if (String(a.let_go) === "true") {
        if (!had) return cant("That time wasn't held.");
        s.log("board.let_go", { who: who.id, hour, days }, p.id);
        return { result: `${at} is open again.` };
      }
      for (const day of days)
        s.stores.holds.push({
          who: who.id,
          day,
          hour,
          why: str(a.why).slice(0, 80),
          by: p.id,
          forUrgent: String(a.urgent_may_take_it) === "true",
          release: free ? Number(free[1]) * 60 + Number(free[2]) : undefined,
        });
      s.log("board.held", { who: who.id, hour, days, why: str(a.why) }, p.id);
      const booked = days.filter(d =>
        jobsOn(s, who.id, d).some(j => j.windowStartTick < tickAt(d, hour + 2) && j.windowEndTick > tickAt(d, hour)),
      );
      return {
        result: `${at} is held.${booked.length ? ` There's already a visit booked then on ${booked.map(dateOfDay).join(", ")}, and it stays.` : ""}`,
      };
    },
  },
  {
    name: "booking_length",
    how:
      '{"tool": "booking_length", "kind": "<' +
      KINDS.join(", ") +
      '>", "minutes": <30 to 480>}: set how long the board books a kind of job for. It keeps that much of someone\'s day for it from then on',
    who: OFFICE,
    run: (s, _m, p, a) => {
      const kind = str(a.kind).toLowerCase().replace(/[ -]/g, "_"),
        min = Number(a.minutes),
        was = bookedMin(s, kind);
      if (!KINDS.includes(kind)) return cant(`Which kind of job? One of: ${KINDS.join(", ")}.`);
      if (!(min >= 30 && min <= 480)) return cant("Between 30 and 480 minutes.");
      s.stores.policy.job_minutes[kind] = Math.round(min);
      s.stores.policyHistory.push({ at: s.now, by: p.id, change: { [`booking length, ${kind}`]: Math.round(min) } });
      s.log("board.length", { kind, min: Math.round(min), was }, p.id);
      return {
        result: `${kind.replace("_", " ")} jobs are booked for ${Math.round(min)} minutes from now on. It was ${was}. Visits already on the board keep the time they have.`,
      };
    },
  },
  {
    name: "van_use",
    how: '{"tool": "van_use", "van": "T1", "in_use": <true or false>}: take a van out of use, so nobody drives it anywhere, or put it back in use',
    who: ["owner", "office_manager"],
    run: (s, _m, p, a) => {
      const id = str(a.van).toUpperCase(),
        use = String(a.in_use) === "true";
      if (!s.trucks.has(id)) return cant("There's no such van.");
      if (!use && String(a.in_use) !== "false") return cant('Say true or false in "in_use".');
      if (use === !s.outOfUse.has(id)) return no(`${id} is ${use ? "in" : "out of"} use already.`);
      const had =
        [...s.people.values()].find(x => employed(x) && vanOn(s, x) === id) ??
        [...s.people.values()].find(x => x.cfg.truckId === id);
      if (use) s.outOfUse.delete(id);
      else s.outOfUse.add(id);
      if (had && had !== p)
        saw(
          s,
          had.id,
          `${first(p)} has ${use ? `put ${id} back in use` : `taken ${id} out of use, so it stays where it is and nobody drives it`}.`,
        );
      s.log("fleet.use", { vehicleId: id, use }, p.id);
      return no(
        `${id} is ${use ? "back in use" : `out of use. It stays at ${vanPlace(s, id)}${had ? `, and ${first(had)} is without it. Their jobs are still theirs` : ""}`}.`,
      );
    },
  },
  {
    name: "cancel_van",
    how: '{"tool": "cancel_van", "van": "T1"}: call off a van\'s visit at the repair shop, up to the day before',
    who: ["owner", "office_manager"],
    run: (s, _m, _p, a) => no(cancelService(s, str(a.van).toUpperCase()).message),
  },
  {
    name: "vendor",
    how: '{"tool": "vendor", "name": "<one of: VENDORS>", "want": "<offer or last_bill>"}: hear what a company we could buy from offers, or what its last bill was for',
    who: ["owner", "office_manager"],
    run: (s, _m, _p, a) => {
      const v = vendorNamed(str(a.name));
      if (!v) return no("They're not in the phone book.");
      const theirs = s.stores.acct.bills.filter(b => b.vendor === v.name).at(-1);
      if (str(a.want) === "last_bill")
        return no(
          !theirs
            ? `${v.name}: there's no bill from them.`
            : `${v.name}: the last one was $${theirs.amount.toLocaleString("en-US")} on ${theirs.date} for ${theirs.memo}, ${theirs.paid ? "and it's paid" : "still open"}. The office has the invoice.`,
        );
      return no(
        `${v.name}: ${v.offer}.${v.takesVans ? PUT_VAN_DOWN : v.setting || v.once ? ` To go ahead: {"tool": "sign_up", "name": "${v.name}"}` : ""}`,
      );
    },
  },
  {
    name: "sign_up",
    how: '{"tool": "sign_up", "name": "<vendor>"}: buy what a vendor offered',
    who: ["owner"],
    run: (s, _m, p, a) => {
      const v = vendorNamed(str(a.name));
      if (!v) return no("They're not in the phone book.");
      if (!v.setting && !v.once) return no(`${v.name} has nothing to sign up for: ${v.offer}.`);
      if (
        v.setting
          ? s.stores.policy[v.setting]
          : s.events.some(e => e.kind === "mind.vendor" && e.data.vendor === v.name && e.t > s.t - 28 * TICKS_PER_DAY)
      )
        return no(`You already signed up with ${v.name}.`);
      if (v.setting) {
        s.stores.policy[v.setting] = true;
        s.stores.policyHistory.push({ at: s.now, by: p.id, change: { [v.setting]: true } });
      }
      if (v.once) {
        s.ledger.overhead += v.once;
        s.stores.addTxn({ date: s.today, account: "Office & Admin", amount: -v.once, memo: v.name, vendor: v.name });
        const bills = s.stores.acct.bills;
        bills.push({
          id: `BILL-${bills.length + 1}`,
          vendor: v.name,
          date: s.today,
          amount: v.once,
          memo: v.kind,
          paid: true,
        });
      }
      s.log("mind.vendor", { vendor: v.name }, p.id);
      return { result: `Signed up with ${v.name}.` };
    },
  },
];
const mayUse = (t: Tool, p: Person) => !t.who || t.who.includes(p.cfg.role);
export const toolsFor = (p: Person) =>
  TOOLS.filter(t => !t.later && mayUse(t, p))
    .map(
      t =>
        `- ${t.how
          .replace(
            "LOOKUPS",
            LOOK.filter(l => !l.unsaid && (!l.who || l.who.includes(p.cfg.role)))
              .map(l => l.what)
              .join("; "),
          )
          .replace("VENDORS", VENDORS.map(v => `${v.name} (${v.kind})`).join(", "))}`,
    )
    .join("\n");

/** Ways of getting hold of someone, and what comes back when it didn't work. */
const CONTACT = new Set([
    "call",
    "call_company",
    "message",
    "text",
    "vendor",
    "sign_up",
    "teach",
    "spend_time",
    "something_else",
    "go_to",
    "return_voicemail",
  ]),
  MISSED =
    /didn't pick up\.$|^(No answer|The line's busy|You don't have a number|There's no|Say something|Nothing to send|That's you|They're not in|They work here|You're on a job)/;

export async function act(s: Sim, m: Mind, p: Person, a: Action): Promise<Outcome> {
  const t = TOOLS.find(x => x.name === a?.tool);
  if (!t || !mayUse(t, p)) return no(`You can't do "${a?.tool}".`);
  const out = await t.run(s, m, p, a);
  if (CONTACT.has(t.name) && !out.failed && !MISSED.test(out.result)) {
    const who = person(s, a.who ?? a.to);
    m.reached.push({
      t: s.t,
      words: [a.who, a.to, a.on, a.more, a.doing, a.place, a.why, a.name, a.company, who?.cfg.name].map(str).join(" "),
    });
  }
  return out;
}
