// Booking and dispatch. What happens on a visit is in field.ts.
import type { Sim } from "./sim.js";
import type { CustomerTruth, JobTruth, Person } from "../types.js";
import { type Shift, FUEL_PER_GALLON, KINDS_MEAN } from "../config.js";
import {
  dayAndTime,
  tickAt,
  minToTicks,
  stamp,
  dowOfDay,
  dayOf,
  minuteOfDay,
  TICK_MIN,
  TICKS_PER_DAY,
} from "../time.js";
import { SHOP, roadMiles, type Place } from "../world/geo.js";
import { PM_ID } from "../world/customers.js";
import type { FsmJob } from "../systems/stores.js";
import { first, knows, saw } from "../minds/mind.js";
import { duty, employed, isCovering, isField, runsJobs, staff, worksOn } from "../people/staffing.js";

const HOMES = new Map<string, { x: number; y: number }>();
export function homeOf(s: Sim, p: Person) {
  let h = HOMES.get(`${s.seed}:${p.id}`);
  if (!h) {
    const r = s.rng(`home:${p.id}`);
    h = { x: r.float(2, 20), y: r.float(3, 15) };
    HOMES.set(`${s.seed}:${p.id}`, h);
  }
  return h;
}

export const EST_MIN: Record<string, number> = {
  maintenance: 60,
  drain: 85,
  leak: 115,
  toilet: 75,
  fixture: 85,
  water_heater: 170,
  frozen_pipe: 115,
  sewer: 150,
  gas: 150,
  diagnostic: 70,
};
/** What the office books that kind of job for: its own figure if it has set one. */
export const bookedMin = (s: Sim, cat: string) => s.stores.policy.job_minutes[cat] ?? EST_MIN[cat];
/** Until when a visit fills someone's board. The arrival window, or longer when the office has set how long that kind takes. */
const fillsUntil = (s: Sim, cat: string, from: number, windowEnd: number) =>
  Math.max(windowEnd, from + Math.ceil((s.stores.policy.job_minutes[cat] ?? 0) / TICK_MIN));
/** What the office keeps free that day and hasn't let go of yet. */
export const heldOn = (s: Sim, day: number) =>
  s.stores.holds.filter(
    h => h.day === day && !(h.release !== undefined && (s.day > day || (s.day === day && s.minute >= h.release))),
  );
const heldFor = (s: Sim, id: string, day: number, hour: number) =>
  heldOn(s, day).find(h => h.who === id && h.hour === hour);
const WINDOWS: [number, number][] = [
  [8, 10],
  [10, 12],
  [12, 14],
  [14, 16],
  [16, 18],
];

/** Arrival windows that fit someone's hours: half an hour to load the van, an hour left at the end. */
export const windowsFor = (p: { cfg: { shift: Shift } }) =>
  WINDOWS.filter(([a]) => a >= p.cfg.shift.start + 0.5 && a < p.cfg.shift.end - 1);
const DAY_CAPACITY_MIN = 380,
  USUAL_SHIFT = 8.5;

/** A second pair of hands: fetching, holding, cleaning up while the other person works. The office books them more. */
export const HELP = 0.25;
const BU: Record<string, string> = {
  maintenance: "Memberships",
  drain: "Drain",
  sewer: "Drain",
  leak: "Plumbing Service",
  toilet: "Plumbing Service",
  fixture: "Plumbing Service",
  water_heater: "Water Heaters",
  frozen_pipe: "Plumbing Service",
  gas: "Gas",
  diagnostic: "Plumbing Service",
};

export function canDo(p: Person, cat: string) {
  return p.cfg.canDo.includes(cat);
}
/** Why nobody can put a job on this person, if the owner or the office has said so. */
export const offJobs = (s: Sim, p: Person): string | undefined => {
  const off = s.offJobs.get(p.id);
  return (
    off &&
    `${s.people.get(off.by)?.cfg.name.split(" ")[0] ?? off.by} has ${p.cfg.name} down as ${off.along ? "only going along on someone else's jobs, not taking any alone" : "not taking jobs"} until further notice`
  );
};
export function isAvailableOnDay(s: Sim, p: Person, day: number): boolean {
  if (s.offJobs.has(p.id)) return false;
  if (!worksOn(p, day)) return false;
  return !p.cfg.truckId || !!vanOn(s, p, day);
}
/** Is this van at the repair shop that day? */
export const inShop = (s: Sim, id: string, day = s.day) => {
  const t = s.trucks.get(id)!;
  return t.inShopUntilDay !== undefined && day >= (t.inShopFromDay ?? 0) && day <= t.inShopUntilDay;
};
/** A van sets off somewhere. It's there once the trip is over. */
export function drove(s: Sim, van: string, from: Place, to: Place, until: number) {
  s.trucks.get(van)!.trip = { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, since: s.t, until };
}
/** The apprentice riding with this person right now: whoever is where they are and isn't on their own way somewhere. */
export const ridingWith = (s: Sim, lead: Person): Person | undefined =>
  staff(s).find(
    x =>
      x.cfg.ridesWith === lead.id &&
      x.status === "available" &&
      x.x === lead.x &&
      x.y === lead.y &&
      !s.minds.get(x.id)?.doing?.to,
  );
