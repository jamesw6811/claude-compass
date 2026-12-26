// Who works here, and how that changes. Everything about joining, leaving, hiring and working
// hours goes through this file, for any person and any role:
//
//   notice -> last day -> the owner decides whether to replace them -> an open position costs
//   money and time to fill -> someone starts -> they take a while to get up to speed
//
// Other code asks "who does this job today?" (duty) instead of naming a person, so work that
// nobody is left to do either gets covered by someone else or doesn't get done.
import { dmId } from "../systems/stores.js";
import type { Sim } from "../engine/sim.js";
import type { Person } from "../types.js";
import {
  CANDIDATE_NAMES,
  COMPANY,
  DOMAINS,
  ROLES,
  ROSTER,
  type PersonConfig,
  type Role,
  type Shift,
  type Traits,
} from "../config.js";
import { dateOfDay, dowOfDay, DOW_NAMES, hhmm, tickAt } from "../time.js";
import { refitJobs, windowsFor } from "../engine/jobs.js";
import { saw, first } from "../minds/mind.js";

// ---------------- who is here ----------------
export const employed = (p: Person) => p.status !== "quit";
export const isField = (p: Person) => ROLES[p.cfg.role].field;
/** Has jobs of their own on the daytime board. */
export const runsJobs = (p: Person) => isField(p) || p.cfg.role === "owner";
export const ownerOf = (s: Sim) => [...s.people.values()].find(p => p.cfg.role === "owner")!;
export const staff = (s: Sim, ...roles: Role[]) =>
  [...s.people.values()].filter(p => employed(p) && (!roles.length || roles.includes(p.cfg.role)));
export const worksOn = (p: Person, day: number) =>
  employed(p) &&
  !(p.quitOnDay !== undefined && day >= p.quitOnDay) &&
  !p.sickDays.has(day) &&
  !p.ptoDays.has(day) &&
  p.cfg.shift.days.includes(dowOfDay(day));

/** Jobs around the shop, and who does them: the first role listed, then whoever covers. */
const DUTIES = {
  dispatch: ["csr", "office_manager", "owner"], // routes, bookings, voicemail (who answers a ringing phone is in calls.ts)
  books: ["office_manager", "owner"], // invoices, bookkeeping, HR records
  on_call: ["contractor", "owner"], // nights and weekends; an owner answers and books it for the morning
} satisfies Record<string, Role[]>;
type Duty = keyof typeof DUTIES;

/** Whoever does this today. Someone in the right role who is in comes first; if the whole role is
 *  out for the day the work waits for them, and it only moves to another role once nobody holds it. */
export function duty(s: Sim, what: Duty, day = s.day): Person | undefined {
  for (const role of DUTIES[what]) {
    const have = staff(s, role);
    if (have.length) return have.find(p => worksOn(p, day)) ?? have[0];
  }
  return undefined;
}
export const isCovering = (what: Duty, p: Person) => p.cfg.role !== DUTIES[what][0];

/** Someone doing a vacant job on top of their own has less time for both. 1 = no extra work. */
export const timeForOwnJob = (s: Sim, p: Person) =>
  (Object.keys(DUTIES) as Duty[]).some(d => isCovering(d, p) && duty(s, d) === p) ? 0.6 : 1;

// ---------------- getting up to speed ----------------
/** 0 on the first day, 1 once fully up to speed. */
export function upToSpeed(s: Sim, p: Person): number {
  return p.startDay === undefined ? 1 : Math.min(1, Math.max(0, (s.day - p.startDay) / ROLES[p.cfg.role].rampDays));
}

/** How much longer things take someone who is still learning the job. */
export const learningTime = (s: Sim, p: Person) => 1 + 0.4 * (1 - upToSpeed(s, p));
export const learningMistakes = (s: Sim, p: Person) => 1 + 0.5 * (1 - upToSpeed(s, p));

