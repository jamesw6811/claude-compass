// Inbound phone handling: CSR, overflow, voicemail, after-hours forwarding,
// booking (with the customer's say), complaints and voicemail call-backs.
import type { Sim } from "./sim.js";
import type { CallTruth, CustomerTruth, JobTruth, Person } from "../types.js";
import {
  dayAndTime,
  outsideHours,
  TICK_MIN,
  stamp,
  minToTicks,
  tickAt,
  dowOfDay,
  dayOf,
  TICKS_PER_DAY,
} from "../time.js";
import { findSlot, createJob, fsmJob, bookingPool, canDo, jobsOn, slotAt, slotNow, type Slot } from "./jobs.js";
import { formatPhoneMessy, typo, PM_ID } from "../world/customers.js";
import { AFTER_HOURS_PREMIUM, COMPANY, MARKETING_COST_PER_NEW_LEAD } from "../config.js";
import { first, saw } from "../minds/mind.js";
import { duty, employed, learningTime, staff, worksOn, ownerOf } from "../people/staffing.js";
import { scheduleAfterHours } from "./field.js";

const DUR: Record<string, [number, number]> = {
  new_job: [4, 8],
  callback: [3, 6],
  status: [1, 3],
  billing: [3, 6],
  complaint: [5, 10],
  vendor: [1, 3],
  spam: [0.3, 1],
};

function onShift(s: Sim, p: Person): boolean {
  if (!worksOn(p, s.day)) return false;
  const h = s.minute / 60,
    sh = p.cfg.shift;
  return h >= sh.start + p.lateMinToday / 60 && h < sh.end;
}
const lineFree = (s: Sim, id: string) => (s.busyUntil.get(id) ?? -1) <= s.t;

export async function processTick(s: Sim) {
  // scheduled callbacks become inbound "it's leaking again" calls
  const due = s.scheduledCallbacks.filter(c => c.day === s.day && !c.done);
  for (const cb of due) {
    const r = s.rng(`cb:${cb.jobId}`);
    if (s.minute !== Math.floor((r.int(8, 15) * 60) / TICK_MIN) * TICK_MIN) continue;
    cb.done = true;
    const orig = s.jobs.get(cb.jobId)!;
    s.pendingCalls.push({
      id: `CALL-CB-${cb.jobId}`,
      t: s.t,
      customerId: orig.customerId,
      intent: "callback",
      category: orig.category,
      urgency: "soon",
      afterHours: dowOfDay(s.day) >= 5,
      answered: false,
      durationMin: 0,
      booked: false,
      paidLead: false,
      gist: `the ${orig.category.replace("_", " ")} you fixed is acting up again`,
      callbackOf: orig.id,
    });
  }
  // on-call plumbers ring back when they said they would
  const promised = s.nightCallbacks.filter(x => x.t <= s.t);
  s.nightCallbacks = s.nightCallbacks.filter(x => x.t > s.t);
  for (const x of promised) {
    if (s.calls.some(c => c.id === x.callId && (c.returnedCallTick !== undefined || c.booked))) continue; // they've talked since
    const call = s.calls.find(c => c.id === x.callId)!,
      cust = s.customers.get(call.customerId!)!,
      by = s.person(x.by),
      r = s.rng(`nightvm:${call.id}`),
      line = s.rng(`nightout:${call.id}`);
    call.returnedCallTick = s.t;
    dialed(s, by, `pc_out_${call.id.slice(5)}`, formatPhoneMessy(line, cust.phone), line.int(60, 300), ["vm-callback"]);
    if (employed(by) && (await stillWants(s, cust, () => !r.chance(call.urgency === "emergency" ? 0.45 : 0.2))))
      await book(s, call, cust, by, true);
    else call.reasonNotBooked = "booked_elsewhere";
    saw(
      s,
      by.id,
      `You rang back about last night's message. ${howItWent(s, call, call.jobId ? s.jobs.get(call.jobId) : undefined)}`.replace(
        "last night's",
        dayOf(call.t) === s.day ? "tonight's" : "last night's",
      ),
    );
  }
  const now = s.pendingCalls.filter(c => c.t === s.t);
  if (now.length) s.pendingCalls = s.pendingCalls.filter(c => c.t !== s.t);
  for (const call of now) if (!spokenTo(s, call) && !takenCareOf(s, call)) await handleCall(s, call);
}
/** We've been there for this kind of thing, or are about to, so they don't ring about it as if it were new. */
export const seenTo = (s: Sim, customerId: string, category: string, unit?: number) =>
  [...s.jobs.values()].some(
    j =>
      j.customerId === customerId &&
      j.category === category &&
      j.status !== "canceled" &&
      (unit === undefined || new RegExp(`unit ${unit}\\b`).test(j.symptom ?? "")),
  );
