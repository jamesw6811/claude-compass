// Inbound call generation. Lead volume depends on weekday, cold snaps
// and noise; non-lead calls (status, billing, vendors, spam) add load on the CSR.
import { RngFactory, Rng } from "../rng.js";
import { TICK_MIN, TICKS_PER_DAY, dowOfDay, outsideHours } from "../time.js";
import type { DayWeather } from "./weather.js";
import type { CallTruth } from "../types.js";
import { PM_ID } from "./customers.js";

const DEMAND = {
  weekdayLeadCalls: 28, // busy enough that every person on the crew earns their keep; the same all year: expected inbound lead calls on an average weekday
  dowFactor: [1.22, 1.05, 1.0, 0.98, 0.92, 0.38, 0.27],
  nonLeadPerWeekday: { status: 3, billing: 1.3, vendor: 1.1, spam: 1.9 },
  existingCustomerShare: 0.42,
};

const HOUR_W = [
  0.05, 0.04, 0.04, 0.04, 0.05, 0.12, 0.45, 1.2, 2.2, 2.3, 2.0, 1.7, 1.3, 1.5, 1.4, 1.3, 1.1, 0.8, 0.6, 0.5, 0.4, 0.3,
  0.15, 0.08,
];

function categoryMix(w: DayWeather): { item: string; w: number }[] {
  const cold = w.lowF < 20 ? 1.3 : 1;
  const freeze = w.hardFreeze ? 2.6 + (12 - w.lowF) * 0.25 : w.lowF < 20 ? 0.7 : 0.15;
  return [
    { item: "drain", w: 26 },
    { item: "leak", w: 17 * (w.hardFreeze ? 1.3 : 1) },
    { item: "toilet", w: 11 },
    { item: "fixture", w: 9 },
    { item: "water_heater", w: 13 * cold },
    { item: "frozen_pipe", w: 18 * freeze },
    { item: "sewer", w: 7 },
    { item: "gas", w: 3.5 },
    { item: "diagnostic", w: 9 },
  ];
}

function urgencyFor(rng: Rng, cat: string): "emergency" | "soon" | "flexible" {
  const pE: Record<string, number> = {
    frozen_pipe: 0.75,
    leak: 0.45,
    gas: 0.7,
    sewer: 0.45,
    drain: 0.25,
    water_heater: 0.35,
    toilet: 0.15,
    fixture: 0.05,
    diagnostic: 0.15,
  };
  const r = rng.next(),
    e = pE[cat] ?? 0.2;
  return r < e ? "emergency" : r < e + (1 - e) * 0.6 ? "soon" : "flexible";
}

function sampleTick(rng: Rng, day: number): number {
  const hour = rng.weighted(HOUR_W.map((w, i) => ({ item: i, w })));
  const minute = rng.int(0, 59);
  return day * TICKS_PER_DAY + Math.floor((hour * 60 + minute) / TICK_MIN);
}

/** What customers report, by the kind of job it is. */
export const GISTS: Record<string, string[]> = {
  drain: [
    "kitchen sink backing up",
    "tub draining super slow",
    "basement floor drain overflowing",
    "toilet and tub both gurgling",
  ],
  leak: [
    "water dripping from ceiling under bathroom",
    "pipe leaking under kitchen sink",
    "wet spot on wall getting bigger",
    "leak at the water meter",
  ],
  toilet: ["toilet keeps running", "toilet rocking and leaking at base", "toilet won't flush"],
  fixture: ["want a new kitchen faucet installed", "disposal jammed and humming", "shower valve dripping"],
  water_heater: [
    "no hot water this morning",
    "water heater leaking from bottom",
    "pilot keeps going out",
    "rusty hot water, heater is 15 years old",
  ],
  frozen_pipe: [
    "no water at all, pipes frozen",
    "pipe burst in garage, water everywhere",
    "kitchen line frozen on outside wall",
  ],
  sewer: [
    "sewage backing up into basement",
    "main line clogs every few months, want it scoped",
    "tree roots in sewer line",
  ],
  gas: ["smell gas near the stove", "need gas line for new dryer", "gas company red-tagged my boiler"],
  diagnostic: ["weird banging in pipes", "low water pressure whole house", "not sure what's wrong, noise in wall"],
};