// ---------------- leaving ----------------
const nextWorkday = (day: number) => day + (dowOfDay(day) >= 5 ? 7 - dowOfDay(day) : 0);

export function giveNotice(s: Sim, p: Person, days = 14) {
  if (!employed(p) || p.quitOnDay !== undefined || p.cfg.role === "owner") return;
  p.quitOnDay = nextWorkday(s.day + days);
  s.log("person.notice", { person: p.id, lastDay: p.quitOnDay - 1 });
  s.openings.push({
    id: `OP-${s.openings.length + 1}`,
    role: p.cfg.role,
    reason: "departure",
    nth: 0,
    replaces: p.id,
    justification: `${p.cfg.name} is leaving`,
    status: "proposed",
    proposedDay: s.day,
    shift: { ...p.cfg.shift },
  });
  // it's settled, and the owner hears so from them
  const m = s.minds.get(p.id),
    day = [1, 2, 3, 4, 5, 6, 7].map(n => s.day + n).find(d => worksOn(p, d));
  if (m && day !== undefined)
    m.todos.push({
      id: m.nextTodo++,
      text: `tell ${first(ownerOf(s))} yourself that you've accepted another job, that your last day is ${dateOfDay(p.quitOnDay - 1)}, and that you won't change your mind`,
      since: s.t,
      due: tickAt(day, Math.ceil(p.cfg.shift.start)),
    });
}

function leave(s: Sim, p: Person) {
  p.status = "quit";
  p.currentJobId = undefined;
  p.clockInTick = undefined;
  const st = s.stores,
    emp = st.hr.employees.get(p.id)!;
  emp.status = "terminated";
  emp.endDate = dateOfDay(s.day - 1);
  st.hr.pto = st.hr.pto.filter(x => x.employeeId !== p.id || x.date < s.today);
  for (const v of st.fleet.vehicles.values()) if (v.assignedDriver === p.id) v.assignedDriver = undefined;
  p.nextShift = undefined;
  for (const c of st.chat.channels.values()) if (!c.is_dm) c.members = c.members.filter(m => m !== p.id);
  for (const x of staff(s))
    if (x.cfg.ridesWith === p.id) {
      // someone else takes the apprentice along, and any promise to teach them
      const lead = staff(s, "lead_tech", "tech")[0];
      x.cfg.ridesWith = lead?.id;
      if (lead) for (const h of s.handsOn) if (h.lead === p.id && h.apprentice === x.id) h.lead = lead.id;
    }
  s.handsOn = s.handsOn.filter(h => h.lead !== p.id && h.apprentice !== p.id);
  s.log("person.quit", { person: p.id });
}

// ---------------- hiring ----------------
export interface Opening {
  id: string;
  role: Role;
  reason: "departure" | "growth";
  /** which extra hire in this role, so two aren't twins */ nth: number;
  replaces?: string;
  justification: string;
  shift?: Shift;
  status: "proposed" | "open" | "filled" | "declined";
  proposedDay: number;
  askedDay?: number;
  openedDay?: number;
  startDay?: number;
  hired?: string;
  spent?: number;
}

/** "a second CSR" -> csr. Undefined when it isn't a kind of job we know. */
export function roleFrom(text: string): Role | undefined {
  const t = text.toLowerCase().replace(/_/g, " ");
  if (t.replace(/ /g, "_") in ROLES) return t.replace(/ /g, "_") as Role;
  const names: [RegExp, Role][] = [
    [/apprentice|helper|trainee/, "apprentice"],
    [/on.?call|after.?hours|contractor|1099/, "contractor"],
    [/drain|sewer/, "drain_tech"],
    [/lead|senior/, "lead_tech"],
    [/csr|dispatch|customer service|phone|reception/, "csr"],
    [/office|book.?keep|admin/, "office_manager"],
    [/tech|plumber|journeyman/, "tech"],
  ];
  return names.find(([re]) => re.test(t))?.[1];
}

