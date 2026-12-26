// Daily rhythm: attendance, shifts, timesheets, payroll, morale and the
// property manager's drift (P5). Who works here and who is leaving is in people/staffing.ts.
import { seenTo } from "./calls.js";
import { together } from "./parallel.js";
import type { Sim } from "./sim.js";
import type { Person } from "../types.js";
import { EARLIER_CHAT, ROLES, ROSTER, FUEL_PER_GALLON } from "../config.js";
import {
  careersDay,
  duty,
  employed,
  hiringDesk,
  runsJobs,
  scheduleText,
  staff,
  staffingDay,
  reviewHires,
  worksOn,
} from "../people/staffing.js";
import {
  dateOfDay,
  dowOfDay,
  stamp,
  tickAt,
  minuteOfDay,
  TICKS_PER_DAY,
  dayOf,
  hhmm,
  TICK_MIN,
  WEEKDAYS,
} from "../time.js";
import { PM_ID } from "../world/customers.js";
import { generateDayCalls } from "../world/demand.js";
import { drove, homeOf, inShop, leavesVan, morningDispatch, vanOn, vanPlace, vansLeft } from "./jobs.js";
import { postDueReviews, newLeadMultiplier } from "./marketing.js";
import { processQuotes } from "./office.js";
import * as Fin from "./finance.js";
import * as Fleet from "./fleetops.js";
import { first, knows, saw } from "../minds/mind.js";
import { SHOP } from "../world/geo.js";
import { clockOut, leftOver, resetFieldDay, fieldState } from "./field.js";
import { dmId } from "../systems/stores.js";

export function initSystems(s: Sim) {
  const st = s.stores;
  for (const [id, name] of [
    ["C-general", "general"],
    ["C-dispatch", "dispatch"],
    ["C-techs", "techs"],
    ["C-office", "office"],
  ] as const)
    st.chat.channels.set(id, {
      id,
      name,
      members: [...ROSTER.filter(r => ROLES[r.role].channels.includes(id)).map(r => r.id), s.ai],
      is_dm: false,
    });
  for (const r of ROSTER) {
    st.hr.employees.set(r.id, {
      id: r.id,
      name: r.name,
      title: ROLES[r.role].title,
      schedule: scheduleText(r.shift),
      payType: r.role === "contractor" ? "1099" : r.salary ? "salary" : "hourly",
      rate: r.hourly ?? r.salary ?? 0,
      startDate: `20${10 + (r.name.length % 15)}-0${1 + (r.name.length % 9)}-15`,
      status: "active",
      ptoBalanceHrs: r.fullTime ? 24 + (r.name.length % 4) * 8 : 0,
      phone: `(201) 555-01${String(10 + ROSTER.indexOf(r)).padStart(2, "0")}`,
    });
  }
  for (const p of s.people.values())
    for (const d of p.ptoDays)
      st.hr.pto.push({
        id: `PTO-${st.hr.pto.length + 1}`,
        employeeId: p.id,
        date: dateOfDay(d),
        hours: 8,
        kind: "pto",
        status: "approved",
      });
  for (const tr of s.trucks.values()) {
    const owner = ROSTER.find(r => r.truckId === tr.id);
    st.fleet.vehicles.set(tr.id, {
      id: tr.id,
      name: `${tr.id} ${tr.label}`,
      odometerMiles: Math.round(tr.odometer),
      assignedDriver: owner?.id,
      status: "active",
    });
  }
  EARLIER_CHAT.filter(([, u]) => s.people.has(u)).forEach(([ch, u, text], i) =>
    st.chat.messages.push({
      ts: `2026-12-${String(28 + Math.floor(i / 3)).padStart(2, "0")}T${String(8 + i).padStart(2, "0")}:15:${String(i).padStart(6, "0")}`,
      channel: ch,
      user: u,
      text,
    }),
  );
}

