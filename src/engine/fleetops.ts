// Vehicle wear, fault codes, breakdowns and service.
import type { Sim } from "./sim.js";
import { FAILING_VAN, FLEET, REPAIR_SHOP } from "../config.js";
import { tickAt, stamp, dowOfDay, dateOfDay, dayOf, minuteOfDay, WEEKDAYS } from "../time.js";
import { employed, ownerOf, staff, worksOn } from "../people/staffing.js";
import { knows, saw } from "../minds/mind.js";
import { SHOP as OUR_SHOP } from "../world/geo.js";
import { drove, inShop, vanAt, vanOn, vanPlace, withoutVan } from "./jobs.js";

const WARNINGS = {
  P0730: "Incorrect gear ratio",
  P0700: "Transmission control system malfunction",
  P0741: "Torque converter clutch circuit performance",
};
const MINOR = {
  P0128: "Coolant thermostat below regulating temp",
  P0420: "Catalyst efficiency below threshold",
  C0035: "Wheel speed sensor",
  P0171: "System too lean bank 1",
};
function fault(r: ReturnType<Sim["rng"]>, codes: Record<string, string>) {
  const code = r.pick(Object.keys(codes));
  return { code, description: codes[code]! };
}

export function dailyTruckUpdate(s: Sim) {
  for (const tr of s.trucks.values()) {
    if (tr.inShopUntilDay !== undefined && s.day > tr.inShopUntilDay) {
      if (tr.brokeDownOnDay === tr.inShopFromDay) s.outOfUse.delete(tr.id); // it's repaired
      // a breakdown may have come before a service that was already booked, which still stands
      const next = s.serviceAppointments.find(a => a.vehicleId === tr.id && !a.done && a.day >= s.day);
      tr.inShopFromDay = tr.inShopUntilDay = next?.day;
      tr.backOnDay = s.day;
      s.stores.fleet.vehicles.get(tr.id)!.status = "active";
    }
    const due = s.serviceAppointments.find(
        a => a.vehicleId === tr.id && !a.done && a.quote === undefined && a.day === s.day,
      ),
      driver = [...s.people.values()].find(p => p.cfg.truckId === tr.id);
    const starts =
      s.day === Math.max(0, s.historyDays + FAILING_VAN.startsOnDay) && FLEET.some(f => f.id === tr.id && f.failing);
    if (starts) {
      tr.failing = true;
      tr.health = FAILING_VAN.health;
      if (driver && !driver.sickDays.has(s.day) && !driver.ptoDays.has(s.day))
        s.minds
          .get(driver.id)
          ?.since.push(
            `07:00 On the drive in, ${tr.id} slipped going up a hill: the engine revved, then it caught again. It ran fine the rest of the way. You figured it was the cold morning and left it at that.`,
          );
    }
    if (due && (s.outOfUse.has(tr.id) || (driver && (driver.sickDays.has(s.day) || driver.ptoDays.has(s.day))))) {
      waitsForVan(s, due);
    }
    if (tr.inShopUntilDay !== undefined && s.day >= (tr.inShopFromDay ?? 0)) {
      s.stores.fleet.vehicles.get(tr.id)!.status = "in_shop";
      s.leftAt.delete(tr.id); // they fetch it from wherever it stands
      doService(s, tr.id);
      continue;
    }
    const r = s.rng(`truck:${tr.id}:${s.day}`);
    if (tr.failing) {
      const left = s.historyDays + FAILING_VAN.breaksOnDay - s.day; // it slips more and more as the day gets close
      if (!s.inHistory) tr.health = Math.max(0.15, tr.health - 0.025);
      if (starts || (r.chance((1 - tr.health) * 0.35) && dowOfDay(s.day) < 5))
        s.stores.fleet.faults.push({
          vehicleId: tr.id,
          at: stamp(tickAt(s.day, r.int(7, 15), r.int(0, 59))),
          ...fault(r, WARNINGS),
          severity: "warning",
        });
      if (tr.breakdownTick === undefined && left <= 0) tr.breakdownTick = tickAt(s.day, 7); // gives out on the way to the first job it is driven to
    } else {
      tr.health = Math.max(0.3, tr.health - 0.0006);
      if (r.chance(0.006))
        s.stores.fleet.faults.push({
          vehicleId: tr.id,
          at: stamp(tickAt(s.day, r.int(7, 15))),
          ...fault(r, MINOR),
          severity: "info",
        });
      if (r.chance(tr.hazard * 0.3) && dowOfDay(s.day) < 5) {
        // minor breakdown: flat, battery
        const cost = r.int(150, 650),
          part = r.pick(["tire", "battery", "brake pads", "alternator"]);
        s.ledger.vehicleRepair += cost;
        s.stores.addTxn({
          date: s.today,
          account: "Vehicle Repairs",
          amount: -cost,
          memo: `${tr.id} ${part}`,
          vendor: "Route 9 Truck & Transmission",
        });
        if (driver && !driver.sickDays.has(s.day) && !driver.ptoDays.has(s.day))
          knows(
            s,
            driver.id,
            `${tr.id} needed a new ${part === "brake pads" ? "set of brake pads" : part} before work today. Route 9 did it for $${cost}, on the company card.`,
          );
      }
    }
  }
}

