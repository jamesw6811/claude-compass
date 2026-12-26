// The employee's loop. Every 15 minutes, everyone who isn't in the middle of something takes a turn, all
// at the same time. Someone on a job, driving, on the phone or busy with a task they started is paused
// until it ends, apart from a look at their phone on the hour if there's anything new on it, or when the
// time promised to their next customer is about to run out. Whoever is driving doesn't look, and messages make no sound until they arrive. Doing nothing is fine: they carry on with the next job on the board.
import type { Sim } from "../engine/sim.js";
import type { JobTruth, Person } from "../types.js";
import type { DecisionRequest, DecisionResult } from "../llm/decisions.js";
import { dateOfDay, dayAndTime, dowOfDay, dayOf, dayOfDate, outsideHours, stamp, WEEKDAYS } from "../time.js";
import { askTogether, together } from "../engine/parallel.js";
import { phoneLunch } from "../engine/calls.js";
import {
  cutShort,
  fsmJob,
  leavesVan,
  offJobs,
  rideOf,
  ridingWith,
  vanOn,
  vansHere,
  withoutVanHere,
} from "../engine/jobs.js";
import { duty, employed, staff } from "../people/staffing.js";
import {
  act,
  aheadOfTime,
  noJobHere,
  finishedHere,
  notStarted,
  dayPlan,
  leaving,
  toolsFor,
  voicemailList,
  voicemailsFor,
  type Action,
} from "./doing.js";
import {
  aboutAssistant,
  clockText,
  first,
  habitsText,
  identity,
  NO_SOLUTIONS,
  readJson,
  todoText,
  type Mind,
  type Todo,
  A_PERSON,
  saysTheyreAnAI,
} from "./mind.js";
import { KINDS_MEAN, VENDORS } from "../config.js";
import { crewsReport, lineReport } from "../engine/phonebook.js";
import { askAboutVans, filledUp, seeVans } from "../engine/restock.js";
import { STAFF_CHANNELS } from "../people/channels.js";
import { phoneSilent } from "../people/conversation.js";
import { redrawOdds } from "./odds.js";
import { ownerDoes, staffDid } from "../owner/initiatives.js";
import { atWork, callItADay, fieldState } from "../engine/field.js";

const MAX_STEPS = 5;

export const goingHome = (s: Sim, p: Person) => p.status === "off" && p.clockOutTick === s.t;
/** On their way out they turn around, because there's somewhere they still want to go. */
export function comeBack(s: Sim, p: Person) {
  p.status = "available";
  p.clockOutTick = undefined;
  const f = fieldState(p);
  f.home = f.goingHome = false;
  cutShort(s, p);
}

/** What someone is in the middle of, if anything. */
export function inMiddleOf(s: Sim, m: Mind): string | undefined {
  const p = s.person(m.id),
    lead = rideOf(s, p);
  if (goingHome(s, p)) return "You've finished work for the day and are about to head home.";
  if (p.status === "traveling") return "You're driving to your next job.";
  if (p.status === "onsite")
    return `You've been let in and you're working on ${jobName(s, p)}. ${atWork(s, s.jobs.get(p.currentJobId!)!)}`;
  if (m.doing) return `You're in the middle of this: ${m.doing.what}.`;
  if ((fieldState(p).returnTick ?? 0) > s.t && p.status === "available" && p.cfg.role !== "contractor")
    return `You're on your way ${fieldState(p).goingHome ? "home" : "back to the shop"}.`;
  if (lead?.status === "traveling" && p.status === "available")
    return `You're in the van with ${first(lead)}, on the way to the next job.`;
  if (lead?.status === "onsite" && p.status === "available")
    return `You're helping ${first(lead)} with ${jobName(s, lead)}.`;
  const busy = s.busyUntil.get(p.id) ?? -1,
    call = s.phoneMin.get(p.id);
  if (busy === s.t + 1 && call?.t === s.t && call.min <= 10) return; // a short call leaves time for something else
  if (busy > s.t && s.talks.get(p.id)?.until !== busy) return "You're on the phone with a customer."; // talking with the orchestrator leaves them their turn
}
const jobName = (s: Sim, p: Person) => {
  const j = s.jobs.get(p.currentJobId!)!;
  return `#${fsmJob(s, j.id)?.number} at ${s.customers.get(j.customerId)!.name.split(" (")[0]}'s`;
};
const stillToDo = (s: Sim, p: Person) =>
  (s.routes.get(p.id) ?? []).map(id => s.jobs.get(id)!).filter(j => ["booked", "dispatched"].includes(j.status));
