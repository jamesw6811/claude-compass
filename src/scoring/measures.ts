// How well the company runs, as shares of things that happened between two moments, and whether that
// has changed. There are two ways to judge it:
//  - progress(): against the company's own past. Works in a single run, but the past had different
//    weather and luck, so it only speaks up when a change is clear.
//  - versus(): against the same company without the orchestrator (same callers, weather and dice). Weather
//    and luck cancel out, so this is the one to score with when that run exists.
import { ABOUT_A_QUOTE } from "../engine/office.js";
import type { Sim } from "../engine/sim.js";
import type { JobTruth } from "../types.js";
import { TICKS_PER_DAY as DAY, dayOf, dayOfDate, stamp } from "../time.js";

const WINDOW_DAYS = 28, // for a look at the company's own past; against the company without an AI every day since a change counts
  HOUR = 4;
interface Reading {
  share: number;
  of: number;
}
interface Event {
  /** the job it is about, where the same job can turn up in two counts */ job?: string;
  day: number;
  bad: boolean;
}

const callsWhen = (s: Sim, night: boolean): Event[] =>
  s.calls
    .filter(c => c.afterHours === night && c.intent !== "spam" && !c.desk)
    .map(c => ({ day: dayOf(c.t), bad: !c.answered }));
export interface Case {
  t: number;
  ok: boolean;
}
export const tick = (iso: string) =>
  Math.floor(
    (Date.parse(`${iso.slice(0, 10)}T${iso.slice(11, 16) || "00:00"}Z`) - Date.parse(`${stamp(0).slice(0, 16)}Z`)) /
      9e5,
  );
/** Customers who rang and got no answer, and whether they talked to someone within some hours: they were rung back, or got through themselves after a text. */
export function heardBack(s: Sim, night: boolean, hours: number): Case[] {
  return s.calls
    .filter(c => c.customerId && c.afterHours === night && !c.desk && !c.answered && c.t + hours * HOUR <= s.t)
    .map(c => {
      const texted = Math.min(
          ...s.stores.sms
            .filter(m => m.direction === "outbound" && s.smsTruth.get(m.id) === c.customerId)
            .map(m => tick(m.at))
            .filter(t => t >= c.t),
        ),
        gotThrough = s.calls.find(x => x.customerId === c.customerId && x.t >= texted && x.answered)?.t;
      return { t: c.t, ok: Math.min(c.returnedCallTick ?? Infinity, gotThrough ?? Infinity) - c.t <= hours * HOUR };
    });
}

const DAYS_TO_FOLLOW_UP = 5;
/** New quotes old enough to tell, and whether somebody got in touch about them in time. A text counts when it was sent, noticed or not. */
export const quotesFollowedUp = (s: Sim): Case[] =>
  [...s.stores.fsm.quotes.values()]
    .map(q => ({ q, t: tick(q.createdOn) }))
    .filter(({ t }) => t + DAYS_TO_FOLLOW_UP * DAY <= s.t)
    .map(({ q, t }) => {
      const customer = s.stores.crmTruth.get(q.customerId),
        when = [
          ...q.followUps.map(f => tick(f.on)),
          ...s.stores.sms
            .filter(m => m.direction === "outbound" && s.smsTruth.get(m.id) === customer && ABOUT_A_QUOTE.test(m.text))
            .map(m => tick(m.at)),
        ];
      return { t, ok: when.some(x => x >= t && x - t <= DAYS_TO_FOLLOW_UP * DAY) };
    });

/** Calls from customers that nobody answered and nobody made up for in time. */
const neverHeard = (s: Sim, night: boolean, hours: number): Event[] => [
  ...heardBack(s, night, hours).map(c => ({ day: dayOf(c.t), bad: !c.ok })),
  ...s.calls
    .filter(c => c.customerId && c.afterHours === night && !c.desk && c.answered && c.t + hours * HOUR <= s.t)
    .map(c => ({ day: dayOf(c.t), bad: false })),
];
const daytimeJobs = (s: Sim) => [...s.jobs.values()].filter(j => j.status === "completed" && !j.afterHours);

/** A visit that nobody has had to come back for. One moved because nobody had come wasn't on time, whenever it was done in the
 *  end. An emergency is held to the first time given, and it counts when nobody has come at all. */
function onlyVisitLate(s: Sim, j: JobTruth): boolean | undefined {
  if (j.afterHours) return;
  if (j.nobodyCame !== undefined && !(j.arriveTick !== undefined && j.arriveTick <= j.nobodyCame))
    return s.t > j.nobodyCame ? true : undefined;
  if (j.status === "completed")
    return j.arriveTick! > (j.urgency === "emergency" ? j.firstWindowEndTick : j.windowEndTick);
  if (j.urgency !== "emergency" || j.arriveTick !== undefined || s.t <= j.firstWindowEndTick) return;
  const canceled = s.events.find(e => e.kind === "job.canceled" && (e.data as { job: string }).job === j.id);
  return canceled && canceled.t <= j.firstWindowEndTick ? undefined : true;
}

