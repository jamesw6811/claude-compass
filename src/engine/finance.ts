// Money: truth ledger plus what lands in the accounting system (QuickBooks-like).
import { fsmJob } from "./jobs.js";
import type { Sim } from "./sim.js";
import type { JobTruth } from "../types.js";
import type { Rng } from "../rng.js";
import { CARD_FEE, OVERHEAD_ANNUAL, HEALTH_PER_FT_MONTH, PAYROLL_BURDEN, ROLES } from "../config.js";
import { dateOfDay, dayOfDate, dowOfDay, monthOfDay, stamp, tickAt } from "../time.js";
import { billRecruiting, duty, timeForOwnJob } from "../people/staffing.js";

export interface ArItem {
  invoiceId: string;
  jobId: string;
  amount: number;
  dueDay: number;
  payAfterDays: number;
  willPay: boolean;
}

export function recordJobRevenue(s: Sim, j: JobTruth, paidOnSite: boolean, r: Rng) {
  const amt = j.chargedPrice;
  if (amt <= 0) return;
  s.ledger.revenue += amt;
  if (paidOnSite) {
    s.ledger.cashCollected += amt;
    s.ledger.cardFees += amt * CARD_FEE;
  } else {
    s.ledger.arOutstanding += amt;
    const fj = fsmJob(s, j.id)!;
    s.ar.push({
      invoiceId: fj.invoiceId!,
      jobId: j.id,
      amount: amt,
      dueDay: Infinity,
      payAfterDays: Math.max(1, Math.round(r.lognormal(11, 0.6))), // the clock starts when the invoice is sent
      willPay: r.chance(0.96),
    });
  }
}

/** Whoever keeps the books posts yesterday's sales most mornings; lag depends on how careful they are */
export function postSalesToAccounting(s: Sim) {
  const r = s.rng(`acct:post:${s.day}`);
  const books = duty(s, "books");
  if (
    !books ||
    books.sickDays.has(s.day) ||
    books.ptoDays.has(s.day) ||
    !r.chance((0.55 + 0.4 * books.cfg.traits.diligence) * timeForOwnJob(s, books))
  )
    return;
  const posted = s.postedInvoices;
  for (const inv of s.stores.fsm.invoices.values()) {
    if (posted.has(inv.id) || inv.total <= 0 || inv.status === "Draft") continue;
    posted.add(inv.id);
    const acct = r.chance(0.05) ? "Other Income" : "Sales:Service"; // occasional miscategorization
    s.stores.addTxn({
      date: s.today,
      account: acct,
      amount: inv.total,
      memo: `Invoice ${inv.id}`,
      customer: s.stores.fsm.customers.get(inv.customerId)?.name,
    });
    for (const p of inv.payments)
      s.stores.addTxn({
        date: s.today,
        account: "Undeposited Funds",
        amount: p.amount,
        memo: `Card payment ${inv.id}`,
      });
  }
}

export function dailyCollections(s: Sim) {
  const due = s.ar.filter(a => a.dueDay === s.day);
  for (const a of due) {
    if (!a.willPay) continue;
    const inv = s.stores.fsm.invoices.get(a.invoiceId)!;
    inv.payments.push({
      on: stamp(tickAt(s.day, 10)),
      amount: a.amount,
      method: s.rng(`pay:${a.invoiceId}`).chance(0.6) ? "check" : "ach",
    });
    inv.balance = 0;
    inv.status = "Paid";
    inv.paidOn = s.today;
    s.ledger.arOutstanding -= a.amount;
    s.ledger.cashCollected += a.amount;
    s.stores.addTxn({
      date: s.today,
      account: "Accounts Receivable",
      amount: -a.amount,
      memo: `Payment ${a.invoiceId}`,
    });
  }
  s.ar = s.ar.filter(a => a.dueDay !== s.day || !a.willPay);
}