/** They put it on hold today, and it stays that way until they say otherwise. */
const onHoldFor = (s: Sim, p: Person, j: JobTruth) => j.heldOn === s.day && fieldState(p).chosen !== j.id;
const nextUp = (s: Sim, p: Person) => stillToDo(s, p).find(j => !onHoldFor(s, p, j));
const hasMore = (s: Sim, p: Person) => !!nextUp(s, p);
/** They've been asked whether to stay late for the next one and haven't said they will. */
const tooLate = (s: Sim, p: Person) => {
  const f = fieldState(p),
    id = nextUp(s, p)?.id;
  return !!id && f.lateCall === id && f.chosen !== id;
};
/** On a job, with the time the next customer was promised running out: there's still time to say something. */
const nextWaits = (s: Sim, p: Person) => {
  const j = p.status === "onsite" ? nextUp(s, p) : undefined,
    waiting = p.status === "available" && s.minds.get(p.id)?.doing?.canStop ? nextUp(s, p) : undefined;
  if (waiting && !waiting.afterHours && waiting.windowStartTick - s.t === 1)
    return `It's 15 minutes until your next one, #${fsmJob(s, waiting.id)?.number} at ${s.customers.get(waiting.customerId)!.name.split(" (")[0]}'s, booked for ${stamp(waiting.windowStartTick).slice(11, 16)} to ${stamp(waiting.windowEndTick).slice(11, 16)}. `;
  return j && !j.afterHours && j.windowEndTick - s.t === 2
    ? `Your next one, #${fsmJob(s, j.id)?.number} at ${s.customers.get(j.customerId)!.name.split(" (")[0]}'s, was promised someone by ${stamp(j.windowEndTick).slice(11, 16)}. `
    : "";
};
/** What's coming up of their own time off, said as the day starts. */
const daysOff = (s: Sim, p: Person) => {
  const off = [...p.ptoDays]
    .filter(d => d > s.day && d <= s.day + 7)
    .sort((a, b) => a - b)
    .map(d => `${WEEKDAYS[dowOfDay(d)]} ${dateOfDay(d).slice(5)}`);
  return off.length ? `You have ${off.join(" and ")} off. ` : "";
};
const free = (s: Sim, p: Person, m: Mind) => {
  const j = aheadOfTime(s, p),
    held = stillToDo(s, p).filter(x => onHoldFor(s, p, x) && x !== notStarted(s, p));
  return `${m.at ? `You're at ${m.at}. ` : ""}${j ? `#${fsmJob(s, j.id)?.number} here is booked for ${dayAndTime(j.windowStartTick)}; start_job it if you want to do it now. ` : noJobHere(s, p) ? "There's no job on the board for you here, so nothing here has been checked, found or fixed. Work needs a job on the board first. " : ""}${freeTo(s, p, m)}${held.length ? ` You put ${held.map(x => `#${fsmJob(s, x.id)?.number}`).join(" and ")} on hold. It stays that way until you start_job it.` : ""}`;
};
const freeTo = (s: Sim, p: Person, m: Mind) =>
  p.cfg.role === "contractor"
    ? `${m.at ? "" : "You're at home."}${duty(s, "on_call") === p && outsideHours(s.t) ? " You're on call now, so calls that come in are yours." : ""}`.trim()
    : notStarted(s, p)?.onHold !== undefined
      ? `#${fsmJob(s, notStarted(s, p)!.id)?.number} here is on hold. start_job it to carry on.`
      : notStarted(s, p)
        ? `Nothing has been started here. #${fsmJob(s, notStarted(s, p)!.id)?.number} is still open, and no work gets done on it until you start_job it.`
        : (fieldState(p).lunchUntil ?? 0) > s.t
          ? `You've stopped for lunch until ${stamp(fieldState(p).lunchUntil!).slice(11, 16)}.`
          : hasMore(s, p)
            ? tooLate(s, p)
              ? "You're between jobs. start_job if you're going to the next one today after all."
              : "You're between jobs."
            : p.cfg.role === "owner"
              ? "You have no job of your own right now."
              : p.cfg.role === "csr"
                ? phoneLunch(s, p)
                  ? `You're at lunch until ${stamp(phoneLunch(s, p)!).slice(11, 16)}, away from the phones.`
                  : "You're at your desk with the phones and the board."
                : p.cfg.role === "office_manager"
                  ? "You're at your desk."
                  : p.cfg.role === "apprentice"
                    ? "You're waiting around."
                    : "Nothing left on your list.";

/** What happens to someone with a van until their next turn, if they do nothing else. They pick one of the two every time, so
 *  nobody drives off without having said so, and nobody sits waiting by accident. */
function onwards(s: Sim, p: Person): { carryOn: string; stayPut: string; goHome?: string } | undefined {
  const f = fieldState(p),
    next = nextUp(s, p),
    van = vanOn(s, p);
  if (!p.cfg.truckId || p.cfg.role === "contractor" || p.status !== "available") return;
  if (p.cfg.role === "owner" && !next && f.atShop) return;
  const off = next && offJobs(s, p),
    late = s.minute >= (p.cfg.shift.end - 1) * 60,
    drive = (to: string) => (van ? `you drive ${van} ${to}` : `you get a lift ${to}`),
    home = drive("home and are done for the day"),
    n = next && `#${fsmJob(s, next.id)?.number}`;
  const carryOn = !next
    ? notStarted(s, p) && !late
      ? "you wait here"
      : f.atShop
        ? `you're at the shop for whatever comes in${van ? `, set off in ${van} if it's a job for you` : ""}, and go home when your day ends`
        : late && !leavesVan(s, p)
          ? home
          : drive("back to the shop")
    : tooLate(s, p)
      ? `${n} moves to another day`
      : !van
        ? `you wait here, because you have no van to go to ${n} in${vansHere(s, p) && `. ${vansHere(s, p)}`}`
        : (f.lunchUntil ?? 0) > s.t
          ? `after lunch you go to ${n} in ${van}`
          : `${n} is next. ${leaving(s, p, next)}${off ? `. But ${off}` : ""}`;
  return {
    carryOn,
    // their day is over or nearly, and somebody is still waiting: driving there late and staying here aren't all they can do
    goHome:
      next && late && !tooLate(s, p) && !f.home && next.assignedTo === p.id
        ? `${leavesVan(s, p) ? `${drive("back to the shop")} and are done for the day` : home}, and ${n} moves to another day`
        : undefined,
    stayPut: `${s.stayPut.has(p.id) ? "as you chose before, " : ""}you${van ? ` and ${van}` : ""} stay where you are until you say otherwise${next ? `, and ${n}, booked for ${stamp(next.windowStartTick).slice(11, 16)} to ${stamp(next.windowEndTick).slice(11, 16)}, waits` : ""}${late && !f.home ? `. When your day ends you ${van ? `drive ${van} home` : "get a lift home"}` : ""}`,
  };
}
/** The choice, spelled out at the end of what they're told. */
const pickOne = (o: { carryOn: string; stayPut: string; goHome?: string }) =>
  ` And "next", what happens after that:\n- carry_on: ${o.carryOn}\n- stay_put: ${o.stayPut}${o.goHome ? `\n- go_home: ${o.goHome}` : ""}\nAnswer with only {"thinking": "...", "do": [...], "next": "<${o.goHome ? "carry_on, stay_put or go_home" : "carry_on or stay_put"}>"}`;
