// The working day in the field: driving to jobs, doing them, closing them out, and going home.
import type { Sim } from "./sim.js";
import { readyOn } from "./fleetops.js";
import type { Person, CallTruth, JobTruth } from "../types.js";
import { runsJobs, duty, learningTime, learningMistakes } from "../people/staffing.js";
import { dayAndTime, TICK_MIN, tickAt, dowOfDay, minToTicks, stamp, dayOf, TICKS_PER_DAY } from "../time.js";
import {
  canDo,
  drove,
  homeOf,
  bookedMin,
  fsmJob,
  cancel,
  offRoute,
  rescheduleToNextDay,
  canTake,
  handOver,
  HELP,
  findSlot,
  openingFrom,
  windowsFor,
  vanOn,
  leavesVan,
  createJob,
  fsmIdFor,
  cutShort,
  getsTo,
  ridingWith,
  vanAt,
  vanHome,
} from "./jobs.js";
import { SHOP, travelMinutes, type Place } from "../world/geo.js";
import { notStarted } from "../minds/doing.js";
import { readJson, saw } from "../minds/mind.js";
import { ask, catchUp } from "../minds/live.js";
import {
  FUEL_PER_GALLON,
  FAILING_VAN,
  priceItem,
  SUPPLY_HOUSE,
  FITTED,
  AFTER_HOURS_PREMIUM,
  PRICEBOOK,
  CARD_SHARE,
  CONTRACTOR_PAY_SHARE,
  type Visit,
} from "../config.js";
import { startingOdds } from "../minds/odds.js";
import { PM_ID } from "../world/customers.js";
import { GISTS } from "../world/demand.js";
import * as Fin from "./finance.js";
import { openQuote } from "./office.js";
import { wasFilled } from "./restock.js";
import { maybeReview } from "./marketing.js";

export function clockOut(s: Sim, p: Person) {
  const f = runsJobs(p) ? fieldState(p) : undefined;
  const lunch = !f || f.lunchTaken ? 30 : 0;
  p.workedMinToday = Math.max(0, (s.t - (p.clockInTick ?? s.t)) * TICK_MIN - lunch);
  p.clockOutTick = s.t;
  p.status = "off";
  const m = s.minds.get(p.id);
  if (m) m.at = undefined;
}

// ---------------- field execution ----------------
interface FieldState {
  readyTick: number;
  lunchTaken: boolean;
  /** they stop for lunch on their own when there's nothing pressing */ lunchUntil?: number;
  overtimeCap: number;
  atShop: boolean;
  returnTick?: number;
  goingHome?: boolean;
  home?: boolean;
  lateCall?: string;
  chosen?: string;
}
const FS = new WeakMap<Person, FieldState>();
export function fieldState(p: Person): FieldState {
  let f = FS.get(p);
  if (!f) {
    f = { readyTick: 0, lunchTaken: false, overtimeCap: 0, atShop: true };
    FS.set(p, f);
  }
  return f;
}
export function resetFieldDay(s: Sim, p: Person) {
  FS.set(p, {
    readyTick: 0,
    lunchTaken: false,
    overtimeCap: tickAt(s.day, Math.max(18.5, p.cfg.shift.end + 1)),
    atShop: true,
  });
}

/** Move everyone along. Returns the arrivals and jobs finishing now, which need decisions. */
export function processTick(s: Sim): (() => Promise<void>)[] {
  const finishing: (() => Promise<void>)[] = [];
  for (const p of s.people.values()) {
    if (!runsJobs(p) && p.cfg.role !== "contractor") continue;
    if (p.status === "off" || p.status === "sick" || p.status === "pto" || p.status === "quit") continue;
    const f = fieldState(p);
    if (p.status === "available") {
      if (s.t < f.readyTick) continue;
      const held = Math.floor((s.heldMin.get(p.id) ?? 0) / 15); // time spent talking to the orchestrator
      if (held) {
        s.heldMin.set(p.id, s.heldMin.get(p.id)! - held * 15);
        f.readyTick = s.t + held;
        continue;
      }
      const mind = s.minds.get(p.id);
      if (mind?.doing?.to && mind.doing.until === s.t) continue; // they've only just got where they were going, and look around first
      const next = nextJob(s, p);
      if (next === "wait") continue;
      if (s.stayPut.has(p.id) && !f.returnTick) {
        // nobody sleeps next to it: when their day is over they go home, in the van if they have one with them
        if (!next && s.minute >= p.cfg.shift.end * 60) {
          driveHome(s, p);
          f.home = true;
          clockOut(s, p);
        }
        continue;
      }
      const at = next && s.customers.get(next.customerId)!;
      if (next && p.cfg.truckId && !vanOn(s, p) && !(p.x === at!.x && p.y === at!.y)) continue; // nothing to go there in
      if (next) {
        if (
          !f.lunchTaken &&
          s.minute >= (p.cfg.shift.start + 4.75) * 60 &&
          p.cfg.role !== "contractor" &&
          next.urgency !== "emergency" && // lunch can wait for that, and for a job they've said they're going to
          f.chosen !== next.id
        ) {
          f.lunchTaken = true;
          f.readyTick = f.lunchUntil = s.t + 2;
          continue;
        }
        depart(s, p, next);
      } else if (!f.atShop && !f.home && p.cfg.role !== "contractor" && !f.returnTick) {
        if (s.minute < (p.cfg.shift.end - 1) * 60 && notStarted(s, p)) continue; // they came here for a job, and it's still to do
        if (mind) mind.at = undefined;
        // late in the day techs take the van home; otherwise back to the shop to restock
        const goHome = s.minute >= (p.cfg.shift.end - 1) * 60 && !leavesVan(s, p);
        const dest = goHome ? homeOf(s, p) : SHOP;
        const tr = travelMinutes(
          s.rng(`ret:${p.id}:${s.t}`),
          p.x,
          p.y,
          dest.x,
          dest.y,
          s.minute / 60,
          dowOfDay(s.day),
          s.wx.snow,
        );
        f.returnTick = s.t + minToTicks(tr.minutes);
        f.goingHome = goHome;
        if (p.cfg.truckId && !vanOn(s, p))
          saw(s, p.id, `You have no van to drive, so you're taking a cab ${goHome ? "home" : "back to the shop"}.`);
        addMiles(s, p, tr.miles, dest, goHome ? "home" : "shop", s.t, f.returnTick);
      } else if (f.returnTick && s.t >= f.returnTick) {
        const dest = f.goingHome ? homeOf(s, p) : SHOP;
        getsTo(s, p, dest);
        f.returnTick = undefined;
        if (f.goingHome) {
          f.home = true;
          clockOut(s, p);
        } else f.atShop = true;
      }
    } else if (p.status === "traveling") {
      const j = s.jobs.get(p.currentJobId!)!;
      if (s.t >= j.arriveTick!) finishing.push(() => arrive(s, p, j));
    } else if (p.status === "onsite") {
      const j = s.jobs.get(p.currentJobId!)!;
      if (s.t >= j.endTick!) finishing.push(() => complete(s, p, j));
    }
  }
  return finishing;
}
/** Their day ended away from the shop, and the van they have is there too. */
function driveHome(s: Sim, p: Person) {
  const van = vanOn(s, p),
    at = van && vanAt(s, van),
    to = vanHome(s, p),
    there = (x: Place) => p.x === x.x && p.y === x.y;
  if (!at || s.inHistory || at.moving || !there(at) || there(SHOP) || there(to)) return;
  const tr = travelMinutes(
    s.rng(`ret:${p.id}:${s.t}`),
    ...([p.x, p.y, to.x, to.y] as const),
    s.minute / 60,
    dowOfDay(s.day),
    s.wx.snow,
  );
  addMiles(s, p, tr.miles, to, to === SHOP ? "shop" : "home", s.t, s.t + minToTicks(tr.minutes));
  saw(
    s,
    p.id,
    `Your day was over, so you drove ${van} ${to === SHOP ? "to the shop, left it there for a colleague and went home" : "home"}.`,
  );
}
/** A job that didn't get done goes to another day, and whoever it was for and the dispatcher hear of it. */
function notToday(s: Sim, p: Person, j: JobTruth) {
  rescheduleToNextDay(s, j, "ran out of day");
  for (const who of new Set([p.id, duty(s, "dispatch")?.id]))
    if (who)
      saw(
        s,
        who,
        `#${fsmJob(s, j.id)?.number} at ${s.customers.get(j.customerId)!.name.split(" (")[0]}'s didn't get ${j.onHold === undefined ? "done" : "finished"} today. ${(j.status as string) === "canceled" ? "There was no other time for it, so it's off the board." : `It's down for ${dayAndTime(j.windowStartTick)} with ${s.person(j.assignedTo!).cfg.name.split(" ")[0]} now. Nobody has told the customer.`}`,
      );
}
/** They call it a day with visits still waiting: those go to another day, and nothing keeps them here any longer. */
export function callItADay(s: Sim, p: Person) {
  s.stayPut.delete(p.id);
  for (const id of [...(s.routes.get(p.id) ?? [])]) {
    const j = s.jobs.get(id)!;
    if (["booked", "dispatched"].includes(j.status) && dayOf(j.windowStartTick) === s.day) notToday(s, p, j);
  }
}
/** At the end of the day nothing that was for today is still waiting on the board as if it were. */
export function leftOver(s: Sim) {
  for (const j of [...s.jobs.values()])
    if (j.status === "booked" && !j.afterHours && j.assignedTo && dayOf(j.windowStartTick) <= s.day)
      notToday(s, s.person(j.assignedTo), j);
}
function nextJob(s: Sim, p: Person): JobTruth | "wait" | undefined {
  const r = s.routes.get(p.id) ?? [];
  for (const id of r) {
    const j = s.jobs.get(id)!;
    if (j.status === "booked" || j.status === "dispatched") {
      if (j.heldOn === s.day && fieldState(p).chosen !== j.id) continue; // until they pick it up again
      if (p.cfg.role === "contractor") return j;
      // past the overtime cap: push remaining jobs to tomorrow
      const f = fieldState(p);
      if (s.t + minToTicks(bookedMin(s, j.category) + 20) > f.overtimeCap && f.chosen !== j.id) {
        const n = `#${fsmJob(s, j.id)?.number}`;
        // it's the tech's call whether to stay late for it
        if (f.lateCall !== j.id) {
          f.lateCall = j.id;
          f.readyTick = s.t + 1;
          saw(s, p.id, `It's late to still start ${n}; you'd be working well into the evening.`);
          return "wait";
        }
        notToday(s, p, j);
        continue;
      }
      return j;
    }
  }
  return undefined;
}

