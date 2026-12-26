// Back-office follow-through: quotes customers want to think about, and getting
// invoices out the door. Both leak because the process has a gap, not because
// anyone is careless: nobody was ever assigned quote follow-up, and invoices go out
// when whoever keeps the books gets to them.
import type { Sim } from "./sim.js";
import type { JobTruth } from "../types.js";
import type { FsmInvoice, FsmQuote } from "../systems/stores.js";
import { dayAndTime, tickAt, dayOf, dayOfDate } from "../time.js";
import { priceItem } from "../config.js";
import { duty, worksOn } from "../people/staffing.js";
import { saw } from "../minds/mind.js";
import { createJob, findSlot, fsmJob } from "./jobs.js";

const QUOTE_LIFE_DAYS = 30;

/** Chance a customer says yes: rarely unprompted, often when someone follows up while it's fresh. */
function acceptChance(followedUpAfterDays: number | undefined): number {
  return followedUpAfterDays === undefined ? 0.05 : Math.max(0.08, 0.4 - 0.015 * followedUpAfterDays);
}

export function openQuote(s: Sim, j: JobTruth, codes: string[]) {
  const fj = fsmJob(s, j.id);
  if (!fj) return;
  const items = codes.map(c => {
    const it = priceItem(c);
    return { code: it.code, description: it.name, qty: 1, unitPrice: it.price };
  });
  const id = `est_${fj.number}`;
  s.stores.fsm.quotes.set(id, {
    id,
    jobId: fj.id,
    customerId: fj.customerId,
    items,
    total: items.reduce((a, i) => a + i.unitPrice, 0),
    status: "Open",
    createdOn: s.now,
    createdBy: fj.technicianIds[0],
    followUps: [],
  });
}

/** Someone writes down again what a customer was quoted, while they're still thinking about it. Returns why not, if it can't be done. */
export function writeQuote(s: Sim, j: JobTruth, codes: string[], by: string): string | undefined {
  if (j.status !== "completed" || !j.declinedWork)
    return "nobody is thinking about a price from that visit; quotes come from visits where the customer wanted to think about the work";
  const old = s.stores.fsm.quotes.get(`est_${fsmJob(s, j.id)?.number}`);
  if (old && old.status !== "Open") return `that quote is ${old.status.toLowerCase()} already`;
  openQuote(s, j, codes);
  const q = s.stores.fsm.quotes.get(`est_${fsmJob(s, j.id)?.number}`)!;
  if (old) Object.assign(old, { items: q.items, total: q.total });
  s.stores.fsm.quotes.set(q.id, old ?? q);
  s.log("quote.written", { quote: q.id, total: q.total, corrected: !!old }, by);
}

/** They bring up the quote itself, not just a price or some repair. */
export const ABOUT_A_QUOTE =
  /\b(quot(e|ed|es)|estimates?)\b|\bstill (want|interested|thinking|like|considering)\b|\b(decided (on|about)|go(ing)? ahead with)\b/i;
export function followUpQuote(s: Sim, quoteId: string, by: string) {
  const q = s.stores.fsm.quotes.get(quoteId);
  if (q?.status === "Open") q.followUps.push({ on: s.now, by });
}

/** Someone corrects a bill downwards, to nothing if need be. What was already paid above the new total goes back to the customer. */
export function correctBill(s: Sim, inv: FsmInvoice, total: number, by: string, why: string): number {
  const off = inv.total - total,
    paid = inv.payments.reduce((a, p) => a + p.amount, 0),
    back = Math.max(0, paid - total);
  inv.total = total;
  inv.balance = Math.max(0, total - paid);
  inv.discountNote = [inv.discountNote, `corrected by ${by}: ${why}`].filter(Boolean).join("; ");
  if (back) inv.payments.push({ on: s.now, amount: -back, method: "refund" });
  if (!inv.balance) inv.status = "Paid";
  s.ledger.revenue -= off;
  if (!s.inHistory && dayOfDate(inv.createdOn.slice(0, 10)) < dayOf(s.joinTick)) s.ledgerAtJoin.revenue -= off; // it was earned before, so it's lost there too
  s.ledger.cashCollected -= back;
  const due = s.ar.find(x => x.invoiceId === inv.id);
  if (due) {
    s.ledger.arOutstanding -= due.amount - inv.balance;
    due.amount = inv.balance;
    if (!inv.balance) s.ar = s.ar.filter(x => x !== due);
  }
  if (s.postedInvoices.has(inv.id)) {
    const customer = s.stores.fsm.customers.get(inv.customerId)?.name;
    s.stores.addTxn({ date: s.today, account: "Sales:Service", amount: -off, memo: `Correction ${inv.id}`, customer });
    if (back) s.stores.addTxn({ date: s.today, account: "Undeposited Funds", amount: -back, memo: `Refund ${inv.id}` });
  }
  s.log("invoice.corrected", { invoice: inv.id, off, back, why }, by);
  return back;
}