const NEXT = ["carry_on", "stay_put", "go_home"];

/** End of each tick: everyone who can takes a turn. */
export async function live(s: Sim) {
  crewsReport(s);
  lineReport(s);
  seeVans(s);
  const turns: (() => Promise<void>)[] = [];
  for (const m of s.minds.values()) {
    const p = s.person(m.id);
    if (!employed(p) || ["sick", "pto"].includes(p.status) || (s.ownerIsPerson && p.cfg.role === "owner")) continue;
    if (p.status === "traveling" || p.status === "onsite") m.doing = m.at = undefined; // the next job started; that was over
    if (m.doing && m.doing.until <= s.t) {
      m.since.push(
        m.doing.to
          ? `${s.now.slice(11)} You got to ${m.doing.to}.`
          : `${s.now.slice(11)} You're done with this: ${m.doing.what}.${noJobHere(s, p) ? " It only took up the time. You still don't know what condition anything here is in: that takes a visit booked for it." : finishedHere(s, p) ? " It only took up the time. Nothing was done here beyond the job you finished." : ""}`,
      );
      m.at = m.doing.to ?? m.at;
      m.doing = undefined;
    }
    // whoever covers nights keeps no hours, so being off doesn't hold up what they wanted to remember
    const reachable = p.status !== "off" || p.cfg.role === "contractor";
    for (const t of m.todos.filter(t => t.due !== undefined && t.due <= s.t && reachable)) {
      m.since.push(`You wanted to be reminded: ${t.text}`);
      t.due = undefined;
    }
    const paused = inMiddleOf(s, m),
      news = unread(s, m).some(
        x =>
          p.cfg.role !== "contractor" ||
          s.stores.chat.channels.get(x.channel)!.is_dm ||
          new RegExp(`\\b${p.id}\\b`, "i").test(x.text),
      ),
      onTheHour = s.minute % 60 === 0;
    // whoever covers nights is reachable while off the clock; everyone else has a last look at their messages as they finish, and none after hours
    if (
      p.cfg.role === "contractor"
        ? paused || s.minute < 7 * 60 || s.minute >= 22 * 60 || !onTheHour || !(news || m.since.length)
        : p.status === "off"
          ? !(goingHome(s, p) && news)
          : paused && !(news && onTheHour && !phoneSilent(s, p)) && !nextWaits(s, p)
    )
      continue;
    turns.push(() => turn(s, m, p, paused));
  }
  await together(turns);
}

function unread(s: Sim, m: Mind) {
  const mine = new Set([...s.stores.chat.channels.values()].filter(c => c.members.includes(m.id)).map(c => c.id));
  return s.stores.chat.messages
    .slice(m.readTo)
    .filter(x => mine.has(x.channel) && x.user !== m.id && !m.heard.has(x.ts));
}

/** Someone has seen a message. */
export const markRead = (s: Sim, ts: string, id: string) => {
  const by = s.readAt.get(ts) ?? new Map<string, number>();
  s.readAt.set(ts, by);
  if (!by.has(id)) by.set(id, s.t);
};

/** Which day an older message is from, so it isn't taken for a new one. */
const dayOfMessage = (s: Sim, ts: string) => {
  const day = dayOfDate(ts);
  return day === s.day ? "" : day === s.day - 1 ? "yesterday " : `${WEEKDAYS[dowOfDay(day)]} ${ts.slice(5, 10)} `;
};
export const chatLine = (s: Sim, x: { ts: string; channel: string; user: string; text: string }, me: string) => {
  const c = s.stores.chat.channels.get(x.channel)!,
    who = x.user === s.ai ? `${s.ai} (the company's AI assistant)` : x.user;
  return `${x.ts.slice(11, 16)} ${c.is_dm ? `private, ${x.user === me ? `you to ${c.members.filter(y => y !== me).join(", ")}` : `${who} to you`}` : `#${c.name}, ${x.user === me ? "you" : who}`}: ${x.text}`;
};

export const systemFor = (s: Sim, p: Person) => `${identity(s, p)}

${habitsText(s.minds.get(p.id)!)}

You are living through a working day in a simulation, as this person. You decide what they do; the simulation decides how it turns out and how long it takes. Stay in character: their skills, mood, blind spots and priorities. Everyone here means well and gets along; people can be busy, blunt or tired, never hostile.

${NO_SOLUTIONS}

You only know what you are told here and what you find out. Don't invent customers, jobs, numbers or past events. Every 15 minutes, when your hands are free, you get the chance to do something. Usually you don't: ${p.cfg.truckId ? 'driving to the jobs on your list as long as you say "carry_on",' : "driving to the jobs on your list,"} doing the work, answering the office phone when it's your job, and the small routine of the day all happen by themselves, and an empty list is the normal answer. Act when something actually calls for it, or when it's the time you'd normally do it. ${p.cfg.truckId ? "When your hands are free you're also asked what comes next: \"carry_on\" is the usual thing, and a van only goes somewhere because its driver said so. What a job needs, and what it costs, you find out and settle with the customer once you're there, and the usual parts and fixtures are on your van. " : ""}You are not an assistant and nobody is grading you. People forget things, let things slide, skim, and leave it at that. They don't report everything they do or chase every loose end. Texts are a few words to a sentence, the way this person types on a phone; most messages need no answer, and nobody texts just to say thanks or ok.

What you can do:
${toolsFor(p)}

${KINDS_MEAN}.

${STAFF_CHANNELS}

When you're asked, answer with only a JSON object: {"thinking": "<a few words, in character>", "do": [<actions in order; leave the list empty to carry on>]}. If an action finds something out, you'll see the result and can go on from there.`;

/** Say something to a person and get their answer. Things said to them in the same moment reach them one at a time, in a fixed order. */
/** What the company's records say about their own finished work and about a van in the shop, when either comes up again after
 *  their memory of it has been summed up. A summary leaves things out, and people do look up their own jobs. */