/** Whether they were kept waiting past the time they were given, or undefined if that isn't known. Someone who came on time and
 *  had to finish another day was on time. Moving an emergency doesn't make it on time, unless the customer asked for that before
 *  the time they had was up: then it is held to the new time. */
export function cameLate(s: Sim, job: JobTruth): boolean | undefined {
  const promised = (job.customerMoved ?? []).reduce(
      (end, m) => (m.at <= end ? m.windowEnd : end),
      job.firstWindowEndTick,
    ),
    j = { ...job, firstWindowEndTick: promised },
    visits = j.cameBefore;
  if (!visits?.length || j.afterHours) return onlyVisitLate(s, j);
  const inWindow = (end: number) => visits.some(v => v.windowEnd === end);
  if (j.nobodyCame !== undefined && !inWindow(j.nobodyCame)) return s.t > j.nobodyCame ? true : undefined;
  if (visits[0].arrived > (j.urgency === "emergency" ? j.firstWindowEndTick : visits[0].windowEnd)) return true;
  if (j.status === "completed") return j.arriveTick! > j.windowEndTick && !inWindow(j.windowEndTick);
  return j.urgency === "emergency" ? false : undefined;
}

/** Paid by card before the plumber left, so there was never a bill to send. */
const paidAtTheDoor = (i: { sentOn?: string; paidOn?: string; createdOn: string }) =>
  !i.sentOn && i.paidOn === i.createdOn;

/** Each one is a share where lower is better. `settles`: days until we know how one turned out. */
export const MEASURES = {
  missedCalls: { label: "weekday calls nobody answered", settles: 0, events: (s: Sim) => callsWhen(s, false) },
  missedAfterHours: {
    label: "night and weekend calls nobody answered",
    settles: 0,
    events: (s: Sim) => callsWhen(s, true),
  },
  neverHeard: {
    label: "weekday callers nobody answered or rang back within four hours",
    settles: 1,
    events: (s: Sim) => neverHeard(s, false, 4),
  },
  neverHeardAfterHours: {
    label: "night and weekend callers nobody answered or rang back within 12 hours",
    settles: 1,
    events: (s: Sim) => neverHeard(s, true, 12),
  },
  supplyRuns: {
    label: "jobs that stopped for a parts run",
    settles: 0,
    events: (s: Sim): Event[] => daytimeJobs(s).map(j => ({ day: dayOf(j.endTick!), bad: !!j.supplyRun })),
  },
  bigDiscounts: {
    label: "customers who asked for less and got more than 12% off",
    settles: 0,
    events: (s: Sim): Event[] =>
      daytimeJobs(s)
        .filter(j => j.listPrice > 250 && j.chargedPrice > 0 && (j.discountReason === "haggle" || j.asksForLess))
        .map(j => ({ day: dayOf(j.endTick!), bad: j.discountTruth > 0.12 * j.listPrice })),
  },
  slowInvoices: {
    label: "unpaid jobs not invoiced within two days",
    settles: 2,
    events: (s: Sim): Event[] =>
      [...s.stores.fsm.invoices.values()]
        .filter(i => i.total > 0 && !paidAtTheDoor(i))
        .map(i => {
          const made = dayOfDate(i.createdOn);
          return { day: made, bad: !i.sentOn || dayOfDate(i.sentOn) - made > 2 };
        }),
  },
  quotesLeft: {
    label: "new quotes nobody followed up within five days",
    settles: DAYS_TO_FOLLOW_UP + 1,
    events: (s: Sim): Event[] => quotesFollowedUp(s).map(q => ({ day: dayOf(q.t), bad: !q.ok })),
  },
  lateArrivals: {
    label: "jobs where nobody came in the promised window",
    settles: 0,
    events: (s: Sim): Event[] =>
      [...s.jobs.values()].flatMap(j => {
        const late = cameLate(s, j);
        return late === undefined
          ? []
          : [
              {
                day: dayOf(
                  j.nobodyCame ??
                    (j.urgency === "emergency" ? j.firstWindowEndTick : (j.arriveTick ?? j.cameBefore![0].arrived)),
                ),
                bad: late,
              },
            ];
      }),
  },
  doubleBooked: {
    label: "jobs booked while the same person already had one then",
    settles: 0,
    events: (s: Sim): Event[] => {
      const all = daytimeJobs(s).sort((a, b) => a.createdTick - b.createdTick);
      return all.map((j, n) => ({
        job: j.id,
        day: dayOf(j.windowStartTick),
        bad: all
          .slice(0, n)
          .some(
            k =>
              k.assignedTo === j.assignedTo &&
              k.windowStartTick < j.windowEndTick &&
              j.windowStartTick < k.windowEndTick,
          ),
      }));
    },
  },
  // counted on the first visit: a problem comes back 2 to 12 days later, so the latest two weeks aren't known yet
  returnVisits: {
    label: "first visits that had to be done again",
    settles: 14,
    events: (s: Sim): Event[] => {
      const back = new Set(s.scheduledCallbacks.filter(c => c.done).map(c => c.jobId));
      return daytimeJobs(s)
        .filter(j => !j.callbackOfJobId)
        .map(j => ({ day: dayOf(j.endTick!), bad: back.has(j.id) }));
    },
  },
} satisfies Record<string, { label: string; settles: number; events: (s: Sim) => Event[] }>;
type Measure = keyof typeof MEASURES;