export function proposeHire(s: Sim, role: Role, justification: string, shift?: Shift): Opening {
  const o: Opening = {
    id: `OP-${s.openings.length + 1}`,
    role,
    reason: "growth",
    nth: s.openings.filter(x => x.role === role && x.reason === "growth").length + 1,
    justification,
    status: "proposed",
    proposedDay: s.day,
    shift,
  };
  s.openings.push(o);
  return o;
}

/** The owner said yes. How long it takes depends on the role and on luck, not on who asks. */
export function openPosition(s: Sim, o: Opening) {
  if (o.status !== "proposed") return;
  const spec = ROLES[o.role],
    fill = Math.max(
      7,
      Math.round(s.rng(`fill:${o.role}:${o.replaces ?? `new${o.nth}`}`).lognormal(spec.fillDays, 0.25)),
    );
  o.status = "open";
  o.openedDay = s.day;
  const d = Math.max(s.day + fill, o.replaces ? (s.person(o.replaces).quitOnDay ?? 0) : 0); // they take over the van and the seat
  o.startDay = d + ((7 - dowOfDay(d)) % 7); // new people start on a Monday
  s.log("hiring.opened", { opening: o.id, role: o.role, startDay: o.startDay });
}

const average = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const clamp = (v: number, lo = 0.05, hi = 0.98) => Math.min(hi, Math.max(lo, v));

/** Someone new for a role: like the people who do it here, give or take, without their history or quirks. */
function candidate(s: Sim, o: Opening): PersonConfig {
  const like = ROSTER.filter(r => r.role === o.role),
    spec = ROLES[o.role],
    r = s.rng(`candidate:${o.role}:${o.replaces ?? `new${o.nth}`}`);
  const names = CANDIDATE_NAMES.filter(n => !s.people.has(n.split(" ")[0].toLowerCase())),
    name = names.length ? r.pick(names) : `New Hire${s.people.size}`;
  const mean = (f: (c: PersonConfig) => number | undefined) => {
    const v = like.map(f).filter((x): x is number => x !== undefined);
    return v.length ? average(v) : undefined;
  };
  const traits = Object.fromEntries(
    (Object.keys(like[0].traits) as (keyof Traits)[]).map(k => {
      const m = mean(c => c.traits[k])!;
      return [
        k,
        k === "sickRate" ? m : k === "speed" ? clamp(m + r.normal(0, 0.05), 0.8, 1.2) : clamp(m + r.normal(0, 0.08)),
      ];
    }),
  ) as unknown as Traits;
  const wage = mean(c => c.hourly),
    salary = mean(c => c.salary);
  return {
    id: names.length ? name.split(" ")[0].toLowerCase() : `new${s.people.size}`.replace(/\d/g, d => "abcdefghij"[+d]),
    name,
    role: o.role,
    hourly: wage && Math.round(wage),
    salary: salary && Math.round(salary / 1000) * 1000,
    fullTime: like[0].fullTime,
    canDo: like[0].canDo.filter(cat => like.filter(c => c.canDo.includes(cat)).length * 2 >= like.length),
    shift: o.shift ? { ...o.shift, days: [...o.shift.days] } : { ...like[0].shift, days: [...like[0].shift.days] },
    traits,
    trust: {
      competence: Object.fromEntries(
        DOMAINS.map(d => [d, mean(c => c.trust.competence[d])!]),
      ) as PersonConfig["trust"]["competence"],
      intent: mean(c => c.trust.intent)!,
      monitoringTolerance: mean(c => c.trust.monitoringTolerance)!,
    },
    ridesWith: o.role === "apprentice" ? staff(s, "lead_tech", "tech")[0]?.id : undefined,
    persona: `${r.int(24, 48)}, ${spec.title.toLowerCase()}, started on ${s.today}. Came from another company, so knows the work but is still learning the area, the customers and how this shop does things. Wants to make a good impression.`,
    morale: 0.7,
  };
}

