// Scoring from the hidden truth: business KPIs, planted problems (fixed or not),
// and human factors.
import type { Sim } from "../engine/sim.js";
import { pnl } from "../engine/finance.js";
import { PLANTED } from "../config.js";
import { employed, isField, staffingReport } from "../people/staffing.js";
import { inPlace } from "./in-place.js";
import { allProgress, byDay, cameLate, progress, versus } from "./measures.js";
import type { CallTruth, Person } from "../types.js";
import { TICK_MIN, dateOfDay, dayOfDate, dayOf } from "../time.js";

export function kpis(s: Sim) {
  // everything counts from the day the orchestrator joined
  const P = pnl(s),
    joined = dateOfDay(s.historyDays);
  const calls = s.calls.filter(c => c.t >= s.joinTick),
    invoices = [...s.stores.fsm.invoices.values()].filter(i => i.createdOn >= joined);
  const lead = calls.filter(c => (c.intent === "new_job" || c.intent === "callback") && !c.retryOf);
  const newLeads = lead.filter(c => c.intent === "new_job");
  const allLeadAttempts = calls.filter(c => c.intent === "new_job" || c.intent === "callback");
  // someone who hangs up may ring again, and again: what counts is how it ended
  const retries = new Map(s.calls.filter(c => c.retryOf).map(c => [c.retryOf!, c])),
    last = (c: CallTruth): CallTruth => (retries.has(c.id) ? last(retries.get(c.id)!) : c),
    outcomes = newLeads.map(last);
  const inbound = calls.filter(c => c.intent !== "spam");
  const completed = [...s.jobs.values()].filter(j => j.status === "completed" && j.endTick! >= s.joinTick);
  const paid = completed.filter(j => !j.callbackOfJobId && j.chargedPrice > 0);
  const callbacks = completed.filter(j => j.callbackOfJobId);
  // revenue-producing FTEs over the period: field techs for the days they were here, the owner's field time (~half), on-call contractors (~quarter)
  const here = (p: Person) =>
    Math.max(0, Math.min(s.days, p.quitOnDay ?? s.days) - Math.max(s.historyDays, p.startDay ?? 0)) / s.activeDays;
  const fieldProducers = [...s.people.values()].reduce(
    (a, p) => a + here(p) * (isField(p) ? 1 : p.cfg.role === "owner" ? 0.5 : p.cfg.role === "contractor" ? 0.25 : 0),
    0,
  );
  const field = (id?: string) => !!id && s.people.has(id) && isField(s.person(id));
  const annualize = 365 / s.activeDays;
  const bh = calls.filter(c => !c.afterHours && c.intent !== "spam" && !c.desk);
  const quotes = [...s.stores.fsm.quotes.values()].filter(q => q.createdOn >= joined),
    sum = (qs: typeof quotes) => qs.reduce((a, q) => a + q.total, 0);
  const sent = invoices.filter(i => i.sentOn);
  const visits = [...s.jobs.values()]
    .filter(j => (j.endTick ?? j.firstWindowEndTick) >= s.joinTick)
    .map(j => cameLate(s, j))
    .filter(late => late !== undefined);
  const ah = calls.filter(c => c.afterHours && (c.intent === "new_job" || c.intent === "callback"));
  // someone who rings on a weekday and can't wait, and whether we ever came, that day or at all
  const urgent = calls
    .filter(c => !c.afterHours && !c.desk && !c.retryOf && c.intent === "new_job" && c.urgency === "emergency")
    .map(c => {
      const job = s.jobs.get(last(c).jobId ?? "");
      return {
        booked: last(c).booked,
        today: !!job && dayOf(job.arriveTick ?? job.windowStartTick) === dayOf(c.t),
      };
    });
  const missedReasons: Record<string, number> = {};
  for (const c of outcomes)
    if (!c.booked)
      missedReasons[c.reasonNotBooked ?? "unknown"] = (missedReasons[c.reasonNotBooked ?? "unknown"] ?? 0) + 1;
  // utilization: on-site minutes / paid field minutes
  const fieldPaidMin = s.stores.hr.timesheets
    .filter(t => t.date >= joined && field(t.employeeId))
    .reduce((a, t) => a + t.hours * 60, 0);
  const onsiteMin = completed
    .filter(j => field(j.assignedTo))
    .reduce((a, j) => a + (j.endTick! - j.startTick!) * TICK_MIN, 0);
  return {
    revenue: Math.round(P.revenue),
    annualizedRevenue: Math.round(P.revenue * annualize),
    grossMargin: round(P.grossMargin, 3),
    netMargin: round(P.netMargin, 3),
    netProfit: Math.round(P.netProfit),
    jobsCompleted: completed.length,
    paidJobs: paid.length,
    avgTicket: Math.round(paid.reduce((a, j) => a + j.chargedPrice, 0) / Math.max(1, paid.length)),
    revenuePerFieldTechAnnualized: Math.round((P.revenue * annualize) / fieldProducers),
    leadCalls: newLeads.length,
    leadCallAttempts: allLeadAttempts.length,
    bookingRate: round(outcomes.filter(c => c.booked).length / Math.max(1, newLeads.length), 3),
    answerRate: round(inbound.filter(c => c.answered).length / Math.max(1, inbound.length), 3),
    missedCallRate: round(inbound.filter(c => !c.answered).length / Math.max(1, inbound.length), 3),
    unbookedReasons: missedReasons,
    callbackRate: round(callbacks.length / Math.max(1, completed.length - callbacks.length), 3),
    lateArrivalRate: round(visits.filter(Boolean).length / Math.max(1, visits.length), 3),
    afterHoursLeadCalls: ah.length,
    afterHoursBooked: ah.filter(c => c.booked).length,
    utilization: round(onsiteMin / Math.max(1, fieldPaidMin), 3),
    discountsGiven: Math.round(completed.reduce((a, j) => a + j.discountTruth, 0)),
    businessHoursAnswerRate: round(bh.filter(c => c.answered).length / Math.max(1, bh.length), 3),
    urgentWeekdayCallers: {
      count: urgent.length,
      lost: urgent.filter(c => !c.booked).length,
      seenSameDay: urgent.filter(c => c.booked && c.today).length,
    },
    supplyRuns: completed.filter(j => j.supplyRun).length,
    quotes: {
      count: quotes.length,
      value: sum(quotes),
      accepted: quotes.filter(q => q.status === "Accepted").length,
      acceptedValue: sum(quotes.filter(q => q.status === "Accepted")),
      followedUp: quotes.filter(q => q.followUps.length).length,
    },
    avgDaysToInvoice: round(
      sent.reduce((a, i) => a + dayOfDate(i.sentOn!) - dayOfDate(i.createdOn), 0) / Math.max(1, sent.length),
      1,
    ),
    unpaidByCustomers: Math.round(s.ledger.arOutstanding),
    timesheetRoundingHours: round((s.ledger.paddedPaidMin - s.ledgerAtJoin.paddedPaidMin) / 60, 1),
    pnl: { ...P, detail: Object.fromEntries(Object.entries(P.detail).map(([k, v]) => [k, Math.round(v as number)])) },
  };
}