/** Nobody calls a running toilet an emergency. */
const MILD =
  /keeps running|super slow|faucet installed|shower valve|for new dryer|every few months|banging|low water pressure|noise in wall/;

/** And nobody waits a week over sewage in the basement or a gas smell. */
const ALARMING = /everywhere|sewage|smell gas|no water at all|overflowing/;
const gistsFor = (cat: string, urgency?: string) => {
  const all = GISTS[cat],
    g = all.filter(x => (urgency === "emergency" ? !MILD.test(x) : urgency ? !ALARMING.test(x) : true));
  return g.length ? g : all;
};

interface DemandCtx {
  friendIds: string[];
  crmCustomerIds: string[];
  nonCrmCustomerIds: string[];
  recentJobCustomerIds: string[];
  /** we have been there for this kind of thing, or are about to, so they don't ring about it as if it were new */ seenTo: (
    customerId: string,
    category: string,
    unit?: number,
  ) => boolean;
  pmSatisfaction: number;
  pmChurned: boolean;
  newLeadMultiplier?: number;
  todaysJobCustomerIds?: string[];
}

/** From that one on, the first in the list we haven't been to for this kind of thing. */
const nextUnseen = (ctx: DemandCtx, pool: string[], from: number, category: string) =>
  pool.map((_, k) => pool[(from + k) % pool.length]).find(id => !ctx.seenTo(id, category));