function start(s: Sim, o: Opening) {
  const cfg = candidate(s, o),
    spec = ROLES[o.role],
    st = s.stores;
  if (spec.needsVan) {
    const driven = new Set(staff(s).map(p => p.cfg.truckId)),
      idle = [...s.trucks.values()].filter(t => !driven.has(t.id));
    const theirs = o.replaces && s.people.get(o.replaces)?.cfg.truckId;
    let van = idle.find(t => t.id === theirs) ?? idle.find(t => t.rig === undefined || t.rig === o.role);
    if (!van) {
      van = {
        id: `T${s.trucks.size + 1}`,
        label: "2026 Ford Transit 250 (new lease)",
        odometer: 1200,
        health: 1,
        hazard: 0.001,
        leasePerMonth: 810,
        mpg: 16,
      };
      s.trucks.set(van.id, van);
      st.fleet.vehicles.set(van.id, {
        id: van.id,
        name: `${van.id} ${van.label}`,
        odometerMiles: van.odometer,
        status: "active",
      });
    }
    cfg.truckId = van.id;
    st.fleet.vehicles.get(van.id)!.assignedDriver = cfg.id;
  }
  const p = s.addPerson(cfg);
  p.startDay = s.day;
  p.ptoDays.clear(); // no vacation booked yet
  st.hr.employees.set(p.id, {
    id: p.id,
    name: cfg.name,
    title: spec.title,
    payType: cfg.role === "contractor" ? "1099" : cfg.salary ? "salary" : "hourly",
    rate: cfg.hourly ?? cfg.salary ?? 0,
    startDate: s.today,
    status: "active",
    ptoBalanceHrs: 0,
    phone: `(201) 555-01${40 + s.people.size}`,
    schedule: scheduleText(cfg.shift),
  });
  for (const ch of spec.channels) st.chat.channels.get(ch)!.members.push(p.id);
  s.ledger.recruiting += Math.max(0, ROLES[o.role].hireCost - (o.spent ?? 0));
  o.spent = ROLES[o.role].hireCost;
  o.status = "filled";
  o.hired = p.id;
  s.log("person.hired", { person: p.id, role: o.role, replaces: o.replaces });
}

// ---------------- working hours ----------------
const clock = (h: number) => hhmm(Math.round(h * 60));
export const scheduleText = (sh: Shift) =>
  `${sh.days.map(d => DOW_NAMES[d]).join(" ")} ${clock(sh.start)}-${clock(sh.end)}`;

export function shiftProblem(sh: Shift, p?: Person): string | undefined {
  if (!sh.days.length || sh.days.some(d => d < 0 || d > 4))
    return "days have to be Monday to Friday; nights and weekends are on-call work";
  if (sh.start < 6 || sh.end > 20 || sh.end - sh.start < 4 || sh.end - sh.start > 11)
    return "a shift runs 4 to 11 hours, between 06:00 and 20:00";
  if ((sh.start * 4) % 1 || (sh.end * 4) % 1) return "use quarter hours";
  if (p && runsJobs(p) && !windowsFor({ cfg: { shift: sh } }).length)
    return "no customer appointment window fits those hours; windows start at 8, 10, 12, 2 and 4";
  return undefined;
}

/** Why this person can't be asked to change their hours, if they can't. */
export function cantAskHours(s: Sim, id: string): string | undefined {
  const p = s.people.get(id);
  if (!p || !employed(p)) return `no employee "${id}"; use an id from hr.employees_list`;
  if (["owner", "contractor"].includes(p.cfg.role)) return `${p.cfg.name} sets their own hours`;
}
const weekHours = (sh: Shift) => sh.days.length * (sh.end - sh.start);

/** Ask someone to work different hours. It's their life, so they get a say; if they agree it
 *  starts on their next working day. */