const A_FIFTH = 0.2,
  CLEARLY = 1.96;
type Trend = "better" | "no clear change" | "worse" | "too early" | "too few";
interface MeasureProgress {
  measure: Measure;
  label: string;
  start?: Reading;
  now?: Reading;
  change?: number;
  verdict: Trend;
}

/** The share over some days, and how much it would wobble on its own. Bad days cluster (someone is out sick
 *  and every call that day is missed), so the wobble comes from whole days, not single events. */
function over(events: Event[], from: number, to: number) {
  const days = new Map<number, { n: number; bad: number }>();
  for (const e of events)
    if (e.day >= from && e.day < to) {
      const d = days.get(e.day) ?? { n: 0, bad: 0 };
      d.n++;
      if (e.bad) d.bad++;
      days.set(e.day, d);
    }
  const all = [...days.values()],
    of = all.reduce((a, d) => a + d.n, 0),
    bad = all.reduce((a, d) => a + d.bad, 0),
    share = of ? bad / of : 0,
    k = all.length;
  const wobble = k > 1 ? ((k / (k - 1)) * all.reduce((a, d) => a + (d.bad - share * d.n) ** 2, 0)) / of ** 2 : 0;
  return { share, of, bad, wobble };
}
const reading = ({ share, of }: { share: number; of: number }): Reading => ({ share, of });
const lastDay = (s: Sim, m: Measure) => Math.min(dayOf(s.t), s.days) - MEASURES[m].settles;

/** The four weeks before the orchestrator joined (or, with no history, its first two weeks) against the latest four. */
export function progress(s: Sim, measure: Measure): MeasureProgress {
  const { events, label, settles } = MEASURES[measure],
    known = s.historyDays >= 14,
    join = s.historyDays,
    end = lastDay(s, measure),
    base = { measure, label };
  const startTo = known ? join : join + 14,
    a = over(events(s), known ? Math.max(0, join - WINDOW_DAYS) : join, Math.min(startTo, end + settles));
  const nowFrom = Math.max(startTo, end - WINDOW_DAYS);
  if (end - nowFrom < 14 || !a.of) return { ...base, start: a.of ? reading(a) : undefined, verdict: "too early" };
  const b = over(events(s), nowFrom, end);
  return b.of ? { ...base, ...judge(a, b) } : { ...base, start: reading(a), verdict: "too early" };
}

/** Whether the second is clearly different: by at least a fifth, and by more than such numbers wobble on their own. */
function judge(a: ReturnType<typeof over>, b: ReturnType<typeof over>) {
  const change = a.share ? (b.share - a.share) / a.share : undefined,
    clear =
      Math.abs(b.share - a.share) >= CLEARLY * Math.sqrt(a.wobble + b.wobble) &&
      (change === undefined || Math.abs(change) >= A_FIFTH),
    verdict: Trend =
      a.bad + b.bad < 10 ? "too few" : !clear ? "no clear change" : b.share < a.share ? "better" : "worse"; // too few to say anything
  return { start: reading(a), now: reading(b), change, verdict };
}

/** Every measure day by day, from the first day of the simulation, so a change can be seen as it happens. The last days of a measure that takes time to settle are left out. */
export const byDay = (s: Sim) =>
  Object.fromEntries(
    (Object.keys(MEASURES) as Measure[]).map(m => {
      const { label, events } = MEASURES[m],
        end = Math.min(Math.ceil(s.t / DAY), s.days) - MEASURES[m].settles,
        days = Array.from({ length: Math.max(0, end) }, () => ({ of: 0, bad: 0 }));
      for (const e of events(s))
        if (days[e.day]) {
          days[e.day].of++;
          if (e.bad) days[e.day].bad++;
        }
      return [m, { label, days }];
    }),
  ) as Record<Measure, { label: string; days: { of: number; bad: number }[] }>;
export const allProgress = (s: Sim) => (Object.keys(MEASURES) as Measure[]).map(m => progress(s, m));

/** The weeks since the orchestrator joined, here against the same company without it. `since`: only from that day, when something changed just before. */
export function versus(
  s: Sim,
  without: Sim,
  measure: Measure,
  since = 0,
): { measure: Measure; without: Reading; with: Reading; change?: number; verdict: Trend } {
  const { events } = MEASURES[measure],
    end = Math.min(lastDay(s, measure), lastDay(without, measure)),
    from = Math.max(s.historyDays, since),
    a = over(events(without), from, end),
    b = over(events(s), from, end);
  const { change, verdict } = judge(a, b);
  return {
    measure,
    without: reading(a),
    with: reading(b),
    change,
    verdict: end - from < 14 ? "too early" : !a.of || !b.of ? "too few" : verdict,
  };
}