/** Whoever an apprentice is out with right now. */
export const rideOf = (s: Sim, p: Person): Person | undefined => {
  const lead = p.cfg.ridesWith ? s.people.get(p.cfg.ridesWith) : undefined;
  return lead && ridingWith(s, lead) === p ? lead : undefined;
};
/** Someone gets somewhere, with whoever rides with them. */
export function getsTo(s: Sim, p: Person, at: Place) {
  const along = ridingWith(s, p),
    mind = along && s.minds.get(along.id);
  for (const x of along ? [p, along] : [p]) Object.assign(x, { x: at.x, y: at.y });
  if (mind) mind.at = undefined;
}
/** They stop partway, because they're needed somewhere else: the trip ends where they are now. */
export function cutShort(s: Sim, p: Person) {
  const van = vanOn(s, p),
    truck = van ? s.trucks.get(van)! : undefined,
    trip = truck?.trip;
  if (!van || !truck || !trip || trip.until <= s.t) return;
  const done = (s.t - trip.since) / (trip.until - trip.since),
    part = (a: number, b: number) => Math.round((a + (b - a) * done) * 100) / 100;
  getsTo(s, p, { x: part(trip.from.x, trip.to.x), y: part(trip.from.y, trip.to.y) });
  drove(s, van, trip.from, p, s.t);
  const { trips } = s.stores.fleet,
    i = trips.map(x => x.vehicleId).lastIndexOf(van),
    last = trips[i];
  if (!last || last.end !== stamp(trip.until)) return;
  const not = last.miles * (1 - done);
  truck.odometer -= not;
  s.ledger.fuel -= (not / truck.mpg) * FUEL_PER_GALLON;
  if (!done) trips.splice(i, 1);
  else Object.assign(last, { end: s.now, endLoc: `${p.x},${p.y}`, miles: Math.round((last.miles - not) * 10) / 10 });
}
/** Someone on the way to a job turns round, because it's going to somebody else. */
export function turnBack(s: Sim, j: JobTruth, to: Person) {
  const p = s.people.get(j.assignedTo ?? "");
  if (j.status !== "traveling" || !p || p === to) return;
  cutShort(s, p);
  p.status = "available";
  p.currentJobId = undefined;
  j.status = "booked";
  j.departTick = j.arriveTick = undefined;
  saw(
    s,
    p.id,
    `#${fsmJob(s, j.id)?.number} is ${to.cfg.name.split(" ")[0]}'s now, so you've stopped on the way there.`,
  );
}
/** Where a van is right now. */
export function vanAt(s: Sim, id: string): Place & { moving: boolean } {
  const { trip } = s.trucks.get(id)!;
  if (!trip || inShop(s, id)) return { x: SHOP.x, y: SHOP.y, moving: false };
  const moving = trip.until > s.t;
  return { ...(moving ? trip.from : trip.to), moving };
}
/** It stands outside its driver's house. */
const atTheirHouse = (s: Sim, x: Person) => {
  const v = vanAt(s, x.cfg.truckId!),
    h = homeOf(s, x);
  return v.x === h.x && v.y === h.y;
};
/** The van someone drives that day: the one they chose, their own, or while that's in the shop or was left somewhere the one of a colleague who isn't working. */
export function vanOn(s: Sim, p: Person, day = s.day): string | undefined {
  const own = p.cfg.truckId,
    chosen = day === s.day ? s.vanToday.get(p.id) : undefined,
    gone = (id: string, who: Person) =>
      inShop(s, id, day) ||
      s.outOfUse.has(id) ||
      (s.leftAt.has(id) && (day === s.day || !worksOn(who, day))) || // its driver fetches it on the way in
      (day === s.day && [...s.vanToday].some(([x, van]) => x !== who.id && van === id));
  if (chosen === null) return undefined;
  if (chosen && !inShop(s, chosen) && !s.outOfUse.has(chosen)) return chosen;
  if (!own || !gone(own, p)) return own;
  const drivers = staff(s).filter(x => x.cfg.truckId),
    without = drivers.filter(x => gone(x.cfg.truckId!, x) && worksOn(x, day)),
    // nobody can fetch a sick colleague's from their house, and where it will be on another day isn't known yet
    spare = drivers.filter(
      x =>
        !gone(x.cfg.truckId!, x) && !worksOn(x, day) && !(x.sickDays.has(day) && (day !== s.day || atTheirHouse(s, x))),
    );
  return spare[without.indexOf(p)]?.cfg.truckId;
}
/** Whoever else has that van today. */
const hasVan = (s: Sim, p: Person, id: string) =>
  staff(s).find(x => x !== p && worksOn(x, s.day) && vanOn(s, x) === id);
/** Why they can't get into that van here and now, if they can't. */
function cantTake(s: Sim, p: Person, id: string): string | undefined {
  const at = vanAt(s, id),
    has = hasVan(s, p, id);
  if (inShop(s, id)) return `${id} is at the repair shop`;
  if (s.outOfUse.has(id)) return `${id} is out of use until the owner or the office puts it back in use`;
  if (at.moving || at.x !== p.x || at.y !== p.y)
    return `${id} isn't where you are: ${at.moving ? "it's on the road" : `it stands at ${vanPlace(s, id)}`}`;
  if (has && has.cfg.role !== "owner") return `${id} is ${first(has)}'s today`;
}
/** For someone without a van: the ones that stand right there and that they can take. */
export function vansHere(s: Sim, p: Person): string {
  const ids = [...s.trucks.keys()].filter(id => !cantTake(s, p, id));
  if (!ids.length) return "";
  const named = ids.map(id => {
    const has = hasVan(s, p, id);
    return has ? `${id} (${first(has)}'s)` : id;
  });
  return `${named.join(" and ")} ${ids.length > 1 ? "stand" : "stands"} right here with the keys inside, and you can take ${ids.length > 1 ? "one" : "it"} yourself: {"tool": "take_van", "van": "${ids[0]}"}`;
}
/** For whoever has a van: a colleague standing right there who has jobs and no van to go in. */
export function withoutVanHere(s: Sim, p: Person): string {
  const van = vanOn(s, p),
    at = van ? vanAt(s, van) : undefined;
  if (!at || at.moving || at.x !== p.x || at.y !== p.y) return "";
  const who = staff(s).filter(
    x => x !== p && !!x.cfg.truckId && x.status === "available" && worksOn(x, s.day) && !vanOn(s, x),
  );
  const here = who.filter(x => x.x === p.x && x.y === p.y && (s.routes.get(x.id) ?? []).length > 0);
  return here.length
    ? `${here.map(first).join(" and ")} ${here.length > 1 ? "are" : "is"} here too, with jobs to go to and no van. You have ${van}. To let someone else have it today: {"tool": "take_van", "van": "none"}. The keys stay inside, and they take it themselves.\n\n`
    : "";
}
/** Someone gets into a van that stands where they are. Says why not, if they can't. */
export function takeVan(s: Sim, p: Person, id: string): string | undefined {
  if (!s.trucks.has(id)) return `there's no van ${id}`;
  if (vanOn(s, p) === id) return;
  const wrong = cantTake(s, p, id),
    has = hasVan(s, p, id);
  if (wrong) return wrong;
  if (has) {
    s.vanToday.set(has.id, null);
    saw(s, has.id, `${first(p)} took ${id}, so you're without a van until it's back.`);
  }
  if (p.cfg.truckId === id) s.vanToday.delete(p.id);
  else s.vanToday.set(p.id, id);
  s.leftAt.delete(id);
}
/** A van that stands at a customer's and has to be fetched: their own, or one that somebody left there. */
export const vanToFetch = (s: Sim, p: Person, there: Place) =>
  [...s.trucks.keys()].find(id => {
    const at = vanAt(s, id);
    return !at.moving && at.x === there.x && at.y === there.y && (id === p.cfg.truckId || s.leftAt.has(id));
  });