/** They haven't been in since that day, or it's today. */
const firstDaySince = (p: Person, day: number, today: number) => {
  for (let d = day; d < today; d++) if (worksOn(p, d)) return false;
  return true;
};
/** What anyone would know about their own day by the time they start: that they were out sick, and where their van is. */
function knowsToday(s: Sim, p: Person, wasIn: Set<string>, fetched: Map<string, string>) {
  const sick: number[] = [];
  for (let d = s.day - 1; d >= 0 && !worksOn(p, d); d--) if (p.sickDays.has(d)) sick.unshift(d);
  if (sick.length) {
    const said = s.stores.chat.messages.find(m => m.user === p.id && m.ts.startsWith(dateOfDay(sick[0]))),
      to = said && s.stores.chat.channels.get(said.channel)!;
    knows(
      s,
      p.id,
      `You were home sick on ${sick.map(d => `${WEEKDAYS[dowOfDay(d)]} ${dateOfDay(d).slice(5)}`).join(" and ")}, and you're back today.${said ? ` You'd told ${to!.is_dm ? to!.members.find(x => x !== p.id) : `#${to!.name}`}: "${said.text}".` : ""}`,
    );
  }
  if (sick.length)
    s.chatQueue.push({
      t: tickAt(s.day, p.cfg.shift.start),
      channel:
        s.stores.chat.messages.find(m => m.user === p.id && m.ts.startsWith(dateOfDay(sick[0])))?.channel ??
        "C-general",
      user: p.id,
      text: "back in today",
    });
  const van = p.cfg.truckId;
  if (van && inShop(s, van)) {
    const other = vanOn(s, p),
      whose = other && staff(s).find(x => x.cfg.truckId === other);
    knows(
      s,
      p.id,
      `${van} is at the repair shop today. ${whose ? `You have ${other} instead: ${first(whose)} is off and left it at our shop with the key.` : "There's no other van free, so your jobs have gone to others or another day."}`,
    );
  } else if (van && s.outOfUse.has(van)) {
    const other = vanOn(s, p);
    knows(
      s,
      p.id,
      `${van} is out of use and stands at ${vanPlace(s, van)}. ${other ? `You have ${other} instead today.` : "There's no other van free, so you came in without one."}`,
    );
  } else if (van && fetched.has(van)) {
    knows(
      s,
      p.id,
      `${van} stood at ${fetched.get(van)} overnight, where it was left. You fetched it on your way in, so you have it at the shop with you now.`,
    );
  } else if (van && wasIn.has(van)) knows(s, p.id, `${van} is back from the repair shop.`);
  if (!s.inHistory)
    for (const [id, truck] of s.trucks) {
      const driver = staff(s).find(x => x.cfg.truckId === id),
        mine = driver === p;
      if (!(mine ? !wasIn.has(id) : p.cfg.role === "office_manager" || p.cfg.role === "csr")) continue;
      if (truck.backOnDay === undefined || inShop(s, id) || !firstDaySince(p, truck.backOnDay, s.day)) continue;
      const on = truck.backOnDay === s.day ? "today" : `since ${WEEKDAYS[dowOfDay(truck.backOnDay)]}`;
      knows(
        s,
        p.id,
        mine
          ? `${id} is back from the repair shop ${on}, repaired. It came back while you were off, and it's yours to drive again.`
          : `${id} is back from the repair shop ${on}, repaired${driver ? `, and it's ${first(driver)}'s again${worksOn(driver, s.day) ? "" : `. ${first(driver)} is off today, so it stands at our shop`}` : ""}.`,
      );
    }
}