/** The day's calls are known in the morning, and someone may have booked them in since. */
function takenCareOf(s: Sim, call: CallTruth): boolean {
  const unit = /unit (\d+)/.exec(call.gist)?.[1];
  if (call.intent !== "new_job" || !call.customerId || !call.category) return false;
  if (!seenTo(s, call.customerId, call.category, unit ? Number(unit) : undefined)) return false;
  s.log("call.not_needed", { call: call.id });
  return true;
}
/** They meant to ring again, but someone here has dealt with them since. */
function spokenTo(s: Sim, call: CallTruth): boolean {
  let first = call.retryOf ? s.calls.find(c => c.id === call.retryOf) : undefined;
  while (first?.retryOf) first = s.calls.find(c => c.id === first!.retryOf);
  if (!first) return false;
  const since = first.t,
    done =
      s.calls.some(
        c =>
          c.customerId === call.customerId &&
          c.t >= since &&
          (c.answered || c.booked || c.returnedCallTick !== undefined),
      ) ||
      [...s.jobs.values()].some(
        j => j.customerId === call.customerId && j.createdTick >= since && j.status !== "canceled",
      ) ||
      s.events.some(
        e =>
          e.kind === "mind.customer_call" &&
          e.t >= since &&
          (e.data as { customer: string }).customer === call.customerId,
      );
  if (done) s.log("call.not_needed", { call: call.id });
  return done;
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
/** Questions about a visit come from someone who has one: whoever that is when the phone rings. */
function asksAboutVisit(s: Sim, call: CallTruth): boolean {
  const r = s.rng(`visit:${call.id}`),
    move = /move/.test(call.gist),
    open = [...s.jobs.values()].filter(
      j =>
        !j.afterHours &&
        j.createdTick < s.t &&
        (j.status === "booked" || (!move && j.status === "traveling")) &&
        j.windowEndTick > s.t - 8,
    ),
    today = open.filter(j => dayOf(j.windowStartTick) === s.day),
    pool = !move && today.length ? today : open;
  if (!pool.length) return false;
  const j = r.pick(pool);
  call.customerId = j.customerId;
  call.visitId = j.id;
  if (move) {
    s.askedToMove.set(j.customerId, s.t);
    let day = dayOf(j.windowStartTick) + r.int(1, 3);
    while (dowOfDay(day) > 4) day++;
    call.gist = `can I move my appointment to ${DAYS[dowOfDay(day)]} ${r.pick(["morning", "afternoon"])}?`;
  } else if (dayOf(j.windowStartTick) !== s.day || j.windowStartTick > s.t)
    call.gist = "what time is the plumber coming?";
  return true;
}
/** Questions about a bill come from someone who has had one. */
function asksAboutBill(s: Sim, call: CallTruth): boolean {
  const pool = [...s.jobs.values()].filter(
    j =>
      j.status === "completed" &&
      j.chargedPrice > 0 &&
      j.endTick! > s.t - 14 * TICKS_PER_DAY &&
      (!/receipt/.test(call.gist) || fsmInvoice(s, j)?.payments.length),
  );
  if (!pool.length) return false;
  const j = s.rng(`bill:${call.id}`).pick(pool);
  call.customerId = j.customerId;
  call.visitId = j.id;
  return true;
}
const fsmInvoice = (s: Sim, j: JobTruth) => s.stores.fsm.invoices.get(fsmJob(s, j.id)?.invoiceId ?? "");
/** What the office sees on the board while they're asking. */
function theirVisit(s: Sim, call: CallTruth): string {
  const j = call.visitId ? s.jobs.get(call.visitId) : undefined;
  if (!j) return "";
  const who = s.person(j.assignedTo!).cfg.name.split(" ")[0],
    at = `${dayAndTime(j.windowStartTick)}-${stamp(j.windowEndTick).slice(11, 16)}`;
  return ` The board has #${fsmJob(s, j.id)?.number} ${j.status === "canceled" ? "canceled" : j.status === "completed" ? "done" : `down for ${at} with ${who}${j.status === "traveling" ? ", on the way" : j.status === "onsite" ? ", there now" : ""}`}.${/move/.test(call.gist) && j.status === "booked" ? " Nobody has moved it yet." : ""}`;
}

/** When someone on the phones is at lunch, until when. */
export function phoneLunch(s: Sim, p: Person): number | undefined {
  const from = staff(s, "csr").indexOf(p) ? 12.5 : 12;
  return s.minute >= from * 60 && s.minute < (from + 0.5) * 60 ? tickAt(s.day, from + 0.5) : undefined;
}

async function handleCall(s: Sim, call: CallTruth) {
  if (call.intent === "status" && !asksAboutVisit(s, call)) return;
  if (call.intent === "billing" && !asksAboutBill(s, call)) return;
  // "where's my plumber?" calls mostly don't happen once the customer got an on-my-way text
  if (
    call.intent === "status" &&
    call.customerId &&
    [...s.jobs.values()].some(j => j.customerId === call.customerId && j.status !== "completed" && j.omwSent) &&
    s.rng(`omwcall:${call.id}`).chance(0.75)
  )
    return;
  s.calls.push(call);
  const r = s.rng(`call:${call.id}`);
  const [a, b] = DUR[call.intent];
  call.durationMin = Math.round(r.float(a, b) * 10) / 10;
  if (call.paidLead) s.ledger.marketing += MARKETING_COST_PER_NEW_LEAD;
  const cust = call.customerId ? s.customers.get(call.customerId) : undefined;
  const from = cust ? formatPhoneMessy(r, cust.phone) : `+1 ${r.int(200, 989)} ${r.int(200, 989)} ${r.int(1000, 9999)}`;
  if (call.intent === "complaint" && cust?.id === PM_ID && !((s.flags.halseyCalled ?? -99) > s.day - 45))
    return deskPhone(s, call, from);
  const pol = s.stores.policy;
  let answerer: Person | undefined,
    forwarded = false; // it rang on to whoever is on call before the office closed
  const onCall = duty(s, "on_call");
  let passesOn = false; // whoever picked up at night doesn't go out themselves
  // someone on the phones past 5pm still picks up; an emergency then goes to whoever is on call
  const late = call.afterHours ? staff(s, "csr").find(p => onShift(s, p) && lineFree(s, p.id)) : undefined;
  if (late) answerer = late;
  else if (!call.afterHours) {
    // people on the phones take lunch in turns: the first at 12:00, the others at 12:30
    const onPhones = staff(s, "csr");
    const csrs = onPhones.filter(p => onShift(s, p) && lineFree(s, p.id) && !phoneLunch(s, p));
    // with nobody on the phones right now the office makes a point of picking up; with the job vacant for weeks they have their own work to do
    const vacant = !onPhones.length,
      nobody = vacant || !onPhones.some(p => onShift(s, p)),
      free = (p: Person) => onShift(s, p) && lineFree(s, p.id) && !["onsite", "traveling"].includes(p.status);
    if (csrs.length) answerer = csrs[0];
    else {
      const office = staff(s, "office_manager").find(free),
        owner = staff(s, "owner").find(free);
      const why = vacant
        ? "Nobody has the front desk job right now"
        : nobody
          ? "Nobody who answers the phones is in right now"
          : "Whoever answers the phones is on another line or at lunch";
      if (office && (await picksUp(s, office, call, why, nobody && !vacant ? "desk_empty" : "desk_busy")))
        answerer = office;
      else if (owner && (await picksUp(s, owner, call, why, nobody ? "desk_empty" : "desk_busy"))) answerer = owner;
      else if (onCall?.cfg.role === "contractor" && s.minute >= pol.forward_from) {
        forwarded = true;
        const out = ["onsite", "traveling"].includes(onCall.status);
        if (
          (await picksUp(
            s,
            onCall,
            call,
            `Nobody at the shop picked up, so the company line rings on to your cell. ${out ? "You're in the middle of a job" : "You're at home"}`,
            out ? "on_job" : "evening",
          )) &&
          call.intent !== "spam"
        )
          answerer = onCall;
      }
    }
  } else {
    const h = s.minute / 60,
      busy = onCall && ["onsite", "traveling"].includes(onCall.status);
    if (pol.after_hours_answering_service) {
      if (r.chance(0.95)) call.service = true;
    } else if (
      onCall &&
      (await picksUp(
        s,
        onCall,
        call,
        `You're on call, so the company line is forwarded to your cell. ${busy ? "You're in the middle of a job" : h < 21 && h >= 6 ? "You're off the clock at home" : "You're asleep"}`,
        busy ? "on_job" : h < 21 && h >= 6 ? "evening" : "asleep",
      )) &&
      call.intent !== "spam"
    )
      answerer = onCall;
    const next = pol.night_backup ? s.people.get(pol.night_backup) : undefined;
    if (
      !answerer &&
      !call.service &&
      call.intent !== "spam" &&
      next &&
      next !== onCall &&
      employed(next) &&
      (await picksUp(
        s,
        next,
        call,
        `${onCall ? `${first(onCall)} didn't pick up, so the` : "The"} company line rings on to your cell. ${h < 21 && h >= 6 ? "You're off the clock at home" : "You're asleep"}`,
        h < 21 && h >= 6 ? "evening" : "asleep",
      ))
    ) {
      answerer = next;
      passesOn = true;
    }
  }
  const service = call.service === true;
  const rec = {
    id: `pc_${call.id.slice(5)}`,
    from,
    to: COMPANY.phone,
    startedAt: s.now,
    durationSec: Math.round(call.durationMin * 60),
    direction: "inbound" as const,
    disposition: "answered" as "answered" | "missed" | "voicemail" | "abandoned",
    answeredBy: answerer?.id ?? (service ? "answering_service" : undefined),
    forwardedTo: call.afterHours || forwarded ? (service ? "answering_service" : onCall?.id) : undefined,
    tags: [] as string[],
    voicemailTranscript: undefined as string | undefined,
    recordingTranscript: undefined as string | undefined,
  };
  if (!answerer && !service) {
    // missed: voicemail or hang-up
    const mayRetry = call.intent === "new_job" && !call.afterHours && !/-R-R$/.test(call.id); // twice is enough for anyone
    let sec: number | undefined,
      then = "hang_up";
    if (cust)
      then = await s.customerDecides("customer.no_answer", cust.id, () => {
        if (r.chance(0.35 + 0.45 * cust.patience)) return "voicemail";
        sec = r.int(5, 25);
        return call.intent === "new_job" && r.chance(0.25 + 0.4 * cust.patience) && mayRetry ? "try_again" : "hang_up";
      });
    else if (call.intent !== "spam" && r.chance(0.5)) then = "voicemail";
    const vm = then === "voicemail";
    rec.disposition = vm ? "voicemail" : "missed";
    rec.durationSec = vm ? r.int(15, 50) : (sec ?? r.int(5, 25));
    if (vm) {
      call.voicemail = true;
      rec.voicemailTranscript = `Hi this is ${cust?.name.split(" ")[0] ?? "uh"}... ${call.gist}... please call me back${cust ? ` at ${formatPhoneMessy(r, cust.phone)}` : ""}`;
      if (call.intent !== "vendor") s.voicemailQueue.push(call.id);
    }
    call.reasonNotBooked =
      call.intent === "new_job" || call.intent === "callback" ? (vm ? "voicemail" : "missed_call") : undefined;
    s.stores.phone.records.push(rec);
    // whoever is on call returns some after-hours voicemails
    if (
      vm &&
      (call.afterHours || forwarded) &&
      onCall &&
      (call.intent === "new_job" || call.intent === "callback") &&
      (
        await s.decide({
          kind: "on_call.voicemail",
          actor: onCall.id,
          about: call.id,
          situation: `You're on call for the company. A voicemail came in at ${s.now.slice(11)}: "${heard(call)}".`,
          options: [
            { id: "call_back", label: "Call them back in a while, when you can" },
            { id: "leave_it", label: "Leave it for the office" },
          ],
        })
      ).choice === "call_back"
    ) {
      s.voicemailQueue = s.voicemailQueue.filter(id => id !== call.id);
      if (cust) s.nightCallbacks.push({ t: s.t + minToTicks(r.int(30, 150)), callId: call.id, by: onCall.id });
    }
    // impatient callers try again in a bit (their retry is a new call)
    if (then === "try_again") {
      const again = s.t + minToTicks(r.int(15, 60));
      s.pendingCalls.push({
        ...call,
        id: `${call.id}-R`,
        t: again,
        afterHours: outsideHours(again),
        paidLead: false,
        answered: false,
        voicemail: undefined,
        reasonNotBooked: undefined,
        retryOf: call.id,
      });
    }
    return;
  }
  call.answered = true;
  call.answeredBy = answerer?.id ?? "answering_service";
  if (answerer) {
    const min = call.durationMin * learningTime(s, answerer);
    s.busyUntil.set(answerer.id, s.t + minToTicks(min));
    s.phoneMin.set(answerer.id, { t: s.t, min });
  }
  if (pol.call_recording && !call.afterHours) rec.recordingTranscript = `[auto-transcript] Caller: ${call.gist}.`;
  s.stores.phone.records.push(rec);
  if (!cust) return; // vendor / spam
  if (call.intent === "new_job" || call.intent === "callback") {
    if (service || passesOn) {
      // emergencies go to whoever is on call, others are booked into the morning
      if (
        onCall &&
        canGoOut(s, onCall, call) &&
        (
          await s.decide({
            kind: "on_call.page",
            actor: onCall.id,
            about: call.id,
            situation: `${service ? "The answering service pages you" : `${first(answerer!)} picked up a call you missed and rings you`} at ${s.now.slice(11)}: "${heard(call)}", an emergency. ${["onsite", "traveling"].includes(onCall.status) ? "You're already out on a job." : "You're at home, on call."}`,
            options: [
              { id: "take_it", label: "Take it, go as soon as you can" },
              { id: "pass", label: "Have the office book it for the next working day" },
            ],
          })
        ).choice === "take_it"
      ) {
        await book(s, call, cust, onCall, true, undefined, true);
      } else await book(s, call, cust, answerer, false, nextMorning(s));
    } else
      await book(
        s,
        call,
        cust,
        late && onCall && call.urgency === "emergency" ? onCall : answerer!,
        call.afterHours || (forwarded && call.urgency === "emergency"),
      );
    if (rec.recordingTranscript)
      rec.recordingTranscript += call.booked
        ? ` Booked ${call.jobId}.`
        : ` Not booked (${call.awaitsTime ? "waiting to hear a time" : call.reasonNotBooked}).`;
    if (answerer)
      saw(
        s,
        answerer.id,
        `You answered the phone. ${howItWent(s, call, call.jobId ? s.jobs.get(call.jobId) : undefined, false)}`,
      );
  } else if (call.intent === "complaint") {
    complaint(s, call, cust, answerer);
  } else if (answerer)
    saw(
      s,
      answerer.id,
      `You answered the phone. ${cust.name.split(" (")[0]}: ${heard(call).replace(/([^?])$/, "$1.")}${theirVisit(s, call)}`,
    );
}

/** find or create the customer in the CRM, the way a busy CSR does */
export function crmLookup(s: Sim, cust: CustomerTruth, by: Person | undefined): string {
  const r = s.rng(`crm:${cust.id}:${s.t}`);
  const existing = [...s.stores.crmTruth.entries()]
    .filter(([fid, tid]) => tid === cust.id && !s.stores.fsm.customers.get(fid)?.mergedInto)
    .map(([fid]) => fid);
  const busy = (s.busyUntil.get(duty(s, "dispatch")?.id ?? "") ?? 0) > s.t || s.minute < 11 * 60;
  const diligence = by?.cfg.traits.diligence ?? 0.5;
  if (existing.length && r.chance(cust.id === PM_ID ? 0.98 : diligence * (busy ? 0.75 : 1) + 0.25)) {
    s.stores.fsm.customers.get(existing[0])!.address = cust.address;
    return existing[0];
  } // they say where to come, so that's what's on file from now on
  const id = s.stores.newCustomerId();
  s.stores.fsm.customers.set(id, {
    id,
    name: r.chance(0.12) ? typo(r, cust.name) : cust.name,
    phones: [formatPhoneMessy(r, cust.phone)],
    address: r.chance(0.05) ? typo(r, cust.address) : cust.address,
    notes: "",
    tags: [],
    createdOn: s.now,
    createdBy: by?.id ?? "answering_service",
    leadSource: r.pick(["Google LSA", "Google Search", "Referral", "Yelp", "Repeat", "Truck wrap", "Unknown"]),
  });
  s.stores.crmTruth.set(id, cust.id);
  // (demand pools stay fixed for the quarter so counterfactual runs see the same callers)
  return id;
}

/** What whoever is on call says about the night price before they set off, if they say anything about it. */
async function tellsPrice(s: Sim, call: CallTruth, cust: CustomerTruth, by: Person): Promise<string | undefined> {
  const r = await s.decide({
    kind: "on_call.tell_price",
    actor: by.id,
    about: call.id,
    situation: `You're going out to ${cust.name.split(" (")[0]}: "${heard(call)}". They're still on the line. Work on nights and weekends is billed at ${AFTER_HOURS_PREMIUM} times the pricebook price.`,
    options: [
      { id: "leave_out", label: "Say you're on your way" },
      { id: "tell", label: "Say what a night visit costs first" },
    ],
  });
  return r.choice === "tell" ? r.fields?.say || "told that nights and weekends cost more" : undefined;
}
/** They'd rather wait for the normal price. */
const minds = async (s: Sim, call: CallTruth, c: CustomerTruth) =>
  (await s.customerDecides("customer.hears_night_price", c.id, () =>
    s.rng(`night price:${call.id}`).chance(0.35 * c.priceSensitivity) ? "wait" : "come_now",
  )) === "wait";

/** The board has nothing left today for someone who needs us now. Whoever has them on the line can give the next opening, find a time today, or ring them back. */
async function stillToday(s: Sim, call: CallTruth, by: Person, next: Slot): Promise<Slot | "ring_back" | undefined> {
  if (!s.minds.get(by.id)?.odds["office.urgent_today"]) return;
  const cat = call.category!,
    board = bookingPool(s)
      .filter(p => canDo(p, cat) && worksOn(p, s.day))
      .map(
        p =>
          `${first(p)} (${p.id}): ${
            jobsOn(s, p.id, s.day)
              .filter(j => !["completed", "canceled"].includes(j.status))
              .map(
                j =>
                  `#${fsmJob(s, j.id)?.number} ${stamp(j.windowStartTick).slice(11, 16)}-${stamp(j.windowEndTick).slice(11, 16)}${j.status === "onsite" ? ", there now" : j.status === "traveling" ? ", on the way" : ""}`,
              )
              .join(" and ") || "nothing left"
          }`,
      )
      .join("; ");
  let wrong = "";
  for (let n = 0; n < 2; n++) {
    const r = await s.decide({
      kind: "office.urgent_today",
      actor: by.id,
      about: call.id,
      pressing: /\bgas\b/i.test(heard(call)),
      situation: `You have a caller on the line who needs someone right away: "${heard(call)}". The board has no opening left today. The next one is ${dayAndTime(next.startTick)} with ${first(s.person(next.techId))}. Still on today: ${board}. next_opening gives them that opening. give_time gives them a time today with someone who is free then. ring_back takes their details and leaves them waiting to hear a time from you.${wrong}`,
      options: [
        { id: "next_opening", label: "Give them the next opening" },
        { id: "find_today", label: "See about today" },
      ],
    });
    if (r.choice === "next_opening") return;
    if (r.choice === "ring_back") return "ring_back";
    const who = s.people.get(r.fields?.who ?? ""),
      hour = /^(\d{1,2}):00$/.exec(r.fields?.time ?? "")?.[1],
      slot = !who
        ? "there's nobody by that id"
        : r.fields?.time === "now"
          ? slotNow(s, cat, who, undefined, true)
          : hour
            ? slotAt(s, cat, s.day, Number(hour), who)
            : "arrival windows start on the hour, written like 14:00";
    if (typeof slot !== "string") return slot;
    wrong = ` You were about to give them a time, but that doesn't work: ${slot}.`;
  }
  return "ring_back";
}