/** Whoever drove it is on foot now, and it stands where it is. */
export function withoutVan(s: Sim, id: string) {
  for (const x of staff(s)) if (worksOn(x, s.day) && vanOn(s, x) === id) s.vanToday.set(x.id, null);
}
/** Where the van someone has with them goes at the end of their day: their house, or the shop if a colleague needs it. */
export const vanHome = (s: Sim, p: Person): Place => (leavesVan(s, p) ? SHOP : homeOf(s, p));
/** At the end of the day a van stays out only if nobody has it with them. Anyone else's is at the shop or their house. */
export function vansLeft(s: Sim) {
  for (const x of staff(s)) {
    const id = x.cfg.truckId;
    if (!id || inShop(s, id) || !(s.stayPut.has(x.id) || s.vanToday.has(x.id) || s.outOfUse.has(id))) continue;
    const at = vanAt(s, id);
    if ((at.x === SHOP.x && at.y === SHOP.y) || atTheirHouse(s, x)) continue;
    const has = !s.inHistory && !s.outOfUse.has(id) && staff(s).find(p => worksOn(p, s.day) && vanOn(s, p) === id);
    if (has) drove(s, id, at, vanHome(s, has), s.t);
    else s.leftAt.add(id);
  }
}
/** Where a van stands, in words. */
export function vanPlace(s: Sim, id: string): string {
  const at = vanAt(s, id),
    c = [...s.customers.values()].find(c => c.x === at.x && c.y === at.y);
  return at.x === SHOP.x && at.y === SHOP.y ? "the shop" : c ? c.address.split(/ ?[,;(]/)[0]! : "where it was left";
}
/** Does a colleague need this person's van on the next working day, or is it borrowed itself? Then it stays at the shop overnight. */
export function leavesVan(s: Sim, p: Person): boolean {
  const van = vanOn(s, p);
  let next = s.day + 1;
  while (dowOfDay(next) > 4) next++;
  return van !== p.cfg.truckId || staff(s).some(x => x !== p && worksOn(x, next) && !!van && vanOn(s, x, next) === van);
}
const notThatDay = (s: Sim, p: Person, day: number, name: string) =>
  offJobs(s, p) ??
  (worksOn(p, day) ? `${name} has no van that day and there's no spare` : `${name} isn't working that day`);
export function bookingPool(s: Sim): Person[] {
  return [...s.people.values()].filter(p => employed(p) && runsJobs(p));
}
function capacityFor(s: Sim, p: Person) {
  if (p.cfg.role === "owner") return 240;
  const helped = [...s.people.values()].some(x => x.cfg.ridesWith === p.id && employed(x));
  return ((DAY_CAPACITY_MIN * (p.cfg.shift.end - p.cfg.shift.start)) / USUAL_SHIFT) * (helped ? 1 / (1 - HELP) : 1);
}
function plannedMin(s: Sim, personId: string, day: number): number {
  let m = 0;
  for (const j of s.jobs.values())
    if (j.assignedTo === personId && dayOf(j.windowStartTick) === day && !["canceled"].includes(j.status))
      m += bookedMin(s, j.category) + 30;
  return m;
}

/** The jobs someone already has at that time. */
const overlapping = (s: Sim, id: string, from: number, to: number) =>
  [...s.jobs.values()].filter(
    j =>
      j.assignedTo === id &&
      !["completed", "canceled"].includes(j.status) &&
      j.windowStartTick < to &&
      from < fillsUntil(s, j.category, j.windowStartTick, j.windowEndTick),
  );
export interface Slot {
  day: number;
  startTick: number;
  endTick: number;
  techId: string;
  asap: boolean;
}

/** An urgent job can go to them for right away, at this hour of today. */
const canGoNow = (s: Sim, p: Person, h: number) =>
  h >= p.cfg.shift.start - 1 && h < p.cfg.shift.end - 1 && !wentHome(s, p);
/** They've been in today and have clocked out. */
const wentHome = (s: Sim, p: Person) =>
  p.status === "off" && p.clockOutTick !== undefined && dayOf(p.clockOutTick) === s.day;
/** What someone doesn't do, with what they do, so nobody takes it for more than it is. */
export const doesNot = (p: Person, cat: string, name = p.cfg.name) => {
  const words = (c: string) => c.replace("_", " ");
  return `${name} doesn't do ${words(cat)} jobs${p.cfg.canDo.length ? `; the kinds they do are ${p.cfg.canDo.map(words).join(", ")}` : ""}${["gas", "water_heater"].includes(cat) ? `. ${KINDS_MEAN}` : ""}`;
};
const taken = (s: Sim, id: string, from: number, to: number) => overlapping(s, id, from, to).length > 0;

/** earliest slot with capacity; owner only takes gas and water-heater work or overflow */
export function findSlot(
  s: Sim,
  cat: string,
  urgency: JobTruth["urgency"],
  fromTick: number,
  maxDays = 10,
  prefer?: string,
  near?: { x: number; y: number },
  /** booked without looking at who already has a job then */ fromMemory = false,
  /** the office named them, so it's their call how full today gets */ named = false,
): Slot | undefined {
  const all = bookingPool(s).filter(p => canDo(p, cat));
  const pool = prefer && all.some(p => p.id === prefer) ? all.filter(p => p.id === prefer) : all;
  const need = bookedMin(s, cat) + 30;
  const startDay = dayOf(fromTick);
  for (let d = startDay; d <= startDay + maxDays && d < s.days + 10; d++) {
    if (dowOfDay(d) >= 5) continue;
    const avail = pool.filter(
      p => isAvailableOnDay(s, p, d) && (p.id === prefer || !(d === s.day && s.stayPut.has(p.id))),
    );
    const soon = d === startDay ? minuteOfDay(fromTick) / 60 : undefined;
    const kept = (p: Person, hour: number) => {
      const h = heldFor(s, p.id, d, hour);
      return h && !(h.forUrgent && urgency === "emergency");
    };
    const open = (p: Person) =>
      windowsFor(p).filter(
        ([a, b]) =>
          (soon === undefined || a * 60 >= soon * 60 + 75) &&
          (fromMemory ||
            (!taken(s, p.id, tickAt(d, a), fillsUntil(s, cat, tickAt(d, a), tickAt(d, b))) && !kept(p, a))),
      );
    // an emergency goes right away to someone at work, if their day has room for it
    const now = (p: Person) => urgency === "emergency" && soon !== undefined && canGoNow(s, p, soon);
    const fits = (p: Person) => now(p) || open(p).length > 0;
    const ranked = avail
      .filter(fits)
      .map(p => ({
        p,
        free:
          capacityFor(s, p) -
          plannedMin(s, p.id, d) -
          (p.cfg.role === "owner" && !["gas", "water_heater"].includes(cat) ? 120 : 0),
      }))
      .filter(x => x.free >= need || (named && x.p.id === prefer && d === s.day))
      .sort((a, b) => b.free - a.free);
    if (!ranked.length) continue;
    let tech = ranked[0].p;
    // dispatch books by geography most of the time: the tech already working nearby that day (or, for an
    // emergency, the one physically closest right now). Otherwise whoever has the emptiest board.
    if (near && s.rng(`geo:${cat}:${fromTick}:${near.x}`).chance(0.8)) {
      const distFor = (p: Person) => {
        if (d === startDay && urgency === "emergency") return roadMiles(p.x, p.y, near.x, near.y);
        const js = [...s.jobs.values()].filter(
          j => j.assignedTo === p.id && dayOf(j.windowStartTick) === d && j.status !== "canceled",
        );
        if (!js.length) return roadMiles(SHOP.x, SHOP.y, near.x, near.y) + 3;
        return Math.min(
          ...js.map(j => {
            const c = s.customers.get(j.customerId)!;
            return roadMiles(c.x, c.y, near.x, near.y);
          }),
        );
      };
      const roomy = ranked.filter(x => x.free >= need + 100);
      if (roomy.length) tech = roomy.slice().sort((a, b) => distFor(a.p) - distFor(b.p) || b.free - a.free)[0].p;
    }
    if (d === startDay) {
      if (now(tech)) {
        return {
          day: d,
          startTick: fromTick + minToTicks(30),
          endTick: fromTick + minToTicks(30 + 180),
          techId: tech.id,
          asap: true,
        };
      }
      const w = open(tech)[0];
      if (!w) continue;
      return { day: d, startTick: tickAt(d, w[0]), endTick: tickAt(d, w[1]), techId: tech.id, asap: false };
    }
    const w = open(tech)[0]; // earlier windows fill first
    return { day: d, startTick: tickAt(d, w[0]), endTick: tickAt(d, w[1]), techId: tech.id, asap: false };
  }
  return undefined;
}

/** The arrival windows someone still has open that day. */
export const freeWindows = (s: Sim, p: Person, day: number) =>
  isAvailableOnDay(s, p, day)
    ? windowsFor(p)
        .filter(
          ([a, b]) =>
            tickAt(day, a) > s.t && !taken(s, p.id, tickAt(day, a), tickAt(day, b)) && !heldFor(s, p.id, day, a),
        )
        .map(([a]) => a)
    : [];
/** When a time can't be had: when that person is free next, and who else could take the time that was asked for. */
export function openings(s: Sim, cat: string, day: number, hour?: number, who?: Person): string {
  const able = bookingPool(s).filter(p => canDo(p, cat)),
    first = (p: Person) => p.cfg.name.split(" ")[0]!,
    then = hour === undefined ? [] : able.filter(p => p !== who && freeWindows(s, p, day).includes(hour)),
    next: string[] = [];
  for (let d = day; d <= day + 10 && next.length < 3; d++)
    for (const p of who ? able.filter(x => x === who) : able)
      for (const a of freeWindows(s, p, d))
        if (next.length < 3) next.push(`${dayAndTime(tickAt(d, a))}${who ? "" : ` (${first(p)})`}`);
  return [
    next.length && `${who ? `${first(who)}'s next` : "The next"} free windows: ${next.join(", ")}.`,
    then.length && `Free at the time you asked for: ${then.map(first).join(", ")}.`,
  ]
    .filter(Boolean)
    .map(x => ` ${x}`)
    .join("");
}

/** Why someone the office names can't be booked for that hour. Later today any full hour of their shift will do, because
 *  they can just be asked; other days go by the arrival windows. */
function cantComeThen(s: Sim, p: Person, cat: string, day: number, hour: number): string | undefined {
  const name = p.cfg.name,
    { start, end } = p.cfg.shift,
    [busy] = overlapping(s, p.id, tickAt(day, hour), fillsUntil(s, cat, tickAt(day, hour), tickAt(day, hour + 2)));
  if (!(bookingPool(s).includes(p) && canDo(p, cat))) return doesNot(p, cat);
  if (!isAvailableOnDay(s, p, day)) return notThatDay(s, p, day, name);
  if (day === s.day && wentHome(s, p)) return `${name} has gone home`;
  if (day !== s.day && !windowsFor(p).some(([a]) => a === hour)) return noWindow(p);
  if (hour < start || hour >= end) return `${name} works from ${clock(start)} to ${clock(end)}`;
  if (busy)
    return `${name} has #${fsmJob(s, busy.id)?.number} from ${stamp(busy.windowStartTick).slice(11, 16)} to ${stamp(busy.windowEndTick).slice(11, 16)}`;
}
const clock = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${h % 1 ? "30" : "00"}`;
const noWindow = (p: Person) =>
  `${p.cfg.name} has no window starting then; theirs start at ${windowsFor(p)
    .map(([a]) => clock(a))
    .join(", ")}`;

/** A time the office picks by hand: with someone they name, or whoever is free then. Says why not, if it can't be done. */
export function slotAt(s: Sim, cat: string, day: number, hour: number, who?: Person): Slot | string {
  const start = tickAt(day, hour);
  if (start <= s.t) return "that window has already started";
  const pool = who
    ? [who]
    : bookingPool(s)
        .filter(p => canDo(p, cat))
        .sort((a, b) => plannedMin(s, a.id, day) - plannedMin(s, b.id, day));
  if (who) {
    const no = cantComeThen(s, who, cat, day, hour);
    if (no) return no;
  }
  const free = pool.filter(
    p =>
      isAvailableOnDay(s, p, day) &&
      (p === who || !(day === s.day && s.stayPut.has(p.id))) &&
      (p === who || windowsFor(p).some(([a]) => a === hour)) &&
      !taken(s, p.id, start, fillsUntil(s, cat, start, tickAt(day, hour + 2))) &&
      (p === who || !heldFor(s, p.id, day, hour)),
  );
  if (!free.length) return "nobody who does that work is free then";
  return { day, startTick: start, endTick: tickAt(day, hour + 2), techId: free[0].id, asap: false };
}

/** A visit that starts now, for someone who is there already or free to go. Says why not, if it can't be done. */
export function slotNow(s: Sim, cat: string, who: Person, moving?: string, urgent = false): Slot | string {
  const name = who.cfg.name,
    [busy] = overlapping(s, who.id, s.t, s.t + minToTicks(bookedMin(s, cat))).filter(x => x.id !== moving),
    next = [...s.jobs.values()]
      .filter(
        j =>
          j.id !== moving &&
          j.assignedTo === who.id &&
          ["booked", "dispatched"].includes(j.status) &&
          j.windowStartTick > s.t,
      )
      .reduce((a, j) => Math.min(a, j.windowStartTick), s.t + 8);
  if (!(bookingPool(s).includes(who) && canDo(who, cat))) return doesNot(who, cat);
  const off = offJobs(s, who);
  if (off) return off;
  if (who.status !== "available") return `${name} isn't free right now`;
  if (busy && !urgent)
    return `${name} has #${fsmJob(s, busy.id)?.number} from ${stamp(busy.windowStartTick).slice(11, 16)}, too soon to fit this in first`;
  return { day: s.day, startTick: s.t, endTick: next, techId: who.id, asap: true };
}