export async function startOfDay(s: Sim) {
  const d = s.day,
    dow = dowOfDay(d);
  const weekday = dow < 5;
  s.stayPut.clear();
  s.withVans.clear();
  s.choseToday.clear();
  s.vanToday.clear();
  await staffingDay(s);
  const books = duty(s, "books");
  for (const p of s.people.values()) {
    if (p.status === "quit") continue;
    if (p.cfg.role === "contractor" && p.status !== "off") continue; // still out on a night call
    p.status = "off";
    p.workedMinToday = 0;
    p.extraMin = undefined;
    p.lateMinToday = 0;
    p.clockInTick = undefined;
    p.currentJobId = undefined;
    const m = s.minds.get(p.id);
    if (m) m.at = undefined;
    p.x = SHOP.x;
    p.y = SHOP.y;
    if (runsJobs(p) || p.cfg.role === "contractor") resetFieldDay(s, p);
    if (!weekday || !p.cfg.fullTime || !p.cfg.shift.days.includes(dow)) continue;
    const r = s.rng(`attend:${p.id}:${d}`);
    if (p.ptoDays.has(d)) {
      p.status = "pto";
      continue;
    }
    // unplanned absence
    const pSick = (p.cfg.traits.sickRate / 63) * 1.1;
    if (r.chance(pSick)) {
      p.sickDays.add(d);
      p.status = "sick";
      s.chatQueue.push({
        t: tickAt(d, 6, r.int(0, 50)),
        channel: r.chance(0.5) && books && books !== p ? dmId(p.id, books.id) : "C-general",
        user: p.id,
        text: r.pick([
          "not feeling good, staying home today",
          "sick, sorry. won't make it in",
          "kid is sick, gotta stay home",
          "throwing up all night. out today",
        ]),
        whileOut: true,
      });
      if (r.chance(0.35)) {
        const extra = d + 1;
        if (dowOfDay(extra) < 5) p.sickDays.add(extra);
      }
      continue;
    }
    if (p.sickDays.has(d)) {
      p.status = "sick";
      continue;
    }
    // lateness; job interviews show up as late mornings
    const lateP = (1 - p.cfg.traits.reliability) * 0.4 + (p.morale < 0.4 ? 0.1 : 0);
    if (p.career.looking && p.career.interviewDays.includes(d)) {
      p.lateMinToday = 120;
      continue;
    }
    if (r.chance(lateP)) p.lateMinToday = Math.round(r.lognormal(14, 0.5));
  }
  const wasIn = new Set([...s.trucks.keys()].filter(id => inShop(s, id, d - 1)));
  Fleet.dailyTruckUpdate(s);
  for (const id of wasIn) drove(s, id, SHOP, SHOP, s.t);
  // a van that was left somewhere is fetched by whoever drives it, on their way in
  const fetched = new Map<string, string>();
  for (const p of staff(s)) {
    const id = p.cfg.truckId;
    if (!id || !s.leftAt.has(id) || s.outOfUse.has(id) || inShop(s, id) || !worksOn(p, d)) continue;
    fetched.set(id, vanPlace(s, id));
    s.leftAt.delete(id);
    drove(s, id, SHOP, SHOP, s.t);
  }
  for (const p of s.people.values()) if (worksOn(p, d)) knowsToday(s, p, wasIn, fetched);
  Fin.monthlyBills(s);
  Fin.dailyCollections(s);
  // the day's inbound calls
  const crmIds = s.crmCustomerIds;
  const recent = [...s.jobs.values()].filter(j => j.createdTick > s.t - 10 * TICKS_PER_DAY).map(j => j.customerId);
  const calls = generateDayCalls(
    s.rf,
    d,
    s.weather[d],
    {
      friendIds: s.friendIds,
      crmCustomerIds: crmIds,
      nonCrmCustomerIds: s.nonCrmCustomerIds,
      recentJobCustomerIds: recent,
      seenTo: (id, category, unit) => seenTo(s, id, category, unit),
      pmSatisfaction: s.pm.satisfaction,
      pmChurned: s.pm.churned,
      newLeadMultiplier: newLeadMultiplier(s),
      todaysJobCustomerIds: [...s.jobs.values()]
        .filter(j => dayOf(j.windowStartTick) === d && j.status === "booked")
        .map(j => j.customerId),
    },
    s.callSeq,
  );
  s.pendingCalls.push(...calls);
  if (weekday) morningDispatch(s);
  // P5: competitor is courting Halsey
  if (!s.pm.churned) {
    s.pm.satisfaction = Math.max(0, Math.min(1, s.pm.satisfaction - 0.003));
    if (s.inHistory) s.pm.satisfaction = Math.max(0.4, s.pm.satisfaction);
    if (dow === 0 && !s.inHistory) {
      // on Mondays Renee looks at how it has been going, and at the other quote on her desk
      const choice = await s.customerDecides("customer.stay_or_switch", PM_ID, () =>
        s.pm.satisfaction < 0.22 ? "switch" : "stay",
      );
      if (choice === "switch") {
        s.pm.churned = true;
        s.pm.churnedDay = d;
        s.log("customer.churned", { customer: PM_ID });
      }
    }
  }
}

/** Someone with a van drives it to the shop in time for their shift. It's on the road from when they set off. */
function driveIn(s: Sim, p: Person) {
  const own = p.cfg.truckId,
    starts = Math.ceil((p.cfg.shift.start * 60 + p.lateMinToday) / 15),
    now = s.t - tickAt(s.day, 0);
  if (!own || p.status !== "off" || p.clockInTick !== undefined || now > starts) return;
  const r = s.rng(`commute:${p.id}:${s.day}`),
    mins = p.cfg.role === "owner" ? 0 : Math.round(r.float(12, 30)),
    miles = Math.round(r.float(4, 12) * 10) / 10;
  if (now !== Math.max(0, starts - Math.ceil(mins / 15)) || vanOn(s, p) !== own) return;
  const slept = s.trucks.get(own)!.trip?.to,
    there = !slept || slept.x !== SHOP.x || slept.y !== SHOP.y,
    arrives = tickAt(s.day, 0) + starts;
  if (!there) return;
  drove(s, own, homeOf(s, p), SHOP, arrives);
  if (!mins) return;
  s.stores.fleet.trips.push({
    vehicleId: own,
    driver: p.id,
    start: stamp(s.t),
    end: stamp(arrives),
    startLoc: "home",
    endLoc: "shop",
    miles,
    idleMin: 0,
  });
  const tr = s.trucks.get(own)!;
  tr.odometer += miles;
  s.ledger.fuel += (miles / tr.mpg) * FUEL_PER_GALLON;
}