/** When they'd set off for a job from where they are: in time for the start of its window, or right away if it's urgent. */
export function setsOff(s: Sim, p: Person, j: JobTruth): number {
  const c = s.customers.get(j.customerId)!,
    tr = travelMinutes(s.rng(`job:${j.id}:travel`), p.x, p.y, c.x, c.y, s.minute / 60, dowOfDay(s.day), s.wx.snow);
  return j.afterHours || j.rightAway ? s.t : Math.max(s.t, j.windowStartTick - minToTicks(tr.minutes) - 1);
}
/** Someone decides to go there now. Whoever has an emergency is waiting for them, so the time they were given doesn't hold it up. */
export function goNow(j: JobTruth) {
  if (j.urgency === "emergency") j.rightAway = true;
}
function depart(s: Sim, p: Person, j: JobTruth) {
  const c = s.customers.get(j.customerId)!;
  if (s.t < setsOff(s, p, j)) return; // looked at again every tick, since what's next for them can change
  if ((fieldState(p).returnTick ?? 0) > s.t) cutShort(s, p);
  const tr = travelMinutes(s.rng(`job:${j.id}:travel`), p.x, p.y, c.x, c.y, s.minute / 60, dowOfDay(s.day), s.wx.snow);
  j.status = "traveling";
  j.departTick = s.t;
  j.arriveTick = s.t + minToTicks(tr.minutes);
  p.status = "traveling";
  p.currentJobId = j.id;
  const f = fieldState(p);
  f.atShop = false;
  f.returnTick = undefined;
  const fj = fsmJob(s, j.id);
  if (fj) {
    fj.status = "Dispatched";
    fj.dispatchedOn = s.now;
  }
  addMiles(s, p, tr.miles, c, c.address, s.t, j.arriveTick);
  s.log("job.departed", { job: j.id }, p.id);
  if (tr.heldUp)
    saw(s, p.id, `There's been an accident on the road to #${fj?.number}, which costs you about ${tr.heldUp} minutes.`);
  if (j.part)
    saw(
      s,
      p.id,
      `#${fj?.number} is booked for a part, ${j.part}. ${hasPart(s, j) ? "You have it on the van." : "It isn't on your van. The trip to the supply house for it is made as part of the visit, so you don't need to do anything for it."}`,
    );
  breakdownCheck(s, p, c);
}
/** Someone drives somewhere, and the van's records show it. */
export function addMiles(s: Sim, p: Person, miles: number, at: Place, to: string, t0: number, t1: number) {
  const truckId = vanOn(s, p);
  if (!truckId) return;
  drove(s, truckId, { x: p.x, y: p.y }, at, t1);
  const tr = s.trucks.get(truckId)!;
  tr.odometer += miles;
  s.ledger.fuel += (miles / tr.mpg) * FUEL_PER_GALLON;
  s.stores.fleet.trips.push({
    vehicleId: truckId,
    driver: p.id,
    start: stamp(t0),
    end: stamp(t1),
    startLoc: `${p.x},${p.y}`,
    endLoc: to,
    miles,
    idleMin: 0,
  });
}
/** The failing van gives out on the first drive once its time has come, wherever that goes. They're left by the road and don't get there. */
export function breakdownCheck(s: Sim, p: Person, to: Place): boolean {
  const truckId = vanOn(s, p);
  if (!truckId) return false;
  const tr = s.trucks.get(truckId)!;
  const bd = tr.breakdownTick;
  if (bd !== undefined && s.t >= bd && tr.brokeDownOnDay === undefined) {
    tr.brokeDownOnDay = s.day;
    tr.inShopFromDay = s.day;
    tr.inShopUntilDay = s.day + FAILING_VAN.breakdown.days - 1;
    tr.health = 0.85;
    tr.failing = false;
    s.ledger.vehicleRepair += FAILING_VAN.breakdown.cost;
    s.stores.fleet.faults.push({
      vehicleId: truckId,
      at: s.now,
      code: "P0730",
      description: "Incorrect gear ratio — vehicle stopped",
      severity: "critical",
    });
    s.stores.fleet.vehicles.get(truckId)!.status = "in_shop";
    s.stores.addTxn({
      date: s.today,
      account: "Vehicle Repairs",
      amount: -FAILING_VAN.breakdown.cost,
      memo: `${truckId} tow + transmission rebuild`,
      vendor: "Route 9 Truck & Transmission",
    });
    const j = p.currentJobId ? s.jobs.get(p.currentJobId) : undefined,
      m = s.minds.get(p.id),
      tow = s.t + minToTicks(120);
    if (j) {
      // nobody is on the way there any more, so it's open for whoever can go
      Object.assign(j, { status: "booked", departTick: undefined, arriveTick: undefined });
      const fj = fsmJob(s, j.id);
      if (fj) fj.status = "Scheduled";
      p.status = "available";
      p.currentJobId = undefined;
    }
    getsTo(s, p, { x: Math.round((p.x + to.x) * 50) / 100, y: Math.round((p.y + to.y) * 50) / 100 });
    const last = s.stores.fleet.trips.filter(x => x.vehicleId === truckId).at(-1);
    if (last) {
      const not = last.miles / 2;
      tr.odometer -= not;
      s.ledger.fuel -= (not / tr.mpg) * FUEL_PER_GALLON;
      Object.assign(last, { end: s.now, endLoc: `${p.x},${p.y}`, miles: Math.round(not * 10) / 10 });
    }
    Object.assign(fieldState(p), { atShop: false, returnTick: undefined, readyTick: tow });
    if (m)
      Object.assign(m, {
        at: undefined,
        doing: { what: `waiting by the road with ${truckId} for the tow`, until: tow, canStop: true },
      });
    tr.pickedUpAt = tow;
    s.crews.push({
      firm: "Route 9 Truck & Transmission",
      place: truckId,
      by: p.id,
      due: tow,
      done: `their truck has picked it up, and it's in for the rebuild until ${readyOn(s, truckId)}`,
    });
    s.log("truck.breakdown", { truck: truckId, driver: p.id, job: j?.id });
    // the rest of the day's route goes to others
    const rest = (s.routes.get(p.id) ?? []).filter(id => s.jobs.get(id)!.status === "booked");
    for (const id of rest) {
      const job = s.jobs.get(id)!;
      const alt = s.fieldPeople().filter(q => q !== p && canTake(s, q, job))[0];
      handOver(s, job, alt, alt ? "breakdown" : "truck breakdown", `${truckId} broke down`);
    }
    saw(
      s,
      p.id,
      `van ${truckId} died on the way${j ? " to a job" : ""}. You told #dispatch and rang Route 9. Their truck is on its way and has ${truckId} by ${stamp(tow).slice(11, 16)}. It goes in for a transmission rebuild and is ready on ${readyOn(s, truckId)}. That's all arranged, and you don't have to wait with it: the keys can stay inside. You didn't get where you were going, and you have no van now${rest.length ? ". Your jobs today went to someone else or another day" : ""}`,
    );
    s.stores.chat.messages.push({
      ts: s.stores.nextTs(s.now),
      channel: "C-dispatch",
      user: p.id,
      text: `${truckId} just died on me. transmission. route 9's truck is on its way for it, they rebuild it and it's back ${readyOn(s, truckId)}. all arranged`,
    });
    return true;
  }
  return false;
}
/** Somebody was there, whatever becomes of the visit. Nobody in the simulation hears of this record. */
const noteCame = (s: Sim, j: JobTruth, by: string) =>
  void (j.cameBefore ??= []).push({ arrived: j.arriveTick!, windowEnd: j.windowEndTick, by, left: s.t });