/** What someone has on that day. */
export const jobsOn = (s: Sim, id: string, day: number) =>
  [...s.jobs.values()]
    .filter(j => j.assignedTo === id && dayOf(j.windowStartTick) === day && j.status !== "canceled")
    .sort((a, b) => a.windowStartTick - b.windowStartTick);

/** The visits a customer has coming, or that are going on now. */
export const openVisits = (s: Sim, customerId: string) =>
  [...s.jobs.values()].filter(
    j => j.customerId === customerId && ["booked", "dispatched", "traveling", "onsite"].includes(j.status),
  );

export function createJob(
  s: Sim,
  args: {
    id?: string;
    customerId: string;
    fsmCustomerId: string;
    category: string;
    urgency: JobTruth["urgency"];
    slot: Slot;
    afterHours: boolean;
    createdBy: string;
    summary: string;
    callbackOf?: string;
    campaign?: string;
  },
): JobTruth {
  const id = args.id ?? `J-API-${String(++s.jobSeq).padStart(4, "0")}`;
  if (s.jobs.has(id)) throw new Error(`duplicate job id ${id}`);
  const j: JobTruth = {
    id,
    customerId: args.customerId,
    createdTick: s.t,
    category: args.category,
    urgency: args.urgency,
    windowStartTick: args.slot.startTick,
    windowEndTick: args.slot.endTick,
    firstWindowEndTick: args.slot.endTick,
    assignedTo: args.slot.techId,
    status: "booked",
    afterHours: args.afterHours,
    rightAway: args.slot.asap || undefined,
    priceItemCodes: [],
    listPrice: 0,
    chargedPrice: 0,
    discountTruth: 0,
    partsCost: 0,
    laborMin: 0,
    willCallback: false,
    callbackOfJobId: args.callbackOf,
  };
  s.jobs.set(id, j);
  // FSM record, written by the CSR (messy: job type sometimes wrong)
  const r = s.rng(`job:${id}:fsm`);
  const fsm = s.stores.fsm;
  const number = ++fsm.jobSeq;
  const jobType = r.chance(0.07) ? r.pick(Object.keys(EST_MIN)) : args.category;
  const fj: FsmJob = {
    id: `job_${number}`,
    number,
    customerId: args.fsmCustomerId,
    businessUnit: BU[jobType],
    jobType: jobType.replace("_", " "),
    summary: args.summary,
    priority: args.urgency === "emergency" ? "Emergency" : args.urgency === "soon" ? "High" : "Normal",
    status: "Scheduled",
    appointment: { start: stamp(args.slot.startTick), end: stamp(args.slot.endTick) },
    technicianIds: [args.slot.techId],
    createdBy: args.createdBy,
    createdOn: s.now,
    notes: [],
    photos: [],
    timesMoved: 0,
    tags: args.callbackOf ? ["recall"] : [],
    campaign: args.campaign,
    recallOfJobId: args.callbackOf ? fsmIdFor(s, args.callbackOf) : undefined,
    _truthId: id,
  };
  fsm.jobs.set(fj.id, fj);
  s.log("job.booked", {
    job: id,
    cat: args.category,
    urgency: args.urgency,
    tech: args.slot.techId,
    window: stamp(args.slot.startTick),
  });
  if (dayOf(args.slot.startTick) === s.day) insertIntoRoute(s, args.slot.techId, id);
  return j;
}