const LAST_LOOK = 15 * 60;
/** It broke down, and the repair shop is rebuilding its transmission. */
export const beingRebuilt = (s: Sim, id: string) => {
  const van = s.trucks.get(id);
  return !!van && van.brokeDownOnDay !== undefined && van.brokeDownOnDay === van.inShopFromDay && inShop(s, id);
};
/** It broke down, and the repair shop's truck hasn't got to it yet. */
export const beingPickedUp = (s: Sim, id: string) => beingRebuilt(s, id) && s.t < (s.trucks.get(id)!.pickedUpAt ?? 0);
/** The day a van in the repair shop is back with us. */
export function readyOn(s: Sim, id: string): string {
  let day = s.trucks.get(id)!.inShopUntilDay! + 1;
  while (dowOfDay(day) >= 5) day++;
  return `${WEEKDAYS[dowOfDay(day)]} ${dateOfDay(day)}`;
}
/** Where a van that broke down is and what happens to it, for whoever wants to do something about it. */
export const rebuildOf = (s: Sim, id: string) =>
  `${beingPickedUp(s, id) ? `Route 9's truck is already on its way to pick ${id} up and has it by ${stamp(s.trucks.get(id)!.pickedUpAt!).slice(11, 16)}` : `Route 9 has ${id}`}. ${beingPickedUp(s, id) ? "It goes" : "It went"} in for a transmission rebuild, and it's ready on ${readyOn(s, id)}. That's all arranged, so nobody has to book, pay or approve anything`;
/** How a booked van gets to the repair shop. */
export function getsThere(s: Sim, id: string, day: number): string {
  const driver = staff(s).find(p => p.cfg.truckId === id);
  return driver?.ptoDays.has(day)
    ? `${driver.cfg.name} drives it and is off that day, so someone has to bring it to the repair shop by 15:00`
    : "Route 9 fetches it early that morning, before anyone starts work, so nobody has to bring it in and there's no drop-off time to agree";
}
/** Its driver is off, so it stands at their house. The shop still looks at it if someone brings it in. One that's out of use
 *  is picked up by the shop's truck. */
function waitsForVan(s: Sim, a: Sim["serviceAppointments"][number]) {
  const tr = s.trucks.get(a.vehicleId)!;
  a.waiting = true;
  tr.inShopFromDay = tr.inShopUntilDay = undefined;
  if (s.outOfUse.has(a.vehicleId) && towVan(s, a.vehicleId, a.by).ok) return;
  knows(
    s,
    ownerOf(s).id,
    `${SHOP} rang: ${a.vehicleId} is booked in today and isn't there. They'll look at it today if it's with them by 15:00.`,
  );
}
/** Vans that someone brought to the repair shop for their visit, and visits no van came to. */
export function broughtIn(s: Sim) {
  for (const a of s.serviceAppointments) {
    if (!a.waiting || a.done) continue;
    const id = a.vehicleId,
      tr = s.trucks.get(id)!,
      at = vanAt(s, id);
    if (inShop(s, id)) continue;
    if (!at.moving && at.x === REPAIR_SHOP.x && at.y === REPAIR_SHOP.y) {
      a.waiting = undefined;
      for (const x of staff(s))
        if (worksOn(x, s.day) && vanOn(s, x) === id)
          saw(s, x.id, `Route 9 has ${id} now. You're at their shop without a van.`);
      withoutVan(s, id);
      s.leftAt.delete(id);
      tr.trip = undefined;
      tr.inShopFromDay = tr.inShopUntilDay = s.day;
      s.stores.fleet.vehicles.get(id)!.status = "in_shop";
      s.log("fleet.brought", { vehicleId: id });
      doService(s, id);
    } else if (a.day < s.day || (s.minute >= LAST_LOOK && !at.moving)) {
      const driver = staff(s).find(p => p.cfg.truckId === id);
      a.waiting = undefined;
      a.done = true;
      a.finding = `not brought in${driver ? `: ${driver.cfg.name} drives it and ${driver.sickDays.has(a.day) ? "was out sick" : "was off that day"}` : ""}. Nothing was looked at, and it needs a new date`;
      s.log("fleet.missed", { vehicleId: id, day: a.day, by: a.by });
    }
  }
}

