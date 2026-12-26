// Checks on what the office can set and decide: forwarding, held times, booking lengths, urgent callers and the night price.
// Run: npm test (nothing here calls Claude)
import { Sim } from "../src/engine/sim.js";
import {
  bookedMin,
  bookingPool,
  canDo,
  findSlot,
  freeWindows,
  fsmJob,
  jobsOn,
  moveJob,
  wontMove,
} from "../src/engine/jobs.js";
import { callBack, processTick } from "../src/engine/calls.js";
import { act } from "../src/minds/doing.js";
import { StandIn } from "../src/minds/stand-in.js";
import { dateOfDay, dayOf, tickAt, TICKS_PER_DAY } from "../src/time.js";
import type { CallTruth } from "../src/types.js";
import { callTool } from "../src/tools/registry.js";
import "../src/tools/defs.js";
import { check, finish } from "./harness.js";

/** A company where people answer some questions the way the test says. */
async function company(answers: [RegExp, object][] = [], days = 7) {
  const v = new StandIn(() => [], true),
    usual = v.converse.bind(v);
  v.converse = async (id, system, turns, text) => {
    const said = await usual(id, system, turns, text),
      mine = answers.find(([about]) => about.test(text));
    return mine ? JSON.stringify(mine[1]) : said;
  };
  const s = new Sim({ seed: 7, days, historyDays: 28, voice: v });
  await s.runHistory();
  v.heard = [];
  return { s, v };
}
const until = async (s: Sim, hour: number) => {
  while (s.minute < hour * 60) await s.tick();
};
const always = (s: Sim, who: string, moment: string, answer: 0 | 1) => {
  s.minds.get(who)!.odds[`person.pick_up.${moment}`] = { answer, let_it_ring: 1 - answer };
};
let n = 0;
/** Next time they don't just do what they always do. */
const thinksTwice = (s: Sim) => {
  for (const m of s.minds.values()) {
    if (m.odds["office.urgent_today"]) m.odds["office.urgent_today"] = { next_opening: 0, find_today: 1 };
    if (m.odds["on_call.tell_price"]) m.odds["on_call.tell_price"] = { leave_out: 0, tell: 1 };
  }
};
/** Somebody new rings right now. */
async function rings(s: Sim, over: Partial<CallTruth> = {}, fits: (c: { patience: number }) => boolean = () => true) {
  const c = [...s.customers.values()].find(x => !s.calls.some(k => k.customerId === x.id) && fits(x))!,
    call = {
      ...{ id: `CALL-test${n++}`, t: s.t, customerId: c.id, intent: "new_job", category: "leak", urgency: "soon" },
      ...{ afterHours: false, answered: false, durationMin: 4, booked: false, paidLead: false },
      ...{ gist: "water coming through the ceiling" },
      ...over,
    } as CallTruth;
  s.pendingCalls = [call];
  await processTick(s);
  return { call: s.calls.find(x => x.id === call.id)!, c };
}
const does = (s: Sim, who: string, o: object) => act(s, s.minds.get(who)!, s.person(who), o as never);
const nobodyAtTheDesk = (s: Sim) => {
  for (const id of ["priya", "denise", "frank"]) s.busyUntil.set(id, s.t + 1);
};

