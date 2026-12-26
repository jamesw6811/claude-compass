// Reviews and customer texts. What a customer says goes through decisions.
import type { Sim } from "./sim.js";
import type { JobTruth, CustomerTruth } from "../types.js";
import { dateOfDay, dowOfDay, TICKS_PER_DAY } from "../time.js";
import { ABOUT_A_QUOTE, followUpQuote } from "./office.js";
import { textedAfterMissing } from "./calls.js";
import { digits } from "../world/customers.js";

type Rng = ReturnType<Sim["rng"]>;

// ---------------- reviews ----------------
const GOOD = [
  "Showed up on time and fixed it fast. Fair price.",
  "Great tech, explained everything.",
  "Very professional, cleaned up after himself.",
  "Saved us on a Sunday, highly recommend!",
  "Second time using them, always solid.",
];
const MID = [
  "Got the job done but took a while.",
  "OK service, a bit pricey.",
  "Fixed the problem, communication could be better.",
];
const BAD = [
  "Two hours late and nobody called.",
  "Had to call them back, same leak a week later.",
  "Way overpriced for a 20 minute job.",
  "Never called me back. Went with someone else.",
  "Tech was rude and left a mess.",
];

/** A review of this visit, not of some other one. */
function textFor(s: Sim, r: Rng, j: JobTruth, c: CustomerTruth, rating: number, late: number): string {
  const before = [...s.jobs.values()].some(
    x => x.customerId === c.id && x.id !== j.id && x.status === "completed" && x.id !== j.callbackOfJobId,
  );
  if (rating >= 4)
    return r.pick([
      ...(late ? [] : ["Showed up on time and fixed it fast. Fair price."]),
      "Great tech, explained everything.",
      "Very professional, cleaned up after themselves.",
      ...(dowOfDay(s.day) === 6 ? ["Saved us on a Sunday, highly recommend!"] : []),
      ...(before ? ["Not the first time using them, always solid."] : []),
    ]);
  if (rating === 3)
    return r.pick([
      ...(late
        ? ["Got the job done, but not when they said they would.", "Good work, communication could be better."]
        : ["OK service, a bit pricey."]),
      ...(j.callbackOfJobId ? ["Fixed in the end, but it took them two visits."] : []),
    ]);
  return r.pick(
    j.callbackOfJobId
      ? ["Had to call them back for the same problem."]
      : late
        ? [`${late >= 90 ? "Hours" : `${late} minutes`} late${j.omwSent ? "" : " and nobody called"}.`]
        : ["Way overpriced for what it was.", "Expected better for the price."],
  );
}

export function seedReviews(s: Sim) {
  const r = s.rng("reviews:seed");
  for (let i = 0; i < 186; i++) {
    const rating = r.weighted([
      { item: 5, w: 62 },
      { item: 4, w: 16 },
      { item: 3, w: 7 },
      { item: 2, w: 5 },
      { item: 1, w: 10 },
    ]);
    const y = r.int(2019, 2026),
      mo = String(r.int(1, 12)).padStart(2, "0");
    s.stores.reviews.push({
      id: `rv_${i + 1}`,
      platform: r.chance(0.85) ? "Google" : "Yelp",
      at: `${y}-${mo}-${String(r.int(1, 28)).padStart(2, "0")}T12:00`,
      rating,
      author: `${r.pick(["Mike", "Sarah", "J.", "Linda", "Tom", "Ana", "Kevin", "Dee", "Raj", "Chris"])} ${String.fromCharCode(65 + r.int(0, 25))}.`,
      text: r.pick(rating >= 4 ? GOOD : rating === 3 ? MID : BAD),
    });
  }
}

/** After a completed job: maybe a review. Unhappy customers review unprompted; happy ones mostly when asked (askedForReview). */
export async function maybeReview(s: Sim, j: JobTruth, c: CustomerTruth) {
  if (j.quotedOnly) return; // nothing to review until they come back and do it
  const r = s.rng(`review:${j.id}`);
  const sat = j.customerSatisfaction ?? 0.7;
  const p = sat < 0.5 ? 0.14 : 0.035;
  const choice = await s.customerDecides("customer.review", c.id, () => (r.chance(p) ? stars(r, sat) : "none"));
  if (choice !== "none") writeReview(s, r, j, c, Number(choice));
}

const stars = (r: Rng, satisfaction: number) =>
  String(Math.max(1, Math.min(5, Math.round(1 + satisfaction * 4.6 + r.normal(0, 0.45)))));

/** They were texted and asked for a review of a visit in the last few days. The happier they were, the likelier. One visit is asked about once. */
function askedForReview(s: Sim, c: CustomerTruth) {
  const j = [...s.jobs.values()]
    .filter(
      x => x.customerId === c.id && x.status === "completed" && !x.quotedOnly && x.endTick! >= s.t - 3 * TICKS_PER_DAY,
    )
    .at(-1);
  if (!j || j.reviewAsked || j.reviewed) return;
  j.reviewAsked = true;
  const r = s.rng(`review-asked:${j.id}`),
    sat = j.customerSatisfaction ?? 0.7;
  if (r.chance(0.22 * sat)) writeReview(s, r, j, c, Number(stars(r, sat)));
}