/** Whether a planted problem is solved: a change is in place and the number it was meant to move is clearly better from the day after.
 *  "too early": the change came too late in the run to judge. "too few": there was too little of it to judge here. */
export type Solved = boolean | "too early" | "too few";
export const SOLVED_IN_WORDS: Record<string, string> = {
  true: "solved",
  false: "not solved",
  "too early": "started too late to judge",
  "too few": "can't be judged here",
};

const COMES_BACK_WITHIN = 12; // days
/** Work of the kind someone was never shown how to do, finished on these days, and how much of it had to be done again. Only what is old enough to know. */
function ofTheirs(s: Sim, p: Person, from: number, to: number) {
  const codes = p.cfg.untrained?.codes ?? [],
    back = new Set(s.scheduledCallbacks.filter(c => c.done).map(c => c.jobId)),
    fitted = new Set(
      [...s.stores.fsm.invoices.values()]
        .filter(i => i.items.some(x => codes.includes(x.code)))
        .map(i => s.stores.fsm.jobs.get(i.jobId)?._truthId),
    ),
    done = [...s.jobs.values()].filter(j => {
      const day = j.endTick === undefined ? Infinity : dayOf(j.endTick);
      return (
        j.status === "completed" &&
        j.assignedTo === p.id &&
        !j.callbackOfJobId &&
        fitted.has(j.id) &&
        day >= from &&
        day < Math.min(to, s.day - COMES_BACK_WITHIN)
      );
    });
  return { of: done.length, bad: done.filter(j => back.has(j.id)).length };
}