/** The visit for work they were quoted and said yes to, whoever put it on the board. */
function takeUpQuote(s: Sim, q: FsmQuote, quoted: JobTruth, visit: JobTruth) {
  if (visit.status === "booked") visit.presetItems = q.items.map(i => i.code);
  visit.followUpOf = quoted.id;
  q.status = "Accepted";
  q.closedOn = s.now;
  s.log("quote.accepted", { quote: q.id, total: q.total, followedUp: q.followUps.length > 0 });
}
/** Is this visit for the work they were quoted? The first visit is often booked as another kind of work than what it turned up. */
const sameWork = (q: FsmQuote, quoted: JobTruth, visit: JobTruth) =>
  visit.customerId === quoted.customerId &&
  [quoted.category, ...q.items.map(i => priceItem(i.code).category)].includes(visit.category);
/** Someone books a visit by hand for a customer who has said yes to a quote for that work: this is that visit. */
export function bookedByHand(s: Sim, j: JobTruth) {
  for (const q of s.stores.fsm.quotes.values()) {
    const quoted = s.jobs.get(s.stores.fsm.jobs.get(q.jobId)!._truthId)!;
    if (q.status === "Open" && q._yes && sameWork(q, quoted, j)) return takeUpQuote(s, q, quoted, j);
  }
}

/** Once each weekday morning: customers with an open quote decide. */
export async function processQuotes(s: Sim) {
  for (const q of s.stores.fsm.quotes.values()) {
    if (q.status !== "Open") continue;
    const created = dayOfDate(q.createdOn),
      age = s.day - created;
    const fuAge = q.followUps.length ? dayOfDate(q.followUps[0].on) - created : undefined;
    // one draw per quote, so runs with and without follow-up stay comparable
    const truthJob = s.jobs.get(s.stores.fsm.jobs.get(q.jobId)!._truthId)!;
    const r = s.rng(`quote:${truthJob.id}`);
    // they weigh it up once on their own, and again if someone follows up
    const roll = r.next(),
      decideAge = (fuAge ?? 5) + r.int(1, 4),
      moment = fuAge === undefined ? "own" : "asked";
    if (age >= decideAge && q._weighed !== moment) {
      const choice = await s.customerDecides("customer.quote", truthJob.customerId, () =>
        roll < acceptChance(fuAge) ? "book_it" : "not_now",
      );
      q._weighed = moment;
      q._yes = choice === "book_it";
    }
    const already =
      q._yes &&
      [...s.jobs.values()].find(
        j =>
          sameWork(q, truthJob, j) &&
          j.createdTick > truthJob.endTick! &&
          j.status !== "canceled" &&
          !j.callbackOfJobId &&
          !j.onlyCheck,
      );
    if (already) takeUpQuote(s, q, truthJob, already);
    else if (q._yes) {
      const d = duty(s, "dispatch"),
        slot = findSlot(s, truthJob.category, "soon", tickAt(s.day + 1, 6), 10);
      if (!slot) continue;
      const nj = createJob(s, {
        id: `${truthJob.id}-Q`,
        customerId: truthJob.customerId,
        fsmCustomerId: q.customerId,
        category: truthJob.category,
        urgency: "soon",
        slot,
        afterHours: false,
        createdBy: d?.id ?? "office",
        summary: `accepted quote ${q.id}`,
      });
      takeUpQuote(s, q, truthJob, nj);
      if (d && worksOn(d, s.day))
        saw(
          s,
          d.id,
          `${s.customers.get(nj.customerId)!.name.split(" (")[0]} said yes to the quote from #${fsmJob(s, truthJob.id)?.number}. You booked it as #${fsmJob(s, nj.id)?.number}, ${dayAndTime(nj.windowStartTick)} with ${s.person(nj.assignedTo!).cfg.name.split(" ")[0]}.`,
        );
    } else if (age > QUOTE_LIFE_DAYS) {
      q.status = "Expired";
      q.closedOn = s.now;
    }
  }
}

export function sendInvoice(s: Sim, inv: FsmInvoice, by: string): boolean {
  if (inv.status !== "Draft") return false;
  inv.status = "Posted";
  inv.sentOn = s.now;
  inv.sentBy = by;
  const a = s.ar.find(x => x.invoiceId === inv.id);
  if (a) a.dueDay = s.day + a.payAfterDays;
  return true;
}