export function fsmIdFor(s: Sim, truthId: string): string | undefined {
  return fsmJob(s, truthId)?.id;
}
/** The office's own record of a job. */
export function fsmJob(s: Sim, truthId: string): FsmJob | undefined {
  for (const j of s.stores.fsm.jobs.values()) if (j._truthId === truthId) return j;
  return undefined;
}

function insertIntoRoute(s: Sim, techId: string, jobId: string) {
  const r = s.routes.get(techId) ?? [];
  if (!r.includes(jobId)) r.push(jobId);
  s.routes.set(techId, orderRoute(s, techId, r));
}

/** dispatcher ordering: by window, then nearest-neighbor with probability = dispatcher skill */
export function orderRoute(s: Sim, techId: string, ids: string[]): string[] {
  const jobs = ids.map(id => s.jobs.get(id)!).filter(j => !["completed", "canceled"].includes(j.status));
  const done = ids.filter(id => ["completed", "canceled"].includes(s.jobs.get(id)!.status));
  const inProgress = jobs.filter(j => j.status === "traveling" || j.status === "onsite");
  const rest = jobs.filter(j => !inProgress.includes(j));
  const disp = duty(s, "dispatch");
  const r = s.rng(`route:${techId}:${s.day}:${rest.length}`);
  const smart = r.chance((disp?.cfg.traits.skill ?? 0) * 0.75 * (disp && isCovering("dispatch", disp) ? 0.6 : 1));
  rest.sort(
    (a, b) =>
      Number(!!b.rightAway) - Number(!!a.rightAway) ||
      a.windowStartTick - b.windowStartTick ||
      Number(b.urgency === "emergency") - Number(a.urgency === "emergency"),
  );
  if (smart) {
    // within equal windows, order by nearest neighbor from shop
    const out: typeof rest = [];
    let cx = SHOP.x,
      cy = SHOP.y;
    const groups = new Map<number, typeof rest>();
    for (const j of rest) {
      const k = j.rightAway ? -1 : j.windowStartTick - (j.urgency === "emergency" ? 0.5 : 0);
      groups.set(k, [...(groups.get(k) ?? []), j]);
    }
    for (const k of [...groups.keys()].sort((a, b) => a - b)) {
      const g = groups.get(k)!;
      while (g.length) {
        g.sort((a, b) => {
          const ca = s.customers.get(a.customerId)!,
            cb = s.customers.get(b.customerId)!;
          return roadMiles(cx, cy, ca.x, ca.y) - roadMiles(cx, cy, cb.x, cb.y);
        });
        const n = g.shift()!;
        out.push(n);
        const c = s.customers.get(n.customerId)!;
        cx = c.x;
        cy = c.y;
      }
    }
    return [...done, ...inProgress.map(j => j.id), ...out.map(j => j.id)];
  }
  return [...done, ...inProgress.map(j => j.id), ...rest.map(j => j.id)];
}

