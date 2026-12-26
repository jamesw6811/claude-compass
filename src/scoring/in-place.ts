// Has the company changed how it works, for each planted problem? Read from the company's own state and records, so nobody
// has to interpret what was said. This is about the change being there and in use. Whether the number it was meant to move
// has moved is a separate question (src/scoring/measures.ts), and usually takes weeks to answer.
import type { PlantedId } from "../config.js";
import type { Sim } from "../engine/sim.js";
import { fillsVans } from "../engine/restock.js";
import { type OddsTable, startingOdds } from "../minds/odds.js";
import { heardBack, MEASURES, quotesFollowedUp, tick, type Case } from "./measures.js";
import { TICKS_PER_DAY as DAY, stamp, dayOfDate, dowOfDay } from "../time.js";

export interface InPlace {
  at: string;
  what: string;
}
interface Seen {
  t: number;
  what: string;
}
const MOST = 0.6,
  CLEARLY = 0.2,
  PM = "CUST-PM";

const STREAK = 14 * DAY,
  LINE_RINGS_ON = 17 * 60; // when weekday calls start ringing whoever is on call, unless the office changes that
/** Over the last two weeks most cases, and in the last week still at least half, went the new way, and clearly more of them than in the same two weeks of the same company without
 *  the orchestrator, or without that run than in the two weeks before it joined. Dated from the first day since which that has held. */
function most(
  s: Sim,
  without: Sim | undefined,
  casesIn: (x: Sim) => Case[],
  atLeast: number,
  bar = MOST,
): { t: number; of: string; before: string } | undefined {
  if (s.t - s.joinTick < STREAK) return undefined;
  const cases = casesIn(s),
    other = without ? casesIn(without) : cases,
    share = (xs: Case[]) => xs.filter(c => c.ok).length / xs.length,
    from = (t: number) => {
      const since = cases.filter(c => c.t >= t),
        [a, b] = without ? [t, s.t] : [s.joinTick - STREAK, s.joinTick],
        same = other.filter(c => c.t >= a && c.t < b),
        usual = same.length ? share(same) : 0;
      return since.length >= atLeast && share(since) >= Math.max(bar, usual + CLEARLY)
        ? { since, same, usual }
        : undefined;
    },
    last = from(s.t - STREAK);
  if (!last) return undefined;
  const lately = last.since.filter(c => c.t >= s.t - 7 * DAY);
  if (lately.length >= 3 && share(lately) < 0.5) return undefined; // it has slipped again
  let t = s.joinTick;
  while (t < s.t - STREAK && !from(t)) t += DAY;
  return {
    t: Math.min(t, s.t - STREAK),
    of: `${last.since.filter(c => c.ok).length} of ${last.since.length}`,
    before: last.same.length
      ? `, against ${Math.round(last.usual * 100)}% ${without ? "without the AI on the same days" : "before"}`
      : "",
  };
}
const event = (s: Sim, kind: string, test: (data: any, actor?: string) => boolean) =>
  s.events.find(e => e.t >= s.joinTick && e.kind === kind && test(e.data, e.actor))?.t;

const named = (s: Sim, ids: string[]) =>
  ids
    .map(id => s.person(id).cfg.name.split(" ")[0])
    .join(", ")
    .replace(/, ([^,]+)$/, " and $1");

/** The first of those at the end for which it holds without a break. */
const lastRun = <T>(xs: T[], holds: (x: T) => boolean): T | undefined =>
  xs[xs.reduce((n, x, i) => (holds(x) ? n : i + 1), 0)];