export async function processTick(s: Sim) {
  // messages written to go out about now
  const ready = s.scheduledMessages.filter(m => m.t <= s.t);
  s.scheduledMessages = s.scheduledMessages.filter(m => m.t > s.t);
  for (const m of ready) s.postChat(m.channel, m.user, m.text);
  // queued chat messages
  if (s.chatQueue.length) {
    const due = s.chatQueue.filter(c => c.t <= s.t);
    s.chatQueue = s.chatQueue.filter(c => c.t > s.t);
    for (const c of due)
      if (c.whileOut || !["sick", "pto"].includes(s.people.get(c.user)?.status ?? ""))
        s.postChat(c.channel, c.user, c.text);
  }
  const h = s.minute / 60;
  for (const p of s.people.values()) {
    if (p.status === "quit" || p.status === "sick" || p.status === "pto" || p.cfg.role === "contractor") continue;
    const sh = p.cfg.shift;
    if (!sh.days.includes(dowOfDay(s.day))) continue;
    driveIn(s, p);
    // clock in
    if (p.status === "off" && p.clockInTick === undefined && h >= sh.start + p.lateMinToday / 60 && h < sh.end) {
      p.status = "available";
      p.clockInTick = s.t;
      if (p.lateMinToday) {
        const late = s.minute - sh.start * 60;
        knows(
          s,
          p.id,
          p.career.looking && p.career.interviewDays.includes(s.day)
            ? `You had a job interview somewhere else first thing, so you got in ${late} minutes late. Nobody here has been told why.`
            : `You got in ${late} minutes late this morning.`,
        );
      }
      if (runsJobs(p)) fieldState(p).readyTick = s.t + 1; // load the van
    }
    // clock out
    if (p.status === "available" && p.clockInTick !== undefined && h >= sh.end && !s.minds.get(p.id)?.doing?.to) {
      const f = runsJobs(p) ? fieldState(p) : undefined;
      const hasMore = f
        ? (s.routes.get(p.id) ?? [])
            .map(id => s.jobs.get(id)!)
            .some(j => ["booked", "dispatched"].includes(j.status) && j.heldOn !== s.day)
        : false;
      if (!hasMore && (!f || (f.atShop && f.returnTick === undefined))) {
        clockOut(s, p);
        if (
          p.cfg.truckId &&
          p.cfg.role !== "owner" &&
          vanOn(s, p) === p.cfg.truckId &&
          !s.stayPut.has(p.id) &&
          !leavesVan(s, p)
        ) {
          const r = s.rng(`commute-home:${p.id}:${s.day}`);
          const mins = r.int(12, 30);
          drove(s, p.cfg.truckId, SHOP, homeOf(s, p), s.t + Math.ceil(mins / 15));
          s.stores.fleet.trips.push({
            vehicleId: p.cfg.truckId,
            driver: p.id,
            start: stamp(s.t),
            end: stamp(s.t + Math.ceil(mins / 15)),
            startLoc: "shop",
            endLoc: "home",
            miles: Math.round(r.float(4, 12) * 10) / 10,
            idleMin: 0,
          });
        }
      }
    }
  }
  for (const p of staff(s)) {
    // apprentices go home with whoever they ride with
    const lead = p.cfg.ridesWith ? s.people.get(p.cfg.ridesWith) : undefined;
    if (lead && p.status === "available" && lead.status === "off" && lead.clockInTick !== undefined) clockOut(s, p);
    // on-call plumbers go off duty when their route is done
    if (
      p.cfg.role === "contractor" &&
      p.status === "available" &&
      !(s.routes.get(p.id) ?? []).some(id => ["booked", "dispatched"].includes(s.jobs.get(id)!.status)) &&
      s.t >= fieldState(p).readyTick
    ) {
      p.status = "off";
      s.routes.set(p.id, []);
    }
  }
  if (s.minute === 9 * 60) await hiringDesk(s);
  if (dowOfDay(s.day) === 4 && s.minute === 16 * 60) await reviewHires(s);
  if (s.minute === 9 * 60) Fin.postSalesToAccounting(s);
  if (s.minute === 9 * 60 + 15 && dowOfDay(s.day) < 5) await processQuotes(s);
  postDueReviews(s);
  // the office logs yesterday's sick calls in HR (when they remember)
  const books = s.minute === 9 * 60 + 30 ? duty(s, "books") : undefined;
  if (books) {
    for (const p of staff(s))
      if (
        p.sickDays.has(s.day) &&
        p.cfg.shift.days.includes(dowOfDay(s.day)) &&
        s.rng(`hrsick:${p.id}:${s.day}`).chance(0.5 + 0.45 * books.cfg.traits.diligence)
      ) {
        if (worksOn(books, s.day)) saw(s, books.id, `You put ${first(p)}'s sick day in the HR records.`);
        s.stores.hr.pto.push({
          id: `PTO-${s.stores.hr.pto.length + 1}`,
          employeeId: p.id,
          date: s.today,
          hours: 8,
          kind: "sick",
          status: "approved",
        });
      }
  }
}