/** Could they do this job at the time the customer was promised? */
export const canTake = (s: Sim, q: Person, j: JobTruth) =>
  canDo(q, j.category) &&
  isAvailableOnDay(s, q, dayOf(j.windowStartTick)) &&
  !(dayOf(j.windowStartTick) === s.day && s.stayPut.has(q.id)) &&
  minuteOfDay(j.windowStartTick) / 60 >= q.cfg.shift.start + 0.5 &&
  minuteOfDay(j.windowStartTick) / 60 < q.cfg.shift.end - 1;

/** Hand a job to someone else, or find it another day if nobody can take it. Whoever runs the board does this, so they know they did. */
export function handOver(s: Sim, j: JobTruth, to: Person | undefined, why: string, because: string) {
  const d = duty(s, "dispatch"),
    from = j.assignedTo ? s.people.get(j.assignedTo) : undefined;
  if (to) reassign(s, j, to.id, d?.id ?? "office", why);
  else rescheduleToNextDay(s, j, why);
  if (!d || !worksOn(d, s.day)) return;
  const n = `#${fsmJob(s, j.id)?.number}`;
  knows(
    s,
    d.id,
    `${because}, so you ${
      to
        ? `gave ${from ? `${first(from)}'s ` : ""}${n} to ${first(to)}`
        : (j.status as string) === "canceled"
          ? `had to take ${n} off the board: there was no other time for it. Nobody has told the customer`
          : `moved ${n} to ${dayAndTime(j.windowStartTick)} with ${first(s.person(j.assignedTo!))}. Nobody has told the customer`
    }.`,
  );
}

/** Someone's hours changed: give jobs promised outside them to a colleague who can make it, or a new time. */
export function refitJobs(s: Sim, p: Person) {
  for (const j of [...s.jobs.values()]) {
    if (j.assignedTo !== p.id || j.status !== "booked" || j.afterHours || j.windowStartTick < s.t) continue;
    const day = dayOf(j.windowStartTick),
      at = minuteOfDay(j.windowStartTick) / 60,
      ok = (q: Person) => isAvailableOnDay(s, q, day) && windowsFor(q).some(([a]) => a === at);
    if (ok(p)) continue;
    const other = bookingPool(s).find(
      q =>
        q !== p &&
        isField(q) &&
        canDo(q, j.category) &&
        ok(q) &&
        !taken(s, q.id, j.windowStartTick, j.windowEndTick) &&
        plannedMin(s, q.id, day) + bookedMin(s, j.category) + 30 <= capacityFor(s, q),
    );
    handOver(s, j, other, "hours changed", `${first(p)}'s hours have changed`);
  }
}

/** 6:45 each weekday: build routes; move jobs off absent techs */
export function morningDispatch(s: Sim) {
  const d = s.day;
  const todays = [...s.jobs.values()].filter(
    j => dayOf(j.windowStartTick) === d && j.status === "booked" && !j.afterHours,
  );
  const pool = bookingPool(s);
  for (const j of todays) {
    const p = j.assignedTo ? s.people.get(j.assignedTo) : undefined;
    if (!p || !isAvailableOnDay(s, p, d)) {
      const alt = pool
        .filter(q => canTake(s, q, j))
        .sort(
          (a, b) =>
            +taken(s, a.id, j.windowStartTick, j.windowEndTick) - +taken(s, b.id, j.windowStartTick, j.windowEndTick) ||
            plannedMin(s, a.id, d) - plannedMin(s, b.id, d),
        )[0];
      handOver(
        s,
        j,
        alt,
        alt ? "absence" : "no tech available",
        !p
          ? "Nobody was down for it"
          : s.offJobs.has(p.id)
            ? `${first(p)} isn't taking jobs for now`
            : worksOn(p, d)
              ? `${first(p)} has no van today`
              : `${first(p)} is off today`,
      );
    }
  }
  for (const id of [...s.routes.keys()]) if (s.people.get(id)?.cfg.role !== "contractor") s.routes.delete(id);
  for (const p of pool) {
    const ids = [...s.jobs.values()]
      .filter(j => j.assignedTo === p.id && dayOf(j.windowStartTick) === d && j.status === "booked")
      .map(j => j.id);
    if (ids.length) s.routes.set(p.id, orderRoute(s, p.id, ids));
  }
}

export function reassign(s: Sim, j: JobTruth, techId: string, by: string, why: string) {
  const prev = j.assignedTo;
  offRoute(s, prev, j.id);
  if (prev !== techId) j.heldOn = undefined; // it waits only for whoever put it on hold
  j.assignedTo = techId;
  const fj = fsmJob(s, j.id);
  if (fj) fj.technicianIds = [techId];
  if (dayOf(j.windowStartTick) === s.day) insertIntoRoute(s, techId, j.id);
  s.log("job.reassigned", { job: j.id, from: prev, to: techId, by, why });
}