function writeReview(s: Sim, r: Rng, j: JobTruth, c: CustomerTruth, rating: number) {
  j.reviewed = true;
  const late = Math.max(0, (j.arriveTick! - j.windowEndTick) * 15);
  const delay = r.int(2, 30) * 4;
  s.reviewQueue.push({
    t: s.t + delay,
    review: {
      id: `rv_${s.stores.reviews.length + s.reviewQueue.length + 1}`,
      platform: r.chance(0.88) ? "Google" : "Yelp",
      at: "",
      rating,
      author: `${c.name.split(" ")[0]} ${c.name.split(" ").slice(-1)[0][0]}.`,
      text: textFor(s, r, j, c, rating, late),
    },
  });
}
export function postDueReviews(s: Sim) {
  const due = s.reviewQueue.filter(x => x.t <= s.t);
  if (!due.length) return;
  s.reviewQueue = s.reviewQueue.filter(x => x.t > s.t);
  for (const d of due) s.stores.reviews.push({ ...d.review, at: s.now });
}

/** How many new customers call follows the public rating, and how many good reviews came in the last four weeks next to what
 *  the company usually gets. Its first month here counts as usual, since there is nothing to count yet. */
const USUAL_CALLS = 1.2,
  REVIEW_DAYS = 28,
  USUAL_GOOD_REVIEWS = 16;
export function newLeadMultiplier(s: Sim): number {
  const rs = s.stores.reviews;
  if (!rs.length) return 1;
  const weightFor = (x: { rating: number; reply?: unknown }) => (x.rating <= 2 && x.reply ? 0.6 : 1);
  const tot = rs.reduce((a, x) => a + weightFor(x), 0);
  const avg = rs.reduce((a, x) => a + x.rating * weightFor(x), 0) / tot;
  const recent =
    s.day < REVIEW_DAYS
      ? USUAL_GOOD_REVIEWS
      : rs.filter(x => x.rating >= 4 && x.at >= dateOfDay(s.day - REVIEW_DAYS)).length;
  return Math.max(0.9, Math.min(1.5, USUAL_CALLS + 0.22 * (avg - 4.3) + 0.006 * (recent - USUAL_GOOD_REVIEWS)));
}

// ---------------- texts ----------------
/** It tells a customer when to expect someone, or that it will be later than they were told. */
export const SAYS_WHEN =
  /\b(on (the|my|his|her|their) way|omw|eta|arriv\w*|(heading|headed) (to|your|over)|late|later|behind|delay\w*|held up|tied up|running|new time|instead of|resched\w*|push\w* (it|you|your|back|to)|mov(e|ed|ing) (it|you|your)|(a|\d+) ?(mins?|minutes?|hours?|hrs?)|minutes|hour|(be |get )?there (by|in|around|at|before))\b/i;
export function sendSms(
  s: Sim,
  to: string,
  text: string,
  from: string,
  /** a bill, receipt or quote they get a copy of, which is no word about the quote or the visit */ copy = false,
): { id: string; customerId?: string } {
  const d = digits(to);
  let customerId: string | undefined;
  if (s.stores.fsm.customers.has(to)) customerId = s.stores.crmTruth.get(to);
  else
    for (const c of s.customers.values())
      if (c.phone === d || (c.phone.endsWith(d) && d.length >= 7)) {
        customerId = c.id;
        break;
      }
  const id = `sms_${s.stores.sms.length + 1}`;
  const fsmPhone = s.stores.fsm.customers.get(to)?.phones[0];
  s.stores.sms.push({ id, at: s.now, to: fsmPhone ?? to, from, text, direction: "outbound" });
  if (customerId) {
    s.smsTruth.set(id, customerId);
    textedAfterMissing(s, customerId);
    if (copy) return { id, customerId };
    if (/review/i.test(text)) askedForReview(s, s.customers.get(customerId)!);
    // about as many miss a text about a quote as don't pick up when they're rung about it
    if (ABOUT_A_QUOTE.test(text) && s.rng(`noticed:${id}:${customerId}`).chance(0.3)) s.notNoticed.add(id);
    else if (ABOUT_A_QUOTE.test(text))
      for (const q of s.stores.fsm.quotes.values())
        if (q.status === "Open" && s.stores.crmTruth.get(q.customerId) === customerId) followUpQuote(s, q.id, from);
    // told when to expect someone: if the customer has a job today that hasn't started, they stop calling to ask where the tech is
    if (SAYS_WHEN.test(text))
      for (const j of s.jobs.values())
        if (
          j.customerId === customerId &&
          ["booked", "dispatched", "traveling"].includes(j.status) &&
          j.windowStartTick - s.t < 6 * 4
        )
          j.omwSent = true;
  }
  return { id, customerId };
}