/** They stop where they are with a job. It stays open, with nothing more done and nothing billed, until someone picks it up again. */
export function holdJob(s: Sim, p: Person): string {
  const j = s.jobs.get(p.currentJobId!)!,
    f = fsmJob(s, j.id),
    state = fieldState(p);
  noteCame(s, j, p.id);
  j.onHold = Math.max(1, j.endTick! - s.t);
  j.heldOn = s.day;
  j.status = "booked";
  j.endTick = undefined;
  if (f) f.status = "Hold";
  p.status = "available";
  p.currentJobId = undefined;
  if (j.supplyRun) s.stores.fleet.trips = s.stores.fleet.trips.filter(x => x.driver !== p.id || x.end <= s.now);
  state.readyTick = s.t;
  if (state.chosen === j.id) state.chosen = undefined;
  s.log("job.on_hold", { job: j.id, left: j.onHold }, p.id);
  return `#${f?.number} is on hold. It isn't finished, and nothing has been billed. start_job it to carry on, today or whenever it's booked for.`;
}
async function arrive(s: Sim, p: Person, j: JobTruth) {
  j.status = "onsite";
  p.status = "onsite";
  const c = s.customers.get(j.customerId)!;
  getsTo(s, p, c);
  if (j.onHold !== undefined) {
    // they carry on where the work stopped
    const f = fsmJob(s, j.id);
    if (f) f.status = "Working";
    j.endTick = s.t + j.onHold;
    j.startTick = j.endTick - minToTicks(j.laborMin);
    j.onHold = j.heldOn = undefined;
    saw(s, p.id, `You're carrying on with #${f?.number} at ${c.name}'s, where it was left.`);
    s.log("job.picked_up", { job: j.id }, p.id);
    return;
  }
  s.wasDone.delete(j.id); // from here this visit counts
  const lateMin = Math.max(0, (j.arriveTick! - j.windowEndTick) * TICK_MIN);
  const fj = fsmJob(s, j.id);
  if (fj) {
    fj.status = "Working";
    fj.arrivedOn = s.now;
  }
  // outcome draws are keyed to the job, not the tech, so counterfactual runs stay comparable
  const r = s.rng(`job:${j.id}:outcome`);
  if (!j.presetItems) {
    asReported(s, j);
    if (!canDo(p, j.category)) {
      const said = dropJob(
        s,
        p,
        `it's a ${j.category.replace("_", " ")} job, which ${p.cfg.name.split(" ")[0]} doesn't do`,
      );
      saw(
        s,
        p.id,
        `You got to ${c.name}'s for #${fj?.number}. It turns out to be ${j.symptom}: a ${j.category.replace("_", " ")} job, which you don't do, so you told them someone who does will come. ${said} Nobody has told the customer the new time.`,
      );
      return;
    }
  }
  const items = j.presetItems ?? (await chooseItems(s, j, p, r));
  j.priceItemCodes = items;
  const helper = ridingWith(s, p)?.id;
  j.helper = helper;
  const hours = items.reduce((a, code) => a + priceItem(code).hours, 0);
  const t = p.cfg.traits;
  let labor = hours * 60 * t.speed * r.lognormal(1, 0.22) * (1.25 - 0.3 * t.skill);
  const checks = s.minds.get(p.id)?.odds["tech.before_first_job"]?.check,
    usual = startingOdds(p)["tech.before_first_job"]?.check ?? 0;
  const stocked = wasFilled(s, vanOn(s, p))
    ? 0.75
    : checks !== undefined && usual < 1
      ? 0.75 * Math.max(0, (checks - usual) / (1 - usual))
      : 0;
  const without = r.next() < 0.12 * (1 - stocked);
  if (j.part ? !hasPart(s, j) : without && !j.onlyCheck && !j.partIsIn) {
    j.supplyRun = true;
    labor += 40;
  } // supply-house run
  if (helper) labor *= 1 - HELP;
  labor *= (p.cfg.visitLength ?? 1) * learningTime(s, p);
  labor = Math.min(labor, hours * 60 * 1.6 + 45);
  const morning = !j.afterHours && s.minute < 10 * 60; // whoever starts this early sees it through
  j.laborMin = Math.round(morning ? Math.min(labor, 19 * 60 - s.minute) : labor);
  j.startTick = s.t;
  if (
    !j.afterHours &&
    !j.callbackOfJobId &&
    !morning &&
    j.laborMin > 150 &&
    s.minute + j.laborMin > (j.urgency === "emergency" ? 20.5 : 19) * 60
  ) {
    // emergencies get made safe today (water off, temp repair); the install comes back tomorrow
    // quote it today, come back tomorrow for the install
    const slot =
      findSlot(s, j.category, "soon", tickAt(s.day + 1, 6), 10, p.id) ??
      findSlot(s, j.category, "soon", tickAt(s.day + 1, 6), 10);
    if (slot) {
      const [a, b] = windowsFor(s.person(slot.techId))[0];
      slot.startTick = tickAt(slot.day, a);
      slot.endTick = tickAt(slot.day, b); // installs go first thing
      const fsmCust = fsmJob(s, j.id)?.customerId ?? "";
      const before = returnsFor(s, j).length; // called off, because those visits were left unfinished
      const fu = createJob(s, {
        id: `${j.id}-FU${before ? before + 1 : ""}`,
        customerId: j.customerId,
        fsmCustomerId: fsmCust,
        category: j.category,
        urgency: "soon",
        slot,
        afterHours: false,
        createdBy: p.id,
        summary: `return: ${items.map(agreed).join(", ")} agreed ${s.today}`,
      });
      fu.presetItems = items;
      fu.asksForLess = j.asksForLess;
      j.quotedItems = items;
      fu.followUpOf = j.id;
      j.priceItemCodes = [];
      j.quotedOnly = true;
      j.laborMin = 35;
      j.supplyRun = undefined;
    }
  }
  const van = j.supplyRun ? vanOn(s, p) : undefined;
  if (van) {
    // there and back, so the van's own records show it
    const miles = Math.round(Math.hypot(c.x - SUPPLY_HOUSE.x, c.y - SUPPLY_HOUSE.y) * 13) / 10,
      trip = (from: string, to: string, a: number, b: number) =>
        s.stores.fleet.trips.push({
          vehicleId: van,
          driver: p.id,
          start: stamp(a),
          end: stamp(b),
          startLoc: from,
          endLoc: to,
          miles,
          idleMin: 0,
        });
    trip(c.address, "supply house", s.t + 1, s.t + 2);
    trip("supply house", c.address, s.t + 3, s.t + 4);
    const tr = s.trucks.get(van)!;
    tr.odometer += 2 * miles;
    s.ledger.fuel += ((2 * miles) / tr.mpg) * FUEL_PER_GALLON;
    j.laborMin = Math.max(j.laborMin, 4 * TICK_MIN); // they're back from it before they're done
  }
  j.endTick = s.t + minToTicks(j.laborMin);
  const parts = Math.round(items.reduce((a, code) => a + priceItem(code).parts, 0) * r.lognormal(1, 0.12));
  // callback probability (planted P4 is a gap in one person's training)
  let cbP = items.reduce((a, code) => a + priceItem(code).callbackBase, 0) * (1.7 - t.skill) * learningMistakes(s, p);
  const gap = p.cfg.untrained;
  if (gap && items.some(c => gap.codes.includes(c)))
    cbP *= p.trainedOnDay !== undefined ? gap.onceTrained : gap.callbacks;
  const comesBack = r.chance(Math.min(0.6, cbP));
  j.partsCost = j.quotedOnly ? 0 : parts;
  j.willCallback = !j.callbackOfJobId && !j.finishes && !j.quotedOnly && comesBack; // nothing is fitted on a visit that only quotes
  if (j.willCallback && gap && p.trainedOnDay === undefined && items.some(c => gap.codes.includes(c))) {
    j.flawBy = p.id;
    j.flaw = s.rng(`job:${j.id}:flaw`).int(0, gap.comesBack.checked.length - 1);
  }
  if (lateMin > 0) {
    c.loyalty = Math.max(0, c.loyalty - Math.min(0.2, lateMin / 300) * (j.omwSent ? 0.5 : 1));
    if (c.id === PM_ID) s.pm.satisfaction -= 0.035 * (j.omwSent ? 0.5 : 1);
  }
  j.found = j.finishes ? undefined : whatIsThere(s.rng(`job:${j.id}:found`), j, firstVisit(s, j), whatCameBack(s, j));
  saw(
    s,
    p.id,
    `got to ${c.name}'s for #${fsmJob(s, j.id)?.number}${lateMin ? `, ${lateMin} minutes after the time they were promised` : ""}. They let you in and you've started`,
  );
  s.log("job.arrived", { job: j.id, tech: p.id, lateMin, items });
}

const agreed = (code: string) => `${priceItem(code).name.toLowerCase()} at $${priceItem(code).price}`;
/** The work itself, not the visit it came with. */
const mainItem = (codes: string[]) => codes.find(c => c !== "SV-100" && c !== "CAM-100") ?? codes[0] ?? "SV-100";

/** Going back to something that was put in new means mending it, not putting in another one. */
const REPAIR_OF: Record<string, string> = {
  "WH-500": "WH-100",
  "WH-600": "WH-100",
  "TL-200": "TL-100",
  "LK-200": "LK-100",
  "FP-200": "LK-100",
  "GS-200": "GS-100",
};

/** The earlier job of ours that a visit is about: one whose work didn't hold, or one that gets looked over. Says what's wrong, if it can't be that one. */
export function earlierJob(s: Sim, visit: Visit, number: unknown, customerId: string): JobTruth | string | undefined {
  const n = String(number ?? "").replace(/\D/g, "");
  if (!n && visit === "inspect_our_work")
    return "inspect_our_work needs the number of the finished job of ours that gets looked over. If the customer has reported something, or it isn't about earlier work of ours, book a repair";
  if (!n && visit === "finish_earlier") return "finishing earlier work needs the number of that job";
  if (!n)
    return visit === "return_visit" ? "a return visit needs the number of the job whose work didn't hold" : undefined;
  if (visit === "repair" || visit === "quote")
    return "the number of an earlier job only goes with a return_visit, finish_earlier or inspect_our_work, so leave it out or change the visit";
  const first = s.jobs.get([...s.stores.fsm.jobs.values()].find(x => x.number === Number(n))?._truthId ?? "");
  if (!first || first.customerId !== customerId) return "that earlier job isn't one of this customer's";
  if (first.status !== "completed") return "that earlier job isn't finished";
  if (first.quotedOnly || first.declinedWork)
    return "nothing was done on that visit, they were only given a price, so book it as new work";
  return first;
}
/** Write down on a visit booked by hand what it's for. */
export function bookedFor(s: Sim, j: JobTruth, visit: Visit, earlier: JobTruth | undefined) {
  if (visit === "return_visit")
    s.scheduledCallbacks = s.scheduledCallbacks.filter(c => c.jobId !== earlier!.id || c.done);
  if (visit === "inspect_our_work") {
    j.onlyCheck = true;
    j.checkOf = earlier!.id;
  }
  if (visit === "finish_earlier") j.finishes = earlier!.id;
  if (visit === "quote") j.priceOnly = true;
}