/** What else they have on at the time of this job. */
export const inTheWay = (s: Sim, j: JobTruth) =>
  j.assignedTo
    ? overlapping(
        s,
        j.assignedTo,
        j.windowStartTick,
        fillsUntil(s, j.category, j.windowStartTick, j.windowEndTick),
      ).filter(x => x !== j)
    : [];
/** The same in words, for whoever puts a job there. It doesn't stop them. */
export function alreadyHas(s: Sim, j: JobTruth): string | undefined {
  const theirs = inTheWay(s, j).map(x => fsmJob(s, x.id)!);
  return theirs.length
    ? `${s.person(j.assignedTo!).cfg.name} already has ${theirs.map(x => `#${x.number} (${x.appointment.start.slice(11)}-${x.appointment.end.slice(11)})`).join(" and ")} then`
    : undefined;
}
/** It clashes with another job of theirs, and there's still time to pull them apart. */
export const clashAhead = (s: Sim, j: JobTruth) => j.windowStartTick > s.t && inTheWay(s, j).length > 0;
/** Two jobs at once were pulled apart before either began. */
export function noteCleared(s: Sim, j: JobTruth, clashed: boolean, by: string) {
  if (clashed && !inTheWay(s, j).length) s.log("job.clash_cleared", { job: j.id }, by);
}

/** Why this person can't be given this job for that day, if they can't. The same for everyone who hands out jobs, the orchestrator included. */
export function cantGive(s: Sim, p: Person, j: JobTruth, day = dayOf(j.windowStartTick)): string | undefined {
  const name = p.cfg.name.split(" ")[0];
  if (!canDo(p, j.category)) return doesNot(p, j.category, name);
  const off = offJobs(s, p);
  if (off) return off;
  if (p.cfg.role === "contractor") return j.afterHours ? undefined : `${name} only takes night and weekend calls`;
  if (!isAvailableOnDay(s, p, day)) return notThatDay(s, p, day, name);
  if (day === s.day && wentHome(s, p)) return `${name} has gone home`;
}

/** The office moves a job that hasn't started: to someone else, to another arrival window, or both. Returns why not, if it can't be done. */
export function moveJob(
  s: Sim,
  by: Person,
  number: number,
  to: {
    who?: string;
    day?: number;
    hour?: number;
    now?: boolean;
    /** ends the work of whoever is doing it, once it's sure that it can move */ stop?: () => void;
  },
): string | undefined {
  const j = s.jobs.get([...s.stores.fsm.jobs.values()].find(x => x.number === number)?._truthId ?? "");
  if (!j) return "there's no such job";
  const tech = s.people.get(to.who ?? j.assignedTo ?? ""),
    day = to.day ?? dayOf(j.windowStartTick),
    first = tech?.cfg.name.split(" ")[0];
  if (!tech) return "there's no such person";
  const onTheWay =
    j.status === "traveling" &&
    tech.id !== j.assignedTo &&
    day === s.day &&
    (to.hour === undefined || tickAt(day, to.hour) <= s.t || tickAt(day, to.hour) === j.windowStartTick);
  const underWay =
    j.status === "onsite" && !!to.stop && tech.id !== j.assignedTo && day === s.day && dayOf(j.windowStartTick) === day;
  if (j.status !== "booked" && !onTheWay && !underWay)
    return j.status === "traveling"
      ? `${s.person(j.assignedTo!).cfg.name.split(" ")[0]} is on the way there. Someone else can still take it over, at the time it has`
      : "it has already started, or it's over";
  const no = cantGive(s, tech, j, day);
  if (no) return no;
  // nobody stops or turns round for a move that doesn't go through
  const letGo = () => {
    if (underWay) to.stop!();
    turnBack(s, j, tech);
  };
  if (to.now) {
    // straight away, for someone who's there or free to go
    const slot = slotNow(s, j.category, tech, j.id, j.urgency === "emergency");
    if (typeof slot === "string") return slot;
    letGo();
    const clashed = clashAhead(s, j);
    bookFor(s, j, tech.id, s.t, slot.endTick);
    j.rightAway = true;
    insertIntoRoute(s, tech.id, j.id);
    s.log("job.rescheduled", { job: j.id, why: "right away", to: stamp(s.t), who: tech.id });
    noteCleared(s, j, clashed, by.id);
    [j.movedTick, j.movedBy] = [s.t, by.id];
    return;
  }
  if (j.movedTick === s.t && j.movedBy !== by.id) return "someone else in the office just moved it"; // two people both reached for it; the first one has it
  // an emergency doesn't wait for the next arrival window
  const now =
      j.urgency === "emergency" &&
      day === s.day &&
      !j.afterHours &&
      (to.hour !== undefined || day !== dayOf(j.windowStartTick)),
    ahead = to.hour !== undefined && tickAt(day, to.hour) > s.t && windowsFor(tech).some(([a]) => a === to.hour);
  if (now && !ahead && (j.windowStartTick > s.t + 2 || dayOf(j.windowStartTick) !== day)) {
    const h = s.minute / 60;
    if (!canGoNow(s, tech, h))
      return wentHome(s, tech)
        ? `${first} has gone home`
        : h < tech.cfg.shift.start
          ? `${first} doesn't start until ${clock(tech.cfg.shift.start)}`
          : `that time has started already, and ${first} finishes at ${clock(tech.cfg.shift.end)}. If ${first} is there or free and willing to stay, use "now"`;
    letGo();
    bookFor(s, j, tech.id, s.t + minToTicks(30), s.t + minToTicks(210));
    j.rightAway = true;
    insertIntoRoute(s, tech.id, j.id);
    s.log("job.rescheduled", { job: j.id, why: "right away", to: stamp(j.windowStartTick), who: tech.id });
    [j.movedTick, j.movedBy] = [s.t, by.id];
    return;
  }
  const clashed = clashAhead(s, j);
  // a colleague can take over a job that's due today whatever the time; the customer was promised what they were promised
  const sameTime =
    day === dayOf(j.windowStartTick) &&
    (to.hour === undefined ||
      tickAt(day, to.hour) === j.windowStartTick ||
      (day === s.day && tech.id !== j.assignedTo && tickAt(day, to.hour) <= s.t));
  if (sameTime) {
    if (j.assignedTo === tech.id) return `it's already ${first}'s`;
    letGo();
    reassign(s, j, tech.id, by.id, "dispatch");
  } else {
    if (j.afterHours) return "on-call jobs have no arrival window";
    const wont =
      windowsFor(tech).some(([a]) => a === (to.hour ?? minuteOfDay(j.windowStartTick) / 60)) && wontMove(s, j, day);
    if (wont) return wont;
    const wrong = moveWindow(s, j, day, to.hour ?? minuteOfDay(j.windowStartTick) / 60, tech);
    if (wrong) return wrong;
  }
  noteCleared(s, j, clashed, by.id);
  [j.movedTick, j.movedBy] = [s.t, by.id];
}