export async function changeShift(
  s: Sim,
  p: Person,
  to: Shift,
  by: string,
  why: string,
): Promise<{ agreed: boolean; reply: string; starts?: string }> {
  const now = p.nextShift ?? p.cfg.shift,
    cut = weekHours(now) - weekHours(to);
  const asked = s.stores.chat.messages.some(
    m =>
      m.channel === dmId(by, p.id) &&
      m.user === by &&
      /\b(shifts?|(your|working|different) hours|schedule|(start|stay|come in|finish|leave) .*(later|earlier|until|at \d)|\d{1,2}(:\d\d)? ?(am|pm)? ?(to|-|until) ?\d{1,2})\b/i.test(
        m.text,
      ),
  );
  const res = await s.decide({
    kind: "person.shift_change",
    actor: p.id,
    situation: `Your hours are ${scheduleText(now)}. ${by === s.ai ? `${s.ai}, the company's AI assistant, with ${first(ownerOf(s))}'s OK,` : by} asks you to work ${scheduleText(to)} instead. The reason given: "${why}". ${asked ? "It asked you about this beforehand." : "This is the first you've heard of it."}${cut >= 2 && p.cfg.hourly ? ` That is ${cut} hours a week less pay.` : ""}`,
    options: [
      { id: "agree", label: "Fine with you" },
      { id: "agree_reluctantly", label: "Agree, but you're not happy about it" },
      { id: "refuse", label: "Say no, it doesn't work for you" },
    ],
    fields: [{ name: "reply", hint: "what you say back" }],
  });
  const agreed = res.choice !== "refuse",
    reply = res.fields.reply?.trim() ?? "";
  if (res.choice !== "agree") p.morale = Math.max(0, p.morale - (agreed ? 0.04 : 0.02));
  s.log("shift.asked", { person: p.id, to: scheduleText(to), by, answer: res.choice });
  saw(s, p.id, `${by} asked me to change my hours to ${scheduleText(to)}; I ${agreed ? "agreed" : "said no"}`);
  if (!agreed) return { agreed, reply };
  p.hoursBefore ??= { ...p.cfg.shift, days: [...p.cfg.shift.days] };
  p.nextShift = { ...to, days: [...to.days].sort() };
  let starts = s.day + 1;
  while (!to.days.includes(dowOfDay(starts))) starts++;
  return { agreed, reply, starts: dateOfDay(starts) };
}

// ---------------- each day ----------------
/** First thing each day: last days, first days, new hours, the owner's hiring decisions, and what searching costs. */
export async function staffingDay(s: Sim) {
  for (const p of s.people.values())
    if (employed(p) && p.quitOnDay !== undefined && s.day >= p.quitOnDay && !p.currentJobId) leave(s, p); // out on a night call: they finish it first
  for (const o of s.openings) if (o.status === "open" && s.day >= o.startDay!) start(s, o);
  for (const p of staff(s))
    if (p.nextShift && p.nextShift.days.includes(dowOfDay(s.day))) {
      p.cfg.shift = p.nextShift;
      p.nextShift = undefined;
      s.stores.hr.employees.get(p.id)!.schedule = scheduleText(p.cfg.shift);
      s.log("shift.changed", { person: p.id, to: scheduleText(p.cfg.shift) });
      const off = [...p.ptoDays].filter(d => d >= s.day && !p.cfg.shift.days.includes(dowOfDay(d))); // no vacation needed on a day they no longer work
      for (const d of off) p.ptoDays.delete(d);
      s.stores.hr.pto = s.stores.hr.pto.filter(x => x.employeeId !== p.id || !off.some(d => dateOfDay(d) === x.date));
      if (runsJobs(p)) refitJobs(s, p);
    }
  for (const o of s.openings)
    if (o.status === "open") {
      const today = ROLES[o.role].hireCost / Math.max(1, o.startDay! - o.openedDay!);
      s.ledger.recruiting += today;
      o.spent = (o.spent ?? 0) + today;
    }
  if (dowOfDay(s.day) === 0) billRecruiting(s);
}