/** Book preventive service. The shop finds out what's wrong on the day, and rings the owner with a price before any big repair. */
export function scheduleService(s: Sim, vehicleId: string, day: number, by: string): { ok: boolean; message: string } {
  const tr = s.trucks.get(vehicleId);
  if (!tr) return { ok: false, message: `no vehicle ${vehicleId}` };
  if (beingRebuilt(s, vehicleId)) return { ok: false, message: rebuildOf(s, vehicleId) };
  if (tr.inShopUntilDay !== undefined && tr.inShopUntilDay >= s.day)
    return { ok: false, message: `${vehicleId} is already booked in or at the shop (${dateOfDay(tr.inShopFromDay!)})` };
  if (dowOfDay(day) >= 5) return { ok: false, message: `the repair shop is closed at weekends, so pick a weekday` };
  const driver = [...s.people.values()].find(p => p.cfg.truckId === vehicleId && employed(p));
  const towed = s.outOfUse.has(vehicleId);
  if (
    day === s.day &&
    driver &&
    !towed &&
    vanOn(s, driver) === vehicleId &&
    ["traveling", "onsite"].includes(driver.status)
  )
    return {
      ok: false,
      message: `${vehicleId} can't be brought in today: ${driver.cfg.name} is out on a job in it. Pick another day`,
    };
  tr.inShopFromDay = day;
  tr.inShopUntilDay = day;
  s.serviceAppointments.push({ vehicleId, day, by, cost: 0, finding: "", done: false });
  s.log("fleet.booked", { vehicleId, day, by });
  if (day === s.day && (towed || (driver && ["sick", "pto"].includes(driver.status)))) {
    if (s.minute >= LAST_LOOK) {
      s.serviceAppointments.pop();
      tr.inShopFromDay = tr.inShopUntilDay = undefined;
      return { ok: false, message: `it's too late to bring ${vehicleId} in today. Pick another day` };
    }
    waitsForVan(s, s.serviceAppointments.at(-1)!);
    return {
      ok: true,
      message: towed
        ? `${vehicleId} is booked in today. It's out of use, so Route 9 picks it up with their truck, for $${TOW} on the company card`
        : `${vehicleId} is booked in today, but ${driver!.cfg.name} drives it and is off, so someone else has to bring it to the repair shop by 15:00`,
    };
  }
  if (day === s.day) {
    s.leftAt.delete(vehicleId);
    doService(s, vehicleId);
    s.stores.fleet.vehicles.get(vehicleId)!.status = "in_shop";
    return {
      ok: true,
      message: `${vehicleId} is booked in today. Route 9 has fetched it and has it now, so nobody has to bring it in. It is off the road today, longer if the shop finds something.`,
    };
  }
  return {
    ok: true,
    message: `${vehicleId} is booked in on ${dateOfDay(day)}.${towed ? ` If it's still out of use then, Route 9 picks it up with their truck, for $${TOW}.` : ` ${getsThere(s, vehicleId, day)}.`} It is off the road that day, longer if the shop finds something.`,
  };
}