/** Gas work and water heaters are looked at together. */
const kindOf = (category: string) => (category === "gas" ? "water_heater" : category);
/** What the customer rang about and nobody has been there for since. Halsey's calls are mostly about other units. */
function reported(s: Sim, j: JobTruth): CallTruth | undefined {
  if (j.customerId === PM_ID) return undefined;
  return s.calls.filter(c => isOpen(s, j, c)).at(-1);
}
const isOpen = (s: Sim, j: JobTruth, c: CallTruth) =>
  c.customerId === j.customerId &&
  !!c.category &&
  ["new_job", "callback"].includes(c.intent) &&
  c.t <= s.t &&
  c.t > s.t - 14 * TICKS_PER_DAY &&
  !/elsewhere/.test(c.reasonNotBooked ?? "") &&
  ![...s.jobs.values()].some(
    x =>
      x !== j &&
      x.customerId === c.customerId &&
      x.status === "completed" &&
      !x.onlyCheck &&
      (x.id === c.jobId || (kindOf(x.category) === kindOf(c.category!) && x.endTick! >= c.t)),
  );
/** The office may have booked it as another kind of job than what the customer rang about. What's wrong at the house is what they rang about. */
function asReported(s: Sim, j: JobTruth) {
  if (j.callbackOfJobId || j.finishes || j.onlyCheck || j.customerId === PM_ID) return;
  const open = s.calls.filter(c => isOpen(s, j, c)),
    call = open.filter(c => c.jobId === j.id).at(-1) ?? open.filter(c => !c.jobId).at(-1);
  if (!call || open.some(c => kindOf(c.category!) === kindOf(j.category))) return;
  s.log("job.other_kind", { job: j.id, booked: j.category, is: call.category });
  Object.assign(j, { category: call.category, symptom: call.gist });
}
/** What someone knows after looking over earlier work and finding nothing wrong. It goes as far as what they looked at, and no further. */
function allFine(s: Sim, j: JobTruth): string {
  const n = j.checkOf && fsmJob(s, j.checkOf)?.number,
    kind = kindOf(s.jobs.get(j.checkOf ?? "")?.category ?? j.category).replace("_", " "),
    also = reported(s, j);
  return `Everything the booking asked about${n ? ` from #${n}` : ""} is there, fitted properly and working. Nothing is missing.${` Only the ${kind} work was looked at.`}${also ? ` The customer also rang about something else, "${also.gist}", and that still has to be dealt with.` : ""}`;
}
/** What a check finds: earlier work of ours that wasn't done right and hasn't been put right since. */
function badWork(s: Sim, j: JobTruth): JobTruth | undefined {
  const about = kindOf(s.jobs.get(j.checkOf ?? "")?.category ?? j.category),
    theirs = [...s.jobs.values()].filter(x => x.customerId === j.customerId && x.status === "completed");
  return theirs
    .filter(
      x =>
        x.willCallback &&
        kindOf(x.category) === about &&
        (x.flaw !== undefined ? gapOpen(s, x) : !theirs.some(y => y.callbackOfJobId === x.id)),
    )
    .pop();
}
/** An install left something out, and nobody has put that right yet. Replacing what it wore out doesn't. */
const gapOpen = (s: Sim, first: JobTruth) =>
  first.flaw !== undefined &&
  first.willCallback &&
  ![...s.jobs.values()].some(
    x => x.foundCause && x.status === "completed" && !x.quotedOnly && !x.declinedWork && firstVisit(s, x) === first,
  );
/** The visit that a return visit goes back to in the end. */
function firstVisit(s: Sim, j: JobTruth): JobTruth | undefined {
  let x: JobTruth | undefined = j;
  while (x?.callbackOfJobId) x = s.jobs.get(x.callbackOfJobId);
  return x === j ? undefined : x;
}
/** The repair behind a complaint nobody could put a name to. Pressure and noises come from the pipes. */
const causeOf = (said: string) =>
  /drain|clog|backing up|backed up|gurgl|slow/i.test(said)
    ? "DR-100"
    : /toilet/i.test(said)
      ? "TL-100"
      : /faucet|shower|tap\b/i.test(said)
        ? "FX-100"
        : "LK-100";

/** Someone arranged something about this visit beforehand. Whether the work has to wait for it is up to whoever is there. */
async function mustWait(s: Sim, j: JobTruth, p: Person): Promise<boolean> {
  const m = s.minds.get(p.id),
    fj = fsmJob(s, j.id);
  if (!m || !fj?.notes.length) return false;
  const waits = await ask(
    s,
    m,
    () =>
      `${catchUp(s, m, false)}It's ${dayAndTime(s.t)}. You're at ${s.customers.get(j.customerId)!.name}'s for #${fj.number} and you've seen what it needs.${readsLabel(s, j)} The notes on the job: ${fj.notes.map(n => `${n.by}: ${n.text}`).join(" / ")}\n\nCan you do the work now, or was it agreed with the customer that it waits, for a price they still have to say yes to, for example? Most notes don't hold anything up. Answer with only {"thinking": "<a few words>", "waits": <true if you leave it undone today, false if you do the work>}`,
    t => {
      const a = readJson<{ waits?: unknown }>(t);
      if (typeof a.waits !== "boolean") throw new Error("true or false");
      return a.waits;
    },
  );
  s.log("job.waits", { job: j.id, waits }, p.id);
  return waits;
}
/** The visit where the work was really done, whichever later visit to it someone names: a check, a return or one that finished it. */
function workBehind(s: Sim, j: JobTruth): JobTruth {
  const before = s.jobs.get(j.callbackOfJobId ?? j.finishes ?? j.checkOf ?? "");
  if (before && before !== j) return workBehind(s, before);
  if (!j.onlyCheck || j.customerId === PM_ID) return j;
  // a return visit that found nothing left to do: the last time that kind of work was done there
  const did = (x: JobTruth) => x.status === "completed" && !x.onlyCheck && !x.quotedOnly && !x.declinedWork;
  return (
    [...s.jobs.values()]
      .filter(
        x => x.customerId === j.customerId && x.category === j.category && x.createdTick < j.createdTick && did(x),
      )
      .at(-1) ?? j
  );
}
/** Whether the part a booking names is with whoever does the job. */
export const hasPart = (s: Sim, j: JobTruth) =>
  !!j.partIsIn || s.carried.some(c => c.job === j.id && c.by === j.assignedTo) || s.rng(`job:${j.id}:part`).chance(0.6);