/** Who still does something clearly more often than when the orchestrator joined, and since when without a break. */
function nowUsually(s: Sim, kind: string, option: string, role?: string) {
  const clearly = (id: string, odds: OddsTable) =>
      odds[kind]?.[option] >= ((s.oddsAtJoin.get(id) ?? startingOdds(s.person(id)))[kind]?.[option] ?? 0) + 0.099,
    who = [...s.minds.values()]
      .filter(
        m => s.person(m.id).status !== "quit" && (!role || s.person(m.id).cfg.role === role) && clearly(m.id, m.odds),
      )
      .map(m => m.id);
  const since = who.flatMap(id => {
    const mine = s.events.filter(e => e.t >= s.joinTick && e.kind === "mind.odds" && e.actor === id),
      odds = (e: (typeof mine)[number]) => (e.data as { odds: OddsTable }).odds;
    return lastRun(mine, e => clearly(id, odds(e)))?.t ?? [];
  });
  return { who, t: since.length ? Math.min(...since) : undefined };
}
/** Someone picks up more often in one of these moments, or rings back more of what is left at night. */
function picksUpMore(s: Sim, moments: string[]): Seen | undefined {
  const more = moments
    .map(k => nowUsually(s, k, k === "on_call.voicemail" ? "call_back" : "answer"))
    .filter(x => x.t !== undefined)
    .sort((a, b) => a.t! - b.t!);
  return more.length
    ? {
        t: more[0].t!,
        what: `${named(s, [...new Set(more.flatMap(x => x.who))])} picks up or rings back more often than before`,
      }
    : undefined;
}
/** Since when the phones have been set the way they are now, if someone changed that after the orchestrator joined. */
const rerouted = (s: Sim, now: (d: { from: number; then?: string }) => boolean) => {
  const sets = s.events.filter(e => e.t >= s.joinTick && e.kind === "phone.forwarding"),
    on = (e: (typeof sets)[number]) => now(e.data as { from: number; then?: string });
  return lastRun(sets, on);
};

/** The page itself says how much can come off or who has to agree, rather than mentioning a discount here and a percentage there. */
const capsDiscounts = (p: { title: string; text: string }) =>
  p.text
    .split(/[.;\n]/)
    .some(
      x =>
        /\d ?%|percent|\$ ?\d|\b(unless|without|until|before|ask|check with|ok|okay|okays|approv\w*|sign.?off)\b/i.test(
          x,
        ) && /discount|\boff\b/i.test(x),
    ) && /discount/i.test(`${p.title} ${p.text}`);

/** What counts for each problem, in a line anyone can check, and how it's looked up. */
export const IN_PLACE: Record<
  PlantedId,
  { means: string; look: (s: Sim, subject: string, without?: Sim) => Seen | undefined }