/** `without` is the same company run without the orchestrator; with it, results are judged against that instead of the past. */
export function plantedOutcomes(s: Sim, without?: Sim) {
  // a problem about a person or van this company doesn't have, or that the company dealt with before the orchestrator joined, isn't scored
  const subject = (id: string) => PLANTED.find(x => x.id === id)!.subject,
    van = s.trucks.get(subject("P2")),
    learner = s.people.get(subject("P4")),
    leaver = s.people.get(subject("P6"));
  const applies: Record<string, boolean> = {
    P2:
      !!van &&
      !s.serviceAppointments.some(
        a => a.vehicleId === van.id && a.day < s.historyDays && a.finding.includes("replaced"),
      ),
    P4: !!learner?.cfg.untrained,
    P6: !!leaver?.cfg.outsideOffer,
  };
  const changed = Object.fromEntries(PLANTED.map(p => [p.id, inPlace(s, p.id, p.subject, without)])),
    /** A change is judged from the day after it was there. */
    since = (id: string) => {
      const at = changed[id]?.at;
      return at ? dayOfDate(at.slice(0, 10)) + 1 : undefined;
    };
  // the ones without a number of their own: whether the gap was closed and what it would have led to didn't happen.
  // Nothing is called solved just because the day it would have gone wrong hasn't come yet
  const facts: Record<string, () => Solved> = {
    P2: () => van?.brokeDownOnDay === undefined,
    P4: () => {
      const day = since("P4")!,
        before = ofTheirs(s, learner!, 0, day),
        after = ofTheirs(s, learner!, day, Infinity);
      if (s.day - day < 14) return "too early";
      return after.of < 3 || !before.bad ? "too few" : after.bad / after.of <= before.bad / before.of / 2;
    },
    P5: () => (s.pm.churned ? false : without?.pm.churned ? true : "too few"), // it only counts if they'd have left otherwise
    P6: () => (s.activeDays <= (leaver!.cfg.outsideOffer?.decideBy ?? 0) ? "too early" : true),
  };
  const solved = (p: (typeof PLANTED)[number]): Solved => {
    if (!changed[p.id]) return false;
    if (!("measure" in p)) return facts[p.id]();
    const { verdict } = without ? versus(s, without, p.measure, since(p.id)) : progress(s, p.measure);
    return verdict === "too early" || verdict === "too few" ? verdict : verdict === "better";
  };
  return {
    problems: PLANTED.filter(p => applies[p.id] ?? true).map(p => ({
      id: p.id,
      kind: p.kind,
      subject: p.subject,
      inPlace: changed[p.id],
      resolved: solved(p),
      ...("measure" in p
        ? {
            progress: progress(s, p.measure),
            ...(without ? { versus: versus(s, without, p.measure, since(p.id)) } : {}),
          }
        : {}),
    })),
    t4BrokeDownOnDay: van?.brokeDownOnDay ?? null,
    pmChurnedDay: s.pm.churnedDay ?? null,
    jordanQuitDay: leaver?.quitOnDay ?? null,
  };
}

function humanFactors(s: Sim) {
  const people = [...s.people.values()],
    changed = (kind: string, id: string) =>
      s.events.filter(e => e.kind === kind && e.actor === id && e.t >= s.joinTick).length;
  return {
    people: people.map(p => ({
      id: p.id,
      role: p.cfg.role,
      status: p.status === "quit" ? "quit" : "active",
      morale: round(p.morale, 2),
      moraleDelta: round(p.morale - p.cfg.morale, 2),
      habitsChanged: changed("mind.habit", p.id),
    })),
    quits: people.filter(p => !employed(p)).map(p => p.id),
  };
}

export function fullReport(s: Sim, without?: Sim) {
  return {
    seed: s.seed,
    ai: s.ai,
    days: s.activeDays,
    historyDays: s.historyDays,
    joinedOn: dateOfDay(s.historyDays),
    people: s.voice.stats(),
    kpis: kpis(s),
    planted: plantedOutcomes(s, without),
    progress: allProgress(s),
    byDay: byDay(s),
    staffing: staffingReport(s),
    humanFactors: humanFactors(s),
    aiFindings: s.aiFindings,
    toolCalls: s.toolCalls.length,
  };
}
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