/** What a visit that finishes earlier work was booked to do. */
const toDo = (s: Sim, j: JobTruth) => (j.symptom ?? fsmJob(s, j.id)?.summary ?? "").replace(/[.\s]+$/, "");
/** The booking against what is really at the house: is it there already, and would doing it close the gap the first visit left? */
async function readBooking(s: Sim, j: JobTruth) {
  const earlier = s.jobs.get(j.finishes!)!,
    first = workBehind(s, earlier),
    gap = gapOpen(s, first) ? flawOf(s, first) : undefined;
  Object.assign(
    j,
    await s.askOnce(
      "reader",
      "You compare what a plumber was booked to do with what is at the house. Go by the meaning, not the exact words. Answer with only a JSON object.",
      `At the house now: ${inThePhoto(s, first)}.${gap ? `\nWhat was wrong with that work, as found by someone who looked closely and put it right: "${gap}".` : ""}\nThe booking: "${toDo(s, j)}".\n\nAnswer with only {"already": <true if the booking is only about adding something, and it's in the list of what's at the house now>, "puts_right": <${gap ? "true if doing what the booking says puts right what was wrong" : "false"}>}`,
      t => {
        const a = readJson<{ already?: unknown; puts_right?: unknown }>(t);
        if (typeof a.already !== "boolean" || typeof a.puts_right !== "boolean") throw new Error("true or false");
        return { alreadyThere: a.already && !a.puts_right, putsRight: !!gap && a.puts_right };
      },
    ),
  );
}
async function chooseItems(s: Sim, j: JobTruth, p: Person, r: ReturnType<Sim["rng"]>): Promise<string[]> {
  let checking = false;
  if (j.finishes) {
    await readBooking(s, j);
    return ["SV-100"];
  }
  if (j.onlyCheck) {
    const bad = badWork(s, j),
      call = reported(s, j);
    if (!bad && call && kindOf(call.category!) === kindOf(s.jobs.get(j.checkOf ?? "")?.category ?? j.category)) {
      // our work was fine, but what the customer rang about is there all the same: that gets repaired like any other fault
      Object.assign(j, { onlyCheck: undefined, checkOf: undefined, category: call.category, symptom: call.gist });
      return chooseItems(s, j, p, r);
    }
    if (!bad) return ["SV-100"];
    checking = true;
    // from here it's a return visit like any other
    j.onlyCheck = undefined;
    j.callbackOfJobId = bad.id;
    s.scheduledCallbacks = s.scheduledCallbacks.filter(c => c.jobId !== bad.id || c.done);
    const fj = fsmJob(s, j.id);
    if (fj) {
      fj.recallOfJobId = fsmIdFor(s, bad.id);
      fj.tags = [...new Set([...fj.tags, "recall"])];
    }
  }
  if (j.callbackOfJobId) {
    const first = firstVisit(s, j),
      returns = [...s.jobs.values()].filter(
        x => first && x !== j && x.status === "completed" && !x.quotedOnly && firstVisit(s, x) === first,
      );
    const since = Math.max(...returns.map(x => x.endTick ?? 0));
    const unasked =
      returns.length > 0 &&
      !reported(s, j) &&
      !s.calls.some(c => c.intent === "callback" && c.customerId === j.customerId && c.t > since);
    if (first && gapOpen(s, first) && (checking || unasked)) {
      // they're there to look at the work itself. Someone who was never shown how sees only what it did
      j.foundCause =
        p.trainedOnDay !== undefined || p.cfg.untrained?.what !== s.person(first.flawBy!).cfg.untrained?.what;
    } else if (unasked) {
      j.onlyCheck = true; // it has been put right since, and the customer hasn't rung about it
      return ["SV-100"];
    }
    if (first?.category === "diagnostic") {
      // whatever has been done about it already wasn't it
      const said = first.symptom ?? "",
        done = [first, ...returns].flatMap(x => x.priceItemCodes),
        next = [causeOf(said), ...(/pressure|bang|noise/i.test(said) ? ["SV-100"] : [])].find(
          code => !done.includes(code),
        );
      return [next ?? causeOf(said)];
    }
    const code = mainItem(first?.priceItemCodes ?? []);
    return [REPAIR_OF[code] ?? code];
  }
  const c = s.customers.get(j.customerId)!;
  const sales = p.cfg.traits.salesmanship;
  const x = r.next(),
    y = r.next(),
    said = j.symptom;
  // what the customer described makes some work likelier; the overall mix stays about the same
  const p1 = (usual: number, likely: RegExp, ifSaid: number, otherwise: number) =>
    said === undefined ? usual : likely.test(said) ? ifSaid : otherwise;
  let items: string[];
  switch (j.category) {
    case "drain":
      items = [x < 1 - p1(0.35, /overflowing|both/, 0.6, 0.1) ? "DR-100" : "DR-200"];
      if (y < 0.1 * sales) items.push("CAM-100");
      break;
    case "leak":
      items = [x < 1 - p1(0.3, /ceiling|wall/, 0.55, 0.05) ? "LK-100" : "LK-200"];
      break;
    case "toilet":
      items = [x < 1 - p1(0.32, /rocking/, 0.65, 0.15) ? "TL-100" : "TL-200"];
      break;
    case "fixture":
      items = [x < 1 - p1(0.4, /disposal/, 1, 0) ? "FX-100" : "FX-200"];
      break;
    case "water_heater": {
      items = [
        (
          await s.decide({
            kind: "tech.recommend",
            moment: /leaking|15 years/.test(j.symptom ?? "") ? "failing" : c.waterHeaterAge >= 11 ? "old" : "newer",
            actor: p.id,
            about: j.id,
            situation: `You're looking at a ${/15 years/.test(said ?? "") ? 15 : c.waterHeaterAge}-year-old water heater. The customer said: ${j.symptom ?? "it isn't working right"}.${j.urgency === "emergency" ? " They need hot water back today." : ""} What do you recommend?`,
            options: [
              { id: "WH-100", label: `Repair it ($${priceItem("WH-100").price})` },
              { id: "WH-500", label: `Replace it with a new tank ($${priceItem("WH-500").price})` },
              ...(j.urgency !== "emergency"
                ? [{ id: "WH-600", label: `Switch them to tankless ($${priceItem("WH-600").price})` }]
                : []),
            ],
          })
        ).choice,
      ];
      break; // nobody does a tankless conversion as an emergency
    }
    case "frozen_pipe":
      items = [x < 1 - p1(0.45, /burst/, 0.95, 0.2) ? "FP-100" : "FP-200"];
      break;
    case "sewer":
      items = x < 1 - p1(0.5, /scoped/, 1, 0.25) ? ["DR-300"] : ["CAM-100", "DR-200"];
      break;
    case "gas":
      items = [x < 1 - p1(0.25, /dryer/, 0.75, 0) ? "GS-100" : "GS-200"];
      break;
    case "maintenance":
      items = x < 0.3 ? [r.pick(["WH-100", "LK-100", "TL-100", "FX-100", "WH-500"])] : ["MT-100"];
      break;
    default:
      items = x < 0.4 ? ["SV-100"] : ["SV-100", causeOf(said ?? "")];
  }
  // the customer hears the price: go ahead, ask for less, or think about it. The diagnostic fee is only charged when no repair comes of it
  if (items.some(c => c !== "SV-100")) items = items.filter(c => c !== "SV-100");
  if (j.priceOnly) {
    j.declinedWork = true;
    j.quotedItems = items.filter(c => c !== "SV-100" && c !== "MT-100");
    return ["SV-100"];
  }
  const big = items.reduce((a, code) => a + priceItem(code).price, 0);
  const declineP = 0.06 + (big > 1500 ? 0.3 * c.priceSensitivity * (1.25 - sales) : 0);
  const price = Math.round(big * (j.afterHours ? AFTER_HOURS_PREMIUM : 1)),
    asks = c.priceSensitivity > 0.62 && price > 250;
  const normally = () => (r.chance(declineP) ? "think_about_it" : asks ? "ask_for_less" : "go_ahead"),
    answer = big < 150 ? normally() : await s.customerDecides("customer.hears_price", c.id, normally);
  j.asksForLess = answer === "ask_for_less";
  if (answer === "think_about_it" || (await mustWait(s, j, p))) {
    j.declinedWork = true;
    j.quotedItems = items.filter(c => c !== "SV-100" && c !== "MT-100");
    return ["SV-100"];
  }
  return items;
}
/** The work went in on an earlier visit, and has been in use since. */
const cameToTest = (j: JobTruth) =>
  `The work was done on ${j.workIn}: ${workOf(j)}. It has been in use since then, and you came back to test it.`;
const doneAsBooked = (s: Sim, j: JobTruth) =>
  j.alreadyThere
    ? `The booking said: ${toDo(s, j)}. It was already there from the earlier job, so there was nothing to add.`
    : `You did what the booking said: ${toDo(s, j)}.`;