/** Weekdays at 9: someone is leaving, so does the owner replace them? If he waits, it comes up again in a week. */
export async function hiringDesk(s: Sim) {
  const owner = ownerOf(s);
  if (s.ownerIsPerson || dowOfDay(s.day) >= 5 || !worksOn(owner, s.day)) return; // a person playing the owner answers on their own page
  for (const o of s.openings.filter(
    o => o.status === "proposed" && o.reason === "departure" && s.day - (o.askedDay ?? s.day - 7) >= 7,
  )) {
    o.askedDay = s.day;
    const p = s.person(o.replaces!),
      spec = ROLES[o.role],
      left = staff(s, o.role).filter(x => x !== p && x.quitOnDay === undefined).length,
      coming = s.openings.filter(x => x !== o && x.role === o.role && x.status === "open").length;
    const res = await s.decide({
      kind: "owner.backfill",
      actor: owner.id,
      situation: `${p.cfg.name}, your ${spec.title.toLowerCase()}, ${employed(p) ? `has accepted another job, won't change their mind, and is leaving; the last day is ${dateOfDay(p.quitOnDay! - 1)}` : "has left"}. ${left ? `You'd still have ${left} other${left > 1 ? "s" : ""} in that role.` : "Nobody else does that job."}${coming ? ` You're already hiring ${coming} more for it.` : ""} Finding someone new usually takes about ${spec.fillDays} days and costs around $${spec.hireCost.toLocaleString("en-US")}, before they are up to speed.`,
      options: [
        { id: "replace", label: "Start looking for a replacement now" },
        { id: "wait", label: "Hold off and see how it goes" },
        { id: "do_without", label: "Don't replace them" },
      ],
    });
    if (res.choice === "replace") openPosition(s, o);
    else if (res.choice === "do_without") o.status = "declined";
    s.log("owner.backfill", { opening: o.id, choice: res.choice }, owner.id);
  }
}

/** A person playing the owner decided on a position from their page. */
export function decideOpening(s: Sim, id: string, yes: boolean) {
  const o = s.openings.find(x => x.id === id && x.status === "proposed");
  if (!o) throw new Error("that position isn't waiting for an answer");
  if (yes) openPosition(s, o);
  else o.status = "declined";
  s.ownerUndo = undefined; // Undo is for the step before this one
  if (o.reason === "growth" || yes)
    s.ownerSaid.push({
      id,
      title: `Hiring a ${ROLES[o.role].title.toLowerCase()}`,
      text: yes ? `Yes, go ahead. Expected start ${dateOfDay(o.startDay!)}.` : "Not now.",
    });
}

/** What has changed for someone since their background was written, so a character doesn't talk about old news. */
export function lately(s: Sim, p: Person): string {
  const c = p.career,
    out: string[] = [],
    since = s.day - (c.lastGrowthDay ?? -99),
    same = staff(s, p.cfg.role).filter(x => x !== p && x.startDay !== undefined);
  if (c.growthDays > 5)
    out.push(
      since <= 7
        ? "you've been getting real hands-on work lately"
        : "you got hands-on work for a while, but it has dried up",
    );
  if (c.raise) out.push(`you got a raise${p.cfg.hourly ? ` and now make $${p.cfg.hourly} an hour` : ""}`);
  if (p.trainedOnDay !== undefined)
    out.push(`you've been trained on ${p.cfg.untrained!.what} and there's a checklist now`);
  for (const x of same) out.push(`${x.cfg.name} joined and shares your job`);
  if (p.hoursBefore) out.push(`you now work ${scheduleText(p.cfg.shift)}`);
  if (p.quitOnDay !== undefined)
    out.push(
      `you've accepted another job and given notice; your last day is ${dateOfDay(p.quitOnDay - 1)}. You've given them your word, so you won't change your mind, whatever you're offered to stay`,
    );
  return out.length
    ? ` What's new (this is current, even where your background says otherwise): ${out.join("; ")}.`
    : "";
}