/** month-start bills: overhead, leases, health insurance */
export function monthlyBills(s: Sim) {
  const d = s.day;
  const isMonthStart = d === 0 || monthOfDay(d) !== monthOfDay(d - 1);
  if (!isMonthStart || d >= s.days || monthOfDay(d) - monthOfDay(s.historyDays) > 2) return;
  const date = dateOfDay(d);
  for (const [k, v] of Object.entries(OVERHEAD_ANNUAL)) {
    const amt = Math.round(v / 12);
    s.ledger.overhead += amt;
    s.stores.acct.bills.push({
      id: `BILL-${s.stores.acct.bills.length + 1}`,
      vendor: k.replace(/_/g, " "),
      date,
      amount: amt,
      memo: `${date.slice(0, 7)} ${k}`,
      paid: true,
    });
    s.stores.addTxn({
      date,
      account: k.startsWith("insurance")
        ? "Insurance"
        : k.startsWith("rent")
          ? "Rent"
          : k.startsWith("software")
            ? "Software & Subscriptions"
            : "Office & Admin",
      amount: -amt,
      memo: k,
    });
  }
  for (const tr of s.trucks.values()) {
    s.ledger.vehicleLease += tr.leasePerMonth;
    s.stores.addTxn({
      date,
      account: "Vehicle Lease",
      amount: -tr.leasePerMonth,
      memo: `${tr.id} lease`,
      vendor: "Ford Credit / Ally",
    });
  }
  const ft = [...s.people.values()].filter(p => p.cfg.fullTime && p.status !== "quit" && !p.cfg.healthWaived).length;
  s.ledger.health += ft * HEALTH_PER_FT_MONTH;
  s.stores.addTxn({
    date,
    account: "Employee Benefits",
    amount: -ft * HEALTH_PER_FT_MONTH,
    memo: "Health insurance",
    vendor: "Horizon BCBS",
  });
}

/** weekly payroll from the HR system's timesheets (what's *reported*, not truth) */
export function runPayroll(s: Sim) {
  const end = Math.min(s.day, s.days - 1),
    last = s.stores.hr.payroll.at(-1)?.periodEnd,
    start = Math.max(end - 6, last === undefined ? 0 : dayOfDate(last) + 1); // a short last period pays only its own days
  const lines: { employeeId: string; hours: number; gross: number }[] = [];
  for (const p of s.people.values()) {
    if (p.cfg.role === "contractor") continue;
    const emp = s.stores.hr.employees.get(p.id);
    if (!emp) continue;
    if (emp.status === "terminated" && (p.quitOnDay ?? 9999) < start) continue;
    let gross = 0,
      hours = 0;
    if (p.cfg.salary) {
      // someone who started or left during the week is paid for the days they were here
      const here = Array.from({ length: end - start + 1 }, (_, i) => start + i).filter(
        d => dowOfDay(d) < 5 && d >= (p.startDay ?? 0) && d < (p.quitOnDay ?? Infinity),
      ).length;
      gross = ((p.cfg.salary / 52) * here) / 5;
      hours = 8 * here;
    } else {
      const ts = s.stores.hr.timesheets.filter(
        t => t.employeeId === p.id && t.date >= dateOfDay(start) && t.date <= dateOfDay(end),
      );
      hours = ts.reduce((a, t) => a + t.hours, 0);
      const sick = s.stores.hr.pto
        .filter(x => x.employeeId === p.id && x.date >= dateOfDay(start) && x.date <= dateOfDay(end))
        .reduce((a, x) => a + x.hours, 0);
      const rate = emp.rate;
      gross = Math.min(40, hours) * rate + Math.max(0, hours - 40) * rate * 1.5 + sick * rate;
      hours += sick;
    }
    gross = Math.round(gross * 100) / 100;
    lines.push({ employeeId: p.id, hours: Math.round(hours * 100) / 100, gross });
    if (p.cfg.role === "owner") s.ledger.ownerSalary += gross;
    else if (ROLES[p.cfg.role].field || p.cfg.role === "apprentice") s.ledger.fieldLaborCost += gross;
    else s.ledger.officeLaborCost += gross;
    s.ledger.burden += gross * PAYROLL_BURDEN;
  }
  const total = Math.round(lines.reduce((a, l) => a + l.gross, 0) * 100) / 100;
  const run = {
    id: `PR-${s.stores.hr.payroll.length + 1}`,
    periodStart: dateOfDay(start),
    periodEnd: dateOfDay(end),
    payDate: dateOfDay(end + 5),
    lines,
    total,
  };
  s.stores.hr.payroll.push(run);
  s.stores.addTxn({
    date: dateOfDay(end),
    account: "Payroll Expenses:Wages",
    amount: -total,
    memo: run.id,
    vendor: "Gusto",
  });
  s.stores.addTxn({
    date: dateOfDay(end),
    account: "Payroll Expenses:Taxes",
    amount: -Math.round(total * PAYROLL_BURDEN),
    memo: run.id,
    vendor: "Gusto",
  });
  // contractor (1099) paid weekly
  const owed = s.ledger.contractorCost - s.contractorPaid;
  if (owed > 0) {
    s.contractorPaid += owed;
    s.stores.addTxn({
      date: dateOfDay(end),
      account: "Subcontractors",
      amount: -Math.round(owed),
      memo: "after-hours coverage",
      vendor: [...s.people.values()].filter(p => p.cfg.role === "contractor").at(-1)?.cfg.name,
    });
  }
  // parts: weekly supply-house statement
  const parts = s.ledger.partsCost - s.partsBilled;
  for (const b of s.stores.acct.bills) if (b.vendor === "Ferguson Plumbing Supply") b.paid = true; // last week's, before this week's comes in
  if (parts > 0) {
    s.partsBilled += parts;
    s.stores.acct.bills.push({
      id: `BILL-${s.stores.acct.bills.length + 1}`,
      vendor: "Ferguson Plumbing Supply",
      date: dateOfDay(end),
      amount: Math.round(parts),
      memo: "weekly statement",
      paid: false,
    });
    s.stores.addTxn({
      date: dateOfDay(end),
      account: "Cost of Goods Sold:Materials",
      amount: -Math.round(parts),
      memo: "Ferguson weekly",
      vendor: "Ferguson Plumbing Supply",
    });
  }
  const fuel = s.ledger.fuel - s.fuelBilled;
  if (fuel > 0) {
    s.fuelBilled += fuel;
    s.stores.addTxn({
      date: dateOfDay(end),
      account: "Vehicle:Fuel",
      amount: -Math.round(fuel),
      memo: "WEX fuel card",
      vendor: "WEX",
    });
  }
  weeklyCharges(s, dateOfDay(end));
}