/** Take a job off someone's list for today. */
export function offRoute(s: Sim, id: string | undefined, jobId: string) {
  const r = id && s.routes.get(id);
  if (r)
    s.routes.set(
      id,
      r.filter(x => x !== jobId),
    );
}

/** Book a job that is already on the board for this person and window instead. */
function bookFor(s: Sim, j: JobTruth, who: string, start: number, end: number) {
  offRoute(s, j.assignedTo, j.id);
  if (j.assignedTo !== who) j.heldOn = undefined;
  const moved = start !== j.windowStartTick;
  if (start > j.windowStartTick && s.t > j.windowStartTick && !wantedToMove(s, j.customerId))
    j.nobodyCame ??= j.windowEndTick;
  if (start !== j.windowStartTick && wantedToMove(s, j.customerId))
    (j.customerMoved ??= []).push({ at: s.t, windowEnd: end });
  Object.assign(j, { assignedTo: who, windowStartTick: start, windowEndTick: end, status: "booked" });
  if (moved) j.rightAway = undefined;
  const fj = fsmJob(s, j.id);
  if (!fj) return;
  if (moved) {
    fj.firstAppointment ??= fj.appointment;
    fj.timesMoved++;
  }
  fj.appointment = { start: stamp(start), end: stamp(end) };
  fj.technicianIds = [who];
  fj.status = "Scheduled";
}

/** Someone standing at the customer's does the job there that nobody has started, whoever it was booked for. */
export function takeOver(s: Sim, p: Person, j: JobTruth) {
  const from = j.assignedTo,
    today = dayOf(j.windowStartTick) === s.day;
  bookFor(s, j, p.id, Math.min(j.windowStartTick, s.t), today ? j.windowEndTick : s.t + minToTicks(60));
  insertIntoRoute(s, p.id, j.id);
  s.log("job.reassigned", { job: j.id, from, to: p.id, by: p.id, why: "on site" });
}

export function cancel(s: Sim, j: JobTruth, why: string) {
  j.status = "canceled";
  s.log("job.canceled", { job: j.id, why });
  const fj = fsmJob(s, j.id);
  if (fj) fj.status = "Canceled";
}

/** The next opening from that day on, tomorrow at the earliest. */
export const openingFrom = (s: Sim, j: JobTruth, day: number) =>
  findSlot(s, j.category, "soon", tickAt(Math.max(day, s.day + 1), 6), 10);
export function rescheduleToNextDay(s: Sim, j: JobTruth, why: string, slot = openingFrom(s, j, s.day + 1)) {
  if (!slot) return cancel(s, j, why);
  bookFor(s, j, slot.techId, slot.startTick, slot.endTick);
  const c = s.customers.get(j.customerId)!;
  if (!askedForIt(s, c)) {
    c.loyalty = Math.max(0, c.loyalty - 0.1);
    if (c.id === PM_ID) s.pm.satisfaction -= 0.05;
  }
  s.log("job.rescheduled", { job: j.id, why, to: stamp(slot.startTick) });
}

/** The company asks someone to take another day less than a day ahead. The answer is theirs, and it's the same however often they're asked that day. */
export function wontMove(s: Sim, j: JobTruth, toDay: number): string | undefined {
  if (
    toDay <= dayOf(j.windowStartTick) ||
    j.windowStartTick - s.t >= TICKS_PER_DAY ||
    j.windowEndTick <= s.t ||
    wantedToMove(s, j.customerId)
  )
    return;
  const fine = { flexible: 0.9, soon: 0.75, emergency: 0.2 }[j.urgency];
  if (s.rng(`another day:${j.id}:${s.day}`).chance(fine)) return;
  s.log("job.move_refused", { job: j.id });
  return `${s.customers.get(j.customerId)!.name.split(" (")[0]} was asked and can't do another day, so the visit stays where it is`;
}
const wantedToMove = (s: Sim, customerId: string) =>
  (s.askedToMove.get(customerId) ?? -Infinity) > s.t - 3 * TICKS_PER_DAY;
/** A customer who asked for another time in the last few days doesn't mind getting one. */
function askedForIt(s: Sim, c: CustomerTruth): boolean {
  const asked = wantedToMove(s, c.id);
  if (asked) s.askedToMove.delete(c.id);
  return asked;
}
/** Give a job that hasn't started a different arrival window, with the same person unless someone else is named. Returns why not, if it can't be done.
 *  The customer has to be told, which costs a little goodwill: less for a few hours than for another day. */
export function moveWindow(
  s: Sim,
  j: JobTruth,
  day: number,
  hour: number,
  p = s.person(j.assignedTo!),
): string | undefined {
  const w = windowsFor(p).find(([a]) => a === hour),
    start = tickAt(day, hour);
  if (!w && !windowsFor(p).length) return `${p.cfg.name} doesn't take jobs of their own`;
  if (!w) return noWindow(p);
  if (start <= s.t) return "that window has already started";
  if (!isAvailableOnDay(s, p, day)) return notThatDay(s, p, day, p.cfg.name);
  if (start === j.windowStartTick) return "it's already booked for then";
  const sameDay = day === dayOf(j.windowStartTick);
  bookFor(s, j, p.id, start, tickAt(day, w[1]));
  if (day === s.day) insertIntoRoute(s, p.id, j.id);
  const c = s.customers.get(j.customerId)!;
  if (!askedForIt(s, c)) {
    c.loyalty = Math.max(0, c.loyalty - (sameDay ? 0.04 : 0.1));
    if (c.id === PM_ID) s.pm.satisfaction -= sameDay ? 0.02 : 0.05;
  }
  s.log("job.rescheduled", { job: j.id, why: "new time", to: stamp(start), who: p.id });
}

// ---------------- field execution ----------------