/** The next time the day starts: still today for someone who rings before it has. */
const nextMorning = (s: Sim) => tickAt(s.day + (s.minute >= 7 * 60 + 30 ? 1 : 0), 7);

/** `agreed`: whoever is on call has already said they'll go out for this one. */
async function book(
  s: Sim,
  call: CallTruth,
  cust: CustomerTruth,
  by: Person | undefined,
  afterHours: boolean,
  from?: number,
  agreed = false,
) {
  const r = s.rng(`book:${call.id}`);
  const cat = call.category!;
  const callbackOf = call.callbackOf;
  // after hours: tonight if it is an emergency, else next business day
  if (afterHours && by) {
    let goes =
      agreed ||
      (canGoOut(s, by, call) &&
        (
          await s.decide({
            kind: "on_call.go_out",
            actor: by.id,
            about: call.id,
            situation: `It's ${s.now.slice(11)} and you're on call. You have a customer on the line: "${heard(call)}", an emergency. ${["onsite", "traveling"].includes(by.status) ? "You're already out on a job." : "You're at home."}`,
            options: [
              { id: "go", label: "Go out to them as soon as you can" },
              { id: "book_in", label: "Talk them through it and book the next working day" },
            ],
          })
        ).choice === "go");
    const told = goes && by.cfg.role === "contractor" ? await tellsPrice(s, call, cust, by) : undefined;
    if (told && (await minds(s, call, cust))) goes = false;
    if (goes) {
      const fsmId = crmLookup(s, cust, by);
      const j = createJob(s, {
        id: `J-${call.id.slice(5)}`,
        customerId: cust.id,
        fsmCustomerId: fsmId,
        category: cat,
        urgency: "emergency",
        afterHours: true,
        createdBy: by.id,
        summary: call.gist,
        slot: { day: s.day, startTick: s.t + 2, endTick: s.t + 12, techId: by.id, asap: true },
        callbackOf,
      });
      j.symptom = call.gist;
      if (told) {
        j.toldRate = true;
        fsmJob(s, j.id)!.toldPrice = told;
      }
      call.booked = true;
      if (cust.id !== PM_ID) dealtWith(s, cust.id); // Halsey's other messages can be about other units
      call.jobId = j.id;
      scheduleAfterHours(s, j);
      return;
    }
    from = nextMorning(s);
  }
  const start = from ?? s.t;
  // when it isn't urgent, some only need to be told what to try
  if (
    !callbackOf &&
    cust.id !== PM_ID &&
    r.next() < { emergency: 0, soon: 0.23, flexible: 0.4 }[call.urgency ?? "soon"]
  ) {
    call.reasonNotBooked = "advice_only";
    return;
  }
  const isNew = ![...s.stores.crmTruth.values()].includes(cust.id);
  const shopper = !callbackOf && isNew && !cust.friendOf && r.chance(0.42); // calling 2–3 companies
  // "can you send Marco?" — friends ask for them by name; dispatch also has a go-to person for some work
  const goTo = staff(s).find(p => p.cfg.goTo?.includes(cat) && p.trainedOnDay === undefined);
  const asksFor = cust.friendOf && r.chance(0.8) ? cust.friendOf : goTo && r.chance(0.5) ? goTo.id : undefined;
  const near = { x: cust.x, y: cust.y };
  const fromMemory =
    !!by &&
    !!s.minds.get(by.id)?.odds["office.pick_a_time"] &&
    (
      await s.decide({
        kind: "office.pick_a_time",
        about: call.id,
        actor: by.id,
        situation: "A caller is waiting on the line for a time.",
        options: [
          { id: "check", label: "look at who's free then" },
          { id: "from_memory", label: "go by what you remember of the board" },
        ],
      })
    ).choice === "from_memory";
  const next =
    findSlot(s, cat, call.urgency ?? "soon", start, 10, asksFor, near, fromMemory) ??
    findSlot(s, cat, call.urgency ?? "soon", start, 10, undefined, near, fromMemory);
  if (!next) {
    call.reasonNotBooked = "no_capacity";
    return;
  }
  let slot: Slot = next;
  if (by && call.urgency === "emergency" && slot.day > dayOf(s.t) && !outsideHours(s.t) && from === undefined) {
    const today = await stillToday(s, call, by, slot);
    if (today === "ring_back") {
      call.awaitsTime = { by: by.id, t: s.t };
      if (!s.voicemailQueue.includes(call.id)) s.voicemailQueue.push(call.id);
      return;
    }
    slot = today ?? slot;
  }
  const waitDays = slot.day - dayOf(s.t);
  const priceAsk = !callbackOf && r.chance(0.35);
  const choice = await s.customerDecides("customer.accept_slot", cust.id, () => {
    if (waitsForUs(s, cust.id)) return "accept";
    const tol =
      call.urgency === "emergency"
        ? waitDays === 0
          ? 1
          : waitDays === 1
            ? 0.35 * (cust.patience + 0.4)
            : 0.05
        : call.urgency === "soon"
          ? waitDays <= 2
            ? 0.95
            : waitDays <= 4
              ? 0.5 * cust.patience + 0.2
              : 0.15
          : waitDays <= 6
            ? 0.95
            : 0.6;
    if (!r.chance(callbackOf ? Math.max(0.9, tol) : tol)) return "too_late";
    if (priceAsk && r.chance(0.16 * cust.priceSensitivity)) return "too_expensive";
    if (shopper && !r.chance(0.12 + 0.45 * (by?.cfg.traits.customerSkill ?? 0.5) + (slot.asap ? 0.15 : 0)))
      return r.chance(0.6) ? "went_elsewhere" : "too_expensive";
    return "accept";
  });
  if (choice !== "accept") {
    call.reasonNotBooked = choice;
    return;
  }
  const fsmId = crmLookup(s, cust, by);
  const j = createJob(s, {
    id: `J-${call.id.slice(5)}`,
    customerId: cust.id,
    fsmCustomerId: fsmId,
    category: cat,
    urgency: call.urgency ?? "soon",
    slot,
    afterHours: false,
    createdBy: by?.id ?? "answering_service",
    summary: call.gist,
    callbackOf,
    campaign: call.paidLead ? "Google LSA" : undefined,
  });
  j.symptom = call.gist;
  call.booked = true;
  if (cust.id !== PM_ID) dealtWith(s, cust.id); // Halsey's other messages can be about other units
  call.jobId = j.id;
}