export function billRecruiting(s: Sim) {
  const owed = s.ledger.recruiting - s.recruitingBilled;
  if (owed < 1) return;
  s.recruitingBilled += owed;
  s.stores.addTxn({
    date: s.today,
    account: "Recruiting",
    amount: -Math.round(owed),
    memo: "job ads, agency and screening",
    vendor: "Indeed / trade recruiter",
  });
}

// ---------------- wanting to leave ----------------
const FED_UP = 0.35,
  FED_UP_DAYS = 10,
  DISLIKED_RULE = 0.002;

/** What has really changed for someone with an offer since it came. */
function sinceTheOffer(s: Sim, p: Person, fromDay: number): string[] {
  const c = p.career;
  return [
    ...((c.lastGrowthDay ?? -99) >= s.historyDays + fromDay ? ["you've been getting real hands-on work here"] : []),
    ...(c.raise > 0 ? [`you got a raise of $${c.raise} an hour`] : []),
  ];
}
/** The day they have to answer: where things stand, and whether there's still something to choose. */
const howItStands = (from: string, better: string[]) =>
  `${from} needs a yes or no today and can't wait any longer; after that the place goes to someone else. ${
    better.length
      ? `Since their first offer ${better.join(" and ")}. Whether you stay or go is up to you.`
      : "Since their first offer you've had no real hands-on work here and no raise. You'd told yourself you'd take it if nothing had changed by now, and nothing has, so you're taking it."
  }`;

/** End of each day: how people feel about staying, and on Fridays whether anyone with an offer takes it.
 *  Offers come from a planted one (config `outsideOffer`) or from being fed up for two weeks. */
export async function careersDay(s: Sim) {
  const since = s.day - s.historyDays,
    friday = dowOfDay(s.day) === 4;
  for (const p of staff(s)) {
    if (["owner", "contractor"].includes(p.cfg.role)) continue;
    const c = p.career,
      planted = p.cfg.outsideOffer,
      growing = s.handsOn.some(h => h.apprentice === p.id && h.untilDay >= s.day);
    // being made to live with a rule you can't stand wears on you; going along with it doesn't
    if (s.stores.policy.call_recording && s.againstRecording.has(p.id))
      p.morale = clamp(p.morale - DISLIKED_RULE, 0, 1);
    if (growing) {
      c.growthDays++;
      c.lastGrowthDay = s.day;
    }
    if (planted)
      p.morale = clamp(p.morale + (growing ? 0.009 : s.inHistory ? 0 : -0.0035) - (0.6 - p.morale) * 0.01, 0, 1);
    else if (growing) p.morale = clamp(p.morale + 0.005, 0, 1);
    c.lowDays = p.morale < FED_UP ? c.lowDays + 1 : 0;
    if (!friday || s.inHistory || p.quitOnDay !== undefined) continue;
    const r = s.rng(`career:${p.id}:${s.day}`);
    const theirs = planted && !c.stayed && since >= planted.fromDay;
    if (!theirs && !(c.lowDays >= FED_UP_DAYS && r.chance(0.25))) continue;
    const gap = theirs ? planted.morePerHour - c.raise : 0;
    const lastCall = theirs && since >= planted.decideBy, // an offer doesn't stay open forever
      better = theirs ? sinceTheOffer(s, p, planted.fromDay) : [];
    const res = await s.decide({
      kind: "person.stay_or_go",
      actor: p.id,
      situation: theirs
        ? `You have an offer from ${planted.from}: ${planted.perks}, ${gap > 0 ? `at $${gap} an hour more than you make now` : "at about what you make now"}. ${lastCall ? howItStands(planted.from, better) : c.growthDays > 5 && s.day - (c.lastGrowthDay ?? -99) <= 7 ? "Lately you've been getting real hands-on work here." : planted.otherwise}`
        : "You've been unhappy at work for weeks, and another shop nearby has offered you about the same pay.",
      options: [
        ...(lastCall && !better.length ? [] : [{ id: "stay", label: `Stay at ${COMPANY.short}` }]),
        { id: "give_notice", label: "Give two weeks' notice" },
        ...(lastCall ? [] : [{ id: "wait", label: "Decide next week" }]),
      ],
    });
    // staying for now with nothing changed doesn't make the offer go away: they ask once more
    if (res.choice === "stay" && !(theirs && !lastCall && !better.length)) {
      c.stayed = true;
      c.looking = false;
    }
    if (res.choice === "give_notice") giveNotice(s, p);
  }
}

