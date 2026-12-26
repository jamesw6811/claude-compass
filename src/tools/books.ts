import type { Sim } from "../engine/sim.js";

/** P&L built only from what's been posted to the books (lags and miscategorizes like real books do). */
export function pnlFromBooks(s: Sim, from: string, to: string) {
  const by: Record<string, number> = {};
  for (const t of s.stores.acct.txns) {
    if (t.date < from || t.date > to) continue;
    if (t.account === "Undeposited Funds" || t.account === "Accounts Receivable") continue; // balance-sheet
    by[t.account] = (by[t.account] ?? 0) + t.amount;
  }
  const income = Object.entries(by)
    .filter(([k]) => k.startsWith("Sales") || k === "Other Income")
    .reduce((a, [, v]) => a + v, 0);
  const cogs = Object.entries(by)
    .filter(([k]) => k.startsWith("Cost of Goods") || k === "Subcontractors")
    .reduce((a, [, v]) => a + v, 0);
  const expenses = Object.entries(by)
    .filter(
      ([k]) =>
        !k.startsWith("Sales") && k !== "Other Income" && !k.startsWith("Cost of Goods") && k !== "Subcontractors",
    )
    .reduce((a, [, v]) => a + v, 0);
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    from,
    to,
    accounts: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, round(v)])),
    totalIncome: round(income),
    totalCogs: round(-cogs),
    grossProfit: round(income + cogs),
    totalExpenses: round(-expenses),
    netIncome: round(income + cogs + expenses),
    note: "Payroll wages for field staff are booked under Payroll Expenses, not COGS.",
  };
}