{
  // from when, and to whom, the company line rings on
  const { s } = await company();
  await until(s, 16.5);
  always(s, "ray", "evening", 1);
  nobodyAtTheDesk(s);
  const before = await rings(s),
    tooEarly = await does(s, "denise", { tool: "forward_calls", from: "06:00" }),
    set = await does(s, "denise", { tool: "forward_calls", from: "16:30", then: "frank" });
  nobodyAtTheDesk(s);
  s.busyUntil.delete("ray");
  const after = await rings(s);
  check(
    "calls ring on to whoever is on call from the time the office sets",
    !before.call.answered && !!tooEarly.failed && !set.failed && after.call.answeredBy === "ray",
    JSON.stringify([before.call.answeredBy, tooEarly.result, set.result, after.call.answeredBy]),
  );
  await until(s, 19);
  always(s, "ray", "evening", 0);
  always(s, "frank", "evening", 1);
  s.minds.get("ray")!.odds["on_call.page"] = { take_it: 1, pass: 0 };
  s.busyUntil.clear();
  s.person("ray").status = "off";
  const night = await rings(s, { afterHours: true, urgency: "emergency" });
  check(
    "the second person picks up when whoever is on call doesn't, and hands an emergency on to them",
    night.call.answeredBy === "frank" && s.jobs.get(night.call.jobId ?? "")?.assignedTo === "ray",
    JSON.stringify([night.call.answeredBy, night.call.jobId, night.call.reasonNotBooked]),
  );
  await does(s, "denise", { tool: "forward_calls", then: "nobody" });
  s.busyUntil.clear();
  const alone = await rings(s, { afterHours: true });
  check("without a second person it rings out", !alone.call.answered, String(alone.call.answeredBy));
}
{
  // the night price
  const say = (price_said: boolean) =>
    company([[/"price_said": </, { thinking: "", say: "It's time and a half tonight. Still want me?", price_said }]]);
  const [told, not] = [await say(true), await say(false)],
    out = [];
  for (const { s } of [told, not]) {
    await until(s, 19);
    for (const when of ["evening", "on_job"]) always(s, "ray", when, 1);
    s.minds.get("ray")!.odds["on_call.go_out"] = { go: 1, book_in: 0 };
    for (const c of s.customers.values()) c.priceSensitivity = 0;
    thinksTwice(s);
    const { call } = await rings(s, { afterHours: true, urgency: "emergency" });
    out.push({ j: s.jobs.get(call.jobId ?? ""), f: call.jobId && fsmJob(s, call.jobId)?.toldPrice });
  }
  check(
    "whether a night customer heard the price first is down to what they were told, and it's on the job",
    out[0].j?.toldRate === true && /time and a half/.test(out[0].f ?? "") && !!out[1].j && !out[1].j.toldRate,
    JSON.stringify(out.map(x => [x.j?.id, x.j?.toldRate, x.f])),
  );
}
{
  // someone needs us now, and the board is full today
  const { s, v } = await company([[/"do": "<next_opening/, { thinking: "", do: "ring_back", who: "", time: "" }]]);
  await until(s, 9);
  for (const p of bookingPool(s)) s.stayPut.add(p.id);
  const forms = () => v.heard.filter(h => /"do": "<next_opening/.test(h.text)).length;
  for (const id of ["priya", "denise"])
    s.minds.get(id)!.odds["office.urgent_today"] = { next_opening: 1, find_today: 0 };
  v.heard = [];
  await rings(s, { urgency: "emergency" });
  const usual = forms();
  s.busyUntil.clear();
  await rings(s, { urgency: "emergency", category: "gas", gist: "smell gas near the stove" });
  check(
    "what they always do takes no thought, except when it's gas",
    usual === 0 && forms() > 0,
    `${usual} ${forms()}`,
  );
  s.voicemailQueue = [];
  s.busyUntil.clear();
  thinksTwice(s);
  v.heard = [];
  const { call } = await rings(s, { urgency: "emergency" }),
    asked = v.heard.filter(h => /"do": "<next_opening/.test(h.text));
  check(
    "whoever has an urgent caller on the line decides when the board is full, and can leave them waiting for a time",
    asked.length === 1 && !!call.awaitsTime && !call.booked && s.voicemailQueue.includes(call.id),
    JSON.stringify([asked.length, call.awaitsTime, call.reasonNotBooked]),
  );
  const list = await does(s, "priya", { tool: "look_up", what: "voicemails waiting" });
  s.stayPut.clear();
  const back = await callBack(s, s.person("priya"), call);
  check(
    "they're on the list as waiting to hear a time, and get booked once there is one",
    /talked to them/.test(list.result) && call.booked && dayOf(s.jobs.get(call.jobId!)!.windowStartTick) === s.day,
    `${list.result.slice(0, 200)} | ${back}`,
  );
  s.voicemailQueue = [];
  for (const p of bookingPool(s)) s.stayPut.add(p.id);
  const plain = await rings(s, { urgency: "soon" });
  check(
    "someone who can wait isn't a question",
    v.heard.filter(h => /"do": "<next_opening/.test(h.text)).length === 1,
    String(plain.call.reasonNotBooked),
  );
}
{
  // a time today that works, and one that doesn't
  const { s } = await company();
  await until(s, 9);
  const who = bookingPool(s).find(p => canDo(p, "leak") && freeWindows(s, p, s.day).some(h => h >= 12))!,
    hour = freeWindows(s, who, s.day).find(h => h >= 12)!,
    answer = { thinking: "", do: "give_time", who: who.id, time: `${hour}:00` },
    usual = s.voice.converse.bind(s.voice);
  s.voice.converse = async (id, system, turns, text) =>
    /"do": "<next_opening/.test(text) ? JSON.stringify(answer) : usual(id, system, turns, text);
  for (const p of bookingPool(s)) s.stayPut.add(p.id);
  thinksTwice(s);
  const fits = await rings(s, { urgency: "emergency" }),
    j = s.jobs.get(fits.call.jobId ?? "");
  check(
    "a time today with someone who is free goes on the board",
    j?.assignedTo === who.id && j.windowStartTick === tickAt(s.day, hour),
    JSON.stringify([fits.call.reasonNotBooked, j?.assignedTo, who.id]),
  );
  const again = await rings(s, { urgency: "emergency" });
  check("one that's taken doesn't, and the caller waits", !again.call.booked && !!again.call.awaitsTime);
}
{
  // customers can say no to another day
  const { s } = await company([], 14);
  await until(s, 9);
  const js = [...s.jobs.values()].filter(j => j.status === "booked" && !j.afterHours && j.windowStartTick > s.t),
    j = js[0]!,
    share = (urgency: "flexible" | "soon" | "emergency") => {
      let no = 0;
      for (let i = 0; i < 400; i++)
        if (wontMove(s, { ...j, id: `J-x${i}`, urgency, windowStartTick: s.t + 8, windowEndTick: s.t + 16 }, s.day + 1))
          no++;
      return no / 400;
    },
    [flexible, soon, emergency] = [share("flexible"), share("soon"), share("emergency")];
  check(
    "how often a customer turns down another day depends on how much it matters to them",
    flexible > 0.05 && flexible < 0.16 && soon > 0.18 && soon < 0.33 && emergency > 0.72 && emergency < 0.88,
    JSON.stringify([flexible, soon, emergency]),
  );
  const near = { ...j, urgency: "emergency" as const, windowStartTick: s.t + 8, windowEndTick: s.t + 16 },
    far = { ...near, windowStartTick: s.t + 2 * TICKS_PER_DAY, windowEndTick: s.t + 2 * TICKS_PER_DAY + 8 };
  s.askedToMove.delete(j.customerId);
  const sameDay = wontMove(s, near, s.day),
    ahead = wontMove(s, far, s.day + 3);
  s.askedToMove.set(j.customerId, s.t);
  check(
    "nobody turns down a time they asked for, a few hours, or a day's notice",
    !sameDay && !ahead && !wontMove(s, near, s.day + 1),
  );
  s.askedToMove.delete(j.customerId);
  // staff and the assistant's own tool hear the same no
  Object.assign(j, { urgency: "emergency", windowStartTick: tickAt(s.day, 14), windowEndTick: tickAt(s.day, 16) });
  let day = s.day + 1;
  for (let i = 0; i < 200 && !wontMove(s, j, day); i++) {
    s.jobs.delete(j.id);
    fsmJob(s, j.id);
    const id = `J-no${i}`,
      f = [...s.stores.fsm.jobs.values()].find(x => x._truthId === j.id)!;
    f._truthId = id;
    j.id = id;
    s.jobs.set(id, j);
  }
  const f = fsmJob(s, j.id)!,
    byHand = moveJob(s, s.person("priya"), f.number, { day, hour: 14 }),
    byTool = await callTool(
      s,
      "fsm",
      "dispatch_reschedule",
      { jobId: f.id, start: `${dateOfDay(day)}T14:00` },
      { kind: "orchestrator" },
    ).then(
      () => "moved",
      e => (e as Error).message,
    );
  check(
    "a customer's no holds whoever tries to move them",
    /can't do another day/.test(byHand ?? "") &&
      /can't do another day/.test(byTool) &&
      dayOf(j.windowStartTick) === s.day,
    `${byHand} | ${byTool}`,
  );
}
{
  // a time the office keeps free
  const { s } = await company([], 14);
  await until(s, 9);
  const day = s.day + 1,
    who = bookingPool(s).find(p => canDo(p, "drain") && freeWindows(s, p, day).length)!,
    hour = freeWindows(s, who, day)[0],
    hold = (o: object = {}) =>
      does(s, "priya", {
        tool: "hold_time",
        who: who.id,
        date: dateOfDay(day),
        time: `${hour}:00`,
        why: "rush jobs",
        ...o,
      }),
    first = (urgency: "soon" | "emergency") => {
      const slot = findSlot(s, "drain", urgency, tickAt(day, 5), 0, who.id);
      return slot?.startTick === tickAt(day, hour);
    },
    open = first("soon"),
    said = await hold({ urgent_may_take_it: true }),
    board = await does(s, "priya", { tool: "look_up", what: `the board ${dateOfDay(day)}` }),
    seen = JSON.stringify(
      await callTool(s, "fsm", "dispatch_board", { date: dateOfDay(day) }, { kind: "orchestrator" }),
    );
  check(
    "bookings that take the next opening leave a held time alone, except urgent ones when that was said",
    open && !said.failed && !first("soon") && first("emergency") && !freeWindows(s, who, day).includes(hour),
    JSON.stringify([open, said.result, first("soon"), first("emergency")]),
  );
  check(
    "everyone who reads the board sees what is held",
    /Held: .*rush jobs/.test(board.result) && /"held"/.test(seen),
  );
  await hold({ let_go: true });
  check("a held time can be given up", first("soon"));
  const many = await hold({ through: dateOfDay(day + 13) });
  check(
    "it can be held on every working day",
    s.stores.holds.length >= 9 && s.stores.holds.every(h => who.cfg.shift.days.includes(h.day % 7)),
    many.result,
  );
}
{
  // how long the board books a kind of job for
  const { s } = await company([], 14);
  await until(s, 9);
  let day = s.day + 1;
  const free = () =>
    bookingPool(s).find(p => canDo(p, "water_heater") && [8, 10].every(h => freeWindows(s, p, day).includes(h)));
  while (!free()) day++;
  const who = free()!,
    was = bookedMin(s, "water_heater"),
    set = await does(s, "denise", { tool: "booking_length", kind: "water_heater", minutes: 210 }),
    wrong = await does(s, "denise", { tool: "booking_length", kind: "roof", minutes: 210 });
  const j = [...s.jobs.values()].find(x => x.status === "booked" && !x.afterHours)!;
  Object.assign(j, {
    ...{ category: "water_heater", assignedTo: who.id },
    ...{ windowStartTick: tickAt(day, 8), windowEndTick: tickAt(day, 10) },
  });
  const left = freeWindows(s, who, day);
  s.stores.policy.job_minutes = {};
  check(
    "a kind of job fills as much of the board as the office says",
    was === 170 && !set.failed && !!wrong.failed && !left.includes(10) && freeWindows(s, who, day).includes(10),
    JSON.stringify([was, set.result, left, freeWindows(s, who, day), jobsOn(s, who.id, day).length]),
  );
}
{
  // two people going down the same list
  const { s } = await company();
  await until(s, 10);
  const [a, b] = [...s.customers.values()].filter(x => !s.calls.some(k => k.customerId === x.id)).slice(0, 2),
    calls = [a, b].map((c, i) => ({
      ...{ id: `CALL-both${i}`, t: s.t, customerId: c.id, intent: "new_job", category: "drain", urgency: "soon" },
      ...{ afterHours: false, answered: false, durationMin: 1, booked: false, paidLead: false, voicemail: true },
      gist: "slow drain",
    })) as CallTruth[];
  s.calls.push(...calls);
  s.voicemailQueue = calls.map(c => c.id);
  s.onThePhone.set(a.id, { t: s.t, by: "denise" });
  const r = await does(s, "priya", { tool: "return_voicemail", number: a.phone, then: "book_it" });
  check(
    "someone who finds the line busy hears who is ringing them and who is still free to ring",
    /Denise is on the phone with them/.test(r.result) && r.result.includes(b.name.split(" (")[0]) && !!r.learned,
    r.result,
  );
}
{
  // whoever is on call has a car of their own
  const { s } = await company();
  await until(s, 18);
  Object.assign(s.person("ray"), { status: "available", currentJobId: undefined });
  const c = [...s.customers.values()][5]!,
    r = await does(s, "ray", { tool: "go_to", place: "supply_house", van: "T1", why: `a part for ${c.name}` });
  check(
    "naming a colleague's van doesn't send whoever is on call to fetch it",
    !r.failed && !/T1/.test(r.result),
    r.result,
  );
}
{
  // someone keeps answering in the form of another question
  const { s, v } = await company();
  await until(s, 9);
  const usual = v.converse,
    asked: string[] = [];
  let wrong = 0;
  v.converse = async (id, system, turns, text) => {
    if (id !== "priya" || /That can't be used/.test(text)) {
      if (id === "priya") asked.push(text);
      return usual(id, system, turns, text);
    }
    wrong++;
    return '{"thinking": "Sal at 12.", "do": "give_time", "who": "sal", "time": "12:00"}';
  };
  await s.tick();
  check(
    "someone stuck on another question's form is told which one this needs",
    wrong >= 4 && /"do": \[/.test(asked[0] ?? ""),
    `${wrong} ${asked[0]}`,
  );
}
finish("office");
