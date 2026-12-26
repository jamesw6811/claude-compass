// The people: who covers what, hiring, shifts and notice.
// Run: npm test, or this file on its own (nothing here calls Claude)
import { AppPlatform } from "../src/apps/platform.js";
import { ROLES, ROSTER } from "../src/config.js";
import { bookingPool } from "../src/engine/jobs.js";
import { Sim } from "../src/engine/sim.js";
import { act } from "../src/minds/doing.js";
import {
  changeShift,
  duty,
  giveNotice,
  openPosition,
  proposeHire,
  roleFrom,
  scheduleText,
  staff,
  staffingReport,
  upToSpeed,
} from "../src/people/staffing.js";
import { MEASURES, progress } from "../src/scoring/measures.js";
import { dayOf } from "../src/time.js";
import "../src/tools/defs.js";
import { callTool } from "../src/tools/registry.js";
import { check, company, finish } from "./harness.js";

{
  // one run's changes to a person must not leak into the next run
  const a = company({ seed: 5 }),
    before = a.person("jordan").cfg.hourly;
  await act(a, a.minds.get("frank")!, a.person("frank"), { tool: "set_pay", who: "jordan", hourly: before! + 2 });
  check(
    "people: a raise in one run doesn't carry into the next",
    a.person("jordan").cfg.hourly === before! + 2 && company({ seed: 5 }).person("jordan").cfg.hourly === before,
  );
}
{
  // staffing: the same rules for every person and role
  const cop = (s: Sim, sys: string, name: string, args: Record<string, unknown>) =>
    callTool(s, sys, name, args, { kind: "orchestrator" }) as Promise<any>;
  for (const who of ROSTER.filter(r => r.role !== "owner")) {
    const s = company({ seed: 3 });
    new AppPlatform(s);
    await s.step(96 * 2 + 40);
    const before = staff(s).length,
      vans = s.trucks.size,
      van = who.truckId;
    giveNotice(s, s.person(who.id));
    await s.runUntil(x => x.person(who.id).status === "quit");
    const short = staff(s).length,
      o = s.openings.find(x => x.replaces === who.id)!;
    const gap =
      o.status === "open" &&
      !!o.startDay &&
      s.day <= o.startDay &&
      !bookingPool(s).some(p => p.id === who.id) &&
      ![...s.stores.chat.channels.values()].some(x => !x.is_dm && x.members.includes(who.id));
    await s.runUntil(() => !!o.hired);
    const p = s.people.get(o.hired ?? "");
    const paidAt = s.stores.hr.payroll.length;
    await s.runAll();
    const last = s.stores.hr.payroll.slice(paidAt + 1).flatMap(r => r.lines);
    check(
      `staffing: ${who.id} (${who.role}) can leave and be replaced`,
      short === before - 1 &&
        gap &&
        !!p &&
        p.cfg.role === who.role &&
        p.cfg.truckId === van &&
        s.trucks.size === vans &&
        staff(s).length <= before,
      JSON.stringify({ short, before, o, van: p?.cfg.truckId }),
    );
    check(
      `staffing: ${who.id}'s pay and jobs stop when they leave`,
      !last.some(l => l.employeeId === who.id && l.gross > 0) &&
        ![...s.jobs.values()].some(
          j =>
            j.assignedTo === who.id && j.arriveTick !== undefined && dayOf(j.arriveTick) > s.person(who.id).quitOnDay!,
        ),
    );
    check(
      `staffing: replacing ${who.id} costs money and shows in the books`,
      s.ledger.recruiting >= ROLES[who.role].hireCost * 0.9 &&
        s.stores.acct.txns.some(x => x.account === "Recruiting") &&
        staffingReport(s).daysShortHanded > 0,
    );
  }
  {
    const s = company({ seed: 3 });
    await s.step(96 + 40);
    giveNotice(s, s.person("priya"));
    check("staffing: work goes to whoever covers a vacant role", duty(s, "dispatch")?.id === "priya");
    await s.runUntil(x => x.person("priya").status === "quit");
    check("staffing: work goes to whoever covers once the role is vacant", duty(s, "dispatch")?.id === "denise");
  }
  {
    const s = company({ seed: 3 });
    const o = proposeHire(s, "csr", "too many missed calls", { start: 8.5, end: 17, days: [0, 1, 2, 3, 4] });
    await s.step(96);
    const n = staff(s).length;
    openPosition(s, o);
    await s.runUntil(() => !!o.hired);
    const p = s.person(o.hired!);
    check(
      "staffing: a hire adds to the team, works the hours asked for, and needs time to learn",
      staff(s).length === n + 1 &&
        p.cfg.shift.end === 17 &&
        upToSpeed(s, p) === 0 &&
        !p.cfg.outsideOffer &&
        !p.cfg.untrained,
    );
  }
  check(
    "staffing: job titles are understood",
    roleFrom("second CSR") === "csr" &&
      roleFrom("drain_tech") === "drain_tech" &&
      roleFrom("another journeyman plumber") === "tech" &&
      roleFrom("astronaut") === undefined,
  );
  {
    const s = company({ seed: 3 });
    await s.step(40);
    const r = await changeShift(
        s,
        s.person("denise"),
        { start: 8.5, end: 17, days: [0, 1, 2, 3, 4] },
        "Compass",
        "calls after 4pm go unanswered",
      ),
      old = s.person("denise").cfg.shift.end;
    await s.step(96);
    check(
      "shifts: agreed hours start the next day and show in HR",
      r.agreed &&
        old === 16.5 &&
        s.person("denise").cfg.shift.end === 17 &&
        s.stores.hr.employees.get("denise")!.schedule ===
          scheduleText({ start: 8.5, end: 17, days: [0, 1, 2, 3, 4] }) &&
        company({ seed: 3 }).person("denise").cfg.shift.end === 16.5,
    );
  }
  {
    const s = company({ seed: 3 });
    s.requireDelegation = true;
    await s.step(40);
    const err = async (f: () => Promise<unknown>) => {
      try {
        await f();
        return "";
      } catch (e) {
        return (e as Error).message;
      }
    };
    check(
      "shifts: Claude needs the owner's yes",
      /hasn't delegated/.test(
        await err(() =>
          cop(s, "hr", "shift_set", { employeeId: "denise", start: "08:30", end: "17:00", why: "late calls" }),
        ),
      ),
    );
    s.requireDelegation = false;
    check(
      "shifts: impossible hours are refused",
      /4 to 11 hours/.test(
        await err(() =>
          cop(s, "hr", "shift_set", { employeeId: "denise", start: "08:30", end: "09:00", why: "late calls" }),
        ),
      ) &&
        /own hours/.test(
          await err(() =>
            cop(s, "hr", "shift_set", { employeeId: "ray", start: "08:30", end: "17:00", why: "late calls" }),
          ),
        ),
    );
  }
  {
    const s = company({ seed: 3 });
    await cop(s, "hr", "shift_set", { employeeId: "marco", start: "10:00", end: "18:30", why: "evening jobs" }).catch(
      () => {},
    );
    s.person("marco").cfg.shift = { start: 10, end: 18.5, days: [0, 1, 2, 3, 4] };
    await s.step(96 * 12);
    const mine = [...s.jobs.values()].filter(
      j =>
        j.assignedTo === "marco" && !j.afterHours && j.createdTick > 40 && j.urgency !== "emergency" && !j.followUpOf,
    );
    check(
      "shifts: a tech on later hours gets later windows",
      mine.length > 3 && mine.every(j => (j.windowStartTick % 96) / 4 >= 10.5),
      mine.map(j => (j.windowStartTick % 96) / 4).join(" "),
    );
  }
  {
    // a job can be given a later window the same day, with the same person
    const s = company({ seed: 7, days: 10, historyDays: 28 });
    await s.runHistory();
    while (s.minute < 9 * 60) await s.tick();
    const j = [...s.jobs.values()].find(
        x =>
          x.status === "booked" &&
          !x.afterHours &&
          Math.floor(x.windowStartTick / 96) === s.day &&
          x.windowStartTick % 96 < 14 * 4 &&
          x.windowStartTick > s.t,
      )!,
      id = [...s.stores.fsm.jobs.values()].find(f => f._truthId === j.id)!.id,
      who = j.assignedTo,
      go = (start: string) =>
        callTool(s, "fsm", "dispatch_reschedule", { jobId: id, start }, { kind: "app", app: "x", user: "x" }).then(
          () => "",
          (e: Error) => e.message,
        );
    const past = await go(`${s.today}T08:00`),
      odd = await go(`${s.today}T13:00`),
      ok = await go(`${s.today}T14:00`);
    check(
      "schedule: a job moves to a later window the same day and stays with its plumber",
      ok === "" &&
        j.windowStartTick % 96 === 14 * 4 &&
        j.assignedTo === who &&
        s.routes.get(who!)!.filter(x => x === j.id).length === 1,
      ok,
    );
    check(
      "schedule: not into a window that has started or doesn't exist",
      /already started/.test(past) && /no window/.test(odd),
      `${past} / ${odd}`,
    );
  }
  {
    // money taken at the door never needed an invoice
    const s = company({ seed: 7, historyDays: 28 });
    await s.runHistory();
    const inv = [...s.stores.fsm.invoices.values()].filter(i => i.total > 0),
      door = inv.filter(i => i.payments[0]?.method === "card" && !i.sentOn);
    check(
      "scoring: jobs paid at the door aren't late invoices",
      door.length > 0 && MEASURES.slowInvoices.events(s).length === inv.length - door.length,
      `${MEASURES.slowInvoices.events(s).length} of ${inv.length}, ${door.length} at the door`,
    );
  }
  {
    const s = company({ seed: 3, historyDays: 28 });
    await s.runHistory();
    check("scoring: too early to judge on day one", progress(s, "lateArrivals").verdict === "too early");
    await s.runAll();
    const p = progress(s, "lateArrivals");
    check(
      "scoring: compares against the company's own starting point",
      p.start!.of > 100 && p.now!.of > 100 && p.verdict !== "too early",
    );
  }
}
finish("people");