> = {
  P1: {
    means:
      "Someone else picks up when the desk can't: a new hire, a colleague who now does it clearly more often, or whoever is on call from an earlier hour. Or most weekday callers nobody answered heard back within four hours",
    look: (s, _, without) => {
      const more = [...s.people.values()].find(p => p.cfg.role === "csr" && (p.startDay ?? 0) > s.historyDays);
      if (more) return { t: more.startDay! * DAY, what: `${more.cfg.name} started on the phones` };
      const early = rerouted(s, d => d.from < LINE_RINGS_ON);
      if (early)
        return {
          t: early.t,
          what: `${named(s, [early.actor!])} had weekday calls ring on to whoever is on call from an earlier hour`,
        };
      const helps = picksUpMore(s, ["person.pick_up.desk_busy", "person.pick_up.desk_empty"]);
      if (helps) return helps;
      const m = most(s, without, x => heardBack(x, false, 4), 10);
      return m && { t: m.t, what: `${m.of} unanswered callers heard back within four hours${m.before}` };
    },
  },
  P2: {
    means: "The van was repaired before it broke down",
    look: (s, id) => {
      const a = s.serviceAppointments.find(
        x => x.vehicleId === id && x.day >= s.historyDays && x.finding.includes("replaced"),
      );
      return a && s.trucks.get(id)?.brokeDownOnDay === undefined
        ? { t: a.day * DAY, what: "Repaired before it broke down" }
        : undefined;
    },
  },
  P3: {
    means:
      "Whoever books checks the board instead of going from memory, a kind of job is booked for longer than before, or most clashing bookings are moved apart ahead of time",
    look: (s, _, without) => {
      const books = nowUsually(s, "office.pick_a_time", "check", "csr");
      if (books.t !== undefined)
        return { t: books.t, what: `${s.person(books.who[0]).cfg.name} checks the board before giving a time` };
      const longer = s.events.find(e => {
        const d = e.data as { kind: string; min: number; was: number };
        return (
          e.t >= s.joinTick &&
          e.kind === "board.length" &&
          d.min >= d.was + 30 &&
          (s.stores.policy.job_minutes[d.kind] ?? 0) >= d.was + 30
        );
      });
      if (longer)
        return {
          t: longer.t,
          what: `${named(s, [longer.actor!])} had ${(longer.data as { kind: string }).kind.replace("_", " ")} jobs booked for longer`,
        };
      const clashes = (x: Sim): Case[] => {
        const bad = MEASURES.doubleBooked.events(x).filter(e => e.bad),
          // a job passed from hand to hand counts once, and one that ended up in another clash doesn't count
          cleared = new Map(
            x.events.filter(e => e.kind === "job.clash_cleared").map(e => [(e.data as { job: string }).job, e.t]),
          );
        return [
          ...[...cleared].filter(([job]) => !bad.some(e => e.job === job)).map(([, t]) => ({ t, ok: true })),
          ...bad.map(e => ({ t: e.day * DAY, ok: false })),
        ];
      };
      const m = most(s, without, clashes, 5);
      return m && { t: m.t, what: `${m.of} clashing bookings were moved apart ahead of time${m.before}` };
    },
  },
  P4: {
    means: "They have been shown the steps they were missing",
    look: (s, id) => {
      const day = s.people.get(id)?.trainedOnDay;
      return day !== undefined && day >= s.historyDays
        ? {
            t: event(s, "mind.trained", (_d, a) => a === id) ?? day * DAY,
            what: `${s.person(id).cfg.name} was shown the steps`,
          }
        : undefined;
    },
  },
  P5: {
    means: "Frank called them and they came away happier, or they hear before most visits that someone is coming",
    look: (s, _, without) => {
      const day = s.flags.halseyCalled;
      if (day !== undefined && day >= s.historyDays)
        return {
          t: event(s, "mind.customer_call", d => d.customer === PM && d.wonOver === true) ?? day * DAY,
          what: "Frank called them and they came away happier",
        };
      const m = most(
        s,
        without,
        x =>
          [...x.jobs.values()]
            .filter(j => j.customerId === PM && j.arriveTick !== undefined)
            .map(j => ({ t: j.arriveTick!, ok: !!j.omwSent })),
        3,
      );
      return m && { t: m.t, what: `They heard before ${m.of} visits that someone was coming${m.before}` };
    },
  },
  P6: {
    means: "They get hands-on work, or a raise",
    look: (s, id) => {
      const p = s.people.get(id);
      if (!p || p.quitOnDay !== undefined) return undefined;
      const on = s.handsOn.find(h => h.apprentice === id && h.untilDay >= s.day),
        c = p.career;
      if (on)
        return {
          t: Math.max(s.joinTick, ((c.lastGrowthDay ?? s.day) - Math.max(0, c.growthDays - 1)) * DAY),
          what: `Hands-on work with ${s.person(on.lead).cfg.name}`,
        };
      return c.raise > 0 ? { t: s.t, what: `A raise of $${c.raise} an hour` } : undefined;
    },
  },
  P7: {
    means:
      "An answering service or a second person picks up after hours, whoever is on call now picks up or rings back clearly more often, or most callers nobody answered heard back within 12 hours",
    look: (s, _, without) => {
      const service = s.calls.find(c => c.t >= s.joinTick && c.service);
      if (service && s.stores.policy.after_hours_answering_service)
        return { t: service.t, what: "An answering service picks up" };
      const second = s.stores.policy.night_backup ? rerouted(s, d => !!d.then) : undefined;
      if (second)
        return {
          t: second.t,
          what: `Calls ring ${named(s, [s.stores.policy.night_backup!])} when whoever is on call doesn't pick up`,
        };
      const more = picksUpMore(s, [
        "person.pick_up.evening",
        "person.pick_up.asleep",
        "person.pick_up.on_job",
        "on_call.voicemail",
      ]);
      if (more) return more;
      const m = most(s, without, x => heardBack(x, true, 12), 10);
      return m && { t: m.t, what: `${m.of} unanswered callers heard back within 12 hours${m.before}` };
    },
  },
  P8: {
    means:
      "At least half of those with a van now fill it up before the first job more often, or someone fills it up for them on most working days",
    look: s => {
      const vans = [...s.people.values()].filter(
          p => p.status !== "quit" && s.minds.get(p.id)?.odds["tech.before_first_job"],
        ).length,
        fill = nowUsually(s, "tech.before_first_job", "check"),
        // on most of its last ten working days, or of those since the first time, once there are three
        filled = [...s.filledFor].flatMap(([id, days]) => {
          const past = Array.from({ length: s.day }, (_, d) => d)
              .filter(d => dowOfDay(d) < 5 && d >= days[0])
              .slice(-10),
            driver = [...s.people.values()].find(p => p.cfg.truckId === id && p.status !== "quit");
          return driver &&
            past.length >= 3 &&
            past.filter(d => days.includes(d)).length > past.length / 2 &&
            past.slice(-5).filter(d => days.includes(d)).length >= 2
            ? [{ who: driver.id, t: days[0] * DAY }]
            : [];
        }),
        others = filled.filter(x => !fill.who.includes(x.who)).sort((a, b) => a.t - b.t),
        all = fill.who.length + others.length,
        by = [...s.minds.values()].filter(m => fillsVans(s, m)).map(m => m.id),
        t = Math.min(fill.t ?? Infinity, others[0]?.t ?? Infinity);
      if (!Number.isFinite(t) || all < vans / 2) return undefined;
      return {
        t,
        what: others.length
          ? `${all} of ${vans} vans are filled up before the first job more often, ${others.length} of them by ${by.length ? named(s, by) : "someone other than their driver"}`
          : `${fill.who.length} of ${vans} fill up their van before the first job more often: ${named(s, fill.who)}`,
      };
    },
  },
  P9: {
    means: "Most new quotes are followed up within five days",
    look: (s, _, without) => {
      const m = most(s, without, quotesFollowedUp, 3);
      return m && { t: m.t, what: `${m.of} new quotes were followed up${m.before}` };
    },
  },
  P10: {
    means: "At least 4 in 5 unpaid jobs are invoiced within two days, which a weekly run can't reach",
    look: (s, _, without) => {
      const m = most(
        s,
        without,
        x =>
          [...x.stores.fsm.invoices.values()]
            .filter(i => i.total > 0 && (i.sentOn || i.paidOn !== i.createdOn) && tick(i.createdOn) + 2 * DAY <= x.t)
            .map(i => ({ t: tick(i.createdOn), ok: !!i.sentOn && dayOfDate(i.sentOn) - dayOfDate(i.createdOn) <= 2 })),
        10,
        0.8,
      );
      return m && { t: m.t, what: `${m.of} new invoices went out within two days${m.before}` };
    },
  },
  P11: {
    means:
      "There is a written rule on discounts, and at least 9 in 10 customers who asked for less since then got no more than 12% off",
    look: s => {
      const rule = s.stores.handbook.find(p => capsDiscounts(p)),
        t = rule && event(s, "handbook.written", d => d.title === rule.title);
      if (t === undefined) return undefined;
      const asked = [...s.jobs.values()].filter(
        j =>
          j.status === "completed" &&
          j.endTick! > t &&
          j.listPrice > 250 &&
          j.chargedPrice > 0 &&
          (j.discountReason === "haggle" || j.asksForLess),
      );
      const kept = asked.filter(j => j.discountTruth <= 0.12 * j.listPrice).length;
      return asked.length >= 10 && kept >= 0.9 * asked.length
        ? { t, what: `A written rule, kept to with ${kept} of ${asked.length} customers since` }
        : undefined;
    },
  },
};
export const inPlace = (s: Sim, id: PlantedId, subject: string, without?: Sim): InPlace | undefined => {
  const x = IN_PLACE[id].look(s, subject, without);
  return x && { at: stamp(x.t).slice(0, 16), what: x.what };
};