const TOW = 125;
/** Route 9 picks a van up where it stands and brings it to our shop. Says why not, if it can't. */
export function towVan(s: Sim, id: string, by: string): { ok: boolean; message: string } {
  if (!s.trucks.has(id)) return { ok: false, message: "they need to know which van to pick up" };
  const from = vanAt(s, id),
    place = vanPlace(s, id),
    visit = s.serviceAppointments.some(a => a.vehicleId === id && a.waiting),
    due = Math.max(s.t, tickAt(s.day, 8)) + 4; // their truck is out from 8
  if (beingRebuilt(s, id)) return { ok: false, message: rebuildOf(s, id) };
  if (inShop(s, id)) return { ok: false, message: `${id} is already at their shop` };
  if (from.moving) return { ok: false, message: `${id} is on the road right now` };
  if (place === "the shop" && !visit) return { ok: false, message: `${id} is already at our shop` };
  for (const x of staff(s))
    if (x.id !== by && worksOn(x, s.day) && vanOn(s, x) === id)
      saw(s, x.id, `${s.people.get(by)?.cfg.name ?? by} had Route 9 tow ${id} away, so you're without a van.`);
  withoutVan(s, id);
  drove(s, id, from, visit ? REPAIR_SHOP : OUR_SHOP, due);
  s.leftAt.delete(id);
  s.ledger.vehicleRepair += TOW;
  s.stores.addTxn({ date: s.today, account: "Vehicle Repairs", amount: -TOW, memo: `${id} tow`, vendor: SHOP });
  s.crews.push({
    firm: SHOP,
    place: id,
    by,
    due,
    done: `it's been towed from ${place} and ${visit ? "is with them for its visit" : "stands at our shop"} now`,
  });
  s.log("fleet.towed", { vehicleId: id, from: place }, by);
  return {
    ok: true,
    message: `a truck picks ${id} up at ${place} and has it at ${visit ? "their shop for its visit" : "our shop"} by ${stamp(due).slice(11, 16)}, for $${TOW} on the company card`,
  };
}

export function cancelService(s: Sim, vehicleId: string): { ok: boolean; message: string } {
  const i = s.serviceAppointments.findIndex(a => a.vehicleId === vehicleId && !a.done && a.day > s.day);
  if (i < 0) return { ok: false, message: `${vehicleId} has no upcoming service to cancel` };
  const [a] = s.serviceAppointments.splice(i, 1);
  const tr = s.trucks.get(vehicleId)!;
  if (tr.inShopFromDay === a.day) {
    tr.inShopFromDay = undefined;
    tr.inShopUntilDay = undefined;
  }
  s.log("fleet.canceled", { vehicleId, day: a.day });
  return { ok: true, message: `canceled ${vehicleId}'s service on ${dateOfDay(a.day)}` };
}

const usd = (n: number) => `$${n.toLocaleString("en-US")}`,
  { cost: TOTAL, parts: PARTS } = FAILING_VAN.early,
  BREAKDOWN = `${usd(PARTS)} for parts and ${usd(TOTAL - PARTS)} for labor, ${usd(TOTAL)} in all`;
/** Finding the failing transmission early costs far less than a breakdown. */
function doService(s: Sim, vehicleId: string) {
  const a = s.serviceAppointments.find(x => x.vehicleId === vehicleId && !x.done && x.day <= s.day);
  if (!a) return;
  const tr = s.trucks.get(vehicleId)!;
  if (dowOfDay(s.day) >= 5) return; // they're closed
  if (tr.failing) {
    a.quote = FAILING_VAN.early.cost;
    a.askAt = Math.max(tickAt(s.day, 9), s.t + 2);
    a.finding = `worn transmission parts found; replacing them is ${BREAKDOWN}; no answer from ${ownerOf(s).cfg.name} yet`;
    return;
  }
  s.outOfUse.delete(vehicleId); // the shop found nothing wrong with it
  bill(s, a, SERVICE, "routine service, no issues", "routine");
}