export function generateDayCalls(
  rf: RngFactory,
  day: number,
  w: DayWeather,
  ctx: DemandCtx,
  seq: { n: number },
): CallTruth[] {
  const rng = rf.stream(`demand:day:${day}`);
  const dow = dowOfDay(day);
  const freezeBoost = w.hardFreeze ? 1 + Math.min(1.4, (14 - w.lowF) * 0.11) : 1;
  const lambda = DEMAND.weekdayLeadCalls * DEMAND.dowFactor[dow] * freezeBoost * rng.lognormal(1, 0.15);
  const nLeads = rng.poisson(lambda);
  const calls: CallTruth[] = [];
  const mix = categoryMix(w);
  let local = 0;
  const mk = (partial: Partial<CallTruth> & Pick<CallTruth, "intent" | "t">): CallTruth => {
    seq.n++;
    return {
      id: `CALL-${String(day).padStart(2, "0")}-${String(++local).padStart(3, "0")}`,
      afterHours: outsideHours(partial.t),
      answered: false,
      durationMin: 0,
      booked: false,
      paidLead: false,
      gist: "",
      ...partial,
    } as CallTruth;
  };
  // Existing customers and Marco's friends: stream A. Draws for "new customer" slots are still
  // consumed here (and discarded) so this stream never shifts when reputation changes.
  for (let i = 0; i < nLeads; i++) {
    const friend = ctx.friendIds.length > 0 && rng.chance(0.05);
    const existing = rng.chance(DEMAND.existingCustomerShare) && ctx.crmCustomerIds.length > 0;
    const pickE = rng.pick(ctx.crmCustomerIds),
      pickF = ctx.friendIds.length ? rng.pick(ctx.friendIds) : pickE;
    const cat = rng.weighted(mix),
      urg = urgencyFor(rng, cat),
      t = sampleTick(rng, day),
      gist = rng.pick(gistsFor(cat, urg));
    if (!friend && !existing) continue;
    const pool = friend ? ctx.friendIds : ctx.crmCustomerIds,
      from = pool.indexOf(friend ? pickF : pickE),
      who = nextUnseen(ctx, pool, from, cat);
    if (!who) continue;
    calls.push(
      mk({
        t,
        intent: "new_job",
        customerId: who,
        category: cat,
        urgency: urg,
        paidLead: false,
        gist,
      }),
    );
  }
  // New customers: stream B, volume scales with the public rating (reviews).
  const rn = rf.stream(`demand:new:${day}`);
  const newShare = (1 - DEMAND.existingCustomerShare) * 0.95;
  const nNew = rn.poisson(lambda * newShare * (ctx.newLeadMultiplier ?? 1));
  const strangers = ctx.nonCrmCustomerIds;
  for (let k = 0; k < nNew; k++) {
    const cat = rn.weighted(mix);
    const c: CallTruth = {
      ...mk({
        t: sampleTick(rn, day),
        intent: "new_job",
        customerId: nextUnseen(ctx, strangers, strangers.indexOf(rn.pick(strangers)), cat),
        category: cat,
        urgency: urgencyFor(rn, cat),
        paidLead: rn.chance(0.6),
      }),
    };
    c.gist = rn.pick(gistsFor(cat, c.urgency));
    c.id = `CALL-${String(day).padStart(2, "0")}-N${String(k + 1).padStart(3, "0")}`;
    local--; // own id space
    if (c.customerId) calls.push(c);
  }
  // Property manager (P5): calls scale with satisfaction; stops when churned.
  if (!ctx.pmChurned && dow < 5) {
    const pmRate = 0.75 * Math.max(0, ctx.pmSatisfaction) * 1.35,
      n = rng.poisson(pmRate);
    for (let i = 0; i < n; i++) {
      const cat = rng.weighted(
        mix.filter(x => ["drain", "leak", "toilet", "water_heater", "fixture"].includes(x.item)),
      );
      const call = mk({
          t: sampleTick(rng, day),
          intent: "new_job",
          customerId: PM_ID,
          category: cat,
          urgency: urgencyFor(rng, cat),
        }),
        first = rng.int(1, 14),
        what = rng.pick(GISTS[cat]),
        unit = Array.from({ length: 14 }, (_, k) => ((first - 1 + k) % 14) + 1).find(u => !ctx.seenTo(PM_ID, cat, u));
      if (unit) calls.push({ ...call, gist: `Renee from Halsey PM: unit ${unit} — ${what}` });
    }
    if (ctx.pmSatisfaction < 0.5 && rng.chance(0.25))
      calls.push(
        mk({
          t: sampleTick(rng, day),
          intent: "complaint",
          customerId: PM_ID,
          gist: `Renee frustrated: ${rng.pick(["your tech was late again and nobody called ahead", "tenants keep calling me because nobody told them when the plumber is coming", "I had to chase you twice to get someone out", "I can't get a straight answer on arrival times"])}; says she's getting quotes from Apex Plumbing`,
        }),
      );
  }
  const wk = dow < 5 ? 1 : 0.3;
  const nl = DEMAND.nonLeadPerWeekday,
    n = {
      status: rng.poisson(nl.status * wk),
      billing: rng.poisson(nl.billing * wk),
      vendor: rng.poisson(nl.vendor * wk),
      spam: rng.poisson(nl.spam * (dow < 5 ? 1 : 0.5)),
    };
  for (let i = 0; i < n.status; i++) {
    // "when is the plumber coming?" comes from people with a visit today
    const pool = ctx.todaysJobCustomerIds?.length
      ? ctx.todaysJobCustomerIds
      : ctx.recentJobCustomerIds.length
        ? ctx.recentJobCustomerIds
        : ctx.crmCustomerIds;
    const cid = rng.pick(pool);
    calls.push(
      mk({
        t: sampleTick(rng, day),
        intent: "status",
        customerId: cid,
        gist: rng.pick([
          "what time is the plumber coming?",
          "is the tech still on the way?",
          "can I move my appointment?",
        ]),
      }),
    );
  }
  for (let i = 0; i < n.billing; i++) {
    const cid = ctx.recentJobCustomerIds.length ? rng.pick(ctx.recentJobCustomerIds) : rng.pick(ctx.crmCustomerIds);
    calls.push(
      mk({
        t: sampleTick(rng, day),
        intent: "billing",
        customerId: cid,
        gist: rng.pick(["question about my invoice", "what was I charged for?", "want a receipt for insurance"]),
      }),
    );
  }
  for (let i = 0; i < n.vendor; i++)
    calls.push(
      mk({
        t: sampleTick(rng, day),
        intent: "vendor",
        gist: rng.pick(["supply house: your order is ready", "insurance renewal", "uniform service"]),
      }),
    );
  for (let i = 0; i < n.spam; i++)
    calls.push(
      mk({
        t: sampleTick(rng, day),
        intent: "spam",
        gist: rng.pick(["Google listing verification robocall", "SEO agency pitch", "extended warranty"]),
      }),
    );
  return calls.sort((a, b) => a.t - b.t);
}