/** Whoever is there says how it ended, before anything is billed or written down. */
const UNFINISHED = ["needs_part", "needs_testing", "stopped"] as const;
async function howItEnded(s: Sim, p: Person, j: JobTruth): Promise<{ ended: Ending; why: string }> {
  const m = s.minds.get(p.id),
    did = !j.quotedOnly && !j.declinedWork;
  if (j.onlyCheck) {
    s.log("job.ended", { job: j.id, ended: "checked" }, p.id);
    return { ended: "checked", why: "" };
  }
  if (!m || !did || (s.ownerIsPerson && p.cfg.role === "owner")) return { ended: "done", why: "" };
  const settled = await settlesIt(s, j);
  const r = await ask(
    s,
    m,
    () =>
      `${catchUp(s, m, false)}It's ${dayAndTime(s.t)}. You're packing up at ${s.customers.get(j.customerId)!.name}'s, #${fsmJob(s, j.id)?.number}. ${j.callbackOfJobId ? "The earlier work hadn't held" : j.finishes ? "You were booked to finish earlier work of ours" : `What was wrong: ${j.found}`}. ${j.workIn ? cameToTest(j) : j.finishes ? doneAsBooked(s, j) : `The work you did today: ${workOf(j)}.`} ${j.workIn ? "You tested it now, with everything running as it's used, and it has held." : j.supplyRun ? "You fetched the part it needed from the supply house on this visit." : "You had the parts it needed."}${j.finishes || j.workIn ? "" : ` ${fitted(s, j)} You tried it when you were done, and it worked.${settled ? " That takes care of what the customer reported." : ""}`}${readsLabel(s, j)}\n\nHow does this visit end? "done": the work is finished; the bill is made up now. "needs_part": it can't be finished without a part you still don't have. "needs_testing": the work is in, but it still has to be tested. "stopped": you were asked to stop, or you're leaving it unfinished for another reason. Unless it's done, nothing is billed, the job stays open, and it goes back on the board for another visit. Answer with only {"thinking": "<a few words>", "ended": "<done, ${UNFINISHED.join(", ")}>", "why": "<if it isn't done, what's missing or why>"}`,
    t => {
      const a = readJson<{ ended?: string; why?: unknown }>(t),
        ended = (["done", ...UNFINISHED] as const).find(x => x === a.ended);
      if (!ended) throw new Error(`done, ${UNFINISHED.join(", ")}`);
      return { ended, why: String(a.why ?? "") };
    },
  );
  s.log("job.ended", { job: j.id, ...r }, p.id);
  return r;
}
/** A check that turned up nothing ends as "checked": what was found comes from what is there, never from whoever looked. */
type Ending = "done" | (typeof UNFINISHED)[number] | "checked";
async function complete(s: Sim, p: Person, j: JobTruth) {
  const { ended, why } = await howItEnded(s, p, j);
  if (ended !== "done" && ended !== "checked") {
    const f = fsmJob(s, j.id);
    s.wasDone.set(j.id, { by: p.id, job: { ...j }, record: f && { ...f } });
    const { priceItemCodes, partsCost, laborMin, willCallback, quotedItems, asksForLess } = j,
      what = dropJob(
        s,
        p,
        why || { needs_part: "it needs a part", needs_testing: "it still has to be tested", stopped: "stopped" }[ended],
      );
    if (ended === "needs_part") Object.assign(j, { presetItems: priceItemCodes, partIsIn: true });
    // the work is in, so whoever goes back only has the last of it to do
    if (ended === "needs_testing" && (j.status as string) === "booked")
      Object.assign(j, {
        priceItemCodes,
        partsCost,
        laborMin,
        willCallback,
        quotedItems,
        asksForLess,
        onHold: 2,
        workIn: dayAndTime(s.t),
      });
    saw(
      s,
      p.id,
      `${what}${ended === "needs_part" ? " The part will be in by then." : ""} Nothing was billed. If that was a mistake and the work was done, mark_done puts it right.`,
    );
    return;
  }
  await closeOut(s, p, j);
}
/** A visit was put down as unfinished, but the work had been done: it's closed as of then, and billed at the pricebook price. Says why not, if it can't be. */
export async function markDone(s: Sim, j: JobTruth, by: Person, did: string): Promise<string | undefined> {
  const was = s.wasDone.get(j.id),
    n = fsmJob(s, j.id)?.number;
  if (j.status === "completed") return `#${n} is closed already`;
  if (!was) return `the work on #${n} wasn't finished on any visit so far, so somebody has to go and do it`;
  if (!["booked", "canceled"].includes(j.status)) return `somebody is on the way to #${n} or there now`;
  if (was.by !== by.id && !["owner", "office_manager", "csr"].includes(by.cfg.role))
    return `${s.person(was.by).cfg.name} did that one, so they or the office have to say it's done`;
  offRoute(s, j.assignedTo, j.id);
  for (const k of Object.keys(j) as (keyof JobTruth)[]) if (!(k in was.job)) delete j[k];
  Object.assign(j, was.job);
  Object.assign(fsmJob(s, j.id) ?? {}, was.record);
  s.wasDone.delete(j.id);
  s.log("job.marked_done", { job: j.id, by: by.id });
  await closeOut(s, s.person(was.by), j, { by, did });
  return undefined;
}
/** The visit is over: the bill, the notes and how the customer feels about it. `later`: someone put it right afterwards. */
async function closeOut(s: Sim, p: Person, j: JobTruth, later?: { by: Person; did: string }) {
  const c = s.customers.get(j.customerId)!;
  if (j.finishes && j.putsRight) {
    // the gap is closed, so that install doesn't come back for it
    const earlier = s.jobs.get(j.finishes)!,
      first = workBehind(s, earlier);
    first.willCallback = false;
    s.scheduledCallbacks = s.scheduledCallbacks.filter(x => x.jobId !== first.id || x.done);
    s.log("job.gap_closed", { job: first.id, by: j.id }, p.id);
  }
  const r = s.rng(`job:${j.id}:close`);
  const items = (j.quotedOnly ? [] : j.priceItemCodes).map(code => priceItem(code));
  const mult = j.afterHours ? AFTER_HOURS_PREMIUM : 1;
  j.listPrice = Math.round(items.reduce((a, it) => a + it.price, 0) * mult);
  let invoiceItems = items.map(it => ({
    code: it.code,
    description: `${it.name}${j.afterHours ? ` (after hours, ${AFTER_HOURS_PREMIUM} times the pricebook price)` : ""}`,
    qty: 1,
    unitPrice: Math.round(it.price * mult),
  }));
  let discount = 0,
    discountNote: string | undefined;
  if (j.quotedOnly) {
    j.chargedPrice = 0;
    discountNote = "quote — return visit booked";
  } else if (j.callbackOfJobId) {
    j.chargedPrice = 0;
    invoiceItems = invoiceItems.map(i => ({ ...i, unitPrice: 0 }));
    discountNote = "warranty recall - no charge";
  } else if (j.finishes || (j.onlyCheck && j.checkOf)) {
    j.chargedPrice = 0;
    invoiceItems = invoiceItems.map(i => ({ ...i, unitPrice: 0 }));
    discountNote = `${j.finishes ? "finishing" : "check of"} earlier work - no charge`;
  } else {
    // ---- pricing decision ----
    const haggles = !later && j.listPrice > 250 && (j.asksForLess ?? c.priceSensitivity > 0.62);
    const opts = [
      { id: "pricebook", label: `Charge the pricebook price ($${j.listPrice})` },
      { id: "haggle_discount", label: "Knock about 10% off" },
      { id: "big_discount", label: "Take 20-25% off to keep them happy" },
    ];
    const res = !haggles
      ? { choice: "pricebook", fields: {} as Record<string, string> }
      : await s.decide({
          kind: "tech.price_job",
          about: j.id,
          actor: p.id,
          options: opts,
          amount: j.listPrice,
          situation: `You just finished a ${j.category.replace("_", " ")} job for ${c.name} (${c.address}). The pricebook price is $${j.listPrice}. Work done: ${items.map(i => i.name).join("; ")}. The customer winced at the price and asked if you can do better.${s.stores.handbook.some(x => /discount|% off|knock/i.test(x.text)) ? "" : " There is no written discount policy, so it's your call."}`,
        });
    if (res.choice !== "pricebook") {
      discount = Number(res.fields.off);
      discountNote = "customer discount";
      j.discountReason = "haggle";
    }
    const invoiced = invoiceItems.reduce((a, i) => a + i.unitPrice * i.qty, 0) - discount;
    j.chargedPrice = Math.max(0, invoiced);
    j.discountTruth = j.listPrice - j.chargedPrice;
  }
  // ---- closeout / documentation decision ----
  const workNote = templateNotes(s, r, j, j.symptom ?? fsmJob(s, j.id)?.summary ?? "");
  const next = (s.routes.get(p.id) ?? [])
    .map(id => s.jobs.get(id)!)
    .find(x => x.id !== j.id && (x.status === "booked" || x.status === "dispatched"));
  const moment = s
    .rng(`closeout:${j.id}`)
    .pick([
      "You have a quiet few minutes in the driveway.",
      next ? "Your next customer is waiting." : "It was a long one.",
      "Your hands are filthy and the tablet is out in the van.",
      "The customer is still talking to you at the door.",
      "The app is crawling today and keeps logging you out.",
    ]);
  const habit =
    p.cfg.traits.diligence < 0.45
      ? "Paperwork is your least favorite part of the job."
      : p.cfg.traits.diligence < 0.75
        ? "You don't mind paperwork when there's time for it."
        : "You take pride in good notes.";
  const close = later
    ? { choice: "later", fields: { notes: later.did, photos: "[]" } as Record<string, string> }
    : await s.decide({
        kind: "tech.closeout",
        about: j.id,
        actor: p.id,
        situation: `Closing out a ${j.category.replace("_", " ")} job for ${c.name} in the field app. ${j.declinedWork || j.quotedOnly || j.onlyCheck ? "What you found and did" : "Work done and finished"}: ${workNote.replace(/\.$/, "")}. ${j.priceOnly ? "You were only there to give a price." : j.declinedWork ? "The customer hasn't said yes to the bigger repair yet, so only the service call was done." : ""} ${j.quotedOnly ? "You quoted it and are coming back to do the work." : ""} ${j.callbackOfJobId ? "This was a free return visit for earlier work." : ""} You're ${s.minute > 15 * 60 ? "near the end of the day" : next ? "due at another job after this" : "done with today's list after this"}. ${moment} ${habit}`,
        options: [
          { id: "thorough", label: "Write proper notes and take photos" },
          { id: "minimal", label: "Type one quick line" },
          { id: "skip", label: "Close the job now and leave the notes for later" },
        ],
        fields: [{ name: "notes", hint: "the job notes you type (as you would really type them)" }],
      });
  const noteText = close.choice === "minimal" ? close.fields.notes.slice(0, 200) : close.fields.notes;
  j.notes = noteText;
  j.status = "completed";
  if (!later) {
    j.endTick = s.t;
    p.status = "available";
    p.currentJobId = undefined;
    fieldState(p).readyTick = s.t;
  }
  const fj = fsmJob(s, j.id);
  if (fj) {
    fj.status = "Completed";
    fj.completedOn = s.now;
    fj.photos.push(...(JSON.parse(close.fields.photos) as string[]));
    if (noteText) fj.notes.push({ by: (later?.by ?? p).id, on: s.now, text: noteText });
    // the invoice, as typed on the tablet (sometimes a wrong code)
    const inv = s.stores.fsm.invoices;
    const invId = `inv_${++s.stores.fsm.invSeq}`;
    const typed = invoiceItems.map(i =>
      r.chance(0.04 * (1 - p.cfg.traits.diligence)) ? { ...i, code: r.pick(PRICEBOOK).code } : i,
    );
    const paidOnSite = !later && j.chargedPrice > 0 && r.chance(CARD_SHARE);
    inv.set(invId, {
      id: invId,
      jobId: fj.id,
      customerId: fj.customerId,
      items: typed,
      discount,
      discountNote,
      total: j.chargedPrice,
      balance: paidOnSite ? 0 : j.chargedPrice,
      status: j.chargedPrice === 0 ? "Paid" : paidOnSite ? "Paid" : "Draft",
      createdOn: s.now,
      paidOn: paidOnSite ? s.now : undefined,
      payments: paidOnSite ? [{ on: s.now, amount: j.chargedPrice, method: "card" }] : [],
    });
    fj.invoiceId = invId;
    Fin.recordJobRevenue(s, j, paidOnSite, r);
    if (j.quotedItems?.length && !j.quotedOnly) openQuote(s, j, j.quotedItems);
  }
  // money: contractor share
  if (p.cfg.role === "contractor")
    s.ledger.contractorCost += Math.round(j.chargedPrice * CONTRACTOR_PAY_SHARE) + (j.callbackOfJobId ? 90 : 0);
  s.ledger.partsCost += j.partsCost;
  // satisfaction & loyalty
  const lateMin = Math.max(0, (j.arriveTick! - j.windowEndTick) * TICK_MIN);
  j.customerSatisfaction = Math.max(
    0,
    Math.min(
      1,
      0.78 +
        0.15 * p.cfg.traits.customerSkill +
        (j.omwSent ? 0.04 : 0) -
        lateMin / (j.omwSent ? 400 : 240) -
        (j.callbackOfJobId ? 0.2 : 0) -
        (j.declinedWork && !j.priceOnly ? 0.1 : 0) -
        (j.afterHours && !j.toldRate && j.chargedPrice > 0 ? 0.06 : 0) + // the night price came as a surprise
        (j.discountTruth > 0 ? 0.05 : 0),
    ),
  );
  c.loyalty = Math.min(1, c.loyalty * 0.8 + j.customerSatisfaction * 0.2);
  if (c.id === PM_ID) s.pm.satisfaction += j.callbackOfJobId ? -0.07 : 0.007;
  if (j.willCallback) {
    s.scheduledCallbacks.push({ day: s.day + r.int(2, 12), jobId: j.id });
  }
  await maybeReview(s, j, c);
  {
    // how it went, as far as they can tell
    const took = (j.endTick! - j.startTick!) * TICK_MIN,
      usual = items.reduce((a, i) => a + i.hours * 60, 0),
      off = Math.round((took - usual) / 15) * 15,
      mood = j.customerSatisfaction! > 0.8 ? "happy" : j.customerSatisfaction! > 0.6 ? "fine with it" : "not thrilled";
    saw(
      s,
      p.id,
      [
        later &&
          `#${fj?.number} was down as unfinished by mistake. ${later.by.cfg.name.split(" ")[0]} put that right, and it's billed now.`,
        `You finished #${fj?.number} at ${c.name}'s (${(j.symptom ?? j.category.replace("_", " ")).replace(/\byou fixed\b/, "we fixed")}).`,
        j.quotedOnly
          ? "You quoted it and are coming back to do the work."
          : j.priceOnly
            ? `You gave them a price for ${(j.quotedItems ?? []).map(q => priceItem(q).name.toLowerCase()).join(" and ") || "the work"}, as booked, and only charged the visit.`
            : j.declinedWork
              ? `They wanted to think about ${(j.quotedItems ?? []).map(q => priceItem(q).name.toLowerCase()).join(" and ")}, so you only charged the visit.`
              : j.onlyCheck
                ? `You looked it over. ${allFine(s, j)}`
                : `${j.finishes ? doneAsBooked(s, j) : `Work done: ${workOf(j).toLowerCase()}. ${fitted(s, j)}`} It took ${took} minutes${off > 0 ? `, about ${off} longer than usual` : ""}.`,
        j.supplyRun && "You had to leave to get a part.",
        j.callbackOfJobId
          ? "It was a free return visit, the earlier fix hadn't held."
          : j.finishes
            ? "Finishing our own work isn't charged."
            : j.chargedPrice > 0 &&
              `You charged $${j.chargedPrice}${j.discountReason === "haggle" ? `, $${j.discountTruth} off because they pushed back on the price` : j.asksForLess ? "; they asked for less and you held the price" : ""}.`,
        close.choice === "thorough"
          ? "You wrote it up properly."
          : close.choice === "minimal"
            ? "You typed one quick line of notes."
            : close.choice === "skip" && "You left the notes for later.",
        lateMin > 0 && `You'd been ${lateMin} minutes late.`,
        `The customer was ${mood}.`,
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  if (j.helper)
    saw(
      s,
      j.helper,
      `${stamp(j.startTick!).slice(11, 16)} to ${stamp(j.endTick!).slice(11, 16)}: you helped ${p.cfg.name.split(" ")[0]} with #${fsmJob(s, j.id)?.number} at ${c.name.split(" (")[0]}'s. ${j.onlyCheck ? "It was a check." : j.priceOnly || j.declinedWork || j.quotedOnly ? "The customer got a price, and nothing was repaired." : j.finishes ? `The booking: ${toDo(s, j)}.` : `The work: ${workOf(j)}.`}`,
    );
  s.log("job.completed", {
    job: j.id,
    tech: p.id,
    charged: j.chargedPrice,
    list: j.listPrice,
    labor: j.laborMin,
    callback: j.willCallback,
  });
}

const returnsFor = (s: Sim, j: JobTruth) => [...s.jobs.values()].filter(x => x.followUpOf === j.id);

/** They leave before it's done. The customer waits, and it goes back on the board. */
export function dropJob(s: Sim, p: Person, why: string): string {
  const j = s.jobs.get(p.currentJobId!)!,
    n = fsmJob(s, j.id)?.number,
    c = s.customers.get(j.customerId)!;
  noteCame(s, j, p.id);
  offRoute(s, p.id, j.id);
  // the rest of a trip for a part isn't made
  if (j.supplyRun) s.stores.fleet.trips = s.stores.fleet.trips.filter(x => x.driver !== p.id || x.end <= s.now);
  p.status = "available";
  p.currentJobId = undefined;
  fieldState(p).readyTick = s.t;
  // whoever goes next starts over, so nothing this visit came to may stay on it
  for (const x of returnsFor(s, j)) if (x.status === "booked") cancel(s, x, "the first visit was left unfinished");
  j.departTick = j.arriveTick = j.startTick = j.endTick = undefined;
  j.supplyRun = j.quotedOnly = j.declinedWork = j.asksForLess = j.quotedItems = j.helper = j.omwSent = undefined;
  j.priceItemCodes = [];
  j.partsCost = j.laborMin = 0;
  j.willCallback = false;
  j.onHold = j.heldOn = j.workIn = undefined;
  const before = j.nobodyCame;
  // whoever began it goes back if they're free about as soon as anyone
  const other = openingFrom(s, j, s.day + 1),
    own = findSlot(s, j.category, "soon", tickAt(s.day + 1, 6), 10, p.id);
  rescheduleToNextDay(s, j, `left unfinished: ${why}`, own && other && own.day <= other.day + 1 ? own : other);
  j.nobodyCame = before; // somebody did come
  return `You left #${n} at ${c.name}'s unfinished. ${(j.status as string) === "canceled" ? "There was no time to come back, so it's canceled." : `It's back on the board for ${dayAndTime(j.windowStartTick)}.`}`;
}

/** What there is to see on a return visit when the first one was done without knowing how. An ordinary one shows what gave out, not why. */
function whatCameBack(s: Sim, j: JobTruth): string[] | undefined {
  const first = j.callbackOfJobId ? s.jobs.get(j.callbackOfJobId) : undefined,
    by = s.people.get(first?.flawBy ?? first?.assignedTo ?? ""),
    gap = by?.cfg.untrained;
  if (
    !first ||
    !gap ||
    !first.priceItemCodes.some(c => gap.codes.includes(c)) ||
    (by.trainedOnDay !== undefined && by.trainedOnDay <= dayOf(first.startTick!))
  )
    return;
  const seen = j.foundCause ? gap.comesBack.checked : gap.comesBack.ordinary;
  return first.flaw === undefined ? seen : [seen[first.flaw]!];
}
const flawOf = (s: Sim, j: JobTruth) => s.person(j.flawBy!).cfg.untrained!.comesBack.checked[j.flaw!]!;
/** What went into the house, as whoever did the work knows it. */
function partsIn(s: Sim, j: JobTruth): string[] {
  if (j.finishes) return j.alreadyThere ? [] : [`what was booked: ${toDo(s, j)}`];
  const flaw = j.flaw === undefined ? undefined : flawOf(s, j),
    parts = j.priceItemCodes.flatMap(code => {
      const f = FITTED[code];
      return !f ? [] : typeof f === "string" ? [f] : [f.find(([when]) => when.test(j.found ?? ""))![1]];
    }),
    // an install without its expansion tank is told as what did go in
    went = /no expansion tank/.test(flaw ?? "") ? parts.map(x => x.replace(", expansion tank", "")) : parts;
  return went;
}
const fitted = (s: Sim, j: JobTruth) => {
  const went = partsIn(s, j);
  return went.length ? `You fitted: ${went.join("; ")}.` : "Nothing new was fitted.";
};
/** What a photo of a job shows: what we've put in there up to now, whatever anyone says about it. */
export function inThePhoto(s: Sim, j: JobTruth): string {
  const earlier = s.jobs.get(j.finishes ?? "") ?? j,
    root = workBehind(s, earlier),
    ours = (x: JobTruth) => {
      const back = s.jobs.get(x.finishes ?? "") ?? x;
      return back === root || firstVisit(s, back) === root;
    },
    went = [...s.jobs.values()]
      .filter(x => x.status === "completed" && !x.quotedOnly && !x.declinedWork && !x.onlyCheck && ours(x))
      .flatMap(x => partsIn(s, x));
  return went.length
    ? `the work as it stands, with ${went.join("; ")}`
    : "the place as it is, with nothing new fitted by us on this job";
}

/** What anyone standing there can see of our work, and what they'd see if they looked at one part of it. */
export function atThatHouse(s: Sim, customerId: string): string {
  const done = [...s.jobs.values()].filter(j => j.customerId === customerId && j.status === "completed"),
    roots = [
      ...new Set(done.map(j => firstVisit(s, s.jobs.get(j.finishes ?? "") ?? j) ?? s.jobs.get(j.finishes ?? "") ?? j)),
    ],
    seen = [...new Set(roots.map(j => inThePhoto(s, j)))],
    parts = roots.filter(j => gapOpen(s, j)).map(j => s.person(j.flawBy!).cfg.untrained!.comesBack.looks[j.flaw!]!);
  return `What can be seen there: ${seen.join("; ") || "the customer's own plumbing, with nothing of ours"}.${parts.length ? ` Only someone who looks at that very part would see, so say it only if they're looking at it: ${parts.join("; ")}.` : ""}`;
}

/** What's wrong there, matching the work that gets done and everything the customer reported. */
function whatIsThere(r: ReturnType<Sim["rng"]>, j: JobTruth, first?: JobTruth, cameBack?: string[]): string {
  return r.pick(cameBack ?? findings(j.category, j.priceItemCodes, `${first?.symptom ?? ""} ${j.symptom ?? ""}`));
}
export function findings(category: string, codes: string[], said: string): string[] {
  const drains = new Set(
      said
        .match(/kitchen( sink)?|sink|toilet|tub|shower|floor drain/gi)
        ?.map(x => x.toLowerCase().replace(/^kitchen$/, "kitchen sink")),
    ),
    unlit = /pilot|no hot/i.test(said);
  const found: Record<string, string[]> = {
    "DR-100":
      drains.size > 1
        ? [`clog in the branch line that the ${[...drains].join(" and ")} share`]
        : /tub/i.test(said)
          ? ["hair clog in tub drain"]
          : /kitchen/i.test(said)
            ? ["grease buildup in kitchen line"]
            : ["soft clog in branch line"],
    "DR-200": [
      "roots at cleanout ~40ft",
      ...(/root/i.test(said) ? [] : ["main line clogged with wipes and grease"]),
    ].map(
      x =>
        `${x}${codes.includes("CAM-100") ? "; on camera the rest of the line is sound" : drains.size ? ", backing up into the house" : ""}`,
    ),
    "DR-300": ["root intrusion in sewer line", ...(/root/i.test(said) ? [] : ["heavy grease and scale in sewer line"])],
    "CAM-100": ["belly in line at 55ft", "roots at a joint, line otherwise sound"],
    "LK-100": /meter/i.test(said)
      ? ["loose union at the water meter"]
      : ["corroded copper elbow", "loose compression fitting", "pinhole in 1/2in line"],
    "LK-200": /meter|under .*sink/i.test(said)
      ? [
          "pinhole in the copper where it goes into the wall",
          "failed joint just inside the wall, running out along the pipe",
        ]
      : ["pinhole in copper behind the wall", "failed joint inside the wall"],
    "TL-100": /rocking|\bbase\b|wax ring|flange/i.test(said)
      ? ["worn wax ring and loose bolts at the base, and a worn flapper"]
      : /flush/i.test(said)
        ? ["flapper worn and off its chain, so it doesn't flush", "fill valve failed, so the tank stays empty"]
        : ["flapper worn", "fill valve failed"],
    "TL-200": /running/i.test(said)
      ? ["tank cracked at the flush valve, so it never stops filling"]
      : /flush/i.test(said)
        ? ["bowl cracked and blocked inside, not worth rebuilding"]
        : /rocking|leak/i.test(said)
          ? ["flange broken and base cracked", "bowl cracked at the base, so it rocks and leaks, not worth rebuilding"]
          : ["flange broken and base cracked", "bowl cracked, not worth rebuilding"],
    "FX-100": /shower/i.test(said)
      ? ["shower valve cartridge worn"]
      : /pressure/i.test(said)
        ? ["faucet and its supply lines choked with scale, which held the pressure down"]
        : ["old faucet corroded and dripping"],
    "FX-200": ["disposal motor seized"],
    "WH-100": unlit
      ? ["thermocouple bad"]
      : /rusty/i.test(said)
        ? ["anode gone, sediment in tank"]
        : ["relief valve leaking down the side of the tank"],
    "WH-500": unlit
      ? ["tank rusted through and dripping on the burner, so it doesn't stay lit"]
      : /rusty/i.test(said)
        ? ["tank rusted through"]
        : ["tank leaking at seam", "tank rusted through"],
    "WH-600": ["the trouble comes from an old tank at end of life, customer chose tankless"],
    "FP-100": /burst/i.test(said)
      ? ["line on exterior wall froze and pushed a joint loose, which holds again now that it's thawed and tightened"]
      : ["line on exterior wall froze"],
    "FP-200": ["split in frozen copper line"],
    "GS-100": /dryer/i.test(said)
      ? ["there's a gas line for the dryer already, with a leaking flex connector"]
      : /tagged/i.test(said)
        ? ["leak at the boiler's flex connector, which is what it was tagged for"]
        : ["leak at flex connector"],
    "GS-200": ["no gas line at the appliance"],
    "MT-100": ["annual inspection, no problems found"],
    // what a service call can settle on the spot, by hand
    "SV-100": /pressure/i.test(said)
      ? ["pressure regulator set too low, nothing wrong with it otherwise"]
      : /bang/i.test(said)
        ? ["pipes banging because the pressure regulator was set too high, nothing wrong with it otherwise"]
        : ["loose pipe strap knocking in the wall, within reach from the basement"],
  };
  if (category === "diagnostic" && /pressure|bang|noise/i.test(said))
    found["LK-100"] = [
      /bang/i.test(said)
        ? "pipe loose and knocking at a leaking joint"
        : /noise/i.test(said)
          ? "pinhole leak hissing in the wall"
          : "pinhole leak in the supply line",
    ];
  return found[mainItem(codes)] ?? ["see invoice"];
}
/** Whether what was found and done takes care of everything the customer reported. What customers usually report always is, by the
 *  findings above. Anything put in other words is compared by a reader. */
async function settlesIt(s: Sim, j: JobTruth): Promise<boolean> {
  if (j.finishes || !j.found) return false;
  const first = firstVisit(s, j),
    plain = (x?: string) => (x ?? "").replace(/^Renee from Halsey PM: unit \S+ — /, "").trim(),
    usual = (x: JobTruth) => !x.symptom || GISTS[x.category]?.includes(plain(x.symptom)),
    again = /^the [\w ]+ you fixed is acting up again$/.test(plain(j.symptom));
  if (first ? (again || !j.symptom) && (usual(first) || !!whatCameBack(s, j)) : usual(j)) return true;
  return s.askOnce(
    "reader",
    "You compare what a customer reported with what a plumber found and did about it. Go by the meaning, not the exact words. Answer with only a JSON object.",
    `The customer reported: "${plain(j.symptom)}"${first?.symptom ? `, after an earlier visit for "${plain(first.symptom)}"` : ""}.\nWhat was found: ${j.found}.\nThe work done: ${workOf(j)}.\n\nWould a customer agree that this deals with everything they reported? Something that was reported and that the finding doesn't touch counts as not dealt with. Answer with only {"everything": <true or false>}`,
    t => {
      const a = readJson<{ everything?: unknown }>(t);
      if (typeof a.everything !== "boolean") throw new Error("true or false");
      return a.everything;
    },
  );
}
/** The work of a visit that isn't only a price or a look: a service call that settles something says what was done by hand. */
const workOf = (j: JobTruth) =>
  j.priceItemCodes.some(c => c !== "SV-100")
    ? // the pricebook has one line for these drains, and what was cleared is what was clogged
      workNames(j.priceItemCodes).replace(priceItem("DR-100").name, x =>
        /branch line/.test(j.found ?? "") ? `${x}, with the clog in the branch line cleared` : x,
      )
    : `${workNames(j.priceItemCodes)}: ${/strap/.test(j.found ?? "") ? "tightening the pipe strap" : "adjusting the pressure regulator"}`;
const workNames = (codes: string[]) => codes.map(c => priceItem(c).name).join(" + ");

const TRIP_FOR_PART =
  " It needs a part that isn't on the van. The trip to the supply house for it is made as part of this visit, so you don't need to do anything for it.";
/** What someone at a customer's knows about the work while they're at it. */
/** Every water heater in town runs on gas. It goes without saying until someone here asks which kind a heater is. */
export const GAS_OR_ELECTRIC =
  /\bgas\b[^.?!]{0,25}\bor\b[^.?!]{0,25}\belectric|\belectric\b[^.?!]{0,25}\bor\b[^.?!]{0,25}\bgas\b|\bgas\s?\/\s?electric/i;
function readsLabel(s: Sim, j: JobTruth): string {
  if (j.category !== "water_heater") return "";
  const asked = [
    ...s.stores.chat.messages.map(x => x.text),
    ...s.stores.handbook.map(x => x.text),
    ...s.stores.sms.map(x => x.text),
    ...(fsmJob(s, j.id)?.notes ?? []).map(x => x.text),
  ].some(x => GAS_OR_ELECTRIC.test(x));
  return asked ? " You've read the label on the tank: it's a gas water heater." : "";
}
export const atWork = (s: Sim, j: JobTruth): string => atHand(s, j) + readsLabel(s, j);
function atHand(s: Sim, j: JobTruth): string {
  if (j.workIn) return cameToTest(j);
  if (j.finishes)
    return j.alreadyThere
      ? `You're there to finish earlier work of ours. The booking says: ${toDo(s, j)}. It's already there from the earlier job, so there's nothing to add.`
      : `You're there to finish earlier work of ours, and you're doing what the booking says: ${toDo(s, j)}. It isn't charged.${j.supplyRun ? TRIP_FOR_PART : ""}`;
  if (j.onlyCheck) return "You're looking over everything named in the booking.";
  if (j.quotedOnly)
    return `They've agreed to ${(j.quotedItems ?? []).map(agreed).join(" + ") || "the work"}, but there isn't enough of the day left to finish it, so you're coming back for it.`;
  if (j.priceOnly)
    return `You're there to give them a price, for ${workNames(j.quotedItems ?? []) || "the repair"}. No work gets done on this visit.`;
  if (j.declinedWork)
    return `You've quoted ${workNames(j.quotedItems ?? []) || "the repair"}. The customer hasn't said yes yet, so you're not repairing anything today.`;
  if (j.callbackOfJobId)
    return `The earlier work hasn't held, and you're putting that right now, at no charge: ${workOf(j)}.`;
  return `You've seen what's wrong: ${j.found}. The customer has said yes, and you're doing the work now: ${workOf(j)}.${j.supplyRun ? TRIP_FOR_PART : ""}`;
}

/** What the tech found and did, matching the work billed and what the customer reported. */
function templateNotes(s: Sim, r: ReturnType<Sim["rng"]>, j: JobTruth, booked: string): string {
  if (j.onlyCheck)
    return `Checked what was booked (${booked.replace(/\.$/, "")}). ${allFine(s, j)} Nothing needed fixing`;
  if (j.finishes)
    return j.alreadyThere
      ? `Booked to: ${booked.replace(/\.$/, "")}. It was already there from the earlier job, nothing to add`
      : `Finished earlier work of ours. Done: ${booked.replace(/\.$/, "")}`;
  if (j.quotedOnly)
    return `Agreed on ${(j.quotedItems ?? []).map(agreed).join(" + ") || "the work"}, but there isn't enough of the day left to finish it. Coming back`;
  if (j.priceOnly)
    return `Looked at it and gave them a price for ${workNames(j.quotedItems ?? []) || "the repair"}. No work was done on this visit`;
  if (j.declinedWork)
    return `Diagnosed it and quoted ${(j.quotedItems ?? []).map(c => priceItem(c).name).join(" + ") || "the repair"}. The customer hasn't said yes yet, so nothing was repaired`;
  return `${j.callbackOfJobId ? "The earlier work hadn't held: " : ""}${j.found}. ${workOf(j)}. ${r.chance(0.4) ? "tested ok, no leaks." : ""} ${r.chance(0.2) ? "recommend replacing shutoffs." : ""}`.trim();
}
export function scheduleAfterHours(s: Sim, j: JobTruth) {
  const p = s.person(j.assignedTo!),
    route = s.routes.get(p.id) ?? [];
  if (!route.includes(j.id)) route.push(j.id);
  s.routes.set(p.id, route);
  if (p.status === "off") {
    p.status = "available";
    p.x = 3.5;
    p.y = 9.5;
    fieldState(p).readyTick = s.t + 2;
  }
}