/** What the company pays as it goes and never gets a bill for: it shows up in the books once a week. */
const WEEKLY: [keyof Sim["ledger"], string, string, string][] = [
  ["marketing", "Advertising", "leads from ads", "Google Local Services"],
  ["cardFees", "Merchant Fees", "card processing", "Stripe"],
];
function weeklyCharges(s: Sim, date: string) {
  for (const [k, account, memo, vendor] of WEEKLY) {
    const owed = Math.round(s.ledger[k] - (s.charged[k] ?? 0));
    if (owed > 0) {
      s.charged[k] = (s.charged[k] ?? 0) + owed;
      s.stores.addTxn({ date, account, amount: -owed, memo, vendor });
    }
  }
}

export function closeQuarter(s: Sim) {
  billRecruiting(s);
  // pay out any partial final week
  if (
    s.stores.hr.payroll.length === 0 ||
    s.stores.hr.payroll[s.stores.hr.payroll.length - 1].periodEnd < dateOfDay(s.days - 1)
  )
    runPayroll(s);
}

/** Since the orchestrator joined; the whole run when there is no history. */
export function pnl(s: Sim) {
  const L = { ...s.ledger };
  for (const k of Object.keys(L) as (keyof typeof L)[]) if (k !== "arOutstanding") L[k] -= s.ledgerAtJoin[k];
  const revenue = L.revenue;
  const cogs = L.partsCost + L.fieldLaborCost + L.contractorCost + L.fieldLaborCost * PAYROLL_BURDEN;
  const gross = revenue - cogs;
  const opex =
    L.officeLaborCost +
    L.ownerSalary +
    (L.officeLaborCost + L.ownerSalary) * PAYROLL_BURDEN +
    L.health +
    L.fuel +
    L.vehicleLease +
    L.vehicleRepair +
    L.marketing +
    L.cardFees +
    L.overhead +
    L.recruiting;
  const net = gross - opex;
  return {
    revenue,
    cogs,
    grossProfit: gross,
    grossMargin: revenue ? gross / revenue : 0,
    opex,
    netProfit: net,
    netMargin: revenue ? net / revenue : 0,
    detail: { ...L },
  };
}