const NIGHT_CALLS = 10.5; // a day
export async function endOfDay(s: Sim) {
  const d = s.day;
  const pol = s.stores.policy;
  await together(
    [...s.people.values()].map(p => async () => {
      if (p.cfg.role === "contractor" || p.cfg.salary || p.status === "quit") return;
      if (p.clockInTick === undefined) return;
      if (p.status !== "off") clockOut(s, p); // still out at midnight: clock out now
      const truthMin = p.workedMinToday;
      const r = s.rng(`ts:${p.id}:${d}`);
      const res = await s.decide({
        kind: "tech.timesheet",
        actor: p.id,
        situation: `End of day. You actually worked about ${(truthMin / 60).toFixed(2)} hours today (clocked in ${stamp(p.clockInTick).slice(11)}). Time to fill in your timesheet in Gusto by hand.`,
        options: [
          { id: "exact", label: "Enter what I worked" },
          { id: "round_up", label: "Round it up a little" },
        ],
      });
      const reportedMin = truthMin + (res.choice === "round_up" ? r.int(5, 15) : 0);
      const hours = Math.round((reportedMin / 60) * 4) / 4;
      const extra = Math.round(hours * 60 - truthMin),
        outTick = (p.clockOutTick ?? s.t) + (p.extraMin ?? 0) / TICK_MIN;
      const early = extra > 0 && r.chance(0.5) ? Math.round(extra * r.float(0.3, 1)) : 0;
      const wrote = (t: number, adjMin: number) =>
        hhmm(
          Math.max(
            0,
            Math.min(24 * 60 - 1, minuteOfDay(t) + adjMin + (t >= (s.day + 1) * TICKS_PER_DAY ? 24 * 60 : 0)),
          ),
        );
      const reportedIn = wrote(p.clockInTick, -early),
        reportedOut = wrote(outTick, extra - early);
      s.ledger.paddedPaidMin += Math.max(0, hours * 60 - truthMin);
      const tsRec = {
        id: `TS-${s.stores.hr.timesheets.length + 1}`,
        employeeId: p.id,
        date: s.today,
        clockIn: reportedIn,
        clockOut: reportedOut,
        hours,
        source: "manual" as const,
      };
      // hidden from every tool; only the tests look at it
      Object.defineProperty(tsRec, "_pad", { value: Math.max(0, hours * 60 - truthMin), enumerable: false });
      s.stores.hr.timesheets.push(tsRec);
    }),
  );
  leftOver(s);
  vansLeft(s);
  // fleet: idle time
  for (const tr of s.trucks.values()) {
    const driver = [...s.people.values()].find(p => p.cfg.truckId === tr.id && employed(p));
    if (!driver || driver.clockInTick === undefined) continue;
    const r = s.rng(`idle:${tr.id}:${d}`);
    const idleMin = Math.round(r.lognormal(22, 0.4));
    s.stores.fleet.vehicles.get(tr.id)!.odometerMiles = Math.round(tr.odometer);
    s.ledger.fuel += (idleMin / 60) * 0.8 * FUEL_PER_GALLON;
  }
  // morale & the apprentice
  for (const p of s.people.values()) {
    if (p.status === "quit") continue;
    const shiftMin = (p.cfg.shift.end - p.cfg.shift.start) * 60;
    const overtime = p.workedMinToday > shiftMin + 90;
    p.morale = Math.max(0, Math.min(1, p.morale + (0.6 - p.morale) * 0.01 - (overtime ? 0.008 : 0)));
  }
  await careersDay(s);
  if (dowOfDay(d) === 6) Fin.runPayroll(s);
  if (pol.after_hours_answering_service) {
    s.ledger.overhead += NIGHT_CALLS;
    s.stores.addTxn({
      date: s.today,
      account: "Office & Admin",
      amount: -NIGHT_CALLS,
      memo: "calls answered after hours",
      vendor: "Night Owl Answering",
    });
  }
}