/** The shop rings the owner with what it found and what it costs. Nothing big is done without a yes. */
export async function shopCalls(s: Sim) {
  for (const a of s.serviceAppointments)
    if (!a.done && a.askAt !== undefined && s.t >= a.askAt) {
      a.askAt = undefined;
      const tr = s.trucks.get(a.vehicleId)!,
        boss = ownerOf(s);
      const { choice } = await s.decide({
        kind: "shop.quote",
        about: a.vehicleId,
        actor: boss.id,
        amount: a.quote,
        situation: `The repair shop rings about ${a.vehicleId}, which is in with them today. The transmission parts are worn and it will fail if it's left. Replacing them now is ${usd(a.quote!)} and it's ready tomorrow. They don't start without a yes.`,
        options: [
          { id: "go_ahead", label: "Go ahead with the repair" },
          { id: "ask_first", label: "No answer yet: you want to know more or think about it first. They keep the van" },
          { id: "not_now", label: "No, just give the van back" },
        ],
        unclear: "ask_first",
      });
      if (choice === "go_ahead") repairIt(s, a);
      else if (choice === "ask_first") {
        // they send what it's made up of, keep the van and ring again
        const again = s.t + 8,
          today = dayOf(again) === s.day && minuteOfDay(again) <= CLOSES;
        if (today) a.askAt = again;
        else {
          let next = s.day + 1;
          while (dowOfDay(next) >= 5) next++;
          tr.inShopUntilDay = Math.max(tr.inShopUntilDay ?? 0, next);
        }
        saw(
          s,
          boss.id,
          `${SHOP} sent you the price for ${a.vehicleId} in writing: "Worn transmission parts, replaced before they fail: ${BREAKDOWN}. The van stays with us. Ring us with a yes any time, or we'll ring you again ${today ? `at ${stamp(again).slice(11, 16)}` : "the next morning we're open"}."`,
        );
        s.log("fleet.no_answer_yet", { vehicleId: a.vehicleId });
      } else {
        bill(
          s,
          a,
          SERVICE,
          `transmission parts are worn and will fail; ${usd(a.quote!)} repair quoted, ${boss.cfg.name} said no`,
          "inspection",
        );
        saw(
          s,
          boss.id,
          `${SHOP} sent you what they found on ${a.vehicleId} in writing: "Transmission parts are worn and will fail if left. Replacing them is $${a.quote!.toLocaleString("en-US")}, ready the next day. The price stands: book the van in again and we'll do it."`,
        );
      }
    }
}

const CLOSES = 17 * 60;
/** The owner has said yes: the parts go in, and the van is ready the next day. */
function repairIt(s: Sim, a: Sim["serviceAppointments"][number]) {
  const tr = s.trucks.get(a.vehicleId)!;
  s.outOfUse.delete(a.vehicleId);
  tr.failing = false;
  tr.health = 0.85;
  tr.breakdownTick = undefined;
  tr.inShopUntilDay = s.day + FAILING_VAN.early.days - 1;
  a.askAt = undefined;
  bill(
    s,
    a,
    a.quote!,
    `worn transmission parts replaced (caught before failure); ${ownerOf(s).cfg.name} approved ${usd(a.quote!)}`,
    "transmission repair",
  );
}
/** The repair shop has given a price for this van and waits for a yes. */
export const priceWaits = (s: Sim, id: string) =>
  inShop(s, id) && s.serviceAppointments.some(x => x.vehicleId === id && !x.done && x.quote !== undefined);
/** The owner rings with a yes while the van is still there. Says why not, if there's nothing waiting. */
export function sayYes(s: Sim, vehicleId: string): string | undefined {
  const a = s.serviceAppointments.find(x => x.vehicleId === vehicleId && !x.done && x.quote !== undefined);
  if (!a || !inShop(s, vehicleId)) return "the repair shop has no van of ours waiting for a yes to a price";
  repairIt(s, a);
}

const SERVICE = 285,
  SHOP = "Route 9 Truck & Transmission";
function bill(s: Sim, a: Sim["serviceAppointments"][number], cost: number, finding: string, what: string) {
  const { vehicleId } = a;
  a.done = true;
  a.cost = cost;
  a.finding = finding;
  s.ledger.vehicleRepair += a.cost;
  s.stores.addTxn({
    date: s.today,
    account: "Vehicle Repairs",
    amount: -a.cost,
    memo: `${vehicleId} service ${what}`,
    vendor: SHOP,
  });
  const bills = s.stores.acct.bills,
    about = `${vehicleId} ${what}, ${dateOfDay(a.day)}`;
  bills.push({ id: `BILL-${bills.length + 1}`, vendor: SHOP, date: s.today, amount: a.cost, memo: about, paid: true });
  for (const p of staff(s, "office_manager"))
    saw(
      s,
      p.id,
      `The repair shop, ${SHOP}, sent its invoice: $${a.cost.toLocaleString("en-US")} for ${about}. Paid with the company card on file.`,
    );
  s.log("fleet.service", { vehicleId, day: s.day, by: a.by, cost: a.cost, what });
}