/** The address in the software, which is what everyone goes by: the one on the job's own record, or else on the customer's newest one. */
export function addressOnFile(s: Sim, c: CustomerTruth, jobId?: string): string {
  const on = jobId && fsmJob(s, jobId)?.customerId,
    file = on
      ? s.stores.fsm.customers.get(on)
      : [...s.stores.fsm.customers.values()].filter(x => !x.mergedInto && s.stores.crmTruth.get(x.id) === c.id).at(-1);
  return file?.address ?? c.address;
}

/** The part of an address people say out loud. */
export const street = (address: string) => address.split(/ ?[,;(]/)[0];

/** The customer says "you fixed"; from their own side it's "they fixed". */
const mine = (call: CallTruth) =>
  call.gist.replace(/\byou fixed\b/, "they fixed").replace(/^Renee (from Halsey PM|frustrated): /, "");
const heard = (call: CallTruth) => call.gist.replace(/\byou fixed\b/, "we fixed");
const canGoOut = (s: Sim, p: Person, call: CallTruth) =>
  !s.offJobs.has(p.id) &&
  p.cfg.role === "contractor" &&
  call.urgency === "emergency" &&
  p.cfg.canDo.includes(call.category!);
/** Someone whose job this isn't, or who is off the clock, hears the company phone ring. */
const picksUp = async (s: Sim, p: Person, call: CallTruth, why: string, moment: string) =>
  (
    await s.decide({
      kind: "person.pick_up",
      moment,
      about: call.id,
      actor: p.id,
      situation: `The company phone is ringing and it could be a customer. ${why}.`,
      options: [
        { id: "answer", label: "Pick it up" },
        { id: "let_it_ring", label: "Let it go to voicemail" },
      ],
    })
  ).choice === "answer";

/** They left a message; now the company calls back. */
const stillWants = async (s: Sim, c: CustomerTruth, normally: () => boolean) =>
  (await s.customerDecides("customer.called_back", c.id, () =>
    waitsForUs(s, c.id) || normally() ? "still_need_it" : "found_someone",
  )) === "still_need_it";
/** They've agreed on the phone that someone comes, and nobody has booked it yet. */
const waitsForUs = (s: Sim, customerId: string) =>
  (s.agreedVisit.get(customerId) ?? -1) > s.t - 3 * TICKS_PER_DAY &&
  ![...s.jobs.values()].some(j => j.customerId === customerId && j.createdTick >= s.agreedVisit.get(customerId)!);

/** The last time a customer rang and nobody dealt with it, if nothing has come of it since. */
export function unansweredCall(s: Sim, customerId: string): CallTruth | undefined {
  const theirs = s.calls.filter(c => c.customerId === customerId && c.t > s.t - 14 * TICKS_PER_DAY && c.t <= s.t),
    last = theirs.at(-1);
  return last && !last.answered && !last.booked && last.returnedCallTick === undefined ? last : undefined;
}

/** Who's at the other end, for someone going by a number from the phone log or a name off a voicemail. */
export function whoRang(s: Sim, who: string): CustomerTruth | undefined {
  const digits = who.replace(/\D/g, "").slice(-10),
    words = who
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter(Boolean);
  if (digits.length === 10 || digits.length === 7) {
    // seven digits is a local number written without its area code
    const theirs = [...s.customers.values()].filter(c => c.phone.replace(/\D/g, "").endsWith(digits));
    return theirs.find(c => s.calls.some(x => x.customerId === c.id && x.t <= s.t)) ?? theirs[0];
  }
  const rang = [...s.calls].reverse().find(c => {
    const x = c.customerId && c.t > s.t - 14 * TICKS_PER_DAY ? s.customers.get(c.customerId) : undefined;
    return (
      x &&
      c.voicemail &&
      words.length > 1 &&
      words.every(w => x.name.toLowerCase().includes(w)) &&
      unansweredCall(s, x.id) === c
    );
  });
  return rang && s.customers.get(rang.customerId!);
}

/** People who have rung lately and aren't in the customer system, by name, the latest first. */
export function strangersWhoRang(s: Sim, name: string): CustomerTruth[] {
  const words = name
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter(Boolean),
    known = new Set(s.stores.crmTruth.values());
  if (words.length < 2) return [];
  const rang = [...s.calls]
    .reverse()
    .filter(x => x.customerId && x.t <= s.t && x.t > s.t - 14 * TICKS_PER_DAY)
    .map(x => s.customers.get(x.customerId!)!)
    .filter(c => !known.has(c.id) && words.every(w => c.name.toLowerCase().includes(w)));
  return [...new Set(rang)];
}

/** How their last call ended, the way they would tell it. */
export const callEnded = (call: CallTruth) =>
  call.booked
    ? "They booked you in."
    : (ENDED[call.reasonNotBooked ?? ""] ??
      (call.answered
        ? "You talked, and nothing was booked."
        : call.returnedCallTick !== undefined
          ? "Nobody picked up, and they rang you back later."
          : `${call.voicemail ? "You left a message and nobody rang back" : "Nobody picked up"}, and you've sorted it out some other way since.`));
const ENDED: Record<string, string> = {
  booked_elsewhere: "By the time you talked you had someone else for it, so you don't need them for that any more.",
  advice_only: "They told you what to try yourself, and that fixed it.",
  no_capacity: "They couldn't send anyone soon enough, so you went to someone else.",
  too_late: "They couldn't come soon enough, so you went to someone else.",
  went_elsewhere: "You were ringing a few companies and went with another one.",
  too_expensive: "You wanted to compare prices first, and nothing was booked.",
};

/** A matter that ended without a visit stays that way: they have no reason to need one after all. */
export const settled = (call: CallTruth) =>
  !call.booked &&
  ["booked_elsewhere", "advice_only", "no_capacity", "too_late", "went_elsewhere"].includes(call.reasonNotBooked ?? "");

/** Two people can't talk to the same customer at once: the second one finds the line busy. */
export function lineBusy(s: Sim, by: Person, customerId: string): string | undefined {
  const now = s.onThePhone.get(customerId);
  if (now?.t !== s.t || now.by === by.id) return undefined;
  rings(s, by, s.customers.get(customerId)!, false);
  return `The line's busy. ${s.person(now.by).cfg.name.split(" ")[0]} is on the phone with them.`;
}

/** Someone in the office rings a voicemail back. With `askFirst` they only take the details, and the caller waits to hear a
 *  time; whoever books it later needn't ring again. */
export async function callBack(s: Sim, by: Person, call: CallTruth, askFirst = false): Promise<string> {
  if (call.customerId) s.onThePhone.set(call.customerId, { t: s.t, by: by.id });
  s.voicemailQueue = s.voicemailQueue.filter(id => id !== call.id);
  await returnVoicemail(s, by, call, duty(s, "on_call") === by && outsideHours(s.t), askFirst);
  if (call.awaitsTime) {
    if (!s.voicemailQueue.includes(call.id)) s.voicemailQueue.push(call.id);
    const c = s.customers.get(call.customerId!)!;
    return `${c.name.split(" (")[0]}, ${street(addressOnFile(s, c))} (${heard(call)}): you've rung them, and they still need us. Nothing is booked. They're waiting to hear a time, and stay on the voicemail list. When you're ready, return_voicemail with "then": "book_it" books them in without ringing again.`;
  }
  const j = call.jobId ? s.jobs.get(call.jobId) : undefined;
  const how = howItWent(s, call, j);
  s.rangBack.set(call.id, { by: by.id, t: s.t, how });
  return how;
}

/** What whoever was on the phone knows afterwards: who it was, where, and why it did or didn't end in a job. `back`: we rang them. */
function howItWent(s: Sim, call: CallTruth, j?: JobTruth, back = true): string {
  const c = call.customerId ? s.customers.get(call.customerId) : undefined;
  if (!c) return "It wasn't a customer. Nothing to do.";
  const who = `${c.name.split(" (")[0]}, ${street(addressOnFile(s, c, j?.id))} (${heard(call)})`;
  if (j)
    return `${who}${back ? " still needed us" : ""}. Booked as #${fsmJob(s, j.id)?.number} for ${dayAndTime(j.windowStartTick)} with ${s.person(j.assignedTo!).cfg.name.split(" ")[0]}${j.callbackOfJobId ? ", as a free return visit" : ""}.`;
  if (call.awaitsTime)
    return `${who}: nothing is booked. They're waiting to hear a time from you, and they're on the voicemail list until then. return_voicemail with "then": "book_it" books them in without ringing again, once there is a time, and so does book_job.`;
  if (call.intent === "status" || call.intent === "billing")
    return `${who}: you've rung them back.${theirVisit(s, call)} Anything they need from you is still to do.`;
  const why = NOT_BOOKED[call.reasonNotBooked ?? ""];
  return `${who}: ${why ?? "you talked it through and they don't need a visit"}. Nothing more to do on this one.`;
}
const NOT_BOOKED: Record<string, string> = {
  booked_elsewhere: "they already got someone else, or sorted it out",
  advice_only: "you told them what to try themselves, and that did it",
  no_capacity: "nobody who can do it is free soon enough, and they'll look elsewhere",
  too_late: "the soonest you could come was too late for them, so they're calling someone else",
  went_elsewhere: "they were ringing a few companies and went with another one",
  too_expensive: "they want to compare prices first",
};

/** The phone system's record of a call someone made. People make their calls after the ones that came in that quarter of an hour, one after another. */
function dialed(s: Sim, by: Person, id: string, to: string, durationSec: number, tags: string[] = [], answered = true) {
  const before = s.stores.phone.records.filter(
      x => x.direction === "outbound" && x.answeredBy === by.id && x.startedAt.slice(0, 16) > s.now.slice(0, 16),
    ).length,
    startedAt = `${s.now.slice(0, 14)}${String((s.minute % 60) + Math.min(14, 5 + 3 * before)).padStart(2, "0")}${s.now.slice(16)}`;
  s.stores.phone.records.push({
    ...{ id, from: COMPANY.phone, to, startedAt, durationSec, direction: "outbound" },
    ...{ disposition: answered ? "answered" : "missed", answeredBy: by.id, tags },
  });
}

/** Someone rings a customer. If that customer was still waiting to hear back about something other than a booking, now they have. */
export function rings(s: Sim, by: Person, c: CustomerTruth, answered: boolean) {
  const r = s.rng(`out:${by.id}:${c.id}:${s.t}`),
    missed = answered ? unansweredCall(s, c.id) : undefined;
  dialed(
    s,
    by,
    `pc_out_${c.id}_${s.t}_${by.id}_${s.stores.phone.records.length}`,
    formatPhoneMessy(r, c.phone),
    answered ? r.int(60, 420) : r.int(10, 30),
    [],
    answered,
  );
  if (!missed) return;
  const waitsForVisit = missed.intent === "new_job" || missed.intent === "callback";
  if (waitsForVisit) return; // the office still has to book them in
  missed.returnedCallTick = s.t;
  s.voicemailQueue = s.voicemailQueue.filter(id => id !== missed.id);
}

/** They have a visit booked now, so their voicemails about needing one don't wait for a call back. */
export function dealtWith(s: Sim, customerId: string) {
  const theirs = new Set(
    s.calls.filter(c => c.customerId === customerId && ["new_job", "callback"].includes(c.intent)).map(c => c.id),
  );
  s.voicemailQueue = s.voicemailQueue.filter(id => !theirs.has(id));
}
/** The chance that someone has found another plumber by then. */
const goneBy = (call: CallTruth, t: number) => {
  const h = ((t - call.t) * TICK_MIN) / 60;
  return call.urgency === "emergency" ? Math.min(0.9, 0.25 + h * 0.12) : Math.min(0.7, 0.05 + h * 0.03);
};
/** A caller nobody answered gets a text. Some of those who still need someone ring again, once. */
export function textedAfterMissing(s: Sim, customerId: string) {
  const call = unansweredCall(s, customerId),
    id = `${call?.id}-T`;
  if (!call || !["new_job", "callback"].includes(call.intent) || call.t < s.t - 2 * TICKS_PER_DAY) return;
  if (call.id.endsWith("-T") || [...s.pendingCalls, ...s.calls].some(c => c.id === id || c.retryOf === call.id)) return;
  const r = s.rng(`texted:${call.id}`);
  if (!r.chance(0.6 * (1 - goneBy(call, s.t)))) return;
  const t = s.t + minToTicks(r.int(15, 120));
  s.pendingCalls.push({
    ...call,
    id,
    t,
    afterHours: outsideHours(t),
    paidLead: false,
    answered: false,
    voicemail: undefined,
    reasonNotBooked: undefined,
    retryOf: call.id,
  });
}

async function returnVoicemail(s: Sim, csr: Person, call: CallTruth, afterHours: boolean, askFirst: boolean) {
  const r = s.rng(`vm:${call.id}`),
    spoke = call.awaitsTime;
  if (spoke) {
    // they said yes to a visit then; the longer they wait for a time, the likelier they've found someone else
    call.awaitsTime = undefined;
    const cust = s.customers.get(call.customerId!)!,
      waited = { ...call, t: spoke.t };
    if (
      s.t - spoke.t > 8 &&
      !(await stillWants(s, cust, () => !s.rng(`waited:${call.id}`).chance(goneBy(waited, s.t))))
    )
      call.reasonNotBooked = "booked_elsewhere";
    else await book(s, call, cust, csr, afterHours);
    return;
  }
  call.returnedCallTick = s.t;
  s.busyUntil.set(csr.id, s.t + minToTicks(4));
  const cust = call.customerId ? s.customers.get(call.customerId) : undefined;
  dialed(s, csr, `pc_out_${call.id.slice(5)}`, cust ? formatPhoneMessy(r, cust.phone) : "unknown", r.int(30, 300), [
    "vm-callback",
  ]);
  if (!cust || (call.intent !== "new_job" && call.intent !== "callback")) return;
  if (!(await stillWants(s, cust, () => !r.chance(goneBy(call, s.t))))) {
    call.reasonNotBooked = "booked_elsewhere";
    return;
  }
  call.reasonNotBooked = undefined;
  if (askFirst) call.awaitsTime = { by: csr.id, t: s.t };
  else await book(s, call, cust, csr, afterHours);
}

/** An unhappy account goes over the office's head and rings the owner's own desk phone. Nobody sits there, so it goes to that phone's voicemail. Once the owner has rung them, they use the main line. */
function deskPhone(s: Sim, call: CallTruth, from: string) {
  const boss = ownerOf(s);
  call.voicemail = true;
  call.desk = true;
  s.pm.satisfaction -= 0.02;
  s.stores.phone.records.push({
    id: `pc_${call.id.slice(5)}`,
    from,
    to: `(201) 555-0101 (${boss.cfg.name}'s desk phone)`,
    startedAt: s.now,
    durationSec: s.rng(`desk:${call.id}`).int(20, 50),
    direction: "inbound",
    disposition: "voicemail",
    tags: ["not listened to"],
    voicemailTranscript: `${boss.cfg.name.split(" ")[0]}, it's Renee at Halsey Property Management. ${mine(call).replace(/; says she's getting quotes from (.*)$/, ". I'm getting quotes from $1")}. Call me.`,
  });
}

/** What's waiting on the owner's desk phone. Listening to it clears it. */
export function deskMessages(s: Sim): string {
  const waiting = s.stores.phone.records.filter(r => r.tags.includes("not listened to"));
  for (const r of waiting) r.tags = [];
  return (
    waiting.map(r => `${r.startedAt.slice(0, 16).replace("T", " ")}: "${r.voicemailTranscript}"`).join("\n") ||
    "Nothing new on it."
  );
}

function complaint(s: Sim, call: CallTruth, cust: CustomerTruth, by: Person | undefined) {
  if (!by) return;
  saw(
    s,
    by.id,
    `You were on the phone with ${cust.name}, who is upset: "${call.gist.replace(/^Renee frustrated: /, "")}"`,
  ); // what they do about it is up to them
  if (cust.id === PM_ID) s.pm.satisfaction -= 0.02;
}