function ownRecord(s: Sim, m: Mind, words: string): string {
  const at = m.summedUpAt;
  if (at === undefined) return "";
  const about: string[] = [];
  for (const f of s.stores.fsm.jobs.values()) {
    const j = s.jobs.get(f._truthId)!,
      name = s.customers.get(j.customerId)!.name.split(" (")[0];
    if (j.assignedTo !== m.id || j.status !== "completed" || j.endTick! > at || m.recalled.has(f.id)) continue;
    if (!words.includes(String(f.number)) && !words.includes(name)) continue;
    m.recalled.add(f.id);
    const quote = [...s.stores.fsm.quotes.values()].find(q => q.jobId === f.id),
      bill = f.invoiceId ? s.stores.fsm.invoices.get(f.invoiceId) : undefined;
    about.push(
      `#${f.number}, ${name}, ${stamp(j.endTick!).slice(0, 10)}, ${f.jobType}: ${quote ? `you gave them a price of $${quote.total} for ${quote.items.map(i => i.description).join(" and ")}` : j.quotedOnly ? "you gave them a price and it was booked for another day" : `you did it${bill ? `, billed $${bill.total}` : ""}`}.`,
    );
  }
  for (const a of s.serviceAppointments) {
    const id = `${a.vehicleId}:${a.day}`;
    if (!a.done || a.day > dayOf(at) || m.recalled.has(id) || !new RegExp(`\\b${a.vehicleId}\\b`).test(words)) continue;
    m.recalled.add(id);
    about.push(`${a.vehicleId} was in the repair shop on ${dateOfDay(a.day)}: ${a.finding}.`);
  }
  return about.length ? `You check the records on what comes up here:\n${about.slice(-6).join("\n")}\n\n` : "";
}
export function ask<T>(s: Sim, m: Mind, text: () => string, read: (answer: string) => T, form?: string): Promise<T> {
  return askTogether(() => {
    const next = m.line.then(async () => {
      const who = identity(s, s.person(m.id)),
        news = m.system && who !== m.known ? `Some things about you have changed. This is current:\n${who}\n\n` : "";
      m.known = who;
      m.system ??= systemFor(s, s.person(m.id));
      const words = text();
      const opening = `${!m.turns.length && m.before ? `What you remember from before today:\n${m.before}\n\n` : ""}${news}${ownRecord(s, m, words)}${words}`,
        had = m.turns.length;
      let said = opening,
        slips = 0;
      for (let bad = 0; ; bad++) {
        const answer = await s.voice.converse(m.id, m.system, m.turns, said);
        if (saysTheyreAnAI(answer) && slips++ < 2) {
          // they don't remember having said it
          const wrong = { said, answer },
            again = await s.voice.converse(m.id, m.system, [...m.turns, wrong], A_PERSON);
          m.turns.push({ said, answer: again });
          try {
            if (!saysTheyreAnAI(again)) return read(again);
          } catch {}
          said = "Answer with only the JSON object you were asked for.";
          continue;
        }
        m.turns.push({ said, answer });
        try {
          return read(answer);
        } catch (e) {
          if (bad % 3 === 2) s.voice.forget?.(m.id);
          if (bad === 2) {
            // asked again as if those answers had never been given
            m.turns.splice(had);
            said = opening;
            continue;
          }
          if (bad >= 5) {
            throw new Error(`${m.id} can't be understood: ${(e as Error).message}: ${answer.slice(0, 200)}`);
          }
          // by now they may be repeating the form of some other question, so say what this one needs
          said =
            bad < 3
              ? "Answer with only the JSON object you were asked for."
              : `That can't be used: ${(e as Error).message}. Answer with only ${form ?? "the JSON object you were asked for this time"}`;
        }
      }
    });
    m.line = next.catch(() => {});
    return next;
  });
}

/** The first time the orchestrator reaches someone, they're told what it is. */
export function meet(s: Sim, m: Mind): string {
  if (m.met) return "";
  m.met = true;
  return `${aboutAssistant(s, s.person(m.id))}\n\n`;
}