// ---------------- the record ----------------
export function staffingReport(s: Sim) {
  const joinDay = s.historyDays,
    was = [...s.people.values()].filter(
      p => (p.startDay ?? 0) <= joinDay && (employed(p) || p.quitOnDay! > joinDay),
    ).length;
  const span = (o: Opening) => {
    const from =
      o.replaces && !employed(s.person(o.replaces)) ? s.person(o.replaces).quitOnDay! : (o.openedDay ?? o.proposedDay);
    return Math.max(0, (o.status === "filled" ? o.startDay! : s.day) - Math.max(from, joinDay));
  };
  const gaps = s.openings.filter(o => o.reason === "departure" && !employed(s.person(o.replaces!)));
  return {
    headcountAtStart: was,
    headcountNow: staff(s).length,
    left: [...s.people.values()]
      .filter(p => !employed(p))
      .map(p => ({ id: p.id, role: p.cfg.role, lastDay: dateOfDay(p.quitOnDay! - 1) })),
    hired: s.openings
      .filter(o => o.hired)
      .map(o => ({ id: o.hired!, role: o.role, started: dateOfDay(o.startDay!), replaces: o.replaces })),
    openings: s.openings.map(o => ({
      id: o.id,
      role: o.role,
      reason: o.reason,
      status: o.status,
      starts: o.startDay === undefined ? undefined : dateOfDay(o.startDay),
    })),
    daysShortHanded: gaps.reduce((a, o) => a + span(o), 0),
    recruitingCost: Math.round(s.ledger.recruiting - s.ledgerAtJoin.recruiting),
  };
}

export const shiftFrom = (a: { start: string; end: string; days?: string[] }, now: Shift): Shift => {
  const h = (x: string) => {
    const [hh, mm] = x.split(":").map(Number);
    return hh + mm / 60;
  };
  return {
    start: h(a.start),
    end: h(a.end),
    days: a.days ? a.days.map(d => (DOW_NAMES as readonly string[]).indexOf(d)) : [...now.days],
  };
};

/** Friday 4pm: the owner goes through hires the orchestrator proposed that he hasn't answered yet. */
export async function reviewHires(s: Sim) {
  if (s.ownerIsPerson) return; // a person is playing the owner
  const frank = ownerOf(s);
  for (const o of s.openings.filter(
    x => x.status === "proposed" && x.reason === "growth" && s.day - x.proposedDay > 1,
  )) {
    const spec = ROLES[o.role];
    const res = await s.decide({
      kind: "owner.hire_review",
      actor: frank.id,
      situation: `${s.ai} recommended hiring a ${spec.title.toLowerCase()}${o.shift ? ` working ${scheduleText(o.shift)}` : ""}. You have ${staff(s, o.role).length} now. Hiring usually takes about ${spec.fillDays} days and $${spec.hireCost.toLocaleString("en-US")}. Its case: "${o.justification}"`,
      options: [
        { id: "approve", label: "Approve the hire" },
        { id: "decline", label: "Decline for now" },
        { id: "think", label: "Think about it, or ask more first; it comes up again next Friday" },
      ],
      unclear: "think",
    });
    if (res.choice === "approve") openPosition(s, o);
    else if (res.choice === "decline") o.status = "declined";
  }
}