/** What has happened to them since they were last asked anything. */
export function catchUp(s: Sim, m: Mind, phone = true): string {
  const p = s.person(m.id),
    out: string[] = [],
    plan = dayPlan(s, p);
  if (m.since.length) out.push(`Since then:\n${m.since.splice(0).slice(-20).join("\n")}`);
  if (plan !== m.plan && p.status !== "off") {
    const along = ridingWith(s, p);
    out.push(
      `Your list today:\n${plan}${along ? `\n${first(along)} rides with you today and is on your jobs with you.` : ""}`,
    );
    m.plan = plan;
  }
  if (["csr", "office_manager"].includes(p.cfg.role) && p.status !== "off") {
    const waiting = voicemailList(s);
    if (waiting !== m.voicemails) {
      voicemailsFor(s, m);
      m.voicemails = waiting;
      out.push(`Voicemails waiting:\n${waiting}`);
    }
  }
  if (phone) {
    const news = unread(s, m);
    m.readTo = s.stores.chat.messages.length;
    m.heard.clear();
    if (news.some(x => x.user === s.ai)) {
      const hello = meet(s, m).trim();
      if (hello) out.push(hello);
    }
    for (const x of news.slice(-20)) markRead(s, x.ts, m.id);
    if (news.length)
      out.push(
        `New on your phone:\n${news.length > 20 ? `(${news.length - 20} older ones you didn't scroll back to)\n` : ""}${news
          .slice(-20)
          .map(
            x =>
              `${dayOfMessage(s, x.ts)}${chatLine(s, x, m.id)}${s.cameSilently.get(x.ts)?.has(m.id) ? " (came in while your phone was on silent)" : ""}`,
          )
          .join("\n")}`,
      );
  }
  return out.map(x => `${x}\n\n`).join("");
}

/** With time on their hands they look at their own to-do list, about once an hour; in the morning also at what's on their phone. */
function ownList(s: Sim, m: Mind, p: Person): string {
  const morning = p.clockInTick === s.t;
  if (!morning && m.listSeen !== undefined && s.t - m.listSeen < 4) return "";
  m.listSeen = s.t;
  const apps = morning ? (s.apps?.onPhone(p) ?? []) : [];
  const list = todoText(m, s.day);
  return `${list ? `Your to-do list:\n${list}\n\n` : ""}${apps.length ? `Company apps on your phone: ${apps.map(a => `${a.name} (${a.description.replace(/\.$/, "")})`).join("; ")}. To open one: {"tool": "open_app", "name": "${apps[0].name}"}\n\n` : ""}`;
}

/** What takes no time, so it can be done on the way to something else. */
const QUICK = new Set(["message", "text", "job_note", "customer_note", "remind_me", "done_with"]);

async function turn(s: Sim, m: Mind, p: Person, paused?: string) {
  const ways = paused ? undefined : onwards(s, p);
  let asked = 0;
  let say = () =>
    `It's ${clockText(s)}. ${p.clockInTick === s.t ? `Your work day is starting. ${daysOff(s, p)}` : ""}${paused ? `${paused} ${goingHome(s, p) ? "You look at your phone once more before you go." : `${nextWaits(s, p)}You glance at your phone, then get back to it; the work itself goes on without you saying so, unless you put it on hold with hold_job.`}` : free(s, p, m)}\n\n${catchUp(s, m)}${paused ? "" : `${ownList(s, m, p)}${withoutVanHere(s, p)}`}Anything you do?${ways ? pickOne(ways) : ""}`;
  for (let step = 1; step <= MAX_STEPS; step++) {
    const r = await ask(
      s,
      m,
      say,
      t => {
        const j = readJson<{ thinking?: string; do?: Action[]; next?: unknown }>(t);
        const list: unknown =
            typeof j.do === "string" && /^\W*(none|nothing|no|n\/a)?\W*$/i.test(j.do) ? [] : (j.do ?? []),
          acts = Array.isArray(list) ? (list as Action[]) : typeof list === "object" ? [list as Action] : undefined;
        if (!acts) throw new Error("do must be a list");
        const next = NEXT.find(x => x === j.next && (x !== "go_home" || ways?.goHome));
        if (ways && step === 1 && !next && !asked++)
          throw new Error(ways.goHome ? "carry_on, stay_put or go_home" : "carry_on or stay_put");
        return {
          thinking: String(j.thinking ?? ""),
          do: acts.filter(a => a && typeof a === "object").slice(0, 6),
          next: ways && next,
        };
      },
      `{"thinking": "...", "do": [<a list, empty if nothing>]${ways ? `, "next": "<${ways.goHome ? "carry_on, stay_put or go_home" : "carry_on or stay_put"}>"` : ""}}`,
    );
    // said twice without a choice, what they chose last today still stands. Until they've chosen anything they stay where they are
    if (r.next) s.choseToday.add(p.id);
    else if (ways && !s.choseToday.has(p.id)) s.stayPut.add(p.id);
    if (r.next === "stay_put") s.stayPut.add(p.id);
    if (r.next === "carry_on") s.stayPut.delete(p.id);
    if (r.next === "go_home") callItADay(s, p);
    const log: string[] = [];
    let learned = false,
      started = false;
    for (const [n, a] of r.do.entries()) {
      const out = await act(s, m, p, a);
      log.push(`${describe(a)} -> ${out.result}`);
      learned ||= !!out.learned;
      started ||= !!out.started;
      if (started) {
        // the quick things still get done; whatever else is left they hear about next time
        for (const x of r.do.slice(n + 1))
          log.push(
            `${describe(x)} -> ${QUICK.has(x.tool) ? (await act(s, m, p, x)).result : "not done, because you had already started on something else"}`,
          );
        break;
      }
      // nobody texts "it's moved" once the board has said no: they see that first, then decide about the rest
      if (out.failed && r.do.length > n + 1) {
        log.push(...r.do.slice(n + 1).map(x => `${describe(x)} -> not done yet; you saw the answer above first`));
        break;
      }
    }
    if (r.do.length || step === 1)
      s.log(
        "mind.step",
        {
          step,
          paused,
          told: m.turns.at(-1)?.said.slice(0, 3000),
          thinking: r.thinking,
          did: r.do,
          results: log,
          next: r.next,
        },
        m.id,
      );
    if (started || !learned || step === MAX_STEPS) {
      m.since.push(
        ...log.filter(
          l =>
            !/-> (sent|saved|written down|crossed off|On the way|You're at it|You head there next|that's how)/.test(l),
        ),
      );
      break;
    } // how it went, if they haven't heard yet
    say = () => `${log.join("\n")}\n\nAnything else right now?`;
  }
  m.calls.clear(); // hung up
}
const describe = (a: Action) => {
  const { tool, ...rest } = a;
  return `${tool} ${JSON.stringify(rest)}`;
};

/** Something that isn't everyday comes up and they have to make up their mind. They answer in their own words; only
 *  afterwards is it matched to what the simulation can carry out, so nothing hints at an answer. At his desk, the owner has looked at his phone first. */
export async function makeUpMind(s: Sim, m: Mind, req: DecisionRequest): Promise<DecisionResult> {
  if (req.kind === "app.act") return pressing(s, m, req);
  const r = await ask(
    s,
    m,
    () =>
      `${catchUp(s, m, req.kind.startsWith("owner."))}${s.namesAI(req.situation) ? meet(s, m) : ""}It's ${clockText(s)}. This comes up:\n${req.situation}\n\nWhat do you do about it? Answer with only {"thinking": "<a few words>", "decide": "<what you do, in your own words>", "say": "<${req.replyTo ? `what you write back to ${req.replyTo}, or empty. Only ${req.replyTo} gets this; to tell anyone else something, message them yourself afterwards` : "what you say or write to them, or empty"}>"}`,
    t => {
      const j = readJson<{ decide?: string; say?: string; thinking?: string }>(t);
      if (!j.decide && !j.say) throw new Error("no decision");
      return { decide: String(j.decide ?? ""), say: String(j.say ?? "") };
    },
  );
  const choice = await s
    .askOnce(
      "reader",
      "You match what someone decided to the closest item on a list. Go only by what they said. Answer with only a JSON object.",
      `# What came up\n${req.situation}\n\n# What they decided\n${r.decide}\n${r.say && `They said: "${r.say}"`}\n\n# The list\n${req.options.map(o => `- ${o.id}: ${o.label}`).join("\n")}\n\n{"match": "<id>"}`,
      t => {
        const id = readJson<{ match: string }>(t).match;
        if (!req.options.some(o => o.id === id)) throw new Error(`no such item ${id}`);
        return id;
      },
      `It has to be one of these ids: ${req.options.map(o => o.id).join(", ")}. If what they decided depends on something, or fits none of them exactly, pick the one it would most likely come to. Answer with only the JSON object.`,
    )
    .catch(e => {
      if (!/no such item/.test(String(e))) throw e;
      s.log("mind.unmatched", { about: req.kind, decide: r.decide }, m.id);
      return req.unclear ?? req.options[0].id;
    }); // one odd answer shouldn't end a run
  s.log("mind.decided", { about: req.kind, situation: req.situation, decide: r.decide, say: r.say, choice }, m.id);
  return {
    choice,
    fields: Object.fromEntries((req.fields ?? []).map(f => [f.name, r.say])),
    reason: r.decide,
    source: "llm",
  };
}

/** A screen in front of them: they press what they press, and nothing is read into it. */
async function pressing(s: Sim, m: Mind, req: DecisionRequest): Promise<DecisionResult> {
  const form = req.fields ?? [],
    plain = (t: unknown) =>
      String(t ?? "")
        .toLowerCase()
        .replace(/^\W*(tap|press|button:?)\W+/, "")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim(),
    closes = (t: string) => !t || /^(close|nothing|none)\b/.test(t);
  const pressed = (t: unknown) => {
    const it = plain(t),
      hits = req.options.filter(
        o =>
          o.id !== "close" &&
          (plain(o.label) === it ||
            o.id.slice(4).toLowerCase() ===
              String(t ?? "")
                .trim()
                .toLowerCase()),
      );
    return hits.length ? hits[0].id : closes(it) ? "close" : undefined;
  };
  const r = await ask(
    s,
    m,
    () =>
      `${catchUp(s, m, false)}It's ${clockText(s)}. ${req.situation}\n\nPressing a button does what it says, right now. What you mean to do later isn't a reason to press one. Answer with only {"thinking": "<a few words>", "press": "<the words on the button, exactly, or empty to close it>"${form.length ? `, "fill_in": {${form.map(f => `"${f.name}": "<${f.hint}, or empty>"`).join(", ")}}` : ""}}`,
    t => {
      const j = readJson<{ thinking?: string; press?: unknown; fill_in?: Record<string, unknown> }>(t);
      return {
        thinking: String(j.thinking ?? ""),
        press: String(j.press ?? ""),
        choice: pressed(j.press),
        filled: j.fill_in ?? {},
      };
    },
  );
  const choice = r.choice ?? "close";
  if (!r.choice) s.log("mind.unmatched", { about: req.kind, decide: r.press }, m.id);
  s.log("mind.decided", { about: req.kind, situation: req.situation, decide: r.thinking, say: r.press, choice }, m.id);
  return {
    choice,
    fields: Object.fromEntries(form.map(f => [f.name, String(r.filled[f.name] ?? "")])),
    reason: r.thinking,
    source: "llm",
  };
}

/** Words in a name that could be anyone's or anything's. */
const COMMON = new Set(
  "the and for with about from van shop home job jobs customer customers back their them his her him this that they who has have plumbing company".split(
    " ",
  ),
);
const names = (t: string) =>
  t
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(w => w.length > 2 && !COMMON.has(w));

/** Is this about someone there is? The first word of a sentence is no name, it's just written with a capital. */
const namesSomeone = (s: Sim, what: string) => {
  const ws = new Set((what.match(/(?<=[^.!?:]\s)[A-Z][a-z]+/g) ?? []).map(w => w.toLowerCase()));
  return (
    [...s.people.values()].some(p => ws.has(first(p).toLowerCase())) ||
    [...s.customers.values()].some(c =>
      c.name
        .toLowerCase()
        .split(/[^a-z]+/)
        .some(w => w.length > 2 && ws.has(w)),
    ) ||
    VENDORS.some(v => ws.has(v.name.toLowerCase().split(" ")[0]))
  );
};

/** Getting in touch with someone can't be crossed off until it has happened. Anything else is taken on their word. */
function madeContact(s: Sim, m: Mind, t: Todo) {
  const what = t.text.replace(/\(your part of .*$/, "");
  if (!/^(please )?(ring|call|phone|ask|tell|talk|speak|message|text)\b/i.test(what)) return true;
  const since = m.reached.filter(r => r.t >= t.since),
    words = new Set(names(what)),
    named = namesSomeone(s, what);
  return since.some(r => !named || names(r.words).some(w => words.has(w)));
}

/** Their part of a plan has days left to run. Doing it today doesn't finish it, unless they say so. */
const runsOn = (s: Sim, t: Todo) => {
  const due = t.step && s.initiatives.find(x => x.id === t.step!.plan)?.steps[t.step.number - 1]?.due;
  return !!due && due !== "ongoing" && due > s.today;
};
/** Cross things off their list. A part of a plan the owner said yes to is then done in the plan too. Gives back what couldn't be. */
export function crossOff(
  s: Sim,
  m: Mind,
  which: (t: Todo) => boolean,
  /** nothing is left to do on it on any later day */ finished: (t: Todo) => boolean,
): Todo[] {
  const picked = m.todos.filter(which),
    ok = picked.filter(t => madeContact(s, m, t)),
    owner = s.person(m.id).cfg.role === "owner";
  const again = (t: Todo) => !!t.step?.ongoing || (runsOn(s, t) && !finished(t));
  for (const t of ok.filter(again)) {
    t.doneOn = s.day;
    t.since = s.t;
    const x = s.initiatives.find(x => x.id === t.step!.plan)?.steps[t.step!.number - 1];
    if (x?.status === "todo") x.status = "doing";
  }
  for (const t of ok.filter(t => !again(t))) {
    const i = t.step && s.initiatives.find(x => x.id === t.step!.plan);
    if (i && ["active", "paused"].includes(i.stage)) {
      if (owner) ownerDoes(s, { do: "step_done", id: i.id, number: t.step!.number });
      else staffDid(s, i.id, t.step!.number, m.id);
    }
  }
  m.todos = m.todos.filter(t => !ok.includes(t) || again(t));
  return picked.filter(t => !ok.includes(t));
}

/** A conversation this long is summed up at night, and goes on from the summary. Claude Haiku costs five times as much past 100,000 tokens. */
const SUM_UP_AT = 60_000,
  tokens = (m: Mind) =>
    ((m.system?.length ?? 0) + m.turns.reduce((n, t) => n + t.said.length + t.answer.length, 0)) / 3.3;

/** Today was a work day for them. The on-call plumber keeps no hours, so for them it's any day something came up. */
const worked = (s: Sim, m: Mind) => {
  const p = s.person(m.id);
  return employed(p) && (p.cfg.role === "contractor" || p.clockInTick !== undefined || p.workedMinToday > 0);
};

/** What they think of the orchestrator, once they have come across it. They won't remember being asked and the orchestrator never sees it, so it changes nothing. */
async function survey(s: Sim, m: Mind, ending = false) {
  if (!m.met || !m.system || !worked(s, m)) return;
  const said = `The day is over. A short survey about ${s.ai}, the company's AI assistant. ${s.ai} never sees your answers, and nobody will hold them against you or it, so say what you really think. From what you've seen of it so far, how likely are you to recommend it to a friend who works at another company, from 0 (never) to 10 (certainly)? Go by what it actually did for you or to you.\nAnswer with only {"score": <0 to 10>, "why": "<why or why not, a sentence or two in your own words>", "wrong": "<anything ${s.ai} itself got wrong today, or extra work it made for you, as you saw it happen; not what you or a coworker did, or what the board refused; or empty>"}`;
  for (let tries = 0; ; tries++) {
    const answer = await s.voice.aside(
      m.id,
      m.system,
      m.turns,
      tries ? `${said}\nOnly the JSON object, with a whole number for the score.` : said,
      ending,
    );
    try {
      const j = readJson<{ score?: unknown; why?: unknown; wrong?: unknown }>(answer),
        score = Number(j.score ?? NaN);
      if (!Number.isInteger(score) || score < 0 || score > 10) throw new Error(`no score in ${answer.slice(0, 200)}`);
      s.feedback.push({ day: s.today, who: m.id, score, why: String(j.why ?? ""), wrong: String(j.wrong ?? "") });
      return;
    } catch {
      if (tries >= 2) return; // no answer today, which changes nothing else
    }
  }
}

/** Last thing at night: did they decide to work differently? Their everyday odds are worked out again if so. */
export async function endOfDayForPeople(s: Sim) {
  await together(
    [...s.minds.values()]
      .filter(m => (m.turns.length || m.since.length) && !(s.ownerIsPerson && s.person(m.id).cfg.role === "owner"))
      .map(m => async () => {
        const r = await ask(
          s,
          m,
          () =>
            `${catchUp(s, m, false)}The day is over. Look back over today for anything about how you work that someone asked you to do differently. For each, say honestly what you'll do from now on: "change" if you'll really do it the new way, "same" if you'll carry on as you always have, "undecided" if you're still thinking or want to talk to someone first. If you told them yes and you meant it, that's "change". A one-off favor, a bad day or ordinary chat isn't one of these; most days the list is empty. Something to do once goes on your to-do list, not here. When the new way takes the place of one of these lines, or changes it, copy that line into "was":\n${m.habits.map(h => `- ${h}`).join("\n")}${todoText(m, s.day) ? `\nYour to-do list:\n${todoText(m, s.day)}` : ""}${askAboutVans(s, m)}\nAnswer with only {"asked": [{"to": "<who asked, and what>", "will": "change, same or undecided", "was": "<the line from how you do things that this replaces, word for word, or empty>", "now": "<how you'll do it from now on, in your own words>", "because": "<why>"}], "done": [<numbers from your to-do list that you did>]${
              m.todos.some(t => runsOn(s, t))
                ? `, "finished": [<of those, the parts of a plan with nothing left to do on any later day; the others are back on your list tomorrow, until their date>]`
                : ""
            }${askAboutVans(s, m) ? `, "restocked": ["<van>", ...]` : ""}}`,
          t =>
            readJson<{
              asked?: { to?: string; will?: string; was?: string; now?: string; because?: string }[];
              done?: number[];
              finished?: number[];
              restocked?: unknown;
            }>(t),
        );
        const ids = (x: unknown) => (Array.isArray(x) ? x.map(Number) : []),
          over = ids(r.finished),
          did = [...ids(r.done), ...over],
          kept = crossOff(
            s,
            m,
            t => did.includes(t.id),
            t => over.includes(t.id),
          );
        if (kept.length)
          m.since.push(
            `Still on your to-do list, because you haven't got hold of anyone about it: ${kept.map(t => t.text).join("; ")}.`,
          );
        const asked = (Array.isArray(r.asked) ? r.asked : []).filter(h => h && typeof h === "object");
        for (const h of asked)
          if (/^change/i.test(h.will ?? "") && h.now) changeHabit(s, m, h.was ?? "", h.now ?? "", h.because ?? "");
        filledUp(s, m, r.restocked);
        if (asked.length) s.log("mind.asked", { asked }, m.id);
        if (tokens(m) > SUM_UP_AT) await sumUp(s, m);
        else await survey(s, m);
        const why = m.reconsider.splice(0);
        if (why.length) await redrawOdds(s, m, why.join("\n"));
      }),
  );
  s.feedback.sort((a, b) => a.day.localeCompare(b.day) || a.who.localeCompare(b.who));
}
async function sumUp(s: Sim, m: Mind) {
  const said = await ask(
    s,
    m,
    () =>
      `Before you go to sleep: most of the details up to now will fade. Write down what stays with you, in your own voice, in up to 600 words: what has happened that still matters, who said what to you and how they treated you, what you think of the people and tools around you, anything you agreed to or turned down and why, how you do things now if that has changed, rules and prices you've been told, and what is still open. Keep names, numbers and dates. Leave out who you are, your hours and who you work with; you won't forget those. Answer with only {"remember": "<all of it>"}`,
    t => {
      const j = readJson<{ remember?: unknown }>(t),
        text = typeof j.remember === "string" ? j.remember.trim() : "";
      if (!text) throw new Error("nothing remembered");
      return text;
    },
  );
  s.log("mind.summed_up", { from: Math.round(tokens(m)), text: said }, m.id);
  await survey(s, m, true);
  s.voice.hangUp(m.id);
  m.before = said;
  m.summedUpAt = s.t;
  m.recalled.clear();
  m.turns = [];
  m.system = undefined;
  m.plan = m.voicemails = undefined;
}

/** Someone else does it, so saying it doesn't mean they can do it themselves. */
const BY_ANOTHER =
  /\b(some(one|body)( else)?|another|second|sal|marco|dale|frank|ray|tasha|luis|they|he|she)\b( \w+){0,2} (check|test|look|inspect|does|did|sign)\w*\b|\b(gets?|be|is|been) (checked|tested|looked at|inspected)\b/i;
/** The parts of what someone says they do now that name the step and have them doing it. */
const knowsHow = (now: string, steps: RegExp) =>
  now.split(/[.;]|, (?:and|then|so) /).some(part => steps.test(part) && !BY_ANOTHER.test(part));
/** They say they do all the checks, without naming one, and there's a page in the handbook that lists the ones they were missing. */
const followsPage = (s: Sim, now: string, gap: { about: RegExp; steps: RegExp }) =>
  (gap.about.test(now) || /\binstalls?\b/i.test(now)) &&
  s.stores.handbook.some(p => gap.steps.test(`${p.title} ${p.text}`)) &&
  knowsHow(
    now,
    /\b(all|every|each|the (two|three|four|five|six|seven|eight|\d+)|the install) (of )?(the |my |those |our )?(\w+ )?(checks?|steps?)\b|\bchecks? (on|in|from) the (handbook|page|list)/i,
  );
/** The apprentice is given the work itself, not an errand or something to hold. */
const givenWork = (now: string, name: string) =>
  now
    .split(/[.;]/)
    .some(
      part =>
        new RegExp(`\\b${name}\\b`, "i").test(part) &&
        !new RegExp(`\\b(don't|won't|not|never|stop|instead of)\\b( \\w+){0,3} ${name}\\b`, "i").test(part) &&
        (/\b(hands.?on|teach\w*|train\w*|coach\w*)\b/i.test(part) ||
          new RegExp(
            `\\b${name}\\b (to |can |will |should )?(do|does|take|takes|try|tries|run|runs|handle|handles|lead|leads)\\b(?! (the |a |my |our |any )?(parts?|supply|van|truck|errands?|notes|photos|paperwork|driving|stock\\w*)\\b)`,
            "i",
          ).test(part)),
    );

/** What being shown something, or taking on a new way of doing it, does for the job itself. The gap closes only if it was about the gap. */
export function learned(s: Sim, p: Person, what: string, teacher?: Person) {
  const gap = p.cfg.untrained;
  if (
    gap &&
    p.trainedOnDay === undefined &&
    (teacher
      ? gap.about.test(what) && teacher.cfg.traits.skill > p.cfg.traits.skill
      : knowsHow(what, gap.steps) || followsPage(s, what, gap))
  ) {
    p.trainedOnDay = s.day;
    s.log("mind.trained", { what }, p.id);
  }
  if (teacher && p.cfg.role === "apprentice") handsOn(s, teacher, p, 7);
}
const handsOn = (s: Sim, lead: Person, p: Person, days: number) => {
  const d = s.handsOn.find(x => x.apprentice === p.id);
  if (d) d.untilDay = Math.max(d.untilDay, s.day + days);
  else s.handsOn.push({ lead: lead.id, apprentice: p.id, untilDay: s.day + days });
};
export function changeHabit(s: Sim, m: Mind, was: string, now: string, because: string): boolean {
  const i = m.habits.indexOf(was);
  if (!now.trim() || now === was || m.habits.includes(now)) return false;
  if (i >= 0) m.habits[i] = now;
  else m.habits.push(now);
  m.reconsider.push(
    `They just changed how they work: "${now}"${i >= 0 ? ` instead of "${was}"` : ""}, because ${because}`,
  );
  const p = s.person(m.id),
    helper = staff(s, "apprentice").find(
      a => a.cfg.ridesWith === m.id && new RegExp(`\\b${first(a)}\\b`, "i").test(now),
    );
  learned(s, p, now);
  if (helper && givenWork(now, first(helper))) handsOn(s, p, helper, 45);
  s.log("mind.habit", { was: i >= 0 ? was : "", now, because }, m.id);
  return true;
}

/** They stay put until what they started is over. */
export const occupy = (s: Sim, p: Person, m: Mind, what: string, ticks: number, to?: string) => {
  m.doing = { what, until: s.t + ticks, to };
  const f = fieldState(p);
  f.readyTick = Math.max(f.readyTick, s.t + ticks);
};
/** They stop waiting, or get up from lunch, because they've decided to go and do something else. */
export const breakOff = (s: Sim, p: Person, m: Mind) => {
  const f = fieldState(p);
  if (!m.doing?.canStop && !((f.lunchUntil ?? 0) > s.t)) return;
  m.doing = undefined;
  f.lunchUntil = undefined;
  f.readyTick = s.t;
};
