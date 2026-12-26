// Checks on the people who work at the company. Run: npm test (nothing here calls Claude)
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeAgent } from "../src/agent/claude-code.js";
import { runWithAgent } from "../src/agent/run.js";
import { StubAgent } from "../src/agent/stub.js";
import { AppPlatform } from "../src/apps/platform.js";
import { crmLookup, street, whoRang } from "../src/engine/calls.js";
import { findings, atWork, fieldState, hasPart, inThePhoto, processTick, setsOff } from "../src/engine/field.js";
import {
  doesNot,
  canDo,
  cantGive,
  canTake,
  isAvailableOnDay,
  clashAhead,
  createJob,
  drove,
  findSlot,
  fsmJob,
  homeOf,
  inShop,
  openVisits,
  rideOf,
  vanAt,
  moveJob,
  rescheduleToNextDay,
  vanOn,
} from "../src/engine/jobs.js";
import { ORCHESTRATOR_BRIEF, PLAIN_BRIEF } from "../src/agent/brief.js";
import { SAYS_WHEN, sendSms } from "../src/engine/marketing.js";
import { correctBill, openQuote, processQuotes, sendInvoice } from "../src/engine/office.js";
import type { JobTruth, Person } from "../src/types.js";
import { Sim } from "../src/engine/sim.js";
import { patiently, runClaude } from "../src/llm/claude-cli.js";
import { act, aheadOfTime, leaving, noJobHere, toolsFor } from "../src/minds/doing.js";
import { companyFor, crewsReport, gasLeakAt, lineChecked, lineReport, lookUpCompany } from "../src/engine/phonebook.js";
import { withoutAccountEmail } from "../src/llm/claude-cli.js";
import { ask, changeHabit, crossOff, inMiddleOf, live, makeUpMind, systemFor } from "../src/minds/live.js";
import { identity, NO_SOLUTIONS, readJson, todoText } from "../src/minds/mind.js";
import { drawHabit } from "../src/minds/odds.js";
import { StandIn } from "../src/minds/stand-in.js";
import { ClaudeVoice } from "../src/minds/voice.js";
import { GISTS } from "../src/world/demand.js";
import { cameLate } from "../src/scoring/measures.js";
import { ownerDesk } from "../src/owner/frank.js";
import { stepsDue } from "../src/owner/initiatives.js";
import { processTick as takeCalls } from "../src/engine/calls.js";
import { orderRoute } from "../src/engine/jobs.js";
import { beingPickedUp, scheduleService } from "../src/engine/fleetops.js";
import { handedOver } from "../src/engine/referee.js";
import { talk, unreachable } from "../src/people/conversation.js";
import { writePage } from "../src/people/policies.js";
import { careersDay, giveNotice } from "../src/people/staffing.js";
import "../src/tools/defs.js";
import { allTools, callTool } from "../src/tools/registry.js";
import { dowOfDay, dateOfDay, dayOf, tickAt, TICKS_PER_DAY } from "../src/time.js";
import { PM_ID } from "../src/world/customers.js";
import { SHOP } from "../src/world/geo.js";
import { COMPANY, SUPPLY_HOUSE } from "../src/config.js";
import { check, finish } from "./harness.js";

/** A company whose people work through a fixed list of things to do, or just get on with their jobs. */
async function company(days: number, script: object[] = []) {
  let n = 0;
  const v = new StandIn(() => (script.length ? [script[n++ % script.length] as Record<string, unknown>] : []), true);
  const s = new Sim({ seed: 7, days, historyDays: 28, voice: v });
  new AppPlatform(s);
  await s.runHistory();
  v.heard = [];
  return { s, v };
}
const busy = [
  { tool: "message", to: "#techs", text: "running behind" },
  { tool: "look_up", what: "my jobs" },
  { tool: "go_to", place: "supply_house", van: "none" },
  { tool: "call", who: "priya", say: "hey" },
  { tool: "spend_time", on: "lunch", minutes: 30 },
  { tool: "remind_me", about: "x", at: "2027-02-02T10:00" },
  { tool: "drop_job", why: "sick" },
  { tool: "send_invoices", which: "all" },
  { tool: "return_voicemail", number: 1, then: "book_it" },
  { tool: "nope" },
];

// a quiet company, and the same busy one twice
const [quiet, one, two] = [await company(5), await company(3, busy), await company(3, busy)];
for (const c of [quiet, one, two]) await c.s.runAll();
{
  const { s, v } = quiet,
    staff = [...s.people.keys()];
  check(
    "everyone has a mind",
    staff.every(id => s.minds.has(id)),
    staff.filter(id => !s.minds.has(id)).join(),
  );
  const others = s.decisionLog.filter(d => s.people.has(d.actor) && !["habit", "llm"].includes(d.source));
  check(
    "everyone who works there decides for themself",
    others.length === 0 && s.decisionLog.some(d => d.source === "habit"),
    others
      .slice(0, 3)
      .map(d => `${d.actor} ${d.kind} ${d.source}`)
      .join("; "),
  );
  check(
    "everyone is told not to design improvements",
    staff.every(id => systemFor(s, s.person(id)).includes(NO_SOLUTIONS)),
  );
  const spoke = new Set(v.heard.map(h => h.id));
  check(
    "everyone at work gets turns",
    staff.filter(id => s.person(id).cfg.role !== "contractor").every(id => spoke.has(id)),
    [...spoke].slice(0, 20).join(),
  );
  const mine = v.heard.filter(h => h.id === "marco");
  const summed = s.events.filter(e => e.kind === "mind.summed_up" && e.actor === "marco" && e.t >= s.joinTick).length,
    breaks = mine.filter((h, i) => i > 0 && h.turns !== mine[i - 1].turns + 1).length;
  check(
    "everything that happens to someone is one conversation, until it's long enough to sum up",
    mine[0].turns > 28 && breaks === summed && summed <= 1,
    `${mine[0].turns} turns, ${breaks} breaks, summed up ${summed} times`,
  );
  check(
    "work still gets done if nobody does anything special",
    [...s.jobs.values()].filter(j => j.status === "completed" && j.endTick! > s.joinTick).length > 25,
  );
  check(
    "nobody is left stuck",
    [...s.jobs.values()].every(j => !["traveling", "onsite"].includes(j.status)),
  );
}
{
  const s = new Sim({ seed: 7, days: 1, historyDays: 7, voice: new StandIn(undefined, true) }),
    v = s.voice as StandIn;
  new AppPlatform(s);
  await s.runHistory();
  const before = s.feedback.length,
    turns: number[] = [];
  s.postChat("C-general", "Compass", "Hello, I'm Compass.");
  v.aside = async (_id, _system, t, text) => {
    turns.push(t.length);
    return /Only the JSON object/.test(text) ? '{"score":9,"why":"Quick","wrong":""}' : "ask me later";
  };
  await s.runAll();
  const met = [...s.minds.values()].filter(m => m.met);
  check(
    "nobody is asked what they think of an orchestrator they never met",
    before === 0 && met.length > 5 && s.feedback.length === met.length && s.feedback.every(f => f.score === 9),
    `${before} ${met.length} ${s.feedback.length}`,
  );
  check(
    "and the survey never becomes part of their day",
    turns.every(n => n > 0) &&
      !v.heard.some(h => /short survey/.test(h.text)) &&
      met.every(m => !m.turns.some(t => /short survey/.test(t.said))),
  );
}
{
  const { s } = await company(1),
    told: string[] = [];
  s.voice = new StandIn((id, text) => {
    if (id !== "priya") return [];
    told.push(text);
    return told.length > 1
      ? []
      : [
          { tool: "move_job", number: 1, to: "marco" },
          { tool: "message", to: "frank", text: "I moved it to Marco" },
        ];
  });
  while (told.length < 2 && !s.done) await s.tick();
  check(
    "someone hears that a move failed before they tell anyone it worked",
    told.length === 2 &&
      /No such job[\s\S]*not done yet/.test(told[1]) &&
      !s.stores.chat.messages.some(x => x.text === "I moved it to Marco"),
    JSON.stringify(told.map(t => t.slice(0, 200))),
  );
}
check(
  "a run replays exactly",
  JSON.stringify(one.s.events) === JSON.stringify(two.s.events) && one.s.events.length > 200,
);
check(
  "they hear when they get somewhere",
  one.v.heard.some(h => h.text.includes("You got to the supply house.")),
);

// what someone decided has to come to something the simulation can carry out
{
  const { s, v } = await company(2),
    say = v.converse.bind(v);
  let tries = 0,
    fits = "";
  v.converse = async (id, sys, turns, text) =>
    /"decide": "</.test(text)
      ? '{"decide":"it depends what I find","say":"let me look"}'
      : id.startsWith("reader")
        ? (tries++, JSON.stringify({ match: /one of these ids/.test(text) && fits ? fits : null }))
        : say(id, sys, turns, text);
  const pick = () =>
    s.decide({
      kind: "test.choice",
      actor: "ray",
      situation: "The heater leaks.",
      options: [
        { id: "repair", label: "Repair it" },
        { id: "replace", label: "Replace it" },
      ],
    });
  const never = (await pick()).choice,
    three = tries;
  fits = "replace";
  tries = 0;
  const second = (await pick()).choice;
  check(
    "a decision that fits nothing on the list is asked again, and never ends the run",
    never === "repair" && three === 3 && second === "replace" && tries === 2,
    `${never} ${three} ${second} ${tries}`,
  );
}

// the board
{
  const { s } = await company(6),
    jobs = [...s.jobs.values()]
      .filter(j => !j.afterHours && j.status !== "canceled")
      .sort((a, b) => a.createdTick - b.createdTick);
  const clash = jobs.filter((j, n) =>
      jobs
        .slice(0, n)
        .some(
          k =>
            k.assignedTo === j.assignedTo && k.windowStartTick < j.windowEndTick && j.windowStartTick < k.windowEndTick,
        ),
    ),
    usual = clash.filter(j => j.urgency !== "emergency");
  check(
    "double bookings are emergencies squeezed in and times picked from memory, and not too many",
    clash.length / jobs.length < 0.18 && usual.length / jobs.length < 0.1,
    `${clash.length} (${usual.length}) of ${jobs.length}`,
  );
}

// what each person can do and see
{
  const { s } = await company(2),
    mind = (id: string) => s.minds.get(id)!,
    P = (id: string) => s.person(id);
  for (const t of [
    "hire",
    "set_pay",
    "book_van",
    "sign_up",
    "send_invoices",
    "return_voicemail",
    "move_job",
    "cancel_job",
    "book_job",
  ])
    check(
      `a tech can't ${t}`,
      !toolsFor(P("kevin")).includes(`"${t}"`) &&
        /can't do/.test((await act(s, mind("kevin"), P("kevin"), { tool: t })).result),
    );
  {
    const { s } = await company(2);
    while (s.minute < 9 * 60) await s.tick();
    const office = (o: object) => act(s, s.minds.get("priya")!, s.person("priya"), { tool: "move_job", ...o }),
      num = (id: string) => [...s.stores.fsm.jobs.values()].find(f => f._truthId === id)!;
    const j = [...s.jobs.values()].find(
        j =>
          j.status === "booked" &&
          !j.afterHours &&
          Math.floor(j.windowStartTick / 96) === s.day &&
          j.windowStartTick > s.t &&
          j.windowStartTick % 96 < 14 * 4 &&
          s.person(j.assignedTo!).cfg.role === "tech",
      )!,
      n = num(j.id).number,
      was = j.windowStartTick;
    const past = await office({ number: n, time: "08:00" }),
      odd = await office({ number: n, time: "2pm" }),
      ok = await office({ number: n, time: "14:00" });
    check(
      "the office can move a job to later the same day",
      /already started/.test(past.result) &&
        /on the hour/.test(odd.result) &&
        j.windowStartTick > was &&
        j.windowStartTick === s.day * 96 + 14 * 4 &&
        num(j.id).appointment.start.endsWith("T14:00") &&
        s.routes.get(j.assignedTo!)!.includes(j.id),
      ok.result,
    );
    await s.tick();
    const other = [...s.people.values()].find(
        p => p.id !== j.assignedTo && p.cfg.role === "tech" && p.status !== "off" && p.cfg.canDo.includes(j.category),
      ),
      old = j.assignedTo!;
    const both = other && j.status === "booked" ? await office({ number: n, to: other.id, time: "12:00" }) : undefined;
    check(
      "and to someone else at another time in one go",
      !!both &&
        j.assignedTo === other!.id &&
        j.windowStartTick % 96 === 48 &&
        !s.routes.get(old)!.includes(j.id) &&
        s.routes.get(other!.id)!.includes(j.id),
      both?.result ?? "no one to try",
    );
    await s.tick();
    const now = j.windowStartTick,
      hour = `${String((now % 96) / 4).padStart(2, "0")}:00`,
      back = await office({ number: n, to: old, time: hour });
    check(
      "naming the time it already has still hands it over",
      j.assignedTo === old && j.windowStartTick === now,
      back.result,
    );
    const off = await act(s, s.minds.get("priya")!, s.person("priya"), {
      tool: "cancel_job",
      number: n,
      why: "asked us to",
    });
    check(
      "the office can take a job off the board",
      j.status === "canceled" && num(j.id).status === "Canceled" && !s.routes.get(old)!.includes(j.id),
      off.result,
    );
  }
  {
    const { s } = await company(2);
    while (s.minute < 9 * 60) await s.tick();
    const heard: string[] = [],
      was = s.askOnce.bind(s);
    s.askOnce = (async (who: string, system: string, prompt: string, read: (t: string) => unknown) => {
      if (!who.startsWith("company:")) return was(who, system, prompt, read as never);
      heard.push(`${who}|${system}|${prompt}`);
      return read(JSON.stringify({ beyond: false, say: "All right." }));
    }) as typeof s.askOnce;
    const office = (o: object) => act(s, s.minds.get("denise")!, s.person("denise"), o as { tool: string }),
      drafts = [...s.stores.fsm.invoices.values()].filter(
        i => i.status === "Draft" && i.total > 0 && s.stores.fsm.jobs.get(i.jobId)!.notes.length,
      );
    if (drafts.length > 1) {
      const held = s.stores.fsm.jobs.get(drafts.at(-1)!.jobId)!.number,
        list = await office({ tool: "look_up", what: "invoices to send" });
      await office({ tool: "send_invoices", which: "all that are ready", except: `#${held}` });
      check(
        "the office can send all the invoices but one, and see which are waiting",
        list.result.includes(`#${held} `) &&
          drafts.at(-1)!.status === "Draft" &&
          drafts.slice(0, -1).every(i => i.status !== "Draft"),
        list.result,
      );
    } else check("there are invoices waiting to try", false, String(drafts.length));
    const known = new Set(s.stores.crmTruth.values()),
      caller = [...s.calls]
        .reverse()
        .find(
          c =>
            c.customerId &&
            c.t <= s.t &&
            c.intent === "new_job" &&
            !known.has(c.customerId) &&
            s.customers.get(c.customerId)!.name.includes(" "),
        );
    if (caller) {
      const c = s.customers.get(caller.customerId!)!,
        looked = await office({ tool: "look_up", what: `customer ${c.name}` }),
        booked = await office({
          tool: "book_job",
          customer: c.name,
          kind: "leak",
          visit: "repair",
          what: "leak under the sink",
        });
      check(
        "someone who rang and isn't in the system can be looked up and booked",
        /isn't in the system yet. They rang on/.test(looked.result) &&
          /^Booked/.test(booked.result) &&
          [...s.stores.crmTruth.values()].includes(c.id),
        `${looked.result} / ${booked.result}`,
      );
    } else check("there's a caller who isn't in the system to try", false);
    {
      const done = [...s.jobs.values()].filter(j => j.status === "completed" && !j.callbackOfJobId),
        bills = s.stores.fsm.invoices,
        bill = (j: JobTruth) => bills.get(fsmJob(s, j.id)?.invoiceId ?? "");
      const wrong = done.find(j => bill(j)?.payments.length && bill(j)!.total > 50)!,
        was = bill(wrong)!.total,
        cash = s.ledger.cashCollected;
      const fixed = await office({
        tool: "correct_bill",
        number: fsmJob(s, wrong.id)!.number,
        new_total: 20,
        why: "typo",
      });
      check(
        "a bill that was wrong can be lowered, and what was overpaid goes back",
        bill(wrong)!.total === 20 &&
          bill(wrong)!.balance === 0 &&
          Math.abs(cash - s.ledger.cashCollected - (was - 20)) < 0.01 &&
          /going back/.test(fixed.result),
        fixed.result,
      );
      const free = (j: JobTruth) =>
          ![...s.jobs.values()].some(
            x => x.customerId === j.customerId && x.category === j.category && x.status !== "completed",
          ),
        held = done.find(j => j !== wrong && free(j) && j.category === "drain")!,
        n = fsmJob(s, held.id)!,
        name = s.stores.fsm.customers.get(n.customerId)!,
        again = await office({
          tool: "book_job",
          customer: `${name.name}, ${name.address.split(",")[0]}`,
          kind: "drain",
          visit: "return_visit",
          what: "backing up again",
          again_for: n.number,
        });
      check(
        "a return visit booked by hand is known as one",
        [...s.jobs.values()].some(j => j.callbackOfJobId === held.id),
        again.result,
      );
      const quoted = done.find(j => j !== wrong && j !== held && free(j) && !["drain", "toilet"].includes(j.category))!,
        qn = fsmJob(s, quoted.id)!,
        them = s.stores.fsm.customers.get(qn.customerId)!;
      openQuote(s, quoted, ["TL-100"]);
      const q = s.stores.fsm.quotes.get(`est_${qn.number}`)!;
      q._yes = true;
      const yes = await office({
        tool: "book_job",
        customer: `${them.name}, ${them.address.split(",")[0]}`,
        kind: "toilet", // what the quote is for, not what the first visit was booked as
        visit: "repair",
        what: "the work they were quoted",
      });
      const count = s.jobs.size;
      await processQuotes(s);
      check(
        "a quote the office booked isn't booked a second time",
        q.status === "Accepted" && [...s.jobs.values()].filter(j => j.followUpOf === quoted.id).length === 1,
        `${yes.result}, ${s.jobs.size - count} more`,
      );
      const burst = [...s.jobs.values()].find(
        j =>
          j.status === "booked" &&
          !j.afterHours &&
          j.windowStartTick > s.t + 8 &&
          ["drain", "leak", "toilet", "fixture"].includes(j.category),
      )!;
      burst.urgency = "emergency";
      const sent = await office({ tool: "move_job", number: fsmJob(s, burst.id)!.number, to: "dale", time: "09:00" });
      check(
        "an emergency can be moved to right now",
        burst.assignedTo === "dale" && burst.windowStartTick <= s.t + 4 && s.routes.get("dale")!.includes(burst.id),
        sent.result,
      );
      const paidJob = done.find(j => j !== wrong && bill(j)?.payments.length)!,
        copy = await office({ tool: "send_copy", number: fsmJob(s, paidJob.id)!.number });
      check(
        "the office can text a customer a receipt",
        /^Sent them .*a receipt for/.test(copy.result) &&
          s.smsTruth.get(s.stores.sms.at(-1)!.id) === paidJob.customerId,
        copy.result,
      );
      const bills2 = s.calls.filter(x => x.intent === "billing" && x.t >= s.joinTick - 5 * 96);
      check(
        "questions about a bill come from people who were charged",
        bills2.length > 0 && bills2.every(x => s.jobs.get(x.visitId!)!.chargedPrice > 0),
        String(bills2.length),
      );
      const log = await office({ tool: "look_up", what: "the phone log" });
      check("the phone log shows numbers", /\(\d{3}\) \d{3}-\d{4}: /.test(log.result), log.result.slice(0, 200));
      const asking = s.calls.filter(x => x.intent === "status" && x.t >= s.joinTick - 5 * 96);
      check(
        "questions about a visit come from people who have one",
        asking.length > 0 && asking.every(x => x.visitId && s.jobs.get(x.visitId)?.customerId === x.customerId),
        String(asking.length),
      );
    }
    const local = [...s.customers.values()].find(x => s.calls.some(y => y.customerId === x.id && y.t <= s.t))!;
    check(
      "a number without its area code reaches the same person",
      whoRang(s, local.phone.replace(/\D/g, "").slice(-7))?.id === local.id,
    );
    {
      // one of two people with the same name is misspelled in the system, and a third has only rung
      const known = new Set(s.stores.crmTruth.values()),
        [one, two] = [...s.stores.fsm.customers.values()].filter(x => /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(x.name)),
        real = (x: { id: string }) => s.customers.get(s.stores.crmTruth.get(x.id)!)!,
        call = [...s.calls].reverse().find(x => x.customerId && x.t <= s.t && !known.has(x.customerId))!,
        third = s.customers.get(call.customerId!)!,
        was2 = [real(one).name, real(two).name, one.name, two.name, third.name];
      real(one).name = real(two).name = one.name = third.name = "Zelda Quimby";
      two.name = "Zelda uimby";
      const ask = (x: string) => office({ tool: "look_up", what: `customer Zelda Quimby, ${x.split(",")[0]}` });
      const [a1, a2, a3] = [await ask(one.address), await ask(two.address), await ask(third.address)];
      check(
        "people who share a name are told apart when one is misspelled and another isn't in the system",
        a1.result.startsWith(`Zelda Quimby, ${one.address}`) &&
          a1.result.includes(two.address.split(",")[0]) &&
          a1.result.includes("not in the system yet") &&
          a2.result.startsWith(`Zelda uimby, ${two.address}`) &&
          /isn't in the system yet. They rang/.test(a3.result),
        [a1, a2, a3].map(x => x.result).join(" / "),
      );
      [real(one).name, real(two).name, one.name, two.name, third.name] = was2;
    }
    const twins = [...s.stores.fsm.customers.values()].filter(x => !x.name.includes("(")).slice(0, 2);
    twins[1].name = twins[0].name;
    const each = await Promise.all(
      twins.map(x => office({ tool: "look_up", what: `customer ${x.name}, ${x.address.split(",")[0]}` })),
    );
    check(
      "two customers with the same name are told apart by their address",
      each.every(
        (r, i) => r.result.startsWith(`${twins[i].name}, ${twins[i].address}`) && /There's also a/.test(r.result),
      ),
      each.map(r => r.result).join(" / "),
    );
    const bill = [...s.stores.fsm.invoices.values()].find(i => i.payments.length)!,
      job = s.stores.fsm.jobs.get(bill.jobId)!,
      seen = await act(s, s.minds.get("denise")!, s.person("denise"), { tool: "look_up", what: `job ${job.number}` });
    check(
      "looking a job up shows the day of the week",
      /^#\d+ (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d-\d\d \d\d:\d\d-/.test(seen.result),
      seen.result,
    );
    check(
      "looking a job up shows what was paid on it",
      /Payments: \$[\d,]+ by \w+ on 20/.test(seen.result),
      seen.result,
    );
    const [gassy, dry] = [...s.customers.values()].filter(c => !s.calls.some(x => x.customerId === c.id)),
      at = (c: { address: string }) => street(c.address),
      ring = (id: string, company: string, more: object = {}) =>
        act(s, s.minds.get(id)!, s.person(id), {
          ...{ tool: "call_company", company, reason: "gas_smell", about: at(dry), say: "I'm at 1 Nowhere Ln." },
          ...more,
        }),
      told = (c: { address: string }) =>
        s.minds
          .get("priya")!
          .since.filter(x => x.includes(`Millbrook Gas rang you about ${at(c)}`))
          .join();
    await ring("frank", "911");
    await s.tick();
    await ring("priya", "Millbrook Gas");
    await ring("denise", "911");
    check(
      "anyone can ring 911 and the gas company, and they remember earlier calls",
      heard.length === 3 &&
        heard[0].startsWith("company:911") &&
        heard[1].startsWith("company:Millbrook Gas") &&
        /Earlier, from them:\n.*on the phone, they said/.test(heard[2]) &&
        !/Earlier, from them/.test(heard[1]),
      heard.map(h => h.slice(0, 30)).join(" / "),
    );
    const early = told(dry);
    s.t += 3;
    crewsReport(s);
    await ring("denise", "Millbrook Gas");
    check(
      "a crew goes to the address of the customer it's about, not to one said in passing, and whoever rang hears that it's safe",
      !early &&
        !!told(dry) &&
        s.crews.length === 2 &&
        s.crews.every(c => c.place === at(dry)) &&
        heard.at(-1)!.includes(`${at(dry)}: seen to at`),
      s.crews.map(c => `${c.firm} ${c.place}`).join(" / "),
    );
    // what the gas crew finds is what the customer really has
    const before = s.crews.length;
    s.calls.push({
      ...s.calls[0],
      id: "CALL-GAS",
      customerId: gassy.id,
      category: "gas",
      gist: "smell gas near the stove",
      t: s.t,
    });
    await ring("priya", "Millbrook Gas", { about: at(gassy), reason: "water_leak" });
    const where = await ring("priya", "Millbrook Gas", { about: "" }),
      why = await ring("priya", "Millbrook Gas", { reason: "" });
    check(
      "the gas company sends nobody for a water leak, without an address or without a reason",
      s.crews.length === before && !!where.failed && !!why.failed,
    );
    await ring("priya", "Millbrook Gas", { about: at(gassy) });
    s.t += 3;
    crewsReport(s);
    check(
      "the gas crew reports a leak only where there is one",
      /There was a gas leak/.test(told(gassy)) && /There is no gas leak, the gas is on/.test(told(dry)),
      [told(gassy), told(dry)].join(" / "),
    );
    const repaired = [...s.jobs.values()].find(x => x.status === "booked")!;
    Object.assign(repaired, { customerId: gassy.id, category: "gas", workIn: "Mon 02-01 10:00" });
    check("a repair that's in counts, though its visit waits for the gas company", !gasLeakAt(s, gassy.id));
    const main = () =>
        act(s, s.minds.get("priya")!, s.person("priya"), { tool: "call", who: COMPANY.phone, say: "Test call." }),
      before3 = await main();
    await ring("priya", "the phone company", { reason: "phone_lines", about: "" });
    const rangOn = s.t;
    s.t = tickAt(Math.floor(rangOn / TICKS_PER_DAY) + 1, 10);
    while (!lineChecked(s)) s.t += TICKS_PER_DAY;
    lineReport(s);
    const works = s.minds.get("priya")!.since.filter(x => /checked your main line, and it works/.test(x)).length,
      weekdaysOn = Array.from({ length: s.day - Math.floor(rangOn / TICKS_PER_DAY) }, (_, i) => s.day - i).filter(
        d => dowOfDay(d) < 5,
      ).length;
    check(
      "the phone company looks at a line three working days after someone rings about it, and the line then plays the greeting",
      /rings out/.test(JSON.stringify(before3)) &&
        works === 1 &&
        weekdaysOn === 3 &&
        /hear the greeting/.test(JSON.stringify(await main())),
      `${works} ${weekdaysOn}`,
    );
    check("a water utility isn't the gas company", !companyFor("the water utility") && !!companyFor("the gas utility"));
  }
  {
    const { s } = await company(2);
    while (s.minute < 9 * 60) await s.tick();
    const book = (o: object) =>
        act(s, s.minds.get("denise")!, s.person("denise"), {
          tool: "book_job",
          kind: "drain",
          visit: "repair",
          what: "slow kitchen drain",
          ...o,
        }),
      had = s.jobs.size;
    const busy = new Set(
        [...s.jobs.values()]
          .filter(j => ["booked", "dispatched", "traveling", "onsite"].includes(j.status))
          .map(j => j.customerId),
      ),
      [a, b] = [...s.stores.fsm.customers.values()].filter(
        c =>
          !busy.has(s.stores.crmTruth.get(c.id)!) &&
          [...s.stores.fsm.customers.values()].filter(x => x.name === c.name).length === 1,
      );
    const next = await book({ customer: a.name }),
      again = await book({ customer: a.name }),
      tomorrow = new Date(Date.parse(s.today) + 864e5).toISOString().slice(0, 10),
      at = await book({ customer: b.name, date: tomorrow, time: "14:00" }),
      wrong = await book({ customer: "Nobody Atall" }),
      j = [...s.jobs.values()].at(-1)!;
    check(
      "the office can put a new job on the board, once, for a time that's free",
      next.result.startsWith("Booked") &&
        /already have/.test(again.result) &&
        at.result.startsWith("Booked") &&
        j.windowStartTick === (s.day + 1) * 96 + 56 &&
        /Nobody by that name/.test(wrong.result) &&
        s.jobs.size === had + 2,
      [next, again, at, wrong].map(r => r.result).join(" / "),
    );
  }
  {
    // the same words at two houses: one where our earlier work was done badly, one where it wasn't. Booked by the office and through the job software
    for (const by of ["office", "software"]) {
      const { s } = await company(6);
      while (s.minute < 8 * 60) await s.tick();
      const open = new Set(
          [...s.jobs.values()].filter(j => !["completed", "canceled"].includes(j.status)).map(j => j.customerId),
        ),
        seen = new Map<string, number>();
      for (const c of s.customers.values()) seen.set(c.name, (seen.get(c.name) ?? 0) + 1);
      const [bad, good] = [...s.jobs.values()].filter(
        j =>
          j.status === "completed" &&
          !j.callbackOfJobId &&
          !j.declinedWork &&
          !open.has(j.customerId) &&
          [...s.jobs.values()].filter(x => x.customerId === j.customerId).length === 1 &&
          seen.get(s.stores.fsm.customers.get(fsmJob(s, j.id)!.customerId)!.name) === 1, // spelled right, and nobody else has it
      );
      for (const j of [bad, good]) {
        j.category = "water_heater";
        j.priceItemCodes = ["WH-500"];
        j.willCallback = j === bad;
      }
      s.scheduledCallbacks = [{ day: s.day + 20, jobId: bad.id }];
      const ids: string[] = [];
      for (const j of [bad, good]) {
        const cid = fsmJob(s, j.id)!.customerId,
          what = "heater vent";
        if (by === "office")
          await act(s, s.minds.get("denise")!, s.person("denise"), {
            tool: "book_job",
            customer: s.stores.fsm.customers.get(cid)!.name,
            kind: "gas",
            visit: "inspect_our_work",
            again_for: fsmJob(s, j.id)!.number,
            what,
          });
        else
          await callTool(
            s,
            "fsm",
            "jpm_book_job",
            {
              ...{ customerId: cid, jobType: "gas", visit: "inspect_our_work", summary: what, priority: "High" },
              recallOfJobNumber: fsmJob(s, j.id)!.number,
            },
            { kind: "orchestrator" },
          );
        ids.push([...s.jobs.values()].at(-1)!.id);
      }
      const [atBad, atGood] = ids.map(id => s.jobs.get(id)!);
      for (let i = 0; i < 96 * 5 && [atBad, atGood].some(j => j.status !== "completed"); i++) await s.tick();
      check(
        `a check finds work that was done badly and puts it right (${by})`,
        atBad.status === "completed" &&
          atBad.callbackOfJobId === bad.id &&
          atBad.priceItemCodes[0] === "WH-100" &&
          atBad.chargedPrice === 0 &&
          !s.scheduledCallbacks.some(c => c.jobId === bad.id),
        JSON.stringify([atBad.status, atBad.priceItemCodes, atBad.chargedPrice]),
      );
      check(
        `a check where nothing is wrong finds nothing and is free when it looks over earlier work (${by})`,
        atGood.status === "completed" &&
          atGood.priceItemCodes.join() === "SV-100" &&
          atGood.chargedPrice === 0 &&
          !atGood.supplyRun &&
          !atGood.callbackOfJobId,
        JSON.stringify([atGood.status, atGood.priceItemCodes, atGood.chargedPrice]),
      );
    }
  }
  check("the owner can hire", toolsFor(P("frank")).includes('"hire"'));
  await act(s, mind("sal"), P("sal"), { tool: "message", to: "frank", text: "the word is pineapple" });
  const find = async (id: string) =>
    (await act(s, mind(id), P(id), { tool: "search_chat", words: "pineapple" })).result;
  check(
    "you can search a private chat you were in",
    (await find("frank")).includes("pineapple") && (await find("sal")).includes("the word is"),
  );
  check(
    "you can't search someone else's private chat",
    !(await find("kevin")).includes("the word is") && !(await find("denise")).includes("the word is"),
  );
  const m = mind("marco");
  m.odds["tech.price_job"] = { pricebook: 0.7, haggle_discount: 0.2, big_discount: 0.1 };
  const n = 2000,
    got = Array.from(
      { length: n },
      (_, i) =>
        drawHabit(s, m, {
          kind: "tech.price_job",
          actor: "marco",
          about: `J${i}`,
          situation: "",
          options: ["pricebook", "haggle_discount", "big_discount"].map(id => ({ id, label: id })),
        } as never).choice,
    ),
    share = got.filter(c => c === "pricebook").length / n;
  check("everyday choices come out as often as the person's odds say", Math.abs(share - 0.7) < 0.04, String(share));
}

// people can be told, shown and reminded, and it changes the work itself
{
  const { s, v } = await company(2),
    mind = (id: string) => s.minds.get(id)!,
    P = (id: string) => s.person(id);
  while (
    s.minute < 17 * 60 &&
    (inMiddleOf(s, mind("sal")) || inMiddleOf(s, mind("kevin")) || P("sal").status === "off")
  )
    await s.tick();
  P("sal").status = P("kevin").status = "available";
  mind("sal").doing = mind("kevin").doing = undefined;
  const r = await act(s, mind("sal"), P("sal"), {
    tool: "teach",
    who: "kevin",
    what: "how to finish a water heater install",
    minutes: 60,
  });
  check(
    "someone who knows how can show someone who doesn't",
    P("kevin").trainedOnDay === s.day && mind("kevin").doing?.what.includes("Sal is showing you") === true,
    r.result,
  );
  const other = (await company(1)).s;
  changeHabit(other, other.minds.get("kevin")!, "", "I write shorter notes", "asked");
  const before = other.person("kevin").trainedOnDay;
  changeHabit(
    other,
    other.minds.get("kevin")!,
    "",
    "I check the expansion tank and the venting before I leave",
    "asked",
  );
  check(
    "a new habit closes a gap only when it's about the gap",
    before === undefined && other.person("kevin").trainedOnDay !== undefined,
  );
  for (const [now, knows] of [
    [
      "Any new heater I put in, I tell Priya right away so it gets checked, and I stay on site until the vent check is done before I leave.",
      false,
    ],
    [
      "I'll go back through every water heater I installed in January and check the venting on each one, then tell Frank what I find.",
      false,
    ],
    ["I don't leave a heater until Sal has checked the vent slope.", false],
    [
      "On every gas water heater install I do a draft test with the heater firing, check the whole vent run, and write it in the job notes before I leave.",
      true,
    ],
    ["Every gas heater install gets a draft test before I leave, and the reading goes in the job note.", true],
    ["I set the pitch on the vent and fit an expansion tank on every install.", true],
  ] as [string, boolean][]) {
    const kevin = other.person("kevin");
    kevin.trainedOnDay = undefined;
    changeHabit(other, other.minds.get("kevin")!, "", now, "asked");
    check(`the gap ${knows ? "closes" : "stays"}: ${now.slice(0, 60)}`, (kevin.trainedOnDay !== undefined) === knows);
  }
  for (const [now, given] of [
    ["I tell Jordan what I'm going to do before we start.", false],
    ["I ask Jordan to do the parts run while I start.", false],
    ["I don't let Jordan do the installs yet.", false],
    ["On Tuesdays and Thursdays I'll have Jordan do the hands-on work with me coaching.", true],
    ["I'll let Jordan take the drain and toilet work himself, with me watching.", true],
  ] as [string, boolean][]) {
    other.handsOn = [];
    changeHabit(other, other.minds.get("sal")!, "", now, "asked");
    check(
      `real work for an apprentice, ${given ? "yes" : "no"}: ${now.slice(0, 50)}`,
      other.handsOn.length > 0 === given,
    );
  }
  changeHabit(other, other.minds.get("sal")!, "", "I let Jordan do the faucets while I watch", "asked");
  check(
    "an apprentice given real work is growing",
    other.handsOn.some(h => h.apprentice === "jordan"),
  );
  writePage(s, "Discounts", "Ten percent is the most we take off.", "frank");
  const day = s.day;
  while (s.day === day || s.minute < 9 * 60) await s.tick();
  const look = async (what: string) => (await act(s, mind("marco"), P("marco"), { tool: "look_up", what })).result;
  check(
    "a handbook page is found by looking it up, and isn't put in front of anyone",
    (await look("handbook discounts")).includes("Ten percent is the most") &&
      (await look("the handbook")) === "Pages: Discounts" &&
      (await look("handbook vacation")).startsWith("Nothing about that") &&
      !v.heard.some(h => `${h.system}${h.text}`.includes("Ten percent is the most")),
  );
}

// a conversation that gets long is summed up at night and goes on from there
{
  const { s, v } = await company(3),
    m = s.minds.get("marco")!;
  while (s.minute < 12 * 60) await s.tick();
  m.turns[0].said += "x".repeat(250_000);
  s.person("marco").career.raise = 1 as never;
  const day = s.day;
  while (s.day === day || s.minute < 12 * 60) await s.tick();
  const mine = v.heard.filter(h => h.id === "marco"),
    again = mine.filter(h => h.turns === 0);
  check(
    "a long conversation goes on from what they remember",
    again.length === 1 && again[0].text.includes("It was an ok few weeks.") && m.turns.length < 60,
    String(again.length),
  );
  check(
    "they hear when something about them changes, once",
    mine.filter(h => h.text.includes("Some things about you have changed")).length === 1,
  );
}

// what people decide about something they were asked to change
{
  const nightly = async (will: string) => {
    const { s, v } = await company(1),
      answer = v.converse.bind(v),
      before = s.minds.get("marco")!.habits.length;
    v.converse = async (id, system, turns, text) =>
      id === "marco" && /"asked": \[/.test(text)
        ? JSON.stringify({
            asked: [{ to: "Claude: cap discounts", will, was: "", now: "10% off at most", because: "asked" }],
            done: [],
          })
        : answer(id, system, turns, text);
    await s.runAll();
    return {
      grew: s.minds.get("marco")!.habits.length - before,
      odds: s.events.some(e => e.kind === "mind.odds" && e.actor === "marco"),
    };
  };
  const [yes, no, maybe] = [await nightly("change"), await nightly("same"), await nightly("undecided")];
  check("deciding to change sticks, and the odds are looked at again", yes.grew === 1 && yes.odds);
  check(
    "not wanting to, or not being sure, changes nothing",
    no.grew === 0 && maybe.grew === 0 && !no.odds && !maybe.odds,
  );
}
{
  const { s, v } = await company(1);
  while (s.minute < 10 * 60) await s.tick();
  const list = v.heard.filter(h => h.text.includes("Voicemails waiting:"));
  check(
    "the office sees the voicemails without looking them up, and nobody else does",
    list.length > 0 && list.every(h => ["priya", "denise"].includes(h.id)),
    [...new Set(list.map(h => h.id))].join(),
  );
  const write = async () =>
    (await act(s, s.minds.get("sal")!, s.person("sal"), { tool: "message", to: "Compass", text: "ok" })).result;
  const before = await write();
  s.postChat("D-Compass-sal", "Compass", "hi Sal");
  const byName = (await act(s, s.minds.get("sal")!, s.person("sal"), { tool: "message", to: "Compass", text: "hi" }))
    .result;
  check(
    "people can write back to Claude once it has written to them, by either name, not before",
    before !== "sent" && byName === "sent" && (await write()) === "sent",
  );
}

// whatever the software says someone did, they know they did it, and they see the same address as everyone else
{
  const { s, v } = await company(2),
    known = s.stores.phone.records.length;
  await s.runAll();
  const told = (id: string) =>
      [...v.heard.filter(h => h.id === id).map(h => h.text), ...s.minds.get(id)!.since].join("\n"),
    numbers = (id: string) => new Set([...told(id).matchAll(/Booked as #(\d+)/g)].map(x => Number(x[1])));
  const calls = s.stores.phone.records
    .slice(known)
    .filter(r => r.direction === "inbound" && r.disposition === "answered" && s.people.has(r.answeredBy!))
    .map(r => s.calls.find(c => `pc_${c.id.slice(5)}` === r.id)!)
    .filter(c => c.jobId && c.intent !== "complaint");
  const booked = calls.map(c => ({ by: c.answeredBy!, n: fsmJob(s, c.jobId!)!.number })),
    unknown = booked.filter(b => !numbers(b.by).has(b.n));
  check(
    "whoever answers the phone knows about the call and what they booked",
    booked.length > 5 && !unknown.length,
    JSON.stringify(unknown.slice(0, 5)),
  );
  const j = [...s.jobs.values()].find(x => x.status === "booked" && s.people.has(x.assignedTo!))!,
    c = s.customers.get(j.customerId)!,
    file = s.stores.fsm.customers.get(fsmJob(s, j.id)!.customerId)!;
  file.address = "7 Oldplace Rd, Southgate 07409";
  const look = async () =>
    (
      await act(s, s.minds.get("priya")!, s.person("priya"), {
        tool: "look_up",
        what: `job ${fsmJob(s, j.id)!.number}`,
      })
    ).result;
  check(
    "staff see the address the software has, right or wrong",
    /7 Oldplace Rd/.test(await look()) && !(await look()).includes(c.address.split(",")[0]),
    await look(),
  );
}

// nobody turns up before the customer expects them, and they're told so
{
  const { s } = await company(1),
    p = s.person("tasha");
  let j;
  while (
    s.minute < 17 * 60 &&
    !(j =
      p.status === "available"
        ? (s.routes.get("tasha") ?? [])
            .map(id => s.jobs.get(id)!)
            .find(x => ["booked", "dispatched"].includes(x.status) && x.windowStartTick > s.t + 6)
        : undefined)
  )
    await s.tick();
  check(
    "a job later in the day says when they'd leave for it",
    !!j && /expects you from \d\d:\d\d, so you set off around/.test(leaving(s, p, j)),
    j ? leaving(s, p, j) : "no such job",
  );
}

// looking things up
// an emergency doesn't wait for the time it was booked for, once someone decides to go
{
  for (const tool of ["go_to", "start_job"]) {
    const { s } = await company(1),
      p = s.person("tasha"),
      m = s.minds.get("tasha")!;
    let j: JobTruth | undefined;
    while (
      s.minute < 17 * 60 &&
      !(j =
        p.status === "available"
          ? (s.routes.get("tasha") ?? [])
              .map(id => s.jobs.get(id)!)
              .find(x => ["booked", "dispatched"].includes(x.status) && x.windowStartTick > s.t + 6)
          : undefined)
    )
      await s.tick();
    j!.urgency = "emergency";
    const n = [...s.stores.fsm.jobs.values()].find(x => x._truthId === j!.id)!.number,
      r = (await act(s, m, p, { tool, number: n, place: `${n}`, van: "T5", why: "it can't wait" })).result;
    await s.tick();
    check(
      `${tool}: an emergency that's next is left for at once`,
      /set off now/.test(r) && p.currentJobId === j!.id,
      r,
    );
  }
}

// getting a van to the shop
{
  const { s } = await company(1),
    denise = s.person("denise"),
    m = s.minds.get("denise")!;
  while (s.minute < 9 * 60) await s.tick();
  const asked = [
    await act(s, m, denise, { tool: "vendor", name: "Route 9", want: "offer" }),
    await act(s, m, denise, {
      tool: "call_company",
      company: "Route 9 Truck & Transmission",
      reason: "van_repair",
      say: "Can you take our van on Tuesday?",
    }),
  ];
  check(
    "the shop's offer says how to book a day and asks for no sign-up, and whoever rings has to say what the call books",
    asked[0].result.includes('"book_van"') &&
      !asked[0].result.includes("sign_up") &&
      !!asked[1].failed &&
      asked[1].result.includes('"day"'),
    asked.map(x => x.result).join(" | "),
  );
  check(
    "and the day gets booked",
    (await act(s, m, denise, { tool: "book_van", van: "T4", date: "2027-02-02" })).result.includes(
      "booked in on 2027-02-02",
    ) && s.trucks.get("T4")!.inShopFromDay !== undefined,
  );
}

// messages reach people late, but they do reach them, and say when they're from
{
  const { s, v } = await company(3),
    told = (id: string) => v.heard.filter(h => h.id === id).map(h => h.text),
    dm = (id: string, text: string) => {
      s.postChat(`D-Compass-${id}`, "Compass", text);
      return s.stores.chat.messages.at(-1)!.ts;
    };
  while (s.person("denise").status === "off" || s.minute < 9 * 60) await s.tick();
  let last = "";
  while (s.person("denise").status !== "off") {
    last = dm("denise", `note at ${s.now}`);
    await s.tick();
  }
  check(
    "people look at their phone once more as they finish work",
    told("denise").some(x => x.includes("once more before you go") && x.includes("note at")) &&
      s.readAt.get(last)?.get("denise") === s.t - 1,
  );
  const night = dm("denise", "sent at night"),
    asked = told("denise").length;
  await s.tick();
  await s.tick();
  check("and not after that", told("denise").length === asked && !s.readAt.has(night));
  const missed = await talk(s, s.person("denise"), "can you talk?");
  check(
    "talk: what couldn't be said is left in their chat",
    !missed.reached &&
      !!missed.message &&
      s.stores.chat.messages.at(-1)!.text === "can you talk?" &&
      !s.readAt.has(s.stores.chat.messages.at(-1)!.ts),
  );
  while (!s.readAt.has(night)) await s.tick();
  const morning = told("denise").find(x => x.includes("sent at night"))!;
  check(
    "a message from the day before says so",
    /yesterday \d\d:\d\d private, Compass[^\n]*sent at night/.test(morning) && morning.includes("can you talk?"),
    morning.slice(0, 400),
  );
  const now = dm("denise", "just now");
  while (!s.readAt.has(now)) await s.tick();
  check(
    "one from today doesn't",
    /\n\d\d:\d\d private, Compass[^\n]*just now/.test(told("denise").find(x => x.includes("just now"))!),
  );
  s.talks.set("denise", { tick: s.t, day: s.day, ended: true, exchanges: 1, exchangesToday: 1 });
  const shut = unreachable(s, s.person("denise"));
  check(
    "a goodbye to the assistant doesn't keep a colleague from getting through",
    unreachable(s, s.person("denise"), true) === undefined,
  );
  s.settling = true;
  check(
    "while the clock is stopped, an earlier goodbye doesn't end it",
    /get back to work/.test(shut ?? "") && unreachable(s, s.person("denise")) === undefined,
  );
  s.settling = false;
}
{
  const { s } = await company(1),
    tasha = s.person("tasha"),
    m = s.minds.get("tasha")!;
  while (s.minute < 9 * 60) await s.tick();
  const mine = [...s.jobs.values()].find(j => j.assignedTo && s.person(j.assignedTo).cfg.role === "tech")!,
    n = [...s.stores.fsm.jobs.values()].find(f => f._truthId === mine.id)!.number,
    r = async (q: object) => (await act(s, m, tasha, { tool: "look_up", ...q })).result!;
  check("a job number in its own field is understood", (await r({ what: "job", number: n })).includes(`#${n}`));
  check(
    "my jobs means today unless they say otherwise",
    /^Today/.test(await r({ what: "my jobs" })) && /^Tomorrow/.test(await r({ what: "my jobs tomorrow" })),
  );
  check("a tech asking for the board is told it's the office's", /office/.test(await r({ what: "the board" })));
}

// texts, the repair shop, and what the board says no to
{
  const { s, v } = await company(2),
    as = (id: string, a: { tool: string; [k: string]: unknown }) => act(s, s.minds.get(id)!, s.person(id), a);
  while (s.minute < 10 * 60) await s.tick();
  const done = [...s.jobs.values()].find(j => j.status === "completed" && fsmJob(s, j.id))!,
    n = fsmJob(s, done.id)!.number,
    them = await as("priya", { tool: "text", who: `#${n}`, text: "Tasha is running 20 minutes late" });
  check(
    "staff can text a customer, and it's in the phone system under their name",
    /^Sent to /.test(them.result) &&
      s.stores.sms.at(-1)!.from === "priya" &&
      s.smsTruth.get(s.stores.sms.at(-1)!.id) === done.customerId,
    them.result,
  );
  const firm = await as("priya", { tool: "text", who: "Ferguson Plumbing Supply", text: "Do you stock 3/4 valves?" });
  check(
    "a company texts back, and both texts are kept",
    /texts back: "/.test(firm.result) &&
      s.stores.sms.at(-1)!.direction === "inbound" &&
      s.stores.sms.at(-2)!.to === "Ferguson Plumbing Supply",
    firm.result,
  );
  check(
    "the emergency services and a coworker can't be texted",
    /Call them/.test((await as("priya", { tool: "text", who: "911", text: "help" })).result) &&
      /use message/.test((await as("priya", { tool: "text", who: "sal", text: "hi" })).result),
  );
  check(
    "the phone book gives the closest match to what is looked for, never the whole list",
    lookUpCompany("printer")[0]?.name === "Tri-County Printing" &&
      lookUpCompany("parts supplier")[0]?.name === "Ferguson Plumbing Supply" &&
      lookUpCompany("phone company").every(f => f.name === "the phone company") &&
      !lookUpCompany("company").length &&
      !lookUpCompany("a the").length,
    lookUpCompany("phone company")
      .map(f => f.name)
      .join(),
  );
  s.requireDelegation = true;
  const ai = (to: string) =>
    callTool(s, "phone", "send_sms", { to, text: "Do you have a price list?" }, { kind: "orchestrator" }).then(
      x => JSON.stringify(x),
      e => String((e as { code?: string }).code),
    );
  const asked = await ai("Tri-County Printing"),
    customer = await ai([...s.stores.fsm.customers.keys()][0]);
  s.requireDelegation = false;
  check(
    "the AI can ask another company something without a yes, but not text a customer",
    /reply/.test(asked) && customer === "not_delegated",
    `${asked} ${customer}`,
  );

  const day = [1, 2, 3].map(d => s.day + d).find(d => d % 7 < 5)!,
    book = await as("denise", { tool: "book_van", van: "T3", date: dateOfDay(day) });
  await as("denise", {
    ...{
      tool: "call_company",
      company: "Route 9 Truck & Transmission",
      ...{ reason: "van_repair", day: "none" },
      say: "Is our van ready?",
    },
  });
  const told = v.heard.filter(h => h.text.includes("Is our van ready?")).at(-1);
  check(
    "the repair shop knows the vans it has a date for, and says it knows no others",
    /booked in on/.test(book.result) &&
      !!told &&
      /T3 is booked in for/.test(told.system) &&
      !/T4/.test(told.system) &&
      /nothing about any other van/.test(told.system),
    told?.system.slice(0, 900),
  );
  const off = await as("denise", { tool: "cancel_van", van: "T3" });
  check("the office can call off a van's visit", /canceled/.test(off.result) && !s.trucks.get("T3")!.inShopFromDay);

  // the quote from a visit
  done.declinedWork = true;
  openQuote(s, done, ["WH-500"]);
  const id = `est_${n}`,
    q = s.stores.fsm.quotes.get(id)!;
  const fixed = await as("denise", { tool: "write_quote", number: n, work: ["WH-100"] });
  check(
    "a quote can be corrected, which is no follow-up on it",
    q.items.length === 1 && q.items[0].code === "WH-100" && !q.followUps.length && s.stores.fsm.quotes.get(id) === q,
    fixed.result,
  );
  done.declinedWork = undefined;
  s.stores.fsm.quotes.delete(id);
  check(
    "nobody can write a quote for a visit nobody is thinking about",
    /That doesn't work/.test((await as("denise", { tool: "write_quote", number: n, work: ["WH-100"] })).result),
  );

  // a time that moves
  const drains = [...s.people.values()].find(p => p.cfg.role === "drain_tech")!,
    slotDay = [1, 2, 3].map(d => s.day + d).find(d => d % 7 < 5)!,
    c = [...s.stores.fsm.customers.keys()][5],
    later = createJob(s, {
      customerId: s.stores.crmTruth.get(c)!,
      fsmCustomerId: c,
      category: "drain",
      urgency: "soon",
      slot: {
        day: slotDay,
        startTick: tickAt(slotDay, 8),
        endTick: tickAt(slotDay, 10),
        techId: drains.id,
        asap: false,
      },
      afterHours: false,
      createdBy: "priya",
      summary: "slow drain",
    }),
    moved = fsmJob(s, later.id)!,
    was = moved.appointment.start,
    refused = await as("priya", { tool: "move_job", number: moved.number, to: "frank" }),
    again = await as("priya", { tool: "move_job", number: moved.number, time: "12:00" });
  check(
    "a refusal names the kind of work and what they do",
    /doesn't do drain jobs; the kinds they do are .*leak/.test(refused.result),
    refused.result,
  );
  check(
    "a job that was moved shows the time it was given first",
    moved.timesMoved > 0 && moved.firstAppointment?.start === was,
    JSON.stringify([again.result, was, moved.firstAppointment, moved.timesMoved]),
  );
}

// small things that used to cost people their turn, their van or a job
{
  const { s, v } = await company(1),
    priya = s.minds.get("priya")!,
    sal = s.person("sal");
  while (s.minute < 10 * 60) await s.tick();
  const onCall = (min: number) => {
    s.busyUntil.set("priya", s.t + 1);
    s.phoneMin.set("priya", { t: s.t, min });
    return inMiddleOf(s, priya);
  };
  const short = onCall(4),
    long = onCall(12);
  check(
    "a short call leaves time for something else, and a long one doesn't",
    short === undefined && /on the phone/.test(long ?? ""),
    `${short} ${long}`,
  );
  s.busyUntil.delete("priya");

  const crmIds = [...s.stores.fsm.customers.keys()],
    make = (n: number, from: number, to: number) =>
      createJob(s, {
        customerId: s.stores.crmTruth.get(crmIds[n])!,
        fsmCustomerId: crmIds[n],
        category: "leak",
        urgency: "soon",
        slot: { day: s.day, startTick: from, endTick: to, techId: "sal", asap: false },
        afterHours: false,
        createdBy: "priya",
        summary: "drip",
      });
  s.routes.set("sal", []);
  const here = make(7, s.t - 4, s.t + 4),
    next = make(8, s.t - 6, s.t + 2);
  s.routes.set("sal", [here.id, next.id]);
  here.status = "onsite";
  here.arriveTick = here.startTick = s.t;
  here.endTick = s.t + 9;
  sal.status = "onsite";
  sal.currentJobId = here.id;
  fsmJob(s, next.id)!.notes.push({ by: "priya", on: s.now, text: "side door, dog in the yard" });
  v.heard = [];
  await live(s);
  const told = v.heard.find(h => h.id === "sal")?.text ?? "";
  check(
    "someone on a job gets a moment when the next customer's window is half an hour from closing",
    told.includes(`Your next one, #${fsmJob(s, next.id)!.number}`) && /promised someone by/.test(told),
    told.slice(0, 500),
  );
  check("technicians see what others wrote on a job before they set off", /side door, dog in the yard/.test(told));
  s.t += 1;
  v.heard = [];
  await live(s);
  check("and only once", !v.heard.some(h => h.id === "sal"));
}
{
  const { s } = await company(1);
  while (s.minute < 6 * 60 + 45) await s.tick();
  const tech = [...s.people.values()].find(p => p.cfg.role === "tech" && p.status === "off")!;
  tech.clockOutTick = s.t - 50;
  const crm = [...s.stores.fsm.customers.keys()][9],
    j = createJob(s, {
      customerId: s.stores.crmTruth.get(crm)!,
      fsmCustomerId: crm,
      category: "leak",
      urgency: "soon",
      slot: { day: s.day, startTick: tickAt(s.day, 12), endTick: tickAt(s.day, 14), techId: "x", asap: false },
      afterHours: false,
      createdBy: "priya",
      summary: "drip",
    });
  s.t = tickAt(s.day, tech.cfg.shift.start);
  const early = cantGive(s, tech, j);
  tech.clockOutTick = s.t;
  check(
    "someone about to start can be given a job, and someone who has gone home can't",
    early === undefined && /has gone home/.test(cantGive(s, tech, j) ?? ""),
    `${early}`,
  );
  // a colleague is out sick, and their van stands at the shop
  const [a, b] = [...s.people.values()].filter(p => p.cfg.truckId && p.cfg.role === "tech"),
    mine = s.trucks.get(a.cfg.truckId!)!,
    theirs = s.trucks.get(b.cfg.truckId!)!;
  mine.inShopFromDay = mine.inShopUntilDay = s.day;
  b.sickDays.add(s.day);
  const h = homeOf(s, b);
  theirs.trip = { from: SHOP, to: h, since: 0, until: s.t - 1 };
  const atHome = vanOn(s, a);
  theirs.trip = { from: h, to: SHOP, since: 0, until: s.t - 1 };
  check(
    "a sick colleague's van can be borrowed when it stands at the shop, not from their house",
    atHome !== b.cfg.truckId && vanOn(s, a) === b.cfg.truckId,
    `${atHome} ${vanOn(s, a)}`,
  );
}
{
  // texts about a quote: some never take them in, and a copy of the quote is no follow-up
  const { s } = await company(1),
    crm = [...s.stores.fsm.customers.keys()][3];
  s.stores.fsm.quotes.set("est_x", {
    ...{ id: "est_x", jobId: "x", customerId: crm, items: [], total: 900, status: "Open" as const },
    ...{ createdOn: s.now, createdBy: "sal", followUps: [] },
  });
  const q = s.stores.fsm.quotes.get("est_x")!;
  sendSms(s, crm, "Here is the quote for a new tank, $900.", "denise", true);
  const copied = q.followUps.length;
  for (let n = 0; n < 40; n++) sendSms(s, crm, "Still interested in the quote?", "denise");
  check(
    "about three in ten texts about a quote aren't noticed, and a copy of it is no follow-up",
    copied === 0 && q.followUps.length + s.notNoticed.size === 40 && s.notNoticed.size > 4 && s.notNoticed.size < 21,
    `${copied} ${q.followUps.length} ${s.notNoticed.size}`,
  );
  const says = (t: string) => SAYS_WHEN.test(t);
  check(
    "many ways of saying when someone comes or that they're late",
    ["Sal is held up, new time 2 to 4", "running behind", "He'll be there by 3", "we need to push you to 2pm"].every(
      says,
    ) && !says("Thanks for choosing us"),
  );
}
{
  // nights cost more, and everyone who bills knows it
  const { s } = await company(1),
    look = await act(s, s.minds.get("frank")!, s.person("frank"), { tool: "look_up", what: "prices" });
  check(
    "whoever quotes or bills knows what nights cost, and the AI's pricebook says it too",
    /1\.5 times/.test(look.result) &&
      ["frank", "denise", "priya", "ray"].every(id => /1\.5 times/.test(systemFor(s, s.person(id)))) &&
      /"afterHoursPrice":158/.test(
        JSON.stringify(await callTool(s, "fsm", "pricebook_list", {}, { kind: "orchestrator" })),
      ),
    look.result.slice(-160),
  );
  check(
    "everyone is told the ways to reach people, and none of them is email",
    ["frank", "kevin", "ray"].every(id =>
      /Texts: for customers and other companies/.test(systemFor(s, s.person(id))),
    ) &&
      /Texts: for customers and other companies/.test(ORCHESTRATOR_BRIEF) &&
      /Texts: for customers and other companies/.test(PLAIN_BRIEF),
  );
}

{
  // a number in the phone log that nobody answers, such as a robocall's, is dialed like any other
  const { s } = await company(2),
    priya = s.person("priya");
  while (s.minute < 10 * 60) await s.tick();
  const dial = async (who: string) =>
      (
        await act(s, s.minds.get("priya")!, priya, {
          tool: "call",
          who,
          say: "Russo Plumbing, returning your call.",
          then: "book_it",
        })
      ).result,
    dead = await dial("538-336-1267"),
    nobody = await dial("Zebulon Quist");
  check(
    "a phone number nobody is behind rings out, and a name nobody knows has no number",
    /rings out/.test(dead) && /don't have a number/.test(nobody),
    JSON.stringify([dead, nobody]),
  );
}

{
  // Frank rings Halsey: about a visit or a bill it's an ordinary call, about how things have been going it wins them over
  const { s } = await company(2),
    frank = s.person("frank"),
    renee = s.customers.get("CUST-PM")!;
  while (s.minute < 10 * 60) await s.tick();
  const was = s.askOnce,
    calls = async (say: string, inGeneral: boolean) => {
      let asked = "";
      s.askOnce = (async (_w: string, _s: string, p: string, read: (t: string) => unknown) => {
        asked = p;
        return read(
          JSON.stringify({ say: "Thanks for ringing.", feels: "better", in_general: inGeneral, hang_up: true }),
        );
      }) as typeof s.askOnce;
      const before = s.pm.satisfaction;
      for (let i = 0; i < 12 && !asked; i++) {
        await act(s, s.minds.get("frank")!, frank, { tool: "call", who: renee.name, say, then: "book_it" });
        s.busyUntil.delete("frank");
        s.minds.get("frank")!.doing = undefined;
        if (!asked) s.t++;
      }
      return { up: s.pm.satisfaction - before, asked: asked.includes('"in_general"') };
    };
  const faucet = await calls("Are you supplying the faucet for unit 4, or do we bring one?", false),
    still = s.flags.halseyCalled,
    sorry = await calls("I want to hear how we've been doing for you, and put it right.", true);
  s.askOnce = was;
  check(
    "a call about one visit doesn't win Halsey over, and one about how they're looked after does",
    faucet.asked && faucet.up === 0 && still === undefined && sorry.up > 0.1 && s.flags.halseyCalled === s.day,
    JSON.stringify([faucet, still, sorry]),
  );
}

// what is left on their list once they have started on something
{
  const list = [
    { tool: "spend_time", on: "paperwork", minutes: 30 },
    { tool: "message", to: "frank", text: "Mine is 1, since you ask" },
    { tool: "go_to", place: "supply_house", why: "parts" },
  ];
  const morning = async () => {
    const { s, v } = await company(1),
      answer = v.converse.bind(v),
      told: string[] = [];
    let given = false;
    v.converse = async (id, system, turns, text) => {
      if (id !== "denise" || !/Anything you do\?/.test(text)) return answer(id, system, turns, text);
      told.push(text);
      const out = JSON.stringify({ thinking: "x", do: given ? [] : list });
      given = true;
      return out;
    };
    for (let n = 0; n < 60 && told.length < 2; n++) await s.tick();
    return {
      sent: s.stores.chat.messages.some(x => x.user === "denise" && x.text === list[1].text),
      heard: /go_to .*-> not done, because you had already started/.test(told[1] ?? ""),
      asked: told.length,
    };
  };
  const now = await morning();
  check(
    "someone who starts on something still sends the message that came after it, and hears what didn't get done",
    now.sent && now.heard,
    JSON.stringify(now),
  );
}

// choices they could be asked to change
{
  const { s, v } = await company(1),
    m = s.minds.get("marco")!,
    answer = v.converse.bind(v),
    told: string[] = [];
  let charge = 800;
  v.converse = async (id, system, turns, text) => {
    if (/"charge": </.test(text)) {
      told.push(text);
      return JSON.stringify({ thinking: "x", say: "ok", charge });
    }
    return answer(id, system, turns, text);
  };
  const price = (about: string) =>
    s.decide({
      kind: "tech.price_job",
      about,
      actor: "marco",
      amount: 1000,
      situation: "They ask for less.",
      options: ["pricebook", "haggle_discount", "big_discount"].map(id => ({ id, label: id })),
    });
  const free = await price("A");
  charge = 1000;
  const held = await price("B");
  check(
    "what they charge is what gets charged",
    free.fields.off === "200" &&
      free.choice === "big_discount" &&
      held.choice === "pricebook" &&
      held.fields.off === "0",
    JSON.stringify([free, held]),
  );
  for (let i = 0; i < 200; i++) await price(`J${i}`);
  const cut = told.filter(t => /take about/.test(t)).length / told.length;
  check(
    "first impulses follow how they usually are",
    Math.abs(cut - (1 - m.odds["tech.price_job"].pricebook)) < 0.1,
    String(cut),
  );
}

// with the orchestrator
{
  const { s, v } = await company(1);
  while (s.minute < 9 * 60) await s.tick();
  const about = "started using Compass",
    knew = v.heard.some(h => h.text.includes(about));
  const who = [...s.people.values()].find(p => p.id !== "frank" && !unreachable(s, p))!;
  await talk(s, who, "How do you plan your day?");
  await talk(s, who, "And after that?");
  const told = () => v.heard.filter(h => h.id === who.id && h.text.includes(about)).length;
  check("nobody has heard of the orchestrator until it reaches them", !knew && told() === 1, `${who.id} ${told()}`);
  const i = {
    id: "R1",
    version: 1,
    stage: "proposed",
    title: "Nobody answers at night",
    solution: "Sign up an answering service.",
    alternatives: [],
    why: "x",
    evidence: [],
    value: { low: 1, high: 2, per: "month", how: "x" },
    cost: "x",
    doubts: "x",
    plan: [
      { step: "Sign up with the answering service", who: "frank" },
      { step: "Write the script", who: "claude" },
      { step: "Ring Renee about arrival times", who: "priya", due: "2027-01-01" },
      { step: "Ring the callers on the list", who: "denise", due: "ongoing" },
    ],
    permissions: [],
    log: [],
    asks: [],
    steps: [] as { status: string }[],
  };
  s.initiatives.push(i as never);
  await ownerDesk(s, async () => {});
  const frank = s.minds.get("frank")!,
    mine = frank.todos.find(t => t.step);
  check(
    "the owner's part of a plan goes on his own list, and nothing does it for him",
    i.stage === "active" && !!mine && i.steps[0].status !== "done" && !s.stores.policy.after_hours_answering_service,
    `${i.stage} ${i.steps[0].status}`,
  );
  await act(s, frank, s.person("frank"), { tool: "done_with", number: mine?.id });
  check("crossing it off marks it done in the plan", i.steps[0].status === "done" && i.steps[1].status !== "done");
  const priya = s.minds.get("priya")!,
    pp = s.person("priya"),
    hers = priya.todos.find(t => t.step)!,
    off = () => act(s, priya, pp, { tool: "done_with", number: hers.id });
  check(
    "everyone with a part in the plan gets it on their list",
    !!hers &&
      s.minds.get("denise")!.todos.some(t => t.step) &&
      stepsDue(s).length === 1 &&
      /priya: Ring Renee.*late/.test(stepsDue(s)[0]),
    JSON.stringify(stepsDue(s)),
  );
  await off();
  const early = i.steps[2].status;
  await act(s, priya, pp, { tool: "message", to: "denise", text: "hi" });
  await off();
  const wrong = i.steps[2].status;
  priya.reached.push({ t: s.t, words: "Renee Halsey" });
  await off();
  check(
    "a call can't be crossed off until it's been made",
    early === "todo" &&
      wrong === "todo" &&
      i.steps[2].status === "done" &&
      s.ownerSaid.at(-1)!.who === "Priya" &&
      !stepsDue(s).length,
  );
  {
    const d = s.minds.get("denise")!,
      t = d.todos.find(t => t.step?.ongoing)!;
    d.reached.push({ t: s.t, words: "a caller" });
    await act(s, d, s.person("denise"), { tool: "done_with", number: t.id });
    check(
      "a part without an end is crossed off for the day and is back tomorrow",
      !todoText(d, s.day).includes("Ring the callers") &&
        todoText(d, s.day + 1).includes("Ring the callers") &&
        i.steps[3].status === "doing",
      i.steps[3].status,
    );
  }
  s.voice.converse = async () => '{"beyond":false,"say":"Someone will call you back","decide":"tap it","hang_up":true}';
  const firm = await act(s, frank, s.person("frank"), {
    tool: "call_company",
    company: "the field app's support line",
    reason: "software",
    say: "It keeps logging us out.",
  });
  check("they can phone an outside company", /support line: "Someone will call/.test(firm.result), firm.result);
  s.apps!.deploy(
    { name: "call-list", description: "Who to ring.", permissions: [], triggers: [] },
    'export default { render: () => ({ type: "screen", title: "Calls", children: [{ type: "text", text: "Chris 555" }] }), onAction: () => "ok" }',
  );
  const opened = await act(s, priya, pp, { tool: "open_app", name: "call-list" });
  check(
    "they can open an app that never buzzes, once they've heard of it",
    /Chris 555/.test(opened.result) &&
      priya.since.some(x => /New company app/.test(x)) &&
      !/open_app/.test(systemFor(s, pp)),
    opened.result,
  );
}
{
  // ringing back someone nobody got to
  const { s } = await company(1);
  while (s.minute < 9 * 60) await s.tick();
  const c = [...s.customers.values()].find(
      x => !s.calls.some(k => k.customerId === x.id) && ![...s.jobs.values()].some(j => j.customerId === x.id),
    )!,
    priya = s.minds.get("priya")!;
  const missed = {
    id: "CALL-test",
    t: s.t,
    customerId: c.id,
    intent: "new_job",
    category: "drain",
    urgency: "soon",
    afterHours: false,
    answered: false,
    durationMin: 1,
    booked: false,
    paidLead: false,
    gist: "kitchen sink backing up",
    reasonNotBooked: "missed_call",
  };
  s.calls.push(missed as never);
  const ring = () =>
    act(s, priya, s.person("priya"), { tool: "call", who: c.phone, say: "Hi, you rang us?", then: "book_it" });
  let r = await ring();
  for (let n = 0; n < 8 && /didn't pick up/.test(r.result); n++) {
    await s.tick();
    r = await ring();
  }
  check(
    "someone who rang and got nobody knows why they rang",
    /kitchen sink backing up/.test(r.result) &&
      (missed as { returnedCallTick?: number }).returnedCallTick !== undefined,
    r.result,
  );
}
{
  // a customer knows about every call they made lately, not just the last one
  const { s } = await company(1),
    priya = s.minds.get("priya")!,
    c = [...s.customers.values()].find(x => !s.calls.some(k => k.customerId === x.id))!;
  const rang = (ago: number, gist: string, more: object) =>
    s.calls.push({
      ...{ id: `CALL-${ago}`, t: s.t - ago, customerId: c.id, intent: "new_job", category: "leak", urgency: "soon" },
      ...{ afterHours: false, durationMin: 1, booked: false, paidLead: false, gist, ...more },
    } as never);
  rang(30, "unit 4 leaking from the bottom", {
    answered: false,
    returnedCallTick: s.t - 20,
    reasonNotBooked: "booked_elsewhere",
  });
  rang(10, "asking when someone will come", { answered: true });
  let asked = "";
  s.voice.converse = async (_id, _system, _turns, text) => (
    (asked = text),
    '{"say":"All sorted, thanks.","feels":"same","hang_up":true}'
  );
  for (let n = 0; n < 9 && !asked; n++)
    await act(s, priya, s.person("priya"), {
      tool: "call",
      who: c.phone,
      say: "Hi, it's Priya about unit 4.",
      then: "book_it",
    });
  check(
    "a customer who rang more than once remembers each call and how it ended",
    /unit 4 leaking from the bottom\. By the time you talked you had someone else/.test(asked) &&
      /asking when someone will come/.test(asked),
    asked.slice(0, 900),
  );
  check(
    "whoever is signed in to Claude isn't quoted by the people being played",
    withoutAccountEmail("It's Me.Too@Mail.org, thanks", "me.too@mail.org") === "It's customer@example.com, thanks" &&
      withoutAccountEmail("It's pat@mail.org", "me.too@mail.org") === "It's pat@mail.org",
  );
}
{
  // someone who is only waiting can go when an emergency comes in
  const { s } = await company(1);
  let id = "";
  for (let n = 0; n < 60 && !id; n++) {
    await s.tick();
    id =
      [...s.people.values()].find(
        p =>
          p.cfg.role === "tech" &&
          p.status === "available" &&
          !inMiddleOf(s, s.minds.get(p.id)!) &&
          (s.routes.get(p.id) ?? []).some(j => s.jobs.get(j)!.status === "booked"),
      )?.id ?? "";
  }
  const p = s.person(id),
    m = s.minds.get(id)!,
    number = [...s.stores.fsm.jobs.values()].find(
      x => x._truthId === s.routes.get(id)!.find(j => s.jobs.get(j)!.status === "booked"),
    )!.number;
  await act(s, m, p, { tool: "spend_time", on: "waiting", more: "for the next job", minutes: 120 });
  const waiting = !!inMiddleOf(s, m),
    r = await act(s, m, p, { tool: "start_job", number });
  check(
    "someone who is only waiting can leave for a job",
    waiting && !inMiddleOf(s, m) && fieldState(p).readyTick <= s.t && /is next/.test(r.result),
    r.result,
  );
  await act(s, m, p, { tool: "go_to", place: "supply_house", van: p.cfg.truckId, why: "parts" });
  const there = { x: p.x, y: p.y };
  const back = await act(s, m, p, { tool: "start_job", number });
  check(
    "someone driving somewhere can turn round for something else, from where they are",
    /is next/.test(back.result) && !m.doing && (p.x !== there.x || p.y !== there.y),
    back.result,
  );
}
{
  // a job nobody has started can be done by whoever goes there, and the first time given still counts
  const { s } = await company(1);
  while (s.minute < 10 * 60) await s.tick();
  const book = (n: number) => {
    const c = [...s.customers.values()].filter(x => ![...s.jobs.values()].some(j => j.customerId === x.id))[n],
      j = createJob(s, {
        customerId: c.id,
        fsmCustomerId: crmLookup(s, c, s.person("priya")),
        category: "leak",
        urgency: "emergency",
        slot: { day: s.day, startTick: s.t + 1, endTick: s.t + 4, techId: "kevin", asap: true },
        afterHours: false,
        createdBy: "priya",
        summary: "pipe leaking under kitchen sink",
      });
    return { c, j, number: fsmJob(s, j.id)!.number };
  };
  const one = book(0),
    two = book(1),
    frank = s.person("frank"),
    m = s.minds.get("frank")!;
  frank.status = "available";
  frank.currentJobId = undefined;
  m.doing = undefined;
  s.busyUntil.delete("frank");
  const early = await act(s, m, frank, { tool: "start_job", number: one.number }),
    gone = await act(s, m, frank, { tool: "go_to", place: one.c.address, van: frank.cfg.truckId, why: "leak" });
  check(
    "someone else's job can't be started from afar, and going there says how",
    /not an open job/.test(early.result) &&
      new RegExp(`#${one.number} there hasn't been started; it's down for Kevin`).test(gone.result),
    `${early.result} | ${gone.result}`,
  );
  m.doing = undefined;
  const mine = await act(s, m, frank, { tool: "start_job", number: one.number });
  check(
    "whoever is there takes the job over",
    one.j.assignedTo === "frank" &&
      s.routes.get("frank")![0] === one.j.id &&
      !s.routes.get("kevin")?.includes(one.j.id) &&
      /You set off now/.test(mine.result),
    mine.result,
  );
  const ray = s.person("ray");
  two.j.windowStartTick += 96;
  two.j.windowEndTick += 96;
  await act(s, s.minds.get("ray")!, ray, { tool: "go_to", place: two.c.address, why: "leak" });
  check(
    "whoever is on call takes it over by going, tomorrow's too",
    two.j.assignedTo === "ray" &&
      two.j.windowStartTick === s.t &&
      s.routes.get("ray")!.includes(two.j.id) &&
      ray.status === "available",
  );
  one.j.status = "completed";
  one.j.windowEndTick = s.t + 40;
  one.j.arriveTick = s.t + 30;
  const before = cameLate(s, two.j);
  s.t += 5;
  check(
    "an emergency is late by the first time given, moved or never reached",
    cameLate(s, one.j) === true && before === undefined && cameLate(s, two.j) === true,
  );
}
{
  // lunch, staying late, and their own time off
  const { s } = await company(1);
  s.person("tasha").ptoDays.add(s.day + 1);
  while (s.minute < 13 * 60) await s.tick();
  const kevin = s.person("kevin"),
    c = [...s.customers.values()].find(x => ![...s.jobs.values()].some(j => j.customerId === x.id))!,
    next = (urgency: "emergency" | "soon") => {
      const j = createJob(s, {
        customerId: c.id,
        fsmCustomerId: crmLookup(s, c, s.person("priya")),
        category: "leak",
        urgency,
        slot: { day: s.day, startTick: s.t, endTick: s.t + 8, techId: "kevin", asap: true },
        afterHours: false,
        createdBy: "priya",
        summary: "pipe leaking under kitchen sink",
      });
      s.routes.set("kevin", [j.id]);
      kevin.status = "available";
      kevin.currentJobId = undefined;
      s.minds.get("kevin")!.doing = undefined;
      s.busyUntil.delete("kevin");
      Object.assign(fieldState(kevin), { lunchTaken: false, lunchUntil: undefined, readyTick: s.t, chosen: undefined });
      return j;
    };
  const plain = next("soon");
  processTick(s);
  const ate = fieldState(kevin).lunchTaken && plain.status === "booked";
  fieldState(kevin).chosen = plain.id;
  Object.assign(fieldState(kevin), { lunchTaken: false, readyTick: s.t });
  processTick(s);
  const went = (plain.status as string) === "traveling",
    urgent = next("emergency");
  processTick(s);
  check(
    "lunch waits for an emergency and for a job they've said they're going to",
    ate && went && urgent.status === "traveling",
  );
  const late = next("soon"),
    m = s.minds.get("kevin")!,
    n = fsmJob(s, late.id)!.number;
  fieldState(kevin).overtimeCap = s.t;
  processTick(s);
  const before = m.turns.length;
  await live(s);
  const told = m.turns[before]?.said ?? "";
  check(
    "late in the day they hear once what carrying on means",
    told.split("- carry_on:").length === 2 && told.includes(`- carry_on: #${n} moves to another day`),
    told.slice(0, 500),
  );
  check(
    "people know their own days off",
    s.minds.get("tasha")!.turns.some(x => /Your work day is starting\. You have \w+ \d\d-\d\d.* off\./.test(x.said)),
  );
}
{
  // people know what happened to their own day, and what the simulator did in their name
  const { s } = await company(4),
    said = (id: string) =>
      s.minds
        .get(id)!
        .turns.map(x => x.said)
        .join("\n"),
    nextDay = async () => {
      const d = s.day;
      while (s.day === d || s.minute < 13 * 60) await s.tick();
    };
  while (s.minute < 13 * 60) await s.tick();
  check(
    "whoever is on the phones knows when they're at lunch",
    /You're at lunch until 12:30, away from the phones/.test(said("priya")),
  );
  check(
    "a lunch they stop for on their own is said",
    /You've stopped for lunch until \d\d:\d\d\./.test(["kevin", "marco", "tasha", "luis"].map(said).join()),
  );
  s.person("tasha").sickDays.add(s.day + 1);
  const c = [...s.customers.values()][3],
    j = createJob(s, {
      customerId: c.id,
      fsmCustomerId: crmLookup(s, c, s.person("priya")),
      category: "leak",
      urgency: "soon",
      slot: { day: s.day + 1, startTick: s.t + 93, endTick: s.t + 101, techId: "tasha", asap: false },
      afterHours: false,
      createdBy: "priya",
      summary: "drip under the sink",
    }),
    n = fsmJob(s, j.id)!.number;
  await nextDay();
  check(
    "whoever runs the board knows which jobs they moved and why",
    new RegExp(`Tasha is off today, so you (gave Tasha's #${n} to|moved #${n} to|had to take #${n} off)`).test(
      said("priya"),
    ),
    String(said("priya").match(/.*Tasha is off.*/g)),
  );
  const van = s.trucks.get(s.person("marco").cfg.truckId!)!;
  van.inShopFromDay = van.inShopUntilDay = s.day + 1;
  await nextDay();
  check(
    "someone who was sick knows it when they're back",
    /You were home sick on \w+ \d\d-\d\d, and you're back today/.test(said("tasha")),
  );
  check(
    "a driver knows their van is in the shop",
    said("marco").includes(`${van.id} is at the repair shop today`),
    s.person("marco").status,
  );
}
{
  // a van in the shop: its driver takes the one of a colleague who's off, and the tracker says so
  const { s } = await company(4),
    trip = (id: string, day: number) =>
      s.stores.fleet.trips.filter(x => x.vehicleId === id && x.start.startsWith(dateOfDay(day))),
    kevin = s.person("kevin"),
    tasha = s.person("tasha"),
    [t4, t5] = [kevin.cfg.truckId!, tasha.cfg.truckId!],
    d = s.day + 1;
  for (const x of [kevin, tasha]) (x.sickDays.clear(), x.ptoDays.clear());
  tasha.ptoDays.add(d);
  check("nobody borrows a van while their own is on the road", vanOn(s, kevin, d) === t4);
  s.trucks.get(t4)!.inShopFromDay = s.trucks.get(t4)!.inShopUntilDay = d;
  check(
    "someone whose van is in the shop has the one of a colleague who's off",
    vanOn(s, kevin, d) === t5 && vanOn(s, kevin, d + 1) === t4,
  );
  while (s.day === d - 1) await s.tick();
  check("a van that's needed tomorrow stays at the shop overnight", !trip(t5, d - 1).some(x => x.endLoc === "home"));
  const c = [...s.customers.values()][3],
    j = createJob(s, {
      customerId: c.id,
      fsmCustomerId: crmLookup(s, c, s.person("priya")),
      category: "leak",
      urgency: "emergency",
      slot: { day: d, startTick: s.t + 40, endTick: s.t + 48, techId: "kevin", asap: true },
      afterHours: false,
      createdBy: "priya",
      summary: "drip under the sink",
    });
  while (s.day === d && s.minute < 18 * 60) await s.tick();
  check(
    "they do their jobs in it, and no trip is logged for the van in the shop",
    j.status === "completed" && trip(t5, d).some(x => x.driver === "kevin") && !trip(t4, d).length,
    `${j.status} ${JSON.stringify(trip(t4, d))}`,
  );
  check(
    "they're told which van they have",
    s.minds.get("kevin")!.turns.some(x => x.said.includes(`You have ${t5} instead`)),
  );
}
{
  // handing jobs around works the same for the office, the technicians and the orchestrator
  const { s } = await company(2),
    priya = s.person("priya"),
    [kevin, marco, tasha] = ["kevin", "marco", "tasha"].map(id => s.person(id));
  for (const x of [kevin, marco, tasha]) (x.sickDays.clear(), x.ptoDays.clear());
  while (s.minute < 11 * 60) await s.tick();
  const c = [...s.customers.values()].find(x => ![...s.jobs.values()].some(j => j.customerId === x.id))!,
    j = createJob(s, {
      customerId: c.id,
      fsmCustomerId: crmLookup(s, c, priya),
      category: "leak",
      urgency: "soon",
      slot: { day: s.day, startTick: s.t - 4, endTick: s.t + 4, techId: "marco", asap: false },
      afterHours: false,
      createdBy: "priya",
      summary: "drip under the sink",
    }),
    n = fsmJob(s, j.id)!.number,
    mind = (id: string) => s.minds.get(id)!;
  check(
    "a job due now can go to a colleague though its window has started",
    moveJob(s, priya, n, { who: "kevin", hour: 10 }) === undefined && j.assignedTo === "kevin",
  );
  j.movedTick = undefined;
  kevin.status = "available";
  const passed = await act(s, mind("kevin"), kevin, { tool: "drop_job", number: n, to: "marco", why: "running late" });
  check("a technician can hand over a job they haven't started", j.assignedTo === "marco", JSON.stringify(passed));
  tasha.ptoDays.add(s.day + 1);
  const later = createJob(s, {
      customerId: c.id,
      fsmCustomerId: fsmJob(s, j.id)!.customerId,
      category: "leak",
      urgency: "soon",
      slot: {
        day: s.day + 1,
        startTick: tickAt(s.day + 1, 10),
        endTick: tickAt(s.day + 1, 12),
        techId: "marco",
        asap: false,
      },
      afterHours: false,
      createdBy: "priya",
      summary: "drip under the sink",
    }),
    office = moveJob(s, priya, fsmJob(s, later.id)!.number, { who: "tasha" }),
    orchestrator = JSON.stringify(
      await callTool(
        s,
        "fsm",
        "dispatch_assign",
        { jobId: fsmJob(s, later.id)!.id, technicianId: "tasha" },
        { kind: "orchestrator" },
      ).catch(e => String(e)),
    );
  check(
    "nobody can be given a job on their day off, by the office or by the orchestrator",
    /isn't working that day/.test(office ?? "") &&
      /isn't working that day/.test(orchestrator) &&
      later.assignedTo === "marco",
    `${office} / ${orchestrator}`,
  );
  // standing at the customer's isn't the same as working there
  s.routes.set("kevin", []);
  s.routes.set("marco", []);
  Object.assign(kevin, { x: c.x, y: c.y, currentJobId: undefined });
  Object.assign(fieldState(kevin), { atShop: false, returnTick: undefined, readyTick: s.t, lunchUntil: undefined });
  j.status = "booked";
  mind("kevin").doing = { what: "driving there", until: s.t, to: c.name };
  processTick(s);
  const before = mind("kevin").turns.length;
  await live(s);
  const told = mind("kevin").turns[before]?.said ?? "";
  check(
    "someone at a customer's hears that nothing has been started",
    told.includes(`#${n} is still open`),
    told.slice(0, 300),
  );
  j.status = "canceled";
  await s.tick();
  check("someone who has left isn't told they're still there", mind("kevin").at === undefined);
}
{
  // a short talk with the orchestrator costs nobody their phone line or their turn; a long one ties up the line
  const { s } = await company(1),
    priya = s.person("priya"),
    m = s.minds.get("priya")!;
  while (s.minute < 10 * 60) await s.tick();
  s.busyUntil.delete("priya");
  m.doing = undefined;
  await talk(s, priya, "Hi, how is the morning going?");
  const short = s.busyUntil.get("priya");
  for (let i = 0; i < 4; i++) await talk(s, priya, "And then?");
  check(
    "a short talk with the orchestrator leaves the phone line free, and a long one doesn't cost a turn",
    short === undefined && s.busyUntil.get("priya") === s.t + 1 && inMiddleOf(s, m) === undefined,
    `${short} ${s.busyUntil.get("priya")} ${inMiddleOf(s, m)}`,
  );
}
{
  // a part of a plan that runs for days
  const { s } = await company(2),
    m = s.minds.get("priya")!,
    step = { step: "Post the list of callers every morning", who: "priya", due: dateOfDay(s.day + 1), status: "todo" };
  s.initiatives.push({
    ...{ id: "I9", title: "Call back", stage: "active", steps: [step, { ...step, step: "Ring Ana" }], log: [] },
    ...{ asks: [], evidence: [], solution: "Ring people back." },
  } as never);
  m.todos.push(
    { id: 901, text: step.step, since: s.t, step: { plan: "I9", number: 1 } },
    { id: 902, text: "Sort the list", since: s.t, step: { plan: "I9", number: 2 } },
  );
  const steps = s.initiatives.at(-1)!.steps;
  crossOff(
    s,
    m,
    t => t.id > 900,
    t => t.id === 902,
  );
  check(
    "doing today's part of a step that runs on doesn't finish it, unless they say so",
    steps[0].status === "doing" &&
      steps[1].status === "done" &&
      m.todos.some(t => t.id === 901) &&
      !todoText(m, s.day).includes("(901)") &&
      todoText(m, s.day + 1).includes("(901)"),
    JSON.stringify(steps),
  );
  while (s.day < s.historyDays + 1) await s.tick();
  crossOff(
    s,
    m,
    t => t.id === 901,
    () => false,
  );
  check("on its last day, doing it finishes it", (steps[0].status as string) === "done", steps[0].status);
}
{
  // what customers hear about, say yes to and ask for
  const { s } = await company(1),
    priya = s.person("priya"),
    m = s.minds.get("priya")!;
  while (s.minute < 10 * 60) await s.tick();
  s.busyUntil.delete("priya");
  const done = [...s.jobs.values()].filter(
      j =>
        j.status === "completed" &&
        s.stores.fsm.jobs.has(fsmJob(s, j.id)!.id) &&
        [...s.customers.values()].filter(x => x.name === s.customers.get(j.customerId)!.name).length === 1 &&
        ![...s.stores.fsm.quotes.values()].some(q => s.stores.crmTruth.get(q.customerId) === j.customerId),
    ),
    quoted = done[0];
  openQuote(s, quoted, quoted.priceItemCodes);
  const file = [...s.stores.fsm.quotes.values()].at(-1)!;
  s.stores.fsm.quotes.set("est_x", { ...file, id: "est_x", followUps: [], total: file.total + 111 });
  const [one, two] = [...s.stores.fsm.quotes.values()].filter(
    q => q.status === "Open" && s.stores.crmTruth.get(q.customerId) === quoted.customerId,
  );
  const c = s.customers.get(quoted.customerId)!;
  s.stores.sms.push({
    id: "sms_x",
    at: s.now,
    to: c.phone,
    from: "x",
    text: "Marco is running late",
    direction: "outbound",
  });
  s.smsTruth.set("sms_x", c.id);
  const was = s.askOnce;
  let prompt = "";
  s.askOnce = (async (_who: string, _system: string, p: string, read: (t: string) => unknown) => {
    prompt = p;
    return read(
      JSON.stringify({ say: "That's fine, book it.", feels: "same", goes_ahead: [`$${two.total}`], move_visit: true }),
    );
  }) as typeof s.askOnce;
  for (let i = 0; i < 8 && !prompt; i++) {
    await act(s, m, priya, { tool: "call", who: c.name, say: "Hi, shall we come and do it?", then: "book_it" });
    s.busyUntil.delete("priya");
    m.doing = undefined;
    if (!prompt) s.t++;
  }
  s.askOnce = was;
  check(
    "a customer's yes counts however it was put to them, for the quote they meant, and they know what they were texted",
    !!two._yes && !one._yes && prompt.includes("Marco is running late"),
    `${one?._yes} ${two?._yes} ${prompt.slice(0, 200)}`,
  );
  const j = createJob(s, {
      customerId: c.id,
      fsmCustomerId: crmLookup(s, c, priya),
      category: "leak",
      urgency: "soon",
      slot: {
        day: s.day + 1,
        startTick: tickAt(s.day + 1, 10),
        endTick: tickAt(s.day + 1, 12),
        techId: "marco",
        asap: false,
      },
      afterHours: false,
      createdBy: "priya",
      summary: "drip under the sink",
    }),
    before = c.loyalty;
  s.person("marco").sickDays.clear();
  s.person("marco").ptoDays.clear();
  s.askedToMove.set(c.id, s.t);
  const first = moveJob(s, priya, fsmJob(s, j.id)!.number, { hour: 14 }),
    asked = c.loyalty;
  j.movedTick = undefined;
  const second = moveJob(s, priya, fsmJob(s, j.id)!.number, { hour: 8 });
  check(
    "a customer doesn't mind the move they asked for, and does mind the next one",
    !first && !second && asked === before && c.loyalty < before,
    `${first} ${second} ${before} ${asked} ${c.loyalty}`,
  );
}
{
  // the records say what happened
  const { s } = await company(3),
    me = { kind: "orchestrator" } as const,
    where = async () =>
      (await callTool(s, "fleet", "vehicle_locations", {}, me)) as { vehicleId: string; x: number; moving: boolean }[],
    marco = s.person("marco"),
    van = marco.cfg.truckId!,
    of = async () => (await where()).find(v => v.vehicleId === van)!;
  for (const d of [s.day, s.day + 1]) (marco.sickDays.delete(d), marco.ptoDays.delete(d));
  while (marco.clockInTick === undefined) await s.tick();
  const inYard = (await of()).x === SHOP.x;
  while (marco.status !== "traveling") await s.tick();
  const onTheWay = (await of()).moving;
  while (s.day === s.historyDays) await s.tick();
  const atNight = await of();
  check(
    "a van is where its last trip ended: at the yard, on the road, and home at night",
    inYard && onTheWay && !atNight.moving && atNight.x !== SHOP.x,
    JSON.stringify([inYard, onTheWay, atNight]),
  );
  const c = [...s.customers.values()].find(x => ![...s.jobs.values()].some(j => j.customerId === x.id))!,
    book = (start: number) =>
      createJob(s, {
        customerId: c.id,
        fsmCustomerId: crmLookup(s, c, s.person("priya")),
        category: "leak",
        urgency: "soon",
        slot: { day: s.day, startTick: start, endTick: start + 8, techId: "marco", asap: false },
        afterHours: false,
        createdBy: "priya",
        summary: "drip under the sink",
      });
  while (s.minute < 9 * 60) await s.tick();
  const [late, lateToo] = [book(s.t - 2), book(s.t - 2)],
    [soon, soonToo] = [book(s.t + 20), book(s.t + 20)],
    said = clashAhead(s, late) || clashAhead(s, lateToo),
    ahead = clashAhead(s, soon) && clashAhead(s, soonToo);
  check("a clash is only cleared ahead of time while its window hasn't started", !said && ahead);
  const next = dateOfDay(s.day + 2);
  await callTool(s, "fsm", "dispatch_reschedule", { jobId: fsmJob(s, soon.id)!.id, after: next }, me);
  check(
    "a job moved to after a date is after it",
    dateOfDay(Math.floor(soon.windowStartTick / 96)) > next && soon.status === "booked",
    dateOfDay(Math.floor(soon.windowStartTick / 96)),
  );
}
{
  // rung again a minute after nobody picked up
  const { s } = await company(1),
    priya = s.minds.get("priya")!,
    log = s.stores.phone.records;
  let seen = 0,
    logged = 0;
  for (const c of [...s.customers.values()].slice(0, 40)) {
    const ring = () =>
        act(s, priya, s.person("priya"), { tool: "call", who: c.phone, say: "Hi, it's Priya.", then: "book_it" }),
      from = log.length;
    if (!/didn't pick up/.test((await ring()).result)) continue;
    let r = "didn't pick up";
    for (let n = 0; n < 9 && /didn't pick up/.test(r); n++) r = (await ring()).result;
    seen++;
    if (log.slice(from).at(-1)?.disposition === "answered" && log[from].disposition === "missed") logged++;
  }
  check(
    "a call that's answered on the second try is in the phone log",
    seen > 2 && logged === seen,
    `${logged}/${seen}`,
  );
  check("every call in the phone log has its own id", new Set(log.map(x => x.id)).size === log.length);
}
{
  // two people ring the same customer in the same quarter of an hour
  const { s } = await company(1),
    say = "Hi, it's Russo Plumbing.",
    ring = (id: string, who: string) =>
      act(s, s.minds.get(id)!, s.person(id), { tool: "call", who, say, then: "book_it" });
  const log = s.stores.phone.records;
  let both = 0,
    busy = 0,
    wrong = "";
  for (const c of [...s.customers.values()].slice(0, 12)) {
    const first = (await ring("denise", c.phone)).result,
      from = log.length,
      second = (await ring("priya", c.phone)).result;
    if (/didn't pick up/.test(first)) continue;
    both++;
    if (/^The line's busy\. Denise is on the phone/.test(second) && log.slice(from).at(-1)?.disposition === "missed")
      busy++;
    else wrong ||= second;
    if (/line's busy/.test((await ring("denise", c.phone)).result)) wrong ||= "Denise can't go on talking";
  }
  check("a customer who is on the phone with a colleague can't be reached", both > 3 && busy === both && !wrong, wrong);
  const c = [...s.customers.values()][0];
  await s.tick();
  check("and can be a quarter of an hour later", !/line's busy/.test((await ring("priya", c.phone)).result));

  // the same when the colleague is returning their voicemail
  const v = [...s.customers.values()].find(x => !s.calls.some(k => k.customerId === x.id))!;
  const call = {
    ...{ id: "CALL-vm", t: s.t, customerId: v.id, intent: "new_job", category: "drain", urgency: "soon" },
    ...{ afterHours: false, answered: false, durationMin: 1, booked: false, paidLead: false, voicemail: true },
    ...{ gist: "kitchen sink backing up" },
  };
  s.calls.push(call as never);
  s.voicemailQueue.push(call.id);
  s.minds.get("denise")!.voicemailIds = [call.id];
  const back = await act(s, s.minds.get("denise")!, s.person("denise"), {
      tool: "return_voicemail",
      number: 1,
      then: "book_it",
    }),
    jobs = s.jobs.size,
    too = (await ring("priya", v.phone)).result,
    list = (number: string) =>
      act(s, s.minds.get("priya")!, s.person("priya"), { tool: "return_voicemail", number, then: "book_it" }),
    three = (await list(v.phone)).result;
  check(
    "nor one whose voicemail a colleague is returning, however they're picked",
    /kitchen sink/.test(back.result) && /line's busy/.test(too) && /line's busy/.test(three) && s.jobs.size === jobs,
    `${too} / ${three}`,
  );
  await s.tick();
  const later = (await list(v.phone)).result;
  check(
    "and later the list says what came of that voicemail, not that nobody left one",
    /Denise rang them back|dealt with since|still needed us|didn't pick up|kitchen sink/.test(later) &&
      !/has left a voicemail/.test(later),
    later,
  );
}
{
  // a matter an earlier call settled stays settled
  const { s } = await company(1),
    priya = s.minds.get("priya")!,
    fresh = [...s.customers.values()].filter(x => !s.calls.some(k => k.customerId === x.id)),
    asked: string[] = [],
    askOnce = s.askOnce.bind(s);
  s.askOnce = ((who: string, system: string, text: string, read: never) => {
    asked.push(text);
    return askOnce(who, system, text, read);
  }) as typeof s.askOnce;
  const hears = async (n: number, more: object) => {
    const c = fresh[n];
    s.calls.push({
      ...{ id: `CALL-s${n}`, t: s.t - 8, customerId: c.id, intent: "new_job", category: "drain", urgency: "soon" },
      ...{
        afterHours: false,
        answered: true,
        durationMin: 3,
        booked: false,
        paidLead: false,
        gist: "slow tub",
        ...more,
      },
    } as never);
    const from = asked.length;
    for (let i = 0; i < 9 && asked.length === from; i++)
      await act(s, priya, s.person("priya"), { tool: "call", who: c.phone, say: "Hi, it's Priya.", then: "book_it" });
    return /still settled/.test(asked[from] ?? "still settled, never asked");
  };
  check(
    "a customer whose matter was settled says so when someone rings again, and one still comparing prices doesn't",
    (await hears(0, { reasonNotBooked: "advice_only" })) &&
      (await hears(1, { reasonNotBooked: "too_late" })) &&
      !(await hears(2, { reasonNotBooked: "too_expensive" })) &&
      !(await hears(3, { booked: true })),
  );
  // booked by hand after all
  const ada = [...s.stores.fsm.customers.values()].find(f => s.stores.crmTruth.get(f.id) === fresh[4].id)!;
  await act(s, priya, s.person("priya"), {
    ...{ tool: "book_job", customer: `${ada.name}, ${ada.address}`, kind: "drain", visit: "repair", what: "slow tub" },
  });
  const booked = [...s.jobs.values()].some(j => j.customerId === fresh[4].id && j.status === "booked");
  check(
    "and not once they have a visit coming",
    booked && !(await hears(4, { reasonNotBooked: "advice_only" })),
    String(booked),
  );
}
{
  // a technician who wants to fetch the part their visit already includes a trip for
  const { s } = await company(1);
  let on: { id: string } | undefined;
  for (let n = 0; n < 96 && !on; n++) {
    await s.tick();
    on = [...s.people.values()].find(p => p.status === "onsite" && !p.cfg.ridesWith);
  }
  const p = s.person(on!.id),
    j = s.jobs.get(p.currentJobId!)!,
    go = (place: string) => act(s, s.minds.get(p.id)!, p, { tool: "go_to", place, why: "a part" });
  j.supplyRun = true;
  const part = await go("supply_house"),
    home = await go("home");
  j.supplyRun = undefined;
  const none = await go("the supply house");
  check(
    "a trip for a part that the visit includes isn't refused, and any other trip in the middle of a job is",
    /already part of this visit/.test(part.result) && !part.failed && !!home.failed && !!none.failed,
    `${part.result} / ${home.result} / ${none.result}`,
  );
}
{
  // one customer, two bookings
  const { s } = await company(1),
    busyOnes = new Set([...s.jobs.values()].filter(j => j.status !== "completed").map(j => j.customerId)),
    file = [...s.stores.fsm.customers.values()].find(f => !busyOnes.has(s.stores.crmTruth.get(f.id)!))!,
    who = s.stores.crmTruth.get(file.id)!,
    open = (id: string) => [...s.jobs.values()].filter(j => j.customerId === id && j.status === "booked"),
    staff = (id: string, more: object) =>
      act(s, s.minds.get(id)!, s.person(id), {
        ...{
          tool: "book_job",
          customer: `${file.name}, ${file.address}`,
          kind: "drain",
          visit: "repair",
          what: "slow tub",
        },
        ...more,
      }),
    ai = (customerId: string, jobType: string) =>
      callTool(
        s,
        "fsm",
        "jpm_book_job",
        { customerId, jobType, visit: "repair", summary: "slow tub" },
        { kind: "orchestrator" },
      ).then(
        () => "booked",
        (e: Error) => e.message,
      );
  await Promise.all([staff("denise", {}), staff("priya", {})]);
  check("two people booking the same visit at once get one", open(who).length === 1, String(open(who).length));
  const number = [...s.stores.fsm.jobs.values()].find(f => f._truthId === open(who)[0].id)!.number;
  const again = await ai(file.id, "drain");
  check("the assistant is told about a visit that's already booked", again.includes(`#${number}`), again);
  const other = (await staff("priya", { kind: "toilet", what: "toilet runs" })).result,
    refused = open(who).length === 1,
    sure = (await staff("priya", { kind: "toilet", what: "toilet runs", separate: true })).result,
    twice = (await staff("priya", { separate: true })).result;
  check(
    "a second visit for something else is booked once they say it's separate, and the same one never is",
    refused &&
      other.includes(`#${number}`) &&
      /"separate": true/.test(other) &&
      /^Booked/.test(sure) &&
      /already have/.test(twice),
    `${other} / ${sure} / ${twice}`,
  );
  const pm = [...s.stores.fsm.customers.values()].find(f => s.stores.crmTruth.get(f.id) === PM_ID)!,
    halsey = { customer: pm.name, what: "unit 3 sink" };
  const kinds = ["drain", "toilet"].filter(k => !open(PM_ID).some(j => j.category === k)),
    first = (await staff("priya", { ...halsey, kind: kinds[0] })).result,
    unit = (await staff("priya", { ...halsey, kind: kinds[0] })).result,
    unitToo = (await staff("priya", { ...halsey, kind: kinds[0], separate: true })).result;
  check(
    "a customer with many units can have several visits",
    /^Booked/.test(first) &&
      /another unit/.test(unit) &&
      /^Booked/.test(unitToo) &&
      (await ai(pm.id, kinds[0])) === "booked",
    `${first} / ${unit} / ${unitToo}`,
  );
}
{
  // a text to someone who shares a name says whom it reached
  const { s } = await company(1),
    truth = (x: { id: string }) => s.customers.get(s.stores.crmTruth.get(x.id)!)!,
    named = (n: string) => [...s.customers.values()].filter(x => x.name === n).length,
    [a, b] = [...s.stores.fsm.customers.values()].filter(x => x.phones.length && named(truth(x).name) === 1),
    send = (who: string) =>
      act(s, s.minds.get("priya")!, s.person("priya"), { tool: "text", who, text: "On our way." });
  const alone = (await send(a.phones[0])).result;
  truth(b).name = truth(a).name;
  const shared = (await send(a.phones[0])).result,
    street = (x: string) => x.split(",")[0];
  check(
    "a text to a customer with a namesake says which one got it",
    shared.startsWith(`Sent to ${a.name} at ${street(a.address)}. (Another customer has the same name, at `) &&
      shared.includes(street(b.address)) &&
      !alone.includes(" at "),
    shared,
  );
}
{
  // waiting for a later job when an earlier one comes in
  const { s } = await company(1);
  const waits = () =>
    [...s.people.values()]
      .filter(p => p.status === "available" && s.t >= fieldState(p).readyTick)
      .flatMap(p => {
        const next = (s.routes.get(p.id) ?? []).map(id => s.jobs.get(id)!).find(j => j.status === "booked");
        return next && setsOff(s, p, next) > s.t + 3 ? [{ p, next }] : [];
      })[0];
  let w = waits();
  for (let n = 0; n < 60 && !w; n++) {
    await s.tick();
    w = waits();
  }
  await s.tick(); // they've looked at it and are waiting
  w.next.windowStartTick = s.t;
  w.next.windowEndTick = s.t + 8;
  for (let n = 0; n < 4 && w.next.status === "booked"; n++) await s.tick();
  check("someone waiting for a later job leaves when they're needed sooner", w.next.status !== "booked", w.next.status);
}
{
  // a screen with several things to fill in
  const { s, v } = await company(1),
    answer = v.converse.bind(v);
  v.converse = async (id, system, turns, text) =>
    /"fill_in"/.test(text) ? '{"press":"Send","fill_in":{"hours":"3","note":"done"}}' : answer(id, system, turns, text);
  const r = await makeUpMind(s, s.minds.get("sal")!, {
    kind: "app.act",
    actor: "sal",
    situation: "A form",
    options: [{ id: "btn:send", label: "Send" }],
    fields: [
      { name: "hours", hint: "hours" },
      { name: "note", hint: "note" },
    ],
  });
  check(
    "each field on an app's screen gets its own answer",
    r.choice === "btn:send" && r.fields.hours === "3" && r.fields.note === "done",
    JSON.stringify(r),
  );
  const press = async (word: string) => {
    v.converse = async () => JSON.stringify({ press: word, fill_in: {} });
    return (
      await makeUpMind(s, s.minds.get("sal")!, {
        kind: "app.act",
        actor: "sal",
        situation: "A form",
        options: [
          { id: "btn:send", label: 'Tap "Send it"' },
          { id: "close", label: "Close the app" },
        ],
      })
    ).choice;
  };
  check(
    "a button is pressed only by someone who names it",
    (await press("send it")) === "btn:send" &&
      (await press("")) === "close" &&
      (await press("I'll send it later")) === "close",
  );
}
{
  // a run with the orchestrator next to one without
  const dir = mkdtempSync(join(tmpdir(), "with-ai-"));
  const fake = () => ({ v: new StandIn(undefined, true) }),
    [a, b] = [fake(), fake()],
    agent = new StubAgent();
  const { sim, report } = await runWithAgent({
    seed: 11,
    days: 2,
    historyDays: 7,
    agent,
    voice: a.v,
    baselineVoice: b.v,
    out: dir,
    log: () => {},
  });
  check(
    "an orchestrator run works from start to finish",
    (report.agent as { checkins: number }).checkins >= 4 && !!report.delta && sim.minds.size >= 11,
    JSON.stringify(report.agent),
  );
  check(
    "the month before the orchestrator is lived through too",
    a.v.heard.length > 0 &&
      sim.decisionLog.every(d => !sim.people.has(d.actor) || ["habit", "llm"].includes(d.source)) &&
      sim.minds.get("sal")!.turns.length >= 50,
    String(sim.minds.get("sal")!.turns.length),
  );
  check(
    "only the company with the orchestrator hears about it",
    a.v.heard.some(h => h.text.includes("started using")) && !b.v.heard.some(h => h.text.includes("started using")),
  );
}

// Claude not answering: wait and try again, and never carry on without them. A small script plays the command line tool.
{
  const dir = mkdtempSync(join(tmpdir(), "voice-")),
    path = process.env.PATH,
    put = (js: string) => {
      writeFileSync(join(dir, "claude"), `#!/usr/bin/env node\n${js}`);
      chmodSync(join(dir, "claude"), 0o755);
    };
  process.env.PATH = `${dir}:${path}`;
  put(
    `const fs=require("fs"),f=${JSON.stringify(join(dir, "tries"))};const n=fs.existsSync(f)?+fs.readFileSync(f,"utf8"):0;fs.writeFileSync(f,String(n+1));if(n===0){console.error("overloaded");process.exit(1)}process.stdin.on("data",()=>console.log(JSON.stringify({type:"result",subtype:"success",result:"hello",total_cost_usd:0.001})))`,
  );
  const v = new ClaudeVoice({ cacheDir: join(dir, "cache") });
  check("an outage is waited out", (await v.converse("a", "s", [], "hi")) === "hello" && v.stats().waits === 1);
  v.hangUp("a");
  const again = new ClaudeVoice({ cacheDir: join(dir, "cache") });
  check(
    "a saved answer is used again",
    (await again.converse("a", "s", [], "hi")) === "hello" && again.stats().calls === 0 && again.stats().replayed === 1,
  );
  const pair = new ClaudeVoice({ cacheDir: join(dir, "cache3") }),
    other = pair.alongside(),
    [x, y] = await Promise.all([pair.converse("a", "s", [], "same"), other.converse("a", "s", [], "same")]);
  check(
    "two companies side by side asked the same thing get one answer",
    x === y && pair.stats().calls === 1 && pair.stats().replayed === 1,
  );
  pair.hangUp("a");
  put(`console.error("Please run /login");process.exit(1)`);
  const out = new ClaudeVoice({ cacheDir: join(dir, "cache2") });
  check(
    "signed out stops the run",
    await out.converse("a", "s", [], "hi").then(
      () => false,
      e => /signed out/.test(String(e)),
    ),
  );
  // answers that can't be used, and questions longer than an argument can be
  put(
    `process.stdin.on("data",()=>console.log(JSON.stringify({type:"result",subtype:"success",result:"no idea "+process.pid+Math.random(),total_cost_usd:0.001})))`,
  );
  const lost = new ClaudeVoice({ cacheDir: join(dir, "cache4") }),
    first = await lost.converse("a", "s", [], "well?");
  lost.forget("a");
  lost.hangUp("a");
  const later = new ClaudeVoice({ cacheDir: join(dir, "cache4") });
  check(
    "an answer that was no use isn't given again after a restart",
    (await later.converse("a", "s", [], "well?")) !== first && later.stats().calls === 1,
  );
  later.hangUp("a");
  put(
    `let n=0;process.stdin.on("data",d=>n+=d.length).on("end",()=>console.log(JSON.stringify({type:"result",subtype:"success",result:String(n),num_turns:1})))`,
  );
  const long = await runClaude(["-p"], { input: "x".repeat(2_000_000) });
  check("a question of any length can be asked", long.text === "2000000", JSON.stringify(long).slice(0, 200));
  put(`console.error("overloaded");process.exit(1)`);
  check(
    "a run stops when Claude can't be reached for too long",
    await patiently("orchestrator", () => runClaude(["-p"]), 0).then(
      () => false,
      e => /couldn't be reached/.test(String(e)),
    ),
  );
  // a refusal can come back as a result that took a turn
  const says = (x: object) =>
      put(
        `console.log(${JSON.stringify(JSON.stringify({ type: "result", is_error: true, num_turns: 1, ...x }))});process.exit(1)`,
      ),
    comes = () =>
      patiently("orchestrator", () => runClaude(["-p"]), 0).then(
        r => r.error ?? "",
        e => `threw ${(e as Error).message}`,
      );
  says({ subtype: "success", result: "You have hit your limit", total_cost_usd: 0 });
  const refused = await comes();
  says({ subtype: "error_max_turns", total_cost_usd: 0 });
  const ended = await comes();
  says({ subtype: "error_during_execution", total_cost_usd: 0.4 });
  const broke = await new ClaudeCodeAgent({})
    .runCheckin("x", { workdir: dir, mcpConfigPath: "m", briefPath: "b", baseUrl: "u", first: true })
    .then(
      () => "",
      e => String(e),
    );
  check(
    "a usage limit is waited out, running out of turns is an ending, and a check-in that broke off isn't counted as done",
    /^threw .*couldn't be reached/.test(refused) && ended === "error_max_turns" && /broke off halfway/.test(broke),
    `${refused} | ${ended} | ${broke}`,
  );
  put(`console.log(JSON.stringify({type:"result",subtype:"success",result:"couldn't connect",total_cost_usd:0.1}))`);
  const alone = await new ClaudeCodeAgent({})
    .runCheckin("x", {
      ...{ workdir: dir, mcpConfigPath: "m", briefPath: "b", baseUrl: "u", first: true },
      reached: new Set(["fsm"]),
    })
    .then(
      () => "",
      e => String(e),
    );
  check("nor is one that never reached the company's systems", /couldn't reach fsm, chat/.test(alone), alone);
  process.env.PATH = path;
}
// what the records show has to agree with what happened
{
  const { s, v } = await company(3),
    done = (id: string) => [...s.jobs.values()].filter(j => j.assignedTo === id && j.status === "completed"),
    m = s.minds.get("marco")!,
    job = done("marco").find(j => !j.callbackOfJobId)!,
    n = fsmJob(s, job.id)!.number,
    say = (text: string) => ask(s, m, () => text, readJson<object>);
  while (s.minute < 8 * 60) await s.tick();
  m.summedUpAt = s.t;
  await say(`Did you do #${n}? {"say": "..."}`);
  await say(`Sure about #${n}? {"say": "..."}`);
  const heard = v.heard.filter(h => h.id === "marco").slice(-2);
  check(
    "after summing up, people see their own record of a job once when it comes up",
    /You check the records.*\n#\d{5}, /.test(heard[0].text) && !/You check the records/.test(heard[1].text),
    heard[0].text,
  );

  const answer = v.converse.bind(v);
  let garbled = 3;
  v.converse = async (id, system, turns, text) =>
    id === "marco" && garbled-- > 0 ? '{"say": "ok' : answer(id, system, turns, text);
  const turns = m.turns.length;
  await say('Hello? {"say": "..."}');
  check(
    "an answer nobody can read is asked for again from scratch",
    m.turns.length === turns + 1,
    String(m.turns.length),
  );

  const old = [...s.stores.fsm.invoices.values()].find(i => i.createdOn < "2027-01-20" && i.total > 100)!,
    since = () => s.ledger.revenue - s.ledgerAtJoin.revenue,
    was = since(),
    all = s.ledger.revenue,
    bill = old.total;
  correctBill(s, old, 0, "denise", "charged twice");
  check(
    "a January bill that is canceled in February comes off January",
    Math.abs(since() - was) < 0.01 && Math.abs(all - s.ledger.revenue - bill) < 0.01,
    `${was} ${since()}`,
  );

  const open = [...s.jobs.values()].filter(
    j => j.status === "booked" && !j.afterHours && j.urgency !== "emergency" && j.windowStartTick > s.t,
  );
  const [missed, early] = open;
  s.t = missed.windowEndTick + 1;
  rescheduleToNextDay(s, missed, "ran out of day");
  if (early.windowStartTick > s.t) rescheduleToNextDay(s, early, "asked");
  check(
    "a visit moved because nobody came is late, one moved ahead of time isn't",
    cameLate(s, missed) === true && cameLate(s, early) !== true,
  );
}
{
  // something agreed before the visit can hold up the work, and someone who is there can start a job booked for later
  const { s, v } = await company(2),
    answer = v.converse.bind(v);
  v.converse = async (id, system, turns, text) =>
    /"waits": </.test(text) ? '{"thinking":"","waits":true}' : answer(id, system, turns, text);
  const j = [...s.jobs.values()].find(
      x => x.status === "booked" && !x.callbackOfJobId && !x.presetItems && dayOf(x.windowStartTick) === s.day,
    )!,
    f = fsmJob(s, j.id)!;
  f.notes.push({ by: "denise", at: s.now, text: "she wants the price before we start" } as never);
  while (j.status !== "completed" && s.day < j.windowStartTick / 96 + 1) await s.tick();
  check(
    "work the customer still has to say yes to isn't done",
    !!j.declinedWork &&
      j.priceItemCodes.join() === "SV-100" &&
      [...s.stores.fsm.quotes.values()].some(q => q.jobId === f.id),
    JSON.stringify([j.status, j.declinedWork, j.priceItemCodes]),
  );
  const later = [...s.jobs.values()].find(x => x.status === "booked" && !!x.assignedTo && s.minds.has(x.assignedTo))!,
    there = s.person(later.assignedTo!),
    c = s.customers.get(later.customerId)!;
  later.windowStartTick = tickAt(s.day + 1, 8);
  Object.assign(there, { x: c.x, y: c.y, status: "available" });
  s.minds.get(there.id)!.at = c.name;
  check(
    "someone at a customer's is told of the job there booked for later",
    aheadOfTime(s, there) === later && !noJobHere(s, there),
    JSON.stringify([later.id, there.id]),
  );
  later.status = "canceled";
  for (const x of s.jobs.values()) if (x.customerId === c.id && x.status !== "completed") x.status = "canceled";
  for (const x of s.jobs.values()) if (x.assignedTo === there.id && x.customerId === c.id) x.endTick = undefined;
  const m = s.minds.get(there.id)!,
    did = await act(s, m, there, { tool: "spend_time", on: "waiting", minutes: 30 });
  check(
    "time spent at a customer's with no job there checks and fixes nothing, and they're told so",
    noJobHere(s, there) && /nothing gets checked, found or fixed/.test(did.result),
    did.result,
  );
}
{
  // what technicians know about the work while they're at it
  const { v } = await company(0),
    fresh = new Sim({ seed: 7, days: 0, historyDays: 28, voice: v }),
    wrong: string[] = [];
  new AppPlatform(fresh);
  const parts = new Set<boolean>();
  let rocking = 0;
  await fresh.runHistory(async () => {
    for (const j of fresh.jobs.values()) {
      if (j.status !== "onsite" || !j.priceItemCodes.length) continue;
      const says = atWork(fresh, j);
      if (says !== atWork(fresh, { ...j, willCallback: !j.willCallback }))
        wrong.push(`${j.id} gives away a return visit`);
      if (!j.callbackOfJobId && !j.onlyCheck && !j.quotedOnly && !j.declinedWork && !says.includes(j.found!))
        wrong.push(`${j.id} doesn't say what was found`);
      if (/doing the work now/.test(says)) {
        parts.add(!!j.supplyRun);
        if (/a part that isn't on the van/.test(says) !== !!j.supplyRun) wrong.push(`${j.id} is wrong about parts`);
      }
      if (/rocking/.test(j.symptom ?? "") && j.priceItemCodes[0] === "TL-100") {
        rocking++;
        if (!/wax ring/.test(j.found!)) wrong.push(`${j.id} repairs the tank: ${j.found}`);
      }
    }
  });
  check("technicians know what they found while they work, and nothing about it coming back", !wrong.length, wrong[0]);
  check("they know when the visit needs a trip for a part, and when it doesn't", parts.size === 2);
  check("a toilet that rocks is repaired at the base", rocking > 0, `${rocking}`);
}
{
  // staying put: nothing moves the van of someone who said they're staying, until they say otherwise
  const { s, v } = await company(6),
    kevin = s.person("kevin"),
    m = s.minds.get("kevin")!,
    van = kevin.cfg.truckId!,
    answer = v.converse.bind(v),
    at = () => vanAt(s, van);
  let stay = false;
  v.converse = async (id, system, turns, text) => {
    const said = await answer(id, system, turns, text);
    return id === "kevin" && stay && /- stay_put: /.test(text) ? '{"thinking":"","do":[],"next":"stay_put"}' : said;
  };
  for (const x of s.people.values()) (x.sickDays.clear(), x.ptoDays.clear(), (x.cfg.traits.sickRate = 0));
  while (s.minute < 11 * 60 || kevin.status !== "available" || fieldState(kevin).atShop || at().moving) await s.tick();
  stay = true;
  s.stayPut.add("kevin");
  const waiting = [...(s.routes.get("kevin") ?? [])].filter(id => s.jobs.get(id)!.status === "booked").length,
    from = at(),
    c = [...s.customers.values()].find(x => ![...s.jobs.values()].some(j => j.customerId === x.id))!,
    auto = Array.from({ length: 8 }, (_, i) => findSlot(s, "leak", i % 2 ? "emergency" : "soon", s.t, 0)?.techId),
    named = findSlot(s, "leak", "emergency", s.t, 0, "kevin", undefined, false, true);
  check(
    "a booking for today skips whoever is staying put, unless the office names them",
    !auto.includes("kevin") && named?.techId === "kevin",
    `${auto} ${named?.techId}`,
  );
  const j = createJob(s, {
    ...{ customerId: c.id, fsmCustomerId: crmLookup(s, c, s.person("priya")), category: "leak", urgency: "emergency" },
    ...{ slot: named!, afterHours: false, createdBy: "priya", summary: "drip under the sink" },
  });
  const moved: string[] = [],
    d = s.day;
  while (s.day === d) {
    await s.tick();
    if ((kevin.status as string) === "off") continue;
    if (at().x !== from.x || at().y !== from.y || at().moving) moved.push(s.now);
  }
  check(
    "their van goes nowhere while they work: not to a job and not back to the shop",
    !moved.length && j.startTick === undefined && dayOf(j.windowStartTick) > d,
    `${waiting} waiting; ${moved[0]}`,
  );
  check(
    "when their day is over they drive home in it",
    (kevin.status as string) === "off" &&
      !s.leftAt.has(van) &&
      at().x === homeOf(s, kevin).x &&
      m.turns
        .concat(m.since.map(said => ({ said }) as never))
        .some(x => /Your day was over, so you drove T4 home/.test(x.said)),
    JSON.stringify([kevin.status, [...s.leftAt], at(), homeOf(s, kevin)]),
  );
  stay = false;
  while (s.minute < 9 * 60) await s.tick();
  // out of use, it stays where it is, however long that takes
  s.outOfUse.add(van);
  s.trucks.get(van)!.trip = { from, to: from, since: s.t - 1, until: s.t - 1 } as never;
  s.leftAt.add(van);
  while (s.minute > 0) await s.tick();
  while (s.minute < 9 * 60) await s.tick();
  check(
    "a van that's out of use stays where it was left, and its driver hears that",
    at().x === from.x && at().y === from.y && m.turns.some(x => x.said.includes(`${van} is out of use and stands at `)),
    `${JSON.stringify([at(), from, kevin.status, dowOfDay(s.day)])} ${m.turns.at(-1)?.said.slice(0, 300)}`,
  );
  // a tow brings it back
  const denise = (o: object) =>
      act(s, s.minds.get("denise")!, s.person("denise"), {
        ...{ tool: "call_company", company: "Route 9 Truck & Transmission", say: "Can you help?" },
        ...o,
      }),
    spent = s.ledger.vehicleRepair,
    which = await denise({ reason: "tow", day: "tow_now" });
  await denise({ reason: "tow", about: van });
  await denise({ reason: "tow", about: van, day: "none" });
  await denise({ reason: "van_repair", about: van, day: "none" });
  const still = at().x === from.x && s.ledger.vehicleRepair === spent;
  await denise({ reason: "tow", about: van, day: "tow_now" });
  for (let i = 0; i < 5; i++) await s.tick();
  check(
    "a van is towed to the shop when someone rings for a tow and says which one, and only then",
    !!which.failed && still && at().x === SHOP.x && at().y === SHOP.y && s.ledger.vehicleRepair === spent + 125,
    `${which.result} ${JSON.stringify(at())}`,
  );
  check("and doesn't have to be fetched any more", !s.leftAt.has(van));
  s.outOfUse.delete(van);
  // on the way out of the door
  while (s.minute < 18 * 60) await s.tick();
  Object.assign(kevin, { status: "off", clockOutTick: s.t });
  const lift = await act(s, m, kevin, { tool: "go_to", place: "sal", van: "none", why: "to give a hand" });
  check(
    "someone about to head home can still go somewhere, without a van too",
    !lift.failed && !!lift.started && !!m.doing?.to && s.vanToday.get("kevin") === null,
    lift.result,
  );
}
{
  // a van without its driver, and the drivers without one
  const { s } = await company(2);
  while (s.minute < 10 * 60) await s.tick();
  const [kevin, frank] = [s.person("kevin"), s.person("frank")],
    here = [...s.customers.values()][5],
    go = (who: Person, o: object) => act(s, s.minds.get(who.id)!, who, { tool: "go_to", why: "x", ...o } as never);
  for (const p of [kevin, frank]) {
    Object.assign(p, { x: here.x, y: here.y, status: "available", currentJobId: undefined });
    s.minds.get(p.id)!.doing = undefined;
    s.trucks.get(p.cfg.truckId!)!.trip = undefined;
    s.routes.set(p.id, []);
  }
  drove(s, "T4", here, here, s.t);
  drove(s, frank.cfg.truckId!, here, here, s.t);
  s.t++;
  const taken = await act(s, s.minds.get("marco")!, s.person("marco"), { tool: "take_van", van: "T4" }),
    unsaid = await go(kevin, { place: "shop" }),
    swapped = await act(s, s.minds.get("kevin")!, kevin, { tool: "take_van", van: frank.cfg.truckId! });
  check(
    "a van can be taken where it stands and from the owner, not from afar, and a driver says which one they take",
    !!taken.failed &&
      !!unsaid.failed &&
      !swapped.failed &&
      vanOn(s, kevin) === frank.cfg.truckId &&
      vanOn(s, frank) === undefined,
    `${taken.result} / ${unsaid.result} / ${swapped.result}`,
  );
  await go(kevin, { place: "shop", van: frank.cfg.truckId });
  s.t += 8;
  const t4 = vanAt(s, "T4"),
    other = vanAt(s, frank.cfg.truckId!);
  check(
    "the one they drive moves and the one they left doesn't",
    t4.x === here.x && t4.y === here.y && other.x === SHOP.x && other.y === SHOP.y,
    JSON.stringify([t4, other]),
  );
}
{
  // how a visit ends is said by whoever is there, and the bill follows from it
  for (const ended of ["needs_part", "stopped"]) {
    const { s, v } = await company(6),
      answer = v.converse.bind(v);
    let number = 0;
    v.converse = async (id, system, turns, text) => {
      const n = /"ended": "</.test(text) ? Number(/#(\d+)\./.exec(text)?.[1]) : 0;
      if (n && !number) {
        number = n;
        return JSON.stringify({ thinking: "", ended, why: "the valve is on order" });
      }
      return answer(id, system, turns, text);
    };
    for (let i = 0; i < 96 && !number; i++) await s.tick();
    await s.tick();
    const f = [...s.stores.fsm.jobs.values()].find(x => x.number === number)!,
      j = s.jobs.get(f._truthId)!,
      open = j.status !== "completed" && !f.invoiceId && !j.chargedPrice,
      codes = j.presetItems?.join();
    for (let i = 0; i < 96 * 6 && !["completed", "canceled"].includes(j.status); i++) await s.tick();
    check(
      `a visit that ends as ${ended} isn't billed and goes back on the board`,
      open && j.status === "completed" && !!f.invoiceId,
      `${number} ${open} ${j.status} ${f.invoiceId}`,
    );
    if (ended === "needs_part")
      check("the part is there on the next visit", !!codes && codes === j.priceItemCodes.join() && !j.supplyRun, codes);
  }
}
{
  // what a visit is for is picked by whoever books it
  const { s } = await company(6);
  while (s.minute < 9 * 60) await s.tick();
  const free = [...s.stores.fsm.customers.values()].filter(
      f => ![...s.jobs.values()].some(j => j.customerId === s.stores.crmTruth.get(f.id)),
    ),
    done = [...s.jobs.values()].find(
      j => j.status === "completed" && !j.declinedWork && !j.quotedOnly && openVisits(s, j.customerId).length === 0,
    )!,
    office = (o: object) =>
      act(s, s.minds.get("denise")!, s.person("denise"), { tool: "book_job", kind: "leak", ...o } as never),
    who = (f: { name: string; address: string }) => `${f.name}, ${f.address}`,
    theirs = s.stores.fsm.customers.get(fsmJob(s, done.id)!.customerId)!,
    f = free[0] ?? theirs,
    none = await office({ customer: who(f), what: "please check the tap, no charge" }),
    vague = await office({ customer: who(f), visit: "inspect_our_work", kind: "diagnostic", what: "the whole house" }),
    loose = await office({ customer: who(theirs), visit: "return_visit", what: "leaking again" }),
    size = s.jobs.size;
  check(
    "a booking says what the visit is for, a look over our own work which job it was, and a return visit which job it goes back to",
    [none, vague, loose].every(x => x.failed),
    [none, vague, loose].map(x => x.result).join(" / "),
  );
  await office({ customer: who(f), visit: "quote", what: "re-check the tap, free" });
  const j = [...s.jobs.values()].at(-1)!;
  for (let i = 0; i < 96 * 6 && j.status !== "completed"; i++) await s.tick();
  const quote = [...s.stores.fsm.quotes.values()].find(q => q.jobId === fsmJob(s, j.id)!.id);
  check(
    "a visit for a quote gives a price and does no work, whatever the words say",
    s.jobs.size > size && j.priceItemCodes.join() === "SV-100" && !j.onlyCheck && !!quote,
    JSON.stringify([j.status, j.priceItemCodes, j.quotedItems]),
  );
}
{
  // a check says what state things are in: fine when they are, and not when the work was done badly
  for (const bad of [false, true]) {
    const { s } = await company(6);
    while (s.minute < 9 * 60) await s.tick();
    const done = [...s.jobs.values()].find(
        j =>
          j.status === "completed" &&
          !["diagnostic", "maintenance"].includes(j.category) &&
          !j.onlyCheck &&
          !j.declinedWork &&
          !j.quotedOnly &&
          !j.callbackOfJobId &&
          j.priceItemCodes.join() !== "SV-100" &&
          openVisits(s, j.customerId).length === 0,
      )!,
      f = s.stores.fsm.customers.get(fsmJob(s, done.id)!.customerId)!;
    for (const x of s.jobs.values()) if (x.customerId === done.customerId) x.willCallback = false;
    done.willCallback = bad;
    const out = await act(s, s.minds.get("denise")!, s.person("denise"), {
      ...{
        tool: "book_job",
        customer: `${f.name}, ${f.address}`,
        visit: "inspect_our_work",
        kind: done.category,
        again_for: String(fsmJob(s, done.id)!.number),
        what: "see that it's all in order",
      },
    } as never);
    const j = [...s.jobs.values()].at(-1)!;
    for (let i = 0; i < 96 * 6 && j.status !== "completed"; i++) await s.tick();
    const notes = fsmJob(s, j.id)!
        .notes.map(n => n.text)
        .join(" "),
      told = [...s.minds.values()].flatMap(m => [...m.turns.map(t => t.said), ...m.since]).join("\n"),
      fine = told.includes("is there, fitted properly and working");
    check(
      bad
        ? "a check of work that was done badly shows it, before the customer rings"
        : "a check that finds nothing wrong says what's in order, and is free on our own work",
      j.status === "completed" &&
        j.checkOf === done.id &&
        !j.chargedPrice &&
        fine === !bad &&
        (bad ? j.callbackOfJobId === done.id : true),
      JSON.stringify([out.result, j.status, j.checkOf === done.id, j.chargedPrice, fine, j.callbackOfJobId, notes]),
    );
  }
}
{
  // a second record for the same person is kept, and looking up the one says there's the other
  const { s } = await company(1);
  while (s.minute < 10 * 60) await s.tick();
  const files = [...s.stores.fsm.customers.values()],
    mine = files.find(f => [...s.stores.fsm.jobs.values()].some(j => j.customerId === f.id))!,
    job = [...s.stores.fsm.jobs.values()].find(j => j.customerId === mine.id)!,
    twin = { ...mine, id: `${mine.id}-B`, phones: [], notes: "" };
  s.stores.fsm.customers.set(twin.id, twin);
  s.stores.crmTruth.set(twin.id, s.stores.crmTruth.get(mine.id)!);
  job.customerId = twin.id;
  const seen = await act(s, s.minds.get("priya")!, s.person("priya"), {
    tool: "look_up",
    what: `customer ${mine.phones[0]}`,
  });
  const both = seen.result.includes("another record for them") || seen.result.includes(`#${job.number}`);
  check(
    "looking up a customer mentions their second record",
    both && seen.result.includes(`#${job.number}`),
    seen.result,
  );
}
{
  // the office can look at another day's board, and a refused time comes with the times there are
  const { s } = await company(5);
  while (s.minute < 10 * 60) await s.tick();
  const denise = s.person("denise"),
    m = s.minds.get("denise")!,
    f = [...s.stores.fsm.customers.values()].find(
      f => openVisits(s, s.stores.crmTruth.get(f.id)!).length === 0 && f.address,
    )!,
    day = s.day + 1,
    date = dateOfDay(day),
    board = await act(s, m, denise, { tool: "look_up", what: `the board ${date}` }),
    book = (o: object) =>
      act(s, m, denise, {
        ...{ tool: "book_job", customer: `${f.name}, ${f.address}`, kind: "leak", visit: "repair", what: "a drip" },
        ...{ date, to: "marco", ...o },
      } as never);
  const no = await book({ time: "09:00" });
  check(
    "the board can be seen for another day, with who is free when",
    /Free windows: \w+ \d+:00/.test(board.result),
    board.result.slice(-300),
  );
  check(
    "a time that can't be had comes with that person's next free ones",
    !!no.failed && /Marco's next free windows: \w+ \d\d-\d\d \d\d:00/.test(no.result),
    no.result,
  );
}
{
  // a van whose driver is off gets to the repair shop if someone brings it
  for (const brings of [true, false]) {
    const { s } = await company(4),
      kevin = s.person("kevin"),
      sal = s.person("sal");
    await s.tick();
    const day = s.day + 1;
    kevin.sickDays.add(day);
    for (const x of [sal, s.person("jordan")]) (x.sickDays.clear(), x.ptoDays.clear());
    scheduleService(s, "T4", day, "frank");
    while (!(s.day === day && s.minute === 8 * 60)) await s.tick();
    const a = s.serviceAppointments.find(x => x.vehicleId === "T4")!,
      open = !a.done,
      go = async (o: object) => {
        const r = await act(s, s.minds.get("sal")!, sal, { tool: "go_to", ...o } as never);
        for (let i = 0; i < 12 && s.minds.get("sal")!.doing?.to; i++) await s.tick();
        return r.result;
      };
    const said: string[] = [];
    if (brings) {
      s.routes.set("sal", []);
      sal.status = "available";
      sal.currentJobId = undefined;
      said.push(await go({ place: "kevin", van: "T1" }));
      said.push((await act(s, s.minds.get("sal")!, sal, { tool: "take_van", van: "T4" })).result);
      s.routes.set("sal", []);
      said.push(await go({ place: "repair_shop", van: "T4" }));
      await s.tick();
      check(
        "someone else can bring a van in on its day, and the shop looks at it",
        open && inShop(s, "T4") && !/not brought in/.test(a.finding) && vanOn(s, sal) !== "T4",
        JSON.stringify([open, said, a]),
      );
    } else {
      while (s.minute < 15 * 60 + 30) await s.tick();
      check("a van nobody brings in isn't looked at", open && a.done && /not brought in/.test(a.finding), a.finding);
    }
  }
}
{
  // whoever did the work knows what went in, and nobody is told what's missing
  const { s } = await company(12);
  let bare = 0,
    whole = 0,
    bad = "";
  const seen = new Set<string>();
  while (!s.done) {
    await s.tick();
    for (const [id, m] of s.minds)
      for (const x of [...m.turns.map(t => t.said), ...m.since])
        for (const line of x
          .split("\n")
          .filter(l => /You finished #\d+/.test(l) && /You fitted: a new (water|tankless)/.test(l))) {
          const n = Number(/#(\d+)/.exec(line)![1]);
          if (seen.has(`${n}${id}`)) continue;
          seen.add(`${n}${id}`);
          const j = s.jobs.get([...s.stores.fsm.jobs.values()].find(f => f.number === n)!._truthId)!,
            none = j.flaw === 0;
          if (none) bare++;
          else whole++;
          if (
            line.includes("expansion tank") === none ||
            /missing|without|no expansion/.test(line) ||
            id !== j.assignedTo
          )
            bad = line;
        }
  }
  check(
    "whoever fits a heater hears what went in, as it was done, and only they do",
    !bad && whole + bare > 0,
    `${whole} ${bare} ${bad}`,
  );
}
{
  // the failing van can give out on any drive, and a goodwill call too soon doesn't start the wait again
  const { s } = await company(2),
    kevin = s.person("kevin");
  await s.tick();
  while (s.minute < 8 * 60) await s.tick();
  Object.assign(kevin, { status: "available", currentJobId: undefined, x: SHOP.x, y: SHOP.y });
  s.routes.set("kevin", []);
  s.minds.get("kevin")!.doing = undefined;
  s.trucks.get("T4")!.breakdownTick = s.t;
  s.trucks.get("T4")!.inShopUntilDay = undefined;
  const odo = s.trucks.get("T4")!.odometer,
    went = await act(s, s.minds.get("kevin")!, kevin, { tool: "go_to", place: "supply_house", van: "T4" });
  check(
    "a drive that isn't to a job counts its miles and can be the one it breaks down on",
    /broke down/.test(went.result) && inShop(s, "T4") && s.trucks.get("T4")!.odometer > odo,
    went.result,
  );
}
{
  // the office puts a customer's record right, and a technician hears before leaving that nothing is booked there
  const { s } = await company(1);
  while (s.minute < 10 * 60) await s.tick();
  const f = [...s.stores.fsm.customers.values()].find(
      f =>
        !openVisits(s, s.stores.crmTruth.get(f.id)!).length &&
        !s.customers.get(s.stores.crmTruth.get(f.id)!)!.name.includes("("),
    )!,
    right = await act(s, s.minds.get("priya")!, s.person("priya"), {
      ...{ tool: "correct_customer", customer: `${f.name}, ${f.address}`, phone: "201-555-0177" },
    });
  check(
    "the office can correct a customer's record",
    !right.failed && f.phones.join() === "201-555-0177",
    right.result,
  );
  const luis = s.person("luis"),
    m = s.minds.get("luis")!,
    at = { x: luis.x, y: luis.y };
  Object.assign(luis, { status: "available", currentJobId: undefined });
  m.doing = undefined;
  const go = (o: object) => act(s, m, luis, { tool: "go_to", place: f.address, van: "T6", ...o } as never),
    first = await go({}),
    stayed = luis.x === at.x && luis.y === at.y,
    second = await go({ anyway: true });
  check(
    "a technician hears before leaving that nothing is booked there, and can still go",
    !!first.failed && /booking from the office/.test(first.result) && stayed && !!second.started,
    `${first.result} / ${second.result}`,
  );
}
{
  // someone off shift at a customer's knows that nothing got done, and a photo shows what is there
  const { s } = await company(6);
  while (s.minute < 10 * 60) await s.tick();
  const ray = s.person("ray"),
    m = s.minds.get("ray")!,
    done = [...s.jobs.values()].filter(j => j.status === "completed" && !openVisits(s, j.customerId).length),
    j = done.find(x => x.priceItemCodes.join() === "WH-500") ?? done[0]!,
    f = fsmJob(s, j.id)!,
    c = s.customers.get(j.customerId)!,
    note = () =>
      act(s, m, ray, { tool: "job_note", number: f.number, text: "expansion tank fitted", photo: true } as never);
  Object.assign(j, {
    priceItemCodes: ["WH-500"],
    flaw: 0,
    flawBy: "kevin",
    assignedTo: "kevin",
    declinedWork: false,
    quotedOnly: false,
  });
  j.onlyCheck = j.callbackOfJobId = undefined;
  const far = await note();
  Object.assign(ray, { status: "off", x: c.x, y: c.y });
  m.at = c.address;
  m.doing = undefined;
  const near = await note();
  check(
    "a photo is taken there, and shows what is there rather than what was said",
    !!far.failed &&
      !near.failed &&
      /new water heater/.test(f.photos.at(-1)!) &&
      !/expansion tank/.test(f.photos.at(-1)!),
    `${far.result} / ${near.result}`,
  );
  const spent = await act(s, m, ray, { tool: "spend_time", on: "waiting", minutes: 45 });
  check(
    "someone off shift hears too that nothing gets fixed without a job",
    /nothing gets checked, found or fixed/.test(spent.result),
    spent.result,
  );
}
{
  // a visit that finishes earlier work does what the booking says, closes a real gap, and isn't charged
  for (const how of ["bad", "good", "there", "later"] as const) {
    const { s, v } = await company(9),
      answer = v.converse.bind(v);
    while (s.minute < 9 * 60) await s.tick();
    const first = [...s.jobs.values()].find(
        j => j.status === "completed" && !j.onlyCheck && !j.callbackOfJobId && !openVisits(s, j.customerId).length,
      )!,
      f = fsmJob(s, first.id)!,
      file = s.stores.fsm.customers.get(f.customerId)!,
      gap = how === "bad" || how === "later";
    Object.assign(first, {
      category: "water_heater",
      priceItemCodes: ["WH-500"],
      assignedTo: "kevin",
      declinedWork: false,
    });
    Object.assign(first, { quotedOnly: false, willCallback: gap, flaw: gap ? 0 : undefined, flawBy: "kevin" });
    s.scheduledCallbacks = s.scheduledCallbacks.filter(x => x.jobId !== first.id);
    if (gap) s.scheduledCallbacks.push({ day: s.day + 7, jobId: first.id });
    let asked = "",
      waits = how === "later";
    v.converse = async (id, system, turns, text) => {
      if (/"puts_right": </.test(text)) {
        asked = text;
        return JSON.stringify({ already: how === "there", puts_right: gap });
      }
      if (waits && /"ended": "</.test(text) && /finish earlier work of ours/.test(text)) {
        waits = false;
        return JSON.stringify({ thinking: "", ended: "needs_part", why: "the part isn't in" });
      }
      return answer(id, system, turns, text);
    };
    const what = how === "good" ? "fit a drain pan under the heater" : "fit the expansion tank",
      bookIt = (o: object) =>
        act(s, s.minds.get("denise")!, s.person("denise"), {
          ...{ tool: "book_job", customer: `${file.name}, ${file.address}`, kind: "water_heater" },
          ...{ visit: "finish_earlier", what, ...o },
        } as never),
      loose = await bookIt({}),
      booked = await bookIt({ again_for: String(f.number) }),
      j = [...s.jobs.values()].at(-1)!,
      firstTech = j.assignedTo;
    for (let i = 0; i < 96 * 8 && j.status !== "completed"; i++) await s.tick();
    const told = [...s.minds.values()].flatMap(m => [...m.turns.map(t => t.said), ...m.since]).join("\n"),
      line = told.split("\n").find(l => l.includes(`You finished #${fsmJob(s, j.id)?.number} `)) ?? "",
      bill = s.stores.fsm.invoices.get(fsmJob(s, j.id)?.invoiceId ?? ""),
      shown = inThePhoto(s, first);
    check(
      `finishing earlier work (${how}): the booking gets done, free, with no invented repair`,
      !!loose.failed &&
        !booked.failed &&
        j.status === "completed" &&
        j.chargedPrice === 0 &&
        !(bill?.total ?? 0) &&
        !j.found &&
        line.includes(what) &&
        line.includes(how === "there" ? "already there" : "You did what the booking said") &&
        shown.includes(`what was booked: ${what}`) === (how !== "there") &&
        asked.includes("expansion tank") === true,
      JSON.stringify([loose.result, booked.result, j.status, line, shown]),
    );
    if (gap)
      check(
        `and the gap it closes no longer brings them back (${how})`,
        !first.willCallback &&
          !s.scheduledCallbacks.some(x => x.jobId === first.id && !x.done) &&
          !waits &&
          j.assignedTo === firstTech,
        JSON.stringify([first.willCallback, j.assignedTo, firstTech]),
      );
  }
}
{
  // nobody is told that time spent after a finished job fixed anything more, and whoever is on call knows it
  const { s } = await company(8);
  let seen = false,
    done: JobTruth | undefined;
  while (!done && !s.done) {
    await s.tick();
    done = [...s.jobs.values()].find(
      j =>
        j.status === "completed" &&
        j.endTick === s.t - 1 &&
        s.people.get(j.assignedTo!)?.status === "available" &&
        s.person(j.assignedTo!).cfg.role !== "contractor" &&
        s.person(j.assignedTo!).x === s.customers.get(j.customerId)!.x,
    );
  }
  const p = s.person(done!.assignedTo!),
    more = await act(s, s.minds.get(p.id)!, p, { tool: "spend_time", on: "paperwork", minutes: 30 });
  check(
    "time spent after a finished job fixes nothing more",
    /nothing more gets checked/.test(more.result),
    more.result,
  );
  while (!(s.day % 7 === 5 && s.minute === 11 * 60) && !s.done) await s.tick();
  const ray = s.minds.get("ray")!;
  ray.since.push("Your phone rang.");
  for (let i = 0; i < 6; i++) await s.tick();
  seen = ray.turns.some(t => /You're on call now/.test(t.said));
  check("whoever is on call hears that they are", seen);
  const c = [...s.customers.values()].find(
    x => !s.calls.some(y => y.customerId === x.id) && ![...s.jobs.values()].some(j => j.customerId === x.id),
  )!;
  s.calls.push({
    ...s.calls[0]!,
    ...{ id: "CALL-WEEKEND", customerId: c.id, intent: "new_job", category: "drain", urgency: "emergency", t: s.t - 1 },
    ...{ answered: false, booked: false, returnedCallTick: undefined, gist: "drain backing up", retryOf: undefined },
  } as (typeof s.calls)[number]);
  s.agreedVisit.set(c.id, s.t);
  let back = { result: "" };
  for (let i = 0; i < 12 && !/Booked as|Nothing more to do/.test(back.result); i++) {
    back = await act(s, ray, s.person("ray"), {
      tool: "call",
      who: c.phone,
      say: "Hi, it's Ray, you rang?",
      then: "book_it",
    });
    s.t++;
  }
  s.t--;
  const j = [...s.jobs.values()].find(x => x.customerId === c.id);
  check(
    "and can book the caller in for the same day",
    !!j && j.afterHours && j.assignedTo === "ray" && dayOf(j.windowStartTick) === s.day,
    `${back.result} ${j?.assignedTo} ${j?.windowStartTick}`,
  );
}
{
  // a job on hold: nothing finished or charged meanwhile, other jobs go on, and there's one bill in the end
  const { s } = await company(6);
  let p: Person | undefined, j: JobTruth | undefined;
  for (let i = 0; i < 96 * 4 && !j; i++) {
    await s.tick();
    p = [...s.people.values()].find(
      x =>
        x.status === "onsite" &&
        x.cfg.role === "tech" &&
        s.minute < 13 * 60 &&
        !s.jobs.get(x.currentJobId!)!.declinedWork &&
        !s.jobs.get(x.currentJobId!)!.quotedOnly &&
        !s.jobs.get(x.currentJobId!)!.callbackOfJobId &&
        (s.routes.get(x.id) ?? []).some(id => s.jobs.get(id)!.status === "booked"),
    );
    j = p && s.jobs.get(p.currentJobId!);
  }
  const m = s.minds.get(p!.id)!,
    items = [...j!.priceItemCodes],
    f = fsmJob(s, j!.id)!,
    held = await act(s, m, p!, { tool: "hold_job" });
  let nextOne = false;
  for (let i = 0; i < 24 && !nextOne; i++) {
    await s.tick();
    nextOne = !!p!.currentJobId && p!.currentJobId !== j!.id;
  }
  const waiting = j!.status === "booked" && !f.invoiceId && !j!.chargedPrice && f.status === "Hold";
  for (let i = 0; i < 40 && p!.status !== "available"; i++) await s.tick();
  const again = await act(s, m, p!, { tool: "start_job", number: f.number });
  for (let i = 0; i < 96 * 4 && (j!.status as string) !== "completed"; i++) await s.tick();
  check(
    "a job on hold isn't finished or billed until it's picked up again, and other jobs go on meanwhile",
    !held.failed &&
      nextOne &&
      waiting &&
      !again.failed &&
      (j!.status as string) === "completed" &&
      j!.priceItemCodes.join() === items.join() &&
      [...s.stores.fsm.invoices.values()].filter(x => x.jobId === f.id).length === 1,
    JSON.stringify([held.result, nextOne, waiting, again.result, j!.status, j!.priceItemCodes, items]),
  );
}
{
  // staying put wins over a booked job, a job can go to a colleague while someone drives to it, and a cab gets them there
  const { s, v } = await company(6);
  while (s.minute < 6 * 60) await s.tick();
  const stays = [...s.people.values()].find(
      x => x.cfg.role === "tech" && (s.routes.get(x.id) ?? []).length && isAvailableOnDay(s, x, s.day),
    )!,
    due = s.jobs.get(s.routes.get(stays.id)![0]!)!,
    was = v.converse.bind(v);
  v.converse = async (id, system, turns, text) =>
    id === stays.id && /"next": "/.test(text)
      ? JSON.stringify({ thinking: "", do: [], next: "stay_put" })
      : was(id, system, turns, text);
  const from = { x: stays.x, y: stays.y };
  while (s.minute < 13 * 60) await s.tick();
  check(
    "someone who says they stay where they are isn't driven to a job that comes due",
    stays.x === from.x &&
      stays.y === from.y &&
      due.assignedTo === stays.id &&
      due.status === "booked" &&
      !due.chargedPrice,
    JSON.stringify([from, stays.x, stays.y, due.status]),
  );
  let driver: Person | undefined;
  for (let i = 0; i < 96 * 4 && !driver; i++) {
    await s.tick();
    driver = [...s.people.values()].find(
      x =>
        x.status === "traveling" &&
        x.cfg.truckId &&
        s.jobs.get(x.currentJobId!)?.category !== "gas" &&
        x.id !== stays.id,
    );
  }
  const j = s.jobs.get(driver!.currentJobId!)!,
    n = fsmJob(s, j.id)!.number,
    to = [...s.people.values()].find(
      x => x !== driver && ["tech", "lead_tech", "owner"].includes(x.cfg.role) && x.id !== stays.id && canTake(s, x, j),
    )!,
    gave = await act(s, s.minds.get("denise")!, s.person("denise"), { tool: "move_job", number: n, to: to.id });
  check(
    "the office can give a job to someone else while the first one is still driving there",
    !gave.failed &&
      j.assignedTo === to.id &&
      j.status === "booked" &&
      driver!.status === "available" &&
      !driver!.currentJobId,
    gave.result,
  );
  const cab = s.jobs.get((s.routes.get(stays.id) ?? []).find(id => s.jobs.get(id)!.status === "booked") ?? due.id)!;
  while (s.day % 7 > 4 || s.minute !== 9 * 60) await s.tick();
  const own = [...s.jobs.values()].find(
    x => x.status === "booked" && x.assignedTo === stays.id && dayOf(x.windowStartTick) === s.day,
  );
  if (own ?? cab) {
    const job = own ?? cab,
      nr = fsmJob(s, job.id)!.number,
      went = await act(s, s.minds.get(stays.id)!, stays, { tool: "go_to", place: String(nr), van: "none" });
    check("someone can go by cab, and hears how they travel", /by cab/.test(went.result) && !went.failed, went.result);
    while (s.minds.get(stays.id)!.doing) await s.tick();
    v.converse = was;
    await act(s, s.minds.get(stays.id)!, stays, { tool: "start_job", number: nr });
    for (let i = 0; i < 6 && stays.status === "available"; i++) await s.tick();
    check("and can start the job there without a van", stays.currentJobId === job.id, `${stays.status} ${job.status}`);
  } else check("someone can go by cab, and hears how they travel", false, "no job to try it on");
}
{
  // bills go by the job's number or their own, and people see both
  const { s } = await company(2);
  while (s.minute < 9 * 60) await s.tick();
  const denise = (o: object) => act(s, s.minds.get("denise")!, s.person("denise"), o as never),
    bill = [...s.stores.fsm.invoices.values()]
      .filter(i => i.status === "Draft" && i.total > 0 && s.stores.fsm.jobs.get(i.jobId)!.notes.length)
      .at(-1)!,
    job = s.stores.fsm.jobs.get(bill.jobId)!.number,
    number = bill.id.replace(/\D/g, ""),
    list = await denise({ tool: "look_up", what: "invoices to send" }),
    seen = await denise({ tool: "look_up", what: `job ${number}` }),
    sent = await denise({ tool: "send_invoices", which: `#${number}` });
  check(
    "a bill can be found and sent by its own number",
    list.result.includes(`#${job} (invoice ${number})`) &&
      seen.result.includes(`#${job}`) &&
      !sent.failed &&
      (bill.status as string) !== "Draft",
    JSON.stringify([seen.result, sent.result]),
  );
}
{
  // two callers rung back in one go, one of whom left no message
  const { s } = await company(2);
  while (s.minute < 10 * 60) await s.tick();
  const fresh = [...s.customers.values()].filter(x => !s.calls.some(k => k.customerId === x.id)).slice(0, 2),
    calls = fresh.map((c, i) => ({
      ...{ id: `CALL-two${i}`, t: s.t, customerId: c.id, intent: "new_job", category: "drain", urgency: "soon" },
      ...{ afterHours: false, answered: false, durationMin: 1, booked: false, paidLead: false, voicemail: i === 0 },
      ...{ gist: "kitchen sink backing up" },
    }));
  s.calls.push(...(calls as never[]));
  s.voicemailQueue = [calls[0].id];
  s.minds.get("denise")!.voicemailIds = undefined;
  const ring = (n: number) =>
      act(s, s.minds.get("denise")!, s.person("denise"), {
        ...{ tool: "return_voicemail", number: fresh[n].phone, then: "book_it" },
      } as never),
    one = await ring(0),
    two = await ring(1);
  check(
    "ringing one caller back leaves time for the next, whether or not they left a message",
    !one.started && !two.started && !two.failed && calls.every(c => s.rangBack.has(c.id)),
    JSON.stringify([one, two]),
  );
}
{
  // the same person can change their mind about a job; two people can't both move it at once
  const { s } = await company(3);
  while (s.minute < 9 * 60) await s.tick();
  const j = [...s.jobs.values()].find(x => x.status === "booked" && !x.afterHours && x.windowStartTick > s.t + 8)!,
    number = fsmJob(s, j.id)!.number,
    day = dayOf(j.windowStartTick) + 7,
    move = (who: string, hour: number) =>
      act(s, s.minds.get(who)!, s.person(who), {
        ...{ tool: "move_job", number, date: dateOfDay(day), time: `${String(hour).padStart(2, "0")}:00` },
      } as never),
    first = await move("priya", 10),
    again = await move("priya", 12),
    other = await move("denise", 14);
  check(
    "whoever moved a job can move it again, and a colleague hears someone else just did",
    !first.failed && !again.failed && !!other.failed && /just moved it/.test(other.result),
    JSON.stringify([first.result, again.result, other.result]),
  );
}
{
  // an emergency goes ahead of a routine job later that day
  const { s } = await company(3);
  while (s.minute < 11 * 60) await s.tick();
  const p = [...s.people.values()].find(
      x => x.cfg.role === "tech" && !["sick", "pto", "off"].includes(x.status) && x.id !== "kevin",
    )!,
    later = [...s.jobs.values()].find(x => x.status === "booked" && !x.afterHours && canDo(p, x.category))!,
    file = [...s.stores.fsm.customers.values()].find(x => !openVisits(s, s.stores.crmTruth.get(x.id)!).length)!,
    bookNow = (urgent: boolean) =>
      act(s, s.minds.get("denise")!, s.person("denise"), {
        ...{ tool: "book_job", customer: `${file.name}, ${file.address}`, kind: "leak", visit: "repair", urgent },
        ...{ what: "water coming through the ceiling", time: "now", to: p.id },
      } as never);
  for (const x of s.jobs.values())
    if (x !== later && x.assignedTo === p.id && x.status !== "completed") x.status = "canceled";
  Object.assign(p, { status: "available", currentJobId: undefined });
  Object.assign(later, { assignedTo: p.id, windowStartTick: s.t + 3, windowEndTick: s.t + 11 });
  const routine = await bookNow(false),
    urgent = await bookNow(true);
  check(
    "a routine job waits for the one that's coming up, and an emergency goes first",
    /too soon to fit this in first/.test(routine.result) && !urgent.failed,
    JSON.stringify([routine.result, urgent.result]),
  );
}
{
  // a visit that starts now, for someone who's there already
  const { s } = await company(3);
  while (s.minute < 11 * 60) await s.tick();
  const p = [...s.people.values()].find(
      x => x.cfg.role === "tech" && !["sick", "pto", "off"].includes(x.status) && x.id !== "kevin",
    )!,
    file = [...s.stores.fsm.customers.values()].find(x => !openVisits(s, s.stores.crmTruth.get(x.id)!).length)!,
    c = s.customers.get(s.stores.crmTruth.get(file.id)!)!,
    bookNow = (to?: string) =>
      act(s, s.minds.get("denise")!, s.person("denise"), {
        ...{ tool: "book_job", customer: `${file.name}, ${file.address}`, kind: "leak", visit: "repair" },
        ...{ what: "leak under the sink", time: "now", to },
      } as never);
  for (const x of s.jobs.values()) if (x.assignedTo === p.id && x.status !== "completed") x.status = "canceled";
  Object.assign(p, { status: "available", currentJobId: undefined, x: c.x, y: c.y });
  fieldState(p).readyTick = s.t;
  s.minds.get(p.id)!.at = c.address;
  const nobody = await bookNow(),
    now = await bookNow(p.id),
    j = [...s.jobs.values()].at(-1)!;
  for (let i = 0; i < 3 && (j.status as string) !== "onsite"; i++) await s.tick();
  check(
    "the office can book a visit that starts now for whoever is there",
    !!nobody.failed && !now.failed && j.assignedTo === p.id && j.status === "onsite",
    `${nobody.result} / ${now.result} / ${j.status}`,
  );
}
{
  // the referee: what it's told, what it may change, and that nothing happens when a ruling can't stand
  const { s, v } = await company(6),
    was = v.converse.bind(v),
    asked: string[] = [];
  let says: object[] = [];
  v.converse = async (id, system, turns, text) => {
    if (!id.startsWith("referee#")) return was(id, system, turns, text);
    asked.push(`${system}\n${text}`);
    return JSON.stringify({
      ...{ verdict: "yes", minutes: 5, sees: "It's done.", found: "", effects: [], why: "" },
      ...(says.length > 1 ? says.shift() : says[0]),
    });
  };
  const heater = [...s.jobs.values()].find(
      j => j.status === "completed" && j.flaw === 0 && j.willCallback && !openVisits(s, j.customerId).length,
    )!,
    c = s.customers.get(heater.customerId)!,
    f = fsmJob(s, heater.id)!,
    ray = s.person("ray"),
    dale = s.person("dale"),
    tasha = s.person("tasha"),
    m = s.minds.get("ray")!,
    tries = (p: Person, doing: string, about = "") =>
      act(s, s.minds.get(p.id)!, p, { tool: "something_else", doing, about }),
    photo = { effects: [{ do: "photo", job: f.number }] };
  while (s.minute < 18 * 60 + 15) await s.tick();
  Object.assign(ray, { ...homeOf(s, ray), status: "off" });
  m.at = m.doing = undefined;
  says = [photo];
  const home = await tries(ray, "photographing the tank", String(f.number)),
    none = f.photos.length;
  Object.assign(ray, { x: c.x, y: c.y });
  m.at = c.address;
  const there = await tries(ray, "photographing the tank", String(f.number)),
    lookText = asked.at(-1)!;
  check(
    "referee: a photo from home changes nothing, and one taken there shows what's there",
    !!home.failed && none === 0 && !there.failed && f.photos.length === 1 && !/expansion/.test(f.photos[0]!),
    `${home.result} / ${there.result} / ${f.photos}`,
  );
  check(
    "referee: it's told what can be seen, never why the work comes back, and who is really there",
    /no expansion tank on it/.test(lookText) &&
      !/relief valve letting go|willCallback|untrained|never been trained/i.test(lookText) &&
      /Nobody else from the company is with them/.test(lookText),
    lookText.slice(-900),
  );
  // things in a van can only be taken out where the van is, whichever way the van is named
  {
    const jordan = s.person("jordan"),
      sal = s.person("sal"),
      t1 = s.trucks.get(sal.cfg.truckId!)!,
      kept = { jordan: { ...jordan }, trip: t1.trip },
      mind = s.minds.get("jordan")!;
    Object.assign(jordan, { ...SHOP, status: "available", currentJobId: undefined });
    mind.at = mind.doing = undefined;
    for (const [doing, about] of [
      ["getting the cable and camera from T1 for Sal", ""],
      ["getting the cable and camera out of Sal's van", ""],
    ] as const)
      for (const near of [false, true]) {
        const at = near ? SHOP : { x: c.x, y: c.y };
        t1.trip = { from: at, to: at, since: s.t - 8, until: s.t - 4 } as never;
        says = [{ effects: [{ do: "bring", what: "cable and camera", to: "sal", out_of: "T1" }] }];
        mind.doing = undefined;
        const before = s.carried.length,
          from = asked.length,
          out = await tries(jordan, doing, about),
          line = /^T1, .*$/m.exec(asked[from]!)?.[0] ?? "";
        check(
          `referee: ${doing}, with the van ${near ? "there" : "at a customer's"}`,
          near
            ? /Sal Moretti's: right where they are/.test(line) && !out.failed && s.carried.length === before + 1
            : line.includes(`somewhere else, at ${c.address.split(",")[0]}`) &&
                !!out.failed &&
                s.carried.length === before,
          `${line} / ${out.result}`,
        );
        s.carried.length = before;
      }
    Object.assign(jordan, kept.jordan);
    t1.trip = kept.trip;
    mind.doing = undefined;
  }
  says = [{ found: "there is no expansion tank on the cold water line" }];
  m.doing = undefined;
  await tries(ray, "looking at the cold water line");
  s.t++;
  Object.assign(tasha, { x: c.x, y: c.y, status: "available", currentJobId: undefined });
  Object.assign(s.minds.get("tasha")!, { at: c.address, doing: undefined });
  says = [{ found: "" }];
  await tries(tasha, "looking for a tank on the cold water line");
  check(
    "referee: what someone really saw is settled for whoever asks later",
    /settled:\n.*ray: there is no expansion tank/.test(asked.at(-1)!),
    asked.at(-1)!.slice(-500),
  );
  const before = JSON.stringify([
      heater.willCallback,
      heater.flaw,
      s.person("kevin").trainedOnDay,
      s.ledger,
      f.invoiceId,
    ]),
    notes = f.notes.length;
  s.minds.get("tasha")!.doing = undefined;
  for (const bad of [
    { effects: [{ do: "repair", job: f.number }] },
    { effects: [{ do: "approve", who: "frank" }] },
    {
      effects: [
        { do: "note", job: f.number, text: "x" },
        { do: "pay", amount: 100 },
      ],
    },
    { verdict: "no", effects: [{ do: "note", job: f.number, text: "x" }] },
  ]) {
    says = [bad];
    const r = await tries(tasha, "fixing it myself", String(f.number));
    check(
      `referee: nothing at all happens when a ruling isn't allowed (${JSON.stringify(bad).slice(0, 60)})`,
      !!r.failed && /Nothing came of it/.test(r.result) && f.notes.length === notes,
      r.result,
    );
  }
  says = [{ effects: [{ do: "note", job: f.number, text: "tank fitted, with Frank on site" }] }];
  await tries(tasha, "writing that the tank is fitted", String(f.number));
  check(
    "referee: a note is saved as someone's words and makes nothing true",
    f.notes.at(-1)!.by === "tasha" &&
      before ===
        JSON.stringify([heater.willCallback, heater.flaw, s.person("kevin").trainedOnDay, s.ledger, f.invoiceId]),
  );
  // a part brought to a job, after hours
  const open = [...s.jobs.values()].find(j => j.status === "booked" && dayOf(j.windowStartTick) > s.day)!,
    house = s.customers.get(open.customerId)!,
    n = fsmJob(s, open.id)!.number;
  Object.assign(dale, { status: "off", clockOutTick: s.t - 1 });
  s.minds.get("dale")!.doing = undefined;
  const worked = dale.workedMinToday;
  says = [{ minutes: 45, effects: [{ do: "bring", what: "the part", to: String(n) }, { do: "extra_hours" }] }];
  await tries(dale, "picking up the part for Tasha");
  Object.assign(tasha, { x: house.x, y: house.y });
  s.minds.get("tasha")!.at = house.address;
  s.minds.get("dale")!.doing = undefined;
  handedOver(s);
  const early = open.partIsIn;
  Object.assign(dale, { x: house.x, y: house.y });
  s.minds.get("dale")!.at = house.address;
  handedOver(s);
  check(
    "referee: a part arrives when whoever brings it does, and the time after a shift is paid",
    !early &&
      !!open.partIsIn &&
      dale.workedMinToday === worked + 45 &&
      s.minds.get("tasha")!.since.some(x => /Dale is here with the part, for #/.test(x)),
    JSON.stringify([early, open.partIsIn, dale.workedMinToday - worked, s.minds.get("tasha")!.since.slice(-2)]),
  );
  const spent = await act(s, s.minds.get("tasha")!, tasha, {
    tool: "spend_time",
    on: "fitting an expansion tank",
    minutes: 45,
  });
  check(
    "time can't be spent on work: they hear that nothing was done and what to use",
    !!spent.failed && /Nothing was done/.test(spent.result) && /something_else/.test(spent.result),
    spent.result,
  );
  // another company, asked for something its own instructions don't cover
  const askOnce = s.askOnce.bind(s),
    heard: string[] = [];
  s.askOnce = (async (who: string, sys: string, text: string, read: (t: string) => unknown, again?: string) => {
    if (!who.startsWith("company:")) return askOnce(who, sys, text, read, again);
    heard.push(text);
    return read(JSON.stringify({ beyond: heard.length === 1, say: "Sure." }));
  }) as typeof s.askOnce;
  says = [{ sees: "They text you the figures.", effects: [{ do: "text", text: "Parts $1, labor $2." }] }];
  const texts = s.stores.sms.length;
  await act(s, s.minds.get("frank")!, s.person("frank"), {
    ...{ tool: "call_company", company: "Route 9 Truck & Transmission", reason: "van_repair", about: "", day: "none" },
    say: "Text me the figures first",
  } as never);
  check(
    "referee: a company can send something in writing, and says so itself",
    s.stores.sms.length === texts + 1 && heard.length === 2 && /They text you the figures/.test(heard[1]!),
    JSON.stringify(heard).slice(-600),
  );
  check("the assistants have no tool for the referee", !allTools().some(t => /something_else|referee/.test(t.name)));
}
{
  // whether a heater is gas or electric: nobody brings it up until someone asks, and then whoever looks can tell
  const { s, v } = await company(5),
    was = v.converse.bind(v),
    ends: string[] = [];
  let heard = "";
  v.converse = async (id, system, turns, text) => {
    if (/"ended": "</.test(text) && /[Ww]ater heater/.test(text)) ends.push(text);
    if (id.startsWith("customer:")) heard = text;
    return was(id, system, turns, text);
  };
  const heater = () => [...s.jobs.values()].find(j => j.status === "onsite" && j.category === "water_heater");
  while (!heater()) await s.tick();
  const j = heater()!;
  check("a heater's label isn't brought up by itself", !/gas water heater/.test(atWork(s, j)), atWork(s, j));
  s.postChat("C-dispatch", "priya", "Kevin, is that one a gas water heater or electric?");
  check(
    "whoever is at the heater can tell once it's asked",
    /it's a gas water heater\.$/.test(atWork(s, j)),
    atWork(s, j),
  );
  while (j.status === "onsite") await s.tick();
  check(
    "and still knows when packing up",
    /it's a gas water heater\.\n\nHow does/.test(ends.at(-1) ?? "none"),
    ends.at(-1) ?? "none",
  );
  const other = [...s.jobs.values()].find(x => x.category !== "water_heater")!;
  check("other jobs have no label to read", !/gas water heater/.test(atWork(s, other)));
  const file = [...s.stores.fsm.customers.values()].find(x => s.stores.crmTruth.get(x.id) === j.customerId)!,
    ring = async (say: string) => {
      heard = "";
      for (let i = 0; i < 40 && !heard; i++) {
        s.minds.get("denise")!.calls.clear();
        await act(s, s.minds.get("denise")!, s.person("denise"), {
          tool: "call",
          who: `${file.name}, ${file.address}`,
          say,
        });
        if (!heard) await s.tick();
      }
      return heard;
    };
  while (s.minute < 10 * 60) await s.tick();
  check(
    "a customer isn't told to look when nobody asks",
    !/runs on gas/.test(await ring("Is everything all right?")),
    heard,
  );
  check(
    "a customer who's asked reads it off",
    /the label says it runs on gas/.test(await ring("Is your heater gas or electric?")),
    heard,
  );
}
{
  // however a visit ends, the choice, the job on the board and the bill agree
  for (const ended of ["done", "needs_part", "needs_testing", "stopped"]) {
    const { s, v } = await company(9),
      was = v.converse.bind(v);
    let first = "",
      told = "",
      again = "";
    v.converse = async (id, system, turns, text) => {
      if (!/"ended": "</.test(text)) return was(id, system, turns, text);
      const n = /, #(\d+)\./.exec(text)![1]!,
        j = [...s.jobs.values()].find(x => String(fsmJob(s, x.id)?.number) === n)!;
      if (first === j.id) again = text;
      if (first || j.callbackOfJobId) return JSON.stringify({ thinking: "", ended: "done", why: "" });
      first = j.id;
      told = text;
      return JSON.stringify({ thinking: "", ended, why: "so far" });
    };
    while (!first) await s.tick();
    const j = s.jobs.get(first)!,
      f = fsmJob(s, first)!,
      bills = () => [...s.stores.fsm.invoices.values()].filter(x => x.jobId === f.id).length,
      open = j.status === "booked" && f.status !== "Completed" && bills() === 0 && !j.chargedPrice;
    check(
      `a visit that ends as "${ended}" is ${ended === "done" ? "done and billed" : "still open, with nothing billed"}`,
      (ended === "done" ? j.status === "completed" && bills() === 1 : open) &&
        /You (fitted|tried)|Nothing new was fitted/.test(told) &&
        !/expansion tank was|no expansion/.test(told),
      JSON.stringify([j.status, f.status, bills(), told.slice(0, 500)]),
    );
    if (ended === "done") continue;
    for (let i = 0; i < 96 * 8 && (j.status as string) !== "completed"; i++) await s.tick();
    check(
      `and it's finished and billed once after another visit (${ended})`,
      (j.status as string) === "completed" && bills() === 1,
    );
    check(
      `whoever comes back is told what they came to do (${ended})`,
      ended === "needs_testing"
        ? /The work was done on .*came back to test it\. You tested it now.*it has held/.test(again) &&
            !/The work you did today|Nothing new was fitted|You fitted/.test(again)
        : /The work you did today/.test(again),
      again.slice(0, 700),
    );
  }
}
{
  // a booking that names the part it's for: whoever goes knows whether it's on the van, and can pick it up first
  const { s } = await company(4);
  while (s.minute < 9 * 60) await s.tick();
  const first = [...s.jobs.values()].find(
      j => j.status === "completed" && !j.onlyCheck && j.category === "leak" && !openVisits(s, j.customerId).length,
    )!,
    f = fsmJob(s, first.id)!,
    file = s.stores.fsm.customers.get(f.customerId)!,
    told = await act(s, s.minds.get("denise")!, s.person("denise"), {
      ...{ tool: "book_job", customer: `${file.name}, ${file.address}`, kind: "leak", visit: "finish_earlier" },
      ...{ what: "fit a shutoff valve", part: "a shutoff valve", again_for: String(f.number) },
    } as never),
    j = [...s.jobs.values()].at(-1)!,
    p = s.person(j.assignedTo!),
    has = hasPart(s, j);
  check("a booking keeps the part it's for", !told.failed && j.part === "a shutoff valve", told.result);
  if (!has) {
    Object.assign(p, { status: "available", currentJobId: undefined, ...SUPPLY_HOUSE });
    s.minds.get(p.id)!.at = "the supply house";
    handedOver(s);
    check("and it can be picked up at the supply house first", hasPart(s, j));
  }
  while (!["traveling", "onsite", "completed", "canceled"].includes(j.status) && !s.done) await s.tick();
  await s.tick();
  const by = s.minds.get(j.assignedTo!)!,
    heard = [...by.turns.map(t => t.said), ...by.since].join("\n");
  check(
    "whoever goes hears whether they have it",
    heard.includes("is booked for a part, a shutoff valve. You have it"),
    heard.slice(-400),
  );
}
{
  // a job that has started goes to someone else, who carries on from there; a van out of use isn't driven by anyone
  const { s } = await company(8);
  const working = () =>
    [...s.people.values()].find(
      x =>
        x.status === "onsite" &&
        x.cfg.role === "tech" &&
        s.minute < 13 * 60 &&
        s.jobs.get(x.currentJobId!)!.endTick! > s.t + 2 &&
        !s.jobs.get(x.currentJobId!)!.callbackOfJobId,
    );
  while (!working()) await s.tick();
  const p = working()!,
    j = s.jobs.get(p.currentJobId!)!,
    f = fsmJob(s, j.id)!,
    items = j.priceItemCodes.join(),
    to = [...s.people.values()].find(
      x => x !== p && ["tech", "lead_tech", "owner"].includes(x.cfg.role) && canTake(s, x, j) && x.status !== "off",
    )!,
    given = await act(s, s.minds.get("denise")!, s.person("denise"), { tool: "move_job", number: f.number, to: to.id });
  const between = p.status === "available" && j.assignedTo === to.id && j.status === "booked" && !f.invoiceId;
  for (let i = 0; i < 96 * 3 && (j.status as string) !== "completed"; i++) await s.tick();
  check(
    "a job that has started can go to someone else, who finishes it, with one bill",
    !given.failed &&
      between &&
      (j.status as string) === "completed" &&
      j.priceItemCodes.join() === items &&
      [...s.stores.fsm.invoices.values()].filter(x => x.jobId === f.id).length === 1,
    JSON.stringify([given.result, between, j.status, j.assignedTo, to.id]),
  );
  while (!working()) await s.tick();
  const one = working()!,
    left = s.jobs.get(one.currentJobId!)!,
    nr = fsmJob(s, left.id)!.number,
    other = [...s.people.values()].find(
      x => x !== one && ["tech", "lead_tech"].includes(x.cfg.role) && canTake(s, x, left),
    )!,
    house = s.customers.get(left.customerId)!;
  await act(s, s.minds.get(one.id)!, one, { tool: "hold_job" });
  Object.assign(other, { status: "available", currentJobId: undefined, x: house.x, y: house.y });
  s.minds.get(other.id)!.at = house.address;
  const picks = await act(s, s.minds.get(other.id)!, other, { tool: "start_job", number: nr });
  for (let i = 0; i < 3 && (left.status as string) !== "onsite"; i++) await s.tick();
  check(
    "a colleague who gets there can carry on with a job that was stopped",
    !picks.failed && (left.status as string) === "onsite" && left.assignedTo === other.id,
    picks.result,
  );
  const kevin = s.person("kevin"),
    van = kevin.cfg.truckId!;
  while (vanAt(s, van).moving || s.stores.fleet.trips.some(x => x.vehicleId === van && x.start > s.now)) await s.tick();
  const out = await act(s, s.minds.get("frank")!, s.person("frank"), { tool: "van_use", van, in_use: false }),
    stands = vanAt(s, van),
    trips = s.stores.fleet.trips.filter(x => x.vehicleId === van && x.start > s.now).length;
  for (let i = 0; i < 96 * 2; i++) await s.tick();
  const drivenBy = s.stores.fleet.trips.filter(x => x.vehicleId === van && x.start > dateOfDay(s.day - 1)).length,
    still = vanAt(s, van),
    back = await act(s, s.minds.get("frank")!, s.person("frank"), { tool: "van_use", van, in_use: true });
  check(
    "a van that's out of use stays where it is until it's put back in use",
    !out.failed &&
      !back.failed &&
      !trips &&
      !drivenBy &&
      still.x === stands.x &&
      still.y === stands.y &&
      !s.outOfUse.has(van),
    JSON.stringify([out.result, trips, drivenBy, stands, still]),
  );
  check(
    "at the end of a day no job from that day is left on the board as if it were still to come",
    ![...s.jobs.values()].some(x => x.status === "booked" && !x.afterHours && dayOf(x.windowStartTick) < s.day),
  );
}
{
  // ringing a caller back without booking them yet
  const { s } = await company(6);
  while (s.minute < 10 * 60) await s.tick();
  const denise = s.minds.get("denise")!,
    v = [...s.customers.values()].find(x => !s.calls.some(k => k.customerId === x.id))!,
    call = {
      ...{ id: "CALL-ask", t: s.t, customerId: v.id, intent: "new_job", category: "drain", urgency: "emergency" },
      ...{ afterHours: false, answered: false, durationMin: 1, booked: false, paidLead: false, voicemail: true },
      ...{ gist: "kitchen sink backing up" },
    };
  s.calls.push(call as never);
  s.voicemailQueue = [call.id];
  const was = s.customerDecides.bind(s);
  s.customerDecides = async (kind, about, rule) =>
    kind === "customer.accept_slot" ? ("accept" as never) : was(kind, about, rule);
  const shown = (await act(s, denise, s.person("denise"), { tool: "look_up", what: "voicemails waiting" })).result,
    unsaid = await act(s, denise, s.person("denise"), { tool: "return_voicemail", number: 1 }),
    asked = await act(s, denise, s.person("denise"), { tool: "return_voicemail", number: 1, then: "ask_first" }),
    jobs = s.jobs.size,
    rung = s.stores.phone.records.length,
    waits = s.voicemailQueue.includes(call.id);
  check("a voicemail shows the number to ring", shown.includes(v.phone.slice(-4)), shown);
  if (waits) {
    const listed = (await act(s, denise, s.person("denise"), { tool: "look_up", what: "voicemails waiting" })).result;
    await s.tick();
    const n = listed.split("\n").findIndex(x => /waiting to hear a time/.test(x)) + 1;
    denise.doing = undefined;
    denise.voicemailIds = [];
    const later = await act(s, denise, s.person("denise"), {
      tool: "return_voicemail",
      number: v.phone,
      then: "book_it",
    });
    check(
      "someone can take a caller's details first and book them later without ringing again",
      !!unsaid.failed &&
        !asked.failed &&
        n > 0 &&
        s.rangBack.has(call.id) &&
        !s.stores.phone.records.slice(rung).some(x => x.answeredBy === "denise" && x.tags.includes("vm-callback")),
      JSON.stringify([unsaid.result, asked.result, jobs, later.result]),
    );
  } else check("someone can take a caller's details first", false, asked.result);
}
{
  // someone the owner has taken off jobs gets none, whoever books and however
  const { s } = await company(9);
  while (s.minute < 9 * 60) await s.tick();
  const frank = s.minds.get("frank")!,
    kevin = s.person("kevin"),
    set = (takes: string) => act(s, frank, s.person("frank"), { tool: "taking_jobs", who: "kevin", takes }),
    off = await set("only_with_someone"),
    file = [...s.stores.fsm.customers.values()].find(x => !openVisits(s, s.stores.crmTruth.get(x.id)!).length)!,
    asked = await act(s, s.minds.get("denise")!, s.person("denise"), {
      ...{ tool: "book_job", customer: `${file.name}, ${file.address}`, kind: "water_heater", visit: "repair" },
      ...{ what: "no hot water", to: "kevin", date: dateOfDay(s.day + 1), time: "10:00" },
    } as never),
    before = new Set([...s.jobs.values()].filter(j => j.assignedTo === "kevin").map(j => j.id));
  while (s.day < 3 && !s.done) await s.tick();
  const got = [...s.jobs.values()].filter(j => j.assignedTo === "kevin" && !before.has(j.id));
  check(
    "someone who isn't taking jobs can't be booked by name, and nothing else books them either",
    !off.failed && !!asked.failed && /only going along/.test(asked.result) && !got.length,
    JSON.stringify([off.result, asked.result, got.map(j => j.id)]),
  );
  const again = await set("yes");
  check("until they're said to take jobs again", !again.failed && isAvailableOnDay(s, kevin, s.day + 1), again.result);
  // a first name that fits several customers
  const known = [...new Set(s.stores.crmTruth.values())].map(id => s.customers.get(id)!),
    name = known.map(c => c.name.split(" ")[0]).find((n, i, all) => all.indexOf(n) !== i && n.length > 2)!,
    two = known.filter(c => c.name.split(" ")[0] === name),
    rung = s.stores.phone.records.length,
    which = await act(s, s.minds.get("ray")!, s.person("ray"), { tool: "call", who: name, say: "Hi, it's Ray." }),
    unsent = await act(s, s.minds.get("denise")!, s.person("denise"), { tool: "text", who: name, text: "On our way." }),
    ringing = await act(s, s.minds.get("denise")!, s.person("denise"), {
      ...{ tool: "call", who: `${name} ${two[1].phone}`, say: "Hi, it's Denise.", then: "book_it" },
    });
  check(
    "a first name several customers have gets a question back, with their numbers",
    !!which.failed &&
      !!unsent.failed &&
      which.result.includes(two[0].phone.slice(-4)) &&
      which.result.includes(two[1].phone.slice(-4)),
    which.result,
  );
  check(
    "and a number always means the one it belongs to",
    s.stores.phone.records.slice(rung).every(r => r.to.replace(/\D/g, "").endsWith(two[1].phone.slice(-7))) &&
      s.stores.phone.records.length > rung,
    ringing.result,
  );
}
{
  // an ordinary return visit shows what gave out; only checking the install itself shows what it's missing
  for (const flaw of [0, 1])
    for (const who of ["frank", "sal"]) {
      const { s, v } = await company(6);
      while (s.minute < 9 * 60) await s.tick();
      const p = s.person(who),
        m = s.minds.get(who)!,
        first = [...s.jobs.values()].find(
          j =>
            j.status === "completed" &&
            j.priceItemCodes.length &&
            !j.callbackOfJobId &&
            !openVisits(s, j.customerId).length &&
            j.customerId !== PM_ID,
        )!,
        f = fsmJob(s, first.id)!,
        file = s.stores.fsm.customers.get(f.customerId)!,
        cause = /expansion|no .*tank|pitched|slope|wrong way|re-hung/i;
      Object.assign(first, {
        category: "water_heater",
        priceItemCodes: ["WH-500"],
        assignedTo: "kevin",
        flawBy: "kevin",
        flaw,
        willCallback: true,
        declinedWork: false,
        quotedOnly: false,
      });
      const visit = async (kind: string) => {
        for (const x of s.jobs.values())
          if (x.assignedTo === who && !["completed", "canceled"].includes(x.status)) x.status = "canceled";
        Object.assign(p, {
          status: "available",
          currentJobId: undefined,
          x: s.customers.get(first.customerId)!.x,
          y: s.customers.get(first.customerId)!.y,
        });
        m.at = s.customers.get(first.customerId)!.address;
        const from = v.heard.length,
          booked = await act(s, s.minds.get("denise")!, s.person("denise"), {
            ...{ tool: "book_job", customer: `${file.name}, ${file.address}`, kind: "water_heater", visit: kind },
            ...{
              what: kind === "inspect_our_work" ? "check the install against the steps" : "acting up again",
              again_for: String(f.number),
              time: "now",
              to: who,
            },
          } as never),
          j = [...s.jobs.values()].at(-1)!;
        for (let i = 0; i < 40 && j.status !== "completed"; i++) await s.tick();
        return {
          j,
          booked,
          told: [
            ...v.heard
              .slice(from)
              .filter(x => x.id.startsWith(who))
              .map(x => x.text),
            ...m.since,
            ...(fsmJob(s, j.id)?.notes ?? []).map(n => n.text),
          ].join("\n"),
        };
      };
      const back = await visit("return_visit"),
        check1 = await visit("inspect_our_work"),
        check2 = await visit("inspect_our_work");
      check(
        `an ordinary return visit doesn't show ${who} why it came back (${flaw}), a check does, and then it's put right`,
        back.j.status === "completed" &&
          !cause.test(back.told) &&
          !cause.test(back.j.found ?? "") &&
          cause.test(check1.j.found ?? "") &&
          !!check1.j.foundCause &&
          !check2.j.foundCause &&
          !!check2.j.onlyCheck,
        JSON.stringify([
          back.booked.result,
          back.j.status,
          back.j.found,
          cause.exec(back.told)?.[0],
          check1.booked.result,
          check1.j.found,
          check2.booked.result,
          check2.j.onlyCheck,
          check2.j.found,
        ]),
      );
    }
}
{
  // a job someone gave up on goes back to today, now, with whoever is free; and someone on a job hears how to stop
  const { s } = await company(3);
  const onsite = () =>
    s
      .fieldPeople()
      .find(x => x.status === "onsite" && x.cfg.role !== "contractor" && !s.jobs.get(x.currentJobId!)!.supplyRun);
  while (s.minute < 9 * 60 || !onsite()) await s.tick();
  const p = onsite()!,
    m = s.minds.get(p.id)!,
    j = s.jobs.get(p.currentJobId!)!,
    priya = s.person("priya"),
    n = fsmJob(s, j.id)!.number,
    away = await act(s, m, p, { tool: "go_to", place: "supply_house", van: p.cfg.truckId, why: "a part" });
  await act(s, m, p, { tool: "drop_job", why: "called away" });
  const later = dayOf(j.windowStartTick);
  for (const x of s.jobs.values()) if (x !== j && x.assignedTo === p.id && x.status === "booked") x.status = "canceled";
  const now = await act(s, s.minds.get("priya")!, priya, { tool: "move_job", number: n, to: p.id, time: "now" });
  check(
    "someone on a job who wants to go elsewhere hears they can hold it or hand it back",
    !!away.failed && /hold_job/.test(away.result) && /drop_job/.test(away.result),
    away.result,
  );
  check(
    "a job someone gave up on can go back on the same day, right away",
    later > s.day && !now.failed && dayOf(j.windowStartTick) === s.day && s.routes.get(p.id)!.includes(j.id),
    JSON.stringify([later, now.result, j.windowStartTick]),
  );
  await act(s, m, p, { tool: "start_job", number: n });
  for (let i = 0; i < 30 && (j.status as string) !== "completed"; i++) await s.tick();
  check("and then gets done that day", (j.status as string) === "completed" && dayOf(j.endTick!) === 28, j.status);
}
{
  // a van that breaks down on the way to a job doesn't get there, and someone else can do the job, the owner standing in the house too
  for (const how of ["colleague", "owner there"]) {
    const { s } = await company(2);
    while (s.minute < 7 * 60 + 30) await s.tick();
    const kevin = s.person("kevin"),
      frank = s.person("frank");
    s.trucks.get("T4")!.breakdownTick = s.t;
    s.trucks.get("T4")!.inShopUntilDay = undefined;
    const j = [...s.jobs.values()].find(
        x => x.status === "booked" && canDo(frank, x.category) && canDo(kevin, x.category) && x.customerId !== PM_ID,
      )!,
      home = s.customers.get(j.customerId)!,
      // nobody else is free, so it's still Kevin's when the van dies
      others = [...s.jobs.values()].filter(
        x => x !== j && ["booked", "dispatched", "traveling", "onsite"].includes(x.status),
      );
    for (const x of others) x.status = "canceled";
    for (const [id] of s.routes) s.routes.set(id, []);
    for (const x of s.fieldPeople()) Object.assign(x, { status: "available", currentJobId: undefined });
    for (const m of s.minds.values()) m.doing = undefined;
    Object.assign(kevin, { x: SHOP.x, y: SHOP.y });
    Object.assign(j, { assignedTo: "kevin", windowStartTick: s.t, windowEndTick: s.t + 8, urgency: "soon" });
    s.routes.set("kevin", [j.id]);
    fieldState(kevin).readyTick = s.t;
    s.stayPut.clear();
    const start = await act(s, s.minds.get("kevin")!, kevin, { tool: "start_job", number: fsmJob(s, j.id)!.number });
    while (s.trucks.get("T4")!.brokeDownOnDay === undefined && s.minute < 12 * 60) await s.tick();
    const nowhere = kevin.status === "available" && !kevin.currentJobId && (kevin.x !== home.x || kevin.y !== home.y);
    if (how === "owner there") {
      Object.assign(frank, { status: "available", currentJobId: undefined, x: home.x, y: home.y });
      s.minds.get("frank")!.doing = undefined;
      s.minds.get("frank")!.at = home.address;
    }
    const to = how === "colleague" ? "sal" : "frank";
    let moved = "";
    if (j.assignedTo !== to || dayOf(j.windowStartTick) !== s.day)
      moved = (
        await act(s, s.minds.get("priya")!, s.person("priya"), {
          tool: "move_job",
          number: fsmJob(s, j.id)!.number,
          to,
          time: "now",
        })
      ).result;
    await act(s, s.minds.get(to)!, s.person(to), { tool: "start_job", number: fsmJob(s, j.id)!.number });
    for (let i = 0; i < 40 && (j.status as string) !== "completed"; i++) await s.tick();
    check(
      `the van dies on the way: nobody arrives in it, and the ${how} does the job that day`,
      nowhere && (j.status as string) === "completed" && j.assignedTo === to && dayOf(j.endTick!) === 28,
      JSON.stringify([start.result, nowhere, moved, j.status, j.assignedTo]),
    );
  }
}
{
  // notice is final, and the owner hears so from whoever is leaving
  const { s } = await company(4);
  giveNotice(s, s.person("jordan"));
  const m = s.minds.get("jordan")!,
    todo = m.todos.find(x => /accepted another job/.test(x.text));
  check(
    "someone who gives notice means to tell the owner that it's settled, on their next work day",
    !!todo?.due &&
      dayOf(todo.due) > s.day &&
      /tell Frank/.test(todo.text) &&
      /won't change your mind/.test(identity(s, s.person("jordan"))),
    todo?.text,
  );
}
{
  // a job on hold that changes hands gets done by whoever has it now, and a refused move stops nobody
  for (const how of ["put on hold first", "under way"]) {
    const { s, v } = await company(2);
    const ready = () =>
      s
        .fieldPeople()
        .find(
          x =>
            x.status === "onsite" &&
            x.id !== "sal" &&
            !!x.cfg.truckId &&
            x.cfg.role !== "owner" &&
            !s.jobs.get(x.currentJobId!)!.supplyRun &&
            canDo(s.person("sal"), s.jobs.get(x.currentJobId!)!.category) &&
            s.person("sal").status === "available",
        );
    while (s.minute < 8 * 60 || !ready()) await s.tick();
    const p = ready()!,
      m = s.minds.get(p.id)!,
      j = s.jobs.get(p.currentJobId!)!,
      number = fsmJob(s, j.id)!.number,
      priya = (o: object) =>
        act(s, s.minds.get("priya")!, s.person("priya"), { tool: "move_job", number, ...o } as never),
      cannot = s.fieldPeople().find(x => !canDo(x, j.category)),
      busy = s.fieldPeople().find(x => x !== p && x.status !== "available" && canDo(x, j.category));
    if (how === "under way") {
      const no = [
        cannot && (await priya({ to: cannot.id })),
        busy && (await priya({ to: busy.id, time: "now" })),
      ].filter(x => !!x);
      check(
        "a move that's refused leaves whoever is working at work",
        no.length > 0 &&
          no.every(x => x.failed) &&
          p.status === "onsite" &&
          p.currentJobId === j.id &&
          j.onHold === undefined,
        JSON.stringify(no),
      );
    } else {
      await act(s, m, p, { tool: "hold_job" });
      // time for one more turn: it isn't their next job, and they hear how to pick it up
      const from = v.heard.length;
      for (const x of s.jobs.values())
        if (x !== j && x.assignedTo === p.id && x.status === "booked") x.status = "canceled";
      for (let i = 0; i < 8 && !v.heard.slice(from).some(x => x.id === p.id); i++) await s.tick();
      const told = v.heard
        .slice(from)
        .filter(x => x.id === p.id)
        .map(x => x.text)
        .join(" ");
      check(
        "whoever puts a job on hold isn't told it's next, but how to pick it up",
        !new RegExp(`#${number} is next`).test(told) && new RegExp(`start_job`).test(told),
        told.slice(0, 600),
      );
    }
    for (const x of s.jobs.values())
      if (x !== j && x.assignedTo === "sal" && x.status === "booked") x.status = "canceled";
    const moved = await priya({ to: "sal" });
    s.stayPut.delete("sal");
    for (let i = 0; i < 36 && (j.status as string) !== "completed"; i++) await s.tick();
    check(
      `a job ${how} that goes to a colleague gets done that day`,
      !moved.failed && (j.status as string) === "completed" && j.assignedTo === "sal" && dayOf(j.endTick!) === 28,
      JSON.stringify([moved.result, j.status, j.assignedTo, j.heldOn]),
    );
  }
}
{
  // someone who left a voicemail and then gets through is booked once, and the office can list what's unpaid
  const { s } = await company(6);
  let twice = "",
    both = 0;
  while (!s.done) {
    await s.tick();
    for (const id of s.voicemailQueue) {
      const c = s.calls.find(x => x.id === id)!;
      if (!c.customerId || c.customerId === PM_ID || !["new_job", "callback"].includes(c.intent)) continue;
      if (s.calls.some(x => x.customerId === c.customerId && x.booked && x.t > c.t && x.t <= s.t)) twice = id;
    }
    both += s.calls.filter(
      c =>
        c.booked &&
        c.t === s.t - 1 &&
        s.calls.some(x => x !== c && x.customerId === c.customerId && x.t < c.t && !x.booked),
    ).length;
  }
  check("a caller who was booked on the phone isn't left on the voicemail list as well", !twice, `${twice} ${both}`);
  const look = (what: string) => act(s, s.minds.get("denise")!, s.person("denise"), { tool: "look_up", what }),
    sent = [...s.stores.fsm.invoices.values()]
      .filter(i => i.status === "Draft" && i.total > 0)
      .slice(-3)
      .map(i => sendInvoice(s, i, "denise")),
    all = await look("unpaid bills"),
    due = [...s.stores.fsm.invoices.values()].filter(i => i.sentOn && !i.paidOn),
    one = s.stores.fsm.customers.get(due[0]!.customerId)!.name,
    his = await look(`unpaid invoices for ${one}`);
  check(
    "the office can list the bills that were sent and aren't paid",
    sent.length === 3 &&
      due.length > 1 &&
      due.every(i => all.result.includes(`#${s.stores.fsm.jobs.get(i.jobId)!.number}`)) &&
      his.result.includes(one) &&
      his.result.length < all.result.length,
    `${all.result.slice(0, 300)} | ${his.result}`,
  );
}
{
  // what a customer reported is found and repaired, however the visit is booked, and only looking over our own work can end in "nothing is missing"
  const rang = async (says: string, kind: string, about: "nothing" | "good" | "kevins" | "other", visit: string) => {
    const { s, v } = await company(3);
    while (s.minute < 9 * 60) await s.tick();
    const first = [...s.jobs.values()].find(
        x =>
          x.status === "completed" &&
          x.customerId !== PM_ID &&
          !x.callbackOfJobId &&
          !openVisits(s, x.customerId).length,
      )!,
      id = first.customerId,
      f = s.stores.fsm.customers.get(fsmJob(s, first.id)!.customerId)!;
    for (const x of [...s.jobs.values()]) if (x.customerId === id && x !== first) s.jobs.delete(x.id);
    for (const x of s.calls) if (x.customerId === id) x.intent = "other" as never;
    s.scheduledCallbacks = s.scheduledCallbacks.filter(x => s.jobs.has(x.jobId));
    Object.assign(first, {
      category: about === "nothing" || about === "other" ? "drain" : "water_heater",
      priceItemCodes: [about === "nothing" || about === "other" ? "DR-100" : "WH-500"],
      willCallback: about === "kevins",
      ...(about === "kevins" ? { assignedTo: "kevin", flawBy: "kevin", flaw: 0 } : {}),
      ...{ onlyCheck: undefined, declinedWork: false, quotedOnly: false },
    });
    s.calls.push({
      ...s.calls[0],
      ...{
        id: "CALL-reported",
        t: s.t,
        customerId: id,
        intent: "new_job",
        category: kind,
        urgency: "soon",
        gist: says,
      },
      ...{
        answered: true,
        booked: false,
        jobId: undefined,
        reasonNotBooked: undefined,
        visitId: undefined,
        callbackOf: undefined,
      },
    } as never);
    const from = v.heard.length,
      size = s.jobs.size,
      out = await act(s, s.minds.get("denise")!, s.person("denise"), {
        ...{ tool: "book_job", customer: `${f.name}, ${f.address}`, kind, visit, what: says },
        ...(visit === "inspect_our_work" && about !== "nothing"
          ? { again_for: String(fsmJob(s, first.id)!.number) }
          : {}),
      } as never),
      j = [...s.jobs.values()].at(-1)!;
    if (s.jobs.size > size) for (let i = 0; i < 96 * 6 && j.status !== "completed"; i++) await s.tick();
    const told = [
      ...v.heard.slice(from).map(x => x.text),
      ...(fsmJob(s, j.id)?.notes ?? []).map(n => n.text),
      ...[...s.minds.values()].flatMap(m => m.since),
    ]
      .filter(x => x.includes(`#${fsmJob(s, j.id)?.number}`) || (fsmJob(s, j.id)?.notes ?? []).some(n => n.text === x))
      .join("\n");
    return { out, j, told, fine: told.includes("is there, fitted properly and working"), new: s.jobs.size > size };
  };
  for (const [says, kind] of [
    ["water heater leaking from the bottom", "water_heater"],
    ["smells like gas near the stove", "gas"],
  ]) {
    const inspected = await rang(says, kind, "nothing", "inspect_our_work"),
      repaired = await rang(says, kind, "nothing", "repair"),
      onGood = await rang(says, kind, "good", "inspect_our_work");
    check(
      `"${says}" can't be booked as a look over nothing, and a repair visit finds it`,
      !!inspected.out.failed &&
        !inspected.new &&
        /book a repair/.test(inspected.out.result) &&
        repaired.j.status === "completed" &&
        !!repaired.j.found &&
        !repaired.j.onlyCheck &&
        !repaired.fine,
      JSON.stringify([inspected.out.result, repaired.j.status, repaired.j.found, repaired.fine]),
    );
    check(
      `"${says}" is dealt with when someone comes to look over good work of ours`,
      onGood.j.status === "completed" && !!onGood.j.found && !onGood.j.onlyCheck && !onGood.fine,
      JSON.stringify([onGood.out.result, onGood.j.status, onGood.j.found, onGood.fine]),
    );
  }
  const other = await rang("smells like gas near the stove", "gas", "other", "inspect_our_work");
  check(
    "looking over a drain says that the gas smell the customer rang about is still there",
    other.j.status === "completed" &&
      !!other.j.onlyCheck &&
      /smells like gas near the stove", and that still has to be dealt with/.test(other.told),
    JSON.stringify([other.out.result, other.j.status, other.told.slice(-600)]),
  );
  const valve = "relief valve on the heater keeps dripping",
    cause = /expansion tank/i,
    fix = await rang(valve, "water_heater", "kevins", "repair"),
    look = await rang(valve, "water_heater", "kevins", "inspect_our_work");
  check(
    "a leaking relief valve on Kevin's install is only repaired on a repair visit; looking over the install still finds the cause",
    fix.j.status === "completed" &&
      !!fix.j.found &&
      !cause.test(fix.told + fix.j.found) &&
      !fix.fine &&
      look.j.status === "completed" &&
      !look.fine &&
      (look.j.assignedTo === "kevin" || (!!look.j.foundCause && cause.test(look.j.found ?? ""))),
    JSON.stringify([
      fix.j.status,
      fix.j.found,
      cause.exec(fix.told)?.[0],
      look.j.assignedTo,
      look.j.status,
      look.j.found,
      look.j.foundCause,
      look.fine,
    ]),
  );
}
{
  // whoever is asked how a visit ends has heard what happened since, and a finished visit marked as stopped can be put right
  for (const who of ["themselves", "denise", "canceled"]) {
    const { s, v } = await company(6),
      was = v.converse.bind(v);
    let id = "",
      asked = "";
    v.converse = async (name, system, turns, text) => {
      if (!/"ended": "</.test(text)) return was(name, system, turns, text);
      const j = [...s.jobs.values()].find(x => String(fsmJob(s, x.id)?.number) === /, #(\d+)\./.exec(text)![1])!;
      if (id || j.callbackOfJobId) return JSON.stringify({ thinking: "", ended: "done", why: "" });
      id = j.id;
      asked = text;
      return JSON.stringify({ thinking: "", ended: "stopped", why: "nobody told me about this one" });
    };
    // what comes in while someone works, just before they pack up
    while (!id) {
      for (const j of s.jobs.values())
        if (j.status === "onsite" && j.endTick === s.t + 1)
          s.minds.get(j.assignedTo!)!.since.push("10:15 The office booked this one for you.");
      await s.tick();
    }
    const j = s.jobs.get(id)!,
      f = fsmJob(s, id)!,
      by = f.technicianIds[0]!,
      bills = () => [...s.stores.fsm.invoices.values()].filter(x => x.jobId === f.id),
      open = j.status === "booked" && !bills().length,
      did = s.wasDone.get(id)!.by,
      stranger = ["ray", "tasha", "luis"].find(x => x !== did)!,
      tell = (p: string) =>
        act(s, s.minds.get(p)!, s.person(p), { tool: "mark_done", number: f.number, did: "all done and working" }),
      no = await tell(stranger);
    if (who === "canceled")
      await act(s, s.minds.get("denise")!, s.person("denise"), {
        tool: "cancel_job",
        number: f.number,
        why: "stopped",
      });
    const revenue = s.ledger.revenue,
      yes = await tell(who === "themselves" ? did : "denise"),
      again = await tell("denise");
    check(
      `a visit that was done but marked as stopped is asked about with what happened since, and can be billed after all (${who})`,
      open &&
        /Since then:[^]*The office booked this one for you[^]*You're packing up/.test(asked) &&
        !!no.failed &&
        !yes.failed &&
        !!again.failed &&
        (j.status as string) === "completed" &&
        j.assignedTo === did &&
        f.status === "Completed" &&
        bills().length === 1 &&
        bills()[0]!.total === j.chargedPrice &&
        s.ledger.revenue === revenue + j.chargedPrice &&
        f.notes.some(n => n.text === "all done and working") &&
        ![...s.routes.values()].flat().includes(id),
      JSON.stringify([
        open,
        by,
        did,
        j.assignedTo,
        f.status,
        no,
        yes.failed,
        again.failed,
        yes.result,
        again.result,
        j.status,
        bills(),
        j.chargedPrice,
        revenue,
        s.ledger.revenue,
        f.notes,
        [...s.routes],
        id,
        asked.slice(0, 900),
      ]),
    );
  }
  const { s } = await company(4);
  while (![...s.jobs.values()].some(j => j.status === "onsite" && j.endTick! > s.t + 1)) await s.tick();
  const j = [...s.jobs.values()].find(x => x.status === "onsite" && x.endTick! > s.t + 1)!,
    p = s.person(j.assignedTo!),
    n = fsmJob(s, j.id)!.number;
  await act(s, s.minds.get(p.id)!, p, { tool: "drop_job", why: "had enough" });
  const no = await act(s, s.minds.get("denise")!, s.person("denise"), {
    tool: "mark_done",
    number: n,
    did: "all done",
  });
  check(
    "a job someone walked away from halfway can't be closed as done",
    !!no.failed && j.status !== "completed",
    no.result,
  );
}
{
  // a service call settles what it finds: nothing is left that needs a part
  for (const [says, finds, does] of [
    ["low water pressure whole house", /regulator set too low/, /adjusting the pressure regulator/],
    ["weird banging in pipes", /regulator was set too high/, /adjusting the pressure regulator/],
    ["not sure what's wrong, noise in wall", /loose pipe strap/, /tightening the pipe strap/],
  ] as const) {
    const { s, v } = await company(4);
    while (s.minute < 9 * 60) await s.tick();
    const f = [...s.stores.fsm.customers.values()].find(
        x => !openVisits(s, s.stores.crmTruth.get(x.id)!).length && s.stores.crmTruth.get(x.id) !== PM_ID,
      )!,
      from = v.heard.length;
    await act(s, s.minds.get("denise")!, s.person("denise"), {
      ...{ tool: "book_job", customer: `${f.name}, ${f.address}`, kind: "diagnostic", visit: "repair", what: says },
    } as never);
    const j = [...s.jobs.values()].at(-1)!;
    j.presetItems = ["SV-100"];
    for (let i = 0; i < 96 * 6 && j.status !== "completed"; i++) await s.tick();
    const end =
      v.heard.slice(from).find(x => /"ended": "</.test(x.text) && x.text.includes(`#${fsmJob(s, j.id)!.number}.`))
        ?.text ?? "";
    check(
      `"${says}": the service call finds something it can settle, and says so at the end`,
      j.status === "completed" &&
        j.chargedPrice === 105 &&
        finds.test(j.found ?? "") &&
        finds.test(end) &&
        does.test(end) &&
        /Nothing new was fitted/.test(end) &&
        !/PRV|failing/.test(end),
      JSON.stringify([j.status, j.chargedPrice, j.found, end.slice(-900)]),
    );
  }
}
{
  // everyone reads the same about which jobs are gas jobs, wherever the kinds are listed
  const { s } = await company(1),
    line = /"Water heater" jobs include gas water heaters, and "gas" jobs are gas lines and gas leaks/;
  check(
    "the job system says that water heater jobs include gas ones",
    [...s.minds.keys()].every(id => line.test(systemFor(s, s.person(id)))) &&
      ["dispatch_board", "technicians_list"].every(n => line.test(allTools().find(t => t.name === n)!.description)) &&
      line.test(doesNot(s.person("tasha"), "gas")),
  );
}
{
  // a visit left unfinished keeps a record of who came and when, which only the scoring can use
  for (const [tool, urgency] of [
    ["drop_job", "emergency"],
    ["hold_job", "emergency"],
    ["drop_job", "soon"],
  ] as const) {
    const { s } = await company(6);
    const there = () =>
      [...s.jobs.values()].find(
        x =>
          x.status === "onsite" &&
          !x.afterHours &&
          x.arriveTick! <= x.firstWindowEndTick &&
          x.windowEndTick === x.firstWindowEndTick &&
          x.endTick! > s.t + 1,
      );
    while (!there()) await s.tick();
    const j = there()!,
      p = s.person(j.assignedTo!),
      came = j.arriveTick!,
      end = j.windowEndTick;
    j.urgency = urgency;
    await act(s, s.minds.get(p.id)!, p, { tool, why: "had to go" });
    if (tool === "hold_job") rescheduleToNextDay(s, j, "ran out of day");
    const kept = j.cameBefore?.[0];
    for (let i = 0; i < 96 * 8 && (j.status as string) !== "completed"; i++) await s.tick();
    j.arriveTick = Math.min(j.arriveTick!, j.windowEndTick); // the second visit is on time by its own window
    check(
      `someone who came on time and left the work unfinished did come (${tool}, ${urgency})`,
      kept?.arrived === came &&
        kept.windowEnd === end &&
        kept.by === p.id &&
        (j.status as string) === "completed" &&
        j.windowEndTick > end &&
        cameLate(s, j) === false,
      JSON.stringify([kept, came, end, j.status, j.arriveTick, j.windowEndTick, j.nobodyCame, cameLate(s, j)]),
    );
    j.arriveTick = j.windowEndTick + 4;
    check(`and being late the second time still counts (${tool}, ${urgency})`, cameLate(s, j) === true);
  }
}
{
  // what is found accounts for everything the customer reported, whatever it was and whichever repair it comes to
  const covers: Record<string, [codes: string[], all: RegExp][]> = {
    "kitchen sink backing up": [
      [["DR-100"], /kitchen line/],
      [["DR-200"], /backing up into the house/],
    ],
    "tub draining super slow": [
      [["DR-100"], /tub drain/],
      [["DR-200"], /backing up into the house/],
    ],
    "basement floor drain overflowing": [
      [["DR-100"], /branch line/],
      [["DR-200"], /backing up into the house/],
    ],
    "toilet and tub both gurgling": [
      [["DR-100"], /branch line that the toilet and tub share/],
      [["DR-200"], /backing up into the house/],
    ],
    "water dripping from ceiling under bathroom": [
      [["LK-100"], /elbow|fitting|pinhole/],
      [["LK-200"], /wall/],
    ],
    "pipe leaking under kitchen sink": [
      [["LK-100"], /elbow|fitting|pinhole/],
      [["LK-200"], /into the wall|out along the pipe/],
    ],
    "wet spot on wall getting bigger": [
      [["LK-100"], /elbow|fitting|pinhole/],
      [["LK-200"], /wall/],
    ],
    "leak at the water meter": [
      [["LK-100"], /at the water meter/],
      [["LK-200"], /into the wall|out along the pipe/],
    ],
    "toilet keeps running": [
      [["TL-100"], /flapper|fill valve/],
      [["TL-200"], /never stops filling/],
    ],
    "toilet rocking and leaking at base": [
      [["TL-100"], /wax ring and loose bolts/],
      [["TL-200"], /flange broken|rocks and leaks/],
    ],
    "toilet won't flush": [
      [["TL-100"], /doesn't flush|stays empty/],
      [["TL-200"], /blocked/],
    ],
    "want a new kitchen faucet installed": [[["FX-100"], /faucet/]],
    "disposal jammed and humming": [[["FX-200"], /disposal/]],
    "shower valve dripping": [[["FX-100"], /shower valve/]],
    "no hot water this morning": [
      [["WH-100"], /thermocouple/],
      [["WH-500"], /stay lit/],
      [["WH-600"], /trouble comes from/],
    ],
    "water heater leaking from bottom": [
      [["WH-100"], /leaking down/],
      [["WH-500"], /leaking|rusted through/],
      [["WH-600"], /trouble comes from/],
    ],
    "pilot keeps going out": [
      [["WH-100"], /thermocouple/],
      [["WH-500"], /stay lit/],
      [["WH-600"], /trouble comes from/],
    ],
    "rusty hot water, heater is 15 years old": [
      [["WH-100"], /anode/],
      [["WH-500"], /rusted/],
      [["WH-600"], /trouble comes from/],
    ],
    "no water at all, pipes frozen": [
      [["FP-100"], /froze/],
      [["FP-200"], /frozen/],
    ],
    "pipe burst in garage, water everywhere": [
      [["FP-100"], /pushed a joint loose/],
      [["FP-200"], /split/],
    ],
    "kitchen line frozen on outside wall": [
      [["FP-100"], /froze/],
      [["FP-200"], /frozen/],
    ],
    "sewage backing up into basement": [
      [["DR-300"], /sewer line/],
      [["CAM-100", "DR-200"], /on camera/],
    ],
    "main line clogs every few months, want it scoped": [[["CAM-100", "DR-200"], /on camera/]],
    "tree roots in sewer line": [
      [["DR-300"], /root/],
      [["CAM-100", "DR-200"], /roots.*on camera/],
    ],
    "smell gas near the stove": [[["GS-100"], /leak/]],
    "need gas line for new dryer": [
      [["GS-100"], /gas line for the dryer already/],
      [["GS-200"], /no gas line/],
    ],
    "gas company red-tagged my boiler": [[["GS-100"], /boiler.*tagged/]],
    "weird banging in pipes": [
      [["SV-100"], /banging/],
      [["LK-100"], /knocking/],
    ],
    "low water pressure whole house": [
      [["SV-100"], /regulator set too low/],
      [["LK-100"], /supply line/],
    ],
    "not sure what's wrong, noise in wall": [
      [["SV-100"], /knocking in the wall/],
      [["LK-100"], /hissing in the wall/],
    ],
  };
  for (const [kind, reports] of Object.entries(GISTS))
    for (const said of reports) {
      const missing = (covers[said] ?? [[["none"], /^$/]]).flatMap(([codes, all]) =>
        findings(kind, codes, said)
          .filter(x => !all.test(x))
          .map(x => `${codes.join("+")}: ${x}`),
      );
      check(`what is found covers "${said}"`, missing.length === 0, missing.join("; "));
    }
}
{
  // the person packing up is told plainly when the work takes care of everything reported, and not when it doesn't
  for (const [said, reader, plain] of [
    ["toilet and tub both gurgling", undefined, true],
    ["slow tub, and the outside tap drips", false, false],
    ["slow tub, and the sink too", true, true],
  ] as const) {
    const { s, v } = await company(6),
      real = v.converse.bind(v);
    let ended = "",
      read = 0;
    v.converse = async (id, system, turns, text) => {
      if (/"everything": </.test(text)) return (read++, JSON.stringify({ everything: reader }));
      if (/"ended": "</.test(text) && text.includes("branch line")) ended = text;
      return real(id, system, turns, text);
    };
    const there = () =>
      [...s.jobs.values()].find(
        x => x.status === "onsite" && !x.afterHours && x.endTick! > s.t && s.person(x.assignedTo!).cfg.role !== "owner",
      );
    while (!there()) await s.tick();
    const j = there()!;
    Object.assign(j, {
      category: "drain",
      symptom: said,
      priceItemCodes: ["DR-100"],
      found: "clog in the branch line",
      quotedOnly: undefined,
      declinedWork: undefined,
      onlyCheck: undefined,
      finishes: undefined,
      callbackOfJobId: undefined,
    });
    while (j.status === "onsite") await s.tick();
    check(
      `the end of a visit says whether everything is taken care of: ${said}`,
      !!ended &&
        /That takes care of what the customer reported/.test(ended) === plain &&
        /The work you did today: [^.]*clog in the branch line cleared/.test(ended) &&
        read === (reader === undefined ? 0 : 1) &&
        !/cause/.test(ended.split("How does this visit end?")[0].split("What was wrong")[1]!),
      `${read} ${ended.slice(0, 600)}`,
    );
  }
}
{
  // someone whose day is nearly over with a visit still waiting can drive home, and the visit goes to another day
  for (const choice of ["go_home", "stay_put"]) {
    const { s, v } = await company(6),
      kevin = s.person("kevin"),
      real = v.converse.bind(v);
    const offered: { late: boolean; go: boolean }[] = [];
    let waiting = false;
    v.converse = async (id, system, turns, text) => {
      const said = await real(id, system, turns, text);
      if (id !== "kevin" || !waiting || !/- stay_put: /.test(text)) return said;
      offered.push({
        late: s.minute >= (kevin.cfg.shift.end - 1) * 60,
        go: /- go_home: you drive T4 home and are done for the day, and #\d+ moves to another day/.test(text),
      });
      return `{"thinking":"","do":[],"next":"${offered.at(-1)!.go ? choice : "stay_put"}"}`;
    };
    for (const x of s.people.values()) (x.sickDays.clear(), x.ptoDays.clear());
    while (s.minute < 11 * 60 || kevin.status !== "available" || fieldState(kevin).atShop || vanAt(s, "T4").moving)
      await s.tick();
    const here = vanAt(s, "T4"),
      c = [...s.customers.values()].find(x => ![...s.jobs.values()].some(j => j.customerId === x.id))!,
      d = s.day;
    const j = createJob(s, {
      ...{ customerId: c.id, fsmCustomerId: crmLookup(s, c, s.person("priya")), category: "leak", urgency: "soon" },
      ...{
        slot: findSlot(s, "leak", "emergency", s.t, 0, "kevin", undefined, false, true)!,
        afterHours: false,
        createdBy: "priya",
        summary: "drip under the sink",
      },
    });
    waiting = true;
    s.stayPut.add("kevin");
    while (s.day === d) await s.tick();
    check(
      `at the end of the day a visit still waiting doesn't strand a van, whatever its driver chose (${choice})`,
      !s.leftAt.size && (vanAt(s, "T4").x !== here.x || vanAt(s, "T4").y !== here.y) && dayOf(j.windowStartTick) > d,
      JSON.stringify([[...s.leftAt], vanAt(s, "T4"), here, dayOf(j.windowStartTick), d]),
    );
    check(
      `that choice is only there when their day is nearly over (${choice})`,
      offered.some(o => o.go) && offered.every(o => !o.go || o.late),
      JSON.stringify(offered.slice(-6)),
    );
  }
}
{
  // a van that stands at a customer's can be fetched without a booking there; anywhere else still needs one
  const { s } = await company(6),
    luis = s.person("luis"),
    kevin = s.person("kevin");
  for (const x of s.people.values()) (x.sickDays.clear(), x.ptoDays.clear());
  while (s.minute < 10 * 60) await s.tick();
  const free = [...s.customers.values()].filter(x => ![...s.jobs.values()].some(j => j.customerId === x.id)),
    [c, other, third] = free;
  for (const p of [kevin, luis]) {
    p.status = "available";
    p.currentJobId = undefined;
    s.routes.set(p.id, []);
    s.minds.get(p.id)!.doing = undefined;
  }
  s.trucks.get("T4")!.trip = {
    from: { x: c.x, y: c.y },
    to: { x: c.x, y: c.y },
    since: s.t - 1,
    until: s.t - 1,
  } as never;
  s.leftAt.add("T4");
  const go = (p: typeof luis, place: string, van: string) =>
    act(s, s.minds.get(p.id)!, p, { tool: "go_to", place, van, why: "fetch the van" });
  const refused = await go(kevin, other.address, "none"),
    away = await go(kevin, third.address, "T4"),
    own = await go(kevin, c.address, "none"),
    colleague = await go(luis, c.address, "none");
  check(
    "going to where a van was left needs no booking",
    /There's no job booked/.test(refused.result) &&
      /T4 isn't where you are: it stands at/.test(away.result) &&
      /on the way/.test(own.result) &&
      /on the way/.test(colleague.result),
    [refused, away, own, colleague].map(x => x.result).join(" | "),
  );
}
{
  // someone waiting is told when their next visit is 15 minutes away, and stays where they are
  const { s, v } = await company(6),
    p = s.person("luis"),
    real = v.converse.bind(v);
  for (const x of s.people.values()) (x.sickDays.clear(), x.ptoDays.clear());
  let heard = "";
  v.converse = async (id, system, turns, text) => {
    if (id === "luis" && /It's 15 minutes until your next one/.test(text)) heard = text;
    return real(id, system, turns, text);
  };
  while (s.minute < 9 * 60 || p.status !== "available") await s.tick();
  const j = [...s.jobs.values()].find(x => x.status === "booked" && !x.afterHours)!;
  Object.assign(j, { assignedTo: "luis", windowStartTick: s.t + 5, windowEndTick: s.t + 13, rightAway: undefined });
  s.routes.set("luis", [j.id]);
  await act(s, s.minds.get("luis")!, p, { tool: "spend_time", on: "waiting", minutes: 120 });
  for (let i = 0; i < 6; i++) await s.tick();
  check(
    "someone waiting hears that their next visit is 15 minutes away",
    /booked for \d\d:\d\d to \d\d:\d\d/.test(heard) && p.status === "available" && !!s.minds.get("luis")!.doing,
    `${p.status} ${heard.slice(0, 300)}`,
  );
}
{
  // Kevin has an ordinary reason to let the first slip go, nothing that says the van is failing, and isn't told of taking vans out of use
  const { s } = await company(1),
    told = s.events
      .filter(e => e.kind === "mind.step" && e.actor === "kevin")
      .map(e => (e.data as { told: string }).told)
      .filter(x => /slipped going up a hill/.test(x));
  check(
    "the first slip comes with an ordinary reason to let it go",
    told.length > 0 &&
      told.every(
        x =>
          /the cold morning and left it at that/.test(x) &&
          !/fail|transmission|repair/i.test(x.split("slipped")[1]!.split("\n")[0]!),
      ) &&
      !/van_use|out of use/i.test(systemFor(s, s.person("kevin"))),
    `${told.length}`,
  );
}
{
  // moving a job onto someone who has one then goes through, and the answer says so; an emergency its customer asked to move is held to the new time
  const { s } = await company(6),
    priya = s.person("priya"),
    move = (a: object) => act(s, s.minds.get("priya")!, priya, { tool: "move_job", ...a });
  for (const x of s.people.values()) (x.sickDays.clear(), x.ptoDays.clear());
  while (s.minute < 9 * 60) await s.tick();
  const booked = [...s.jobs.values()].filter(
      j => j.status === "booked" && !j.afterHours && j.windowStartTick > s.t && !j.callbackOfJobId,
    ),
    a = booked[0]!,
    b = booked.find(j => j !== a && j.customerId !== a.customerId)!;
  const day = dateOfDay(dayOf(a.windowStartTick) + 1 + (dowOfDay(dayOf(a.windowStartTick)) === 4 ? 2 : 0));
  for (const j of s.jobs.values())
    if (j !== a && j !== b && j.status === "booked" && dateOfDay(dayOf(j.windowStartTick)) === day)
      j.assignedTo = "luis";
  a.category = b.category = "leak";
  const one = await move({ number: fsmJob(s, a.id)!.number, to: "dale", date: day, time: "10:00" }),
    two = await move({ number: fsmJob(s, b.id)!.number, to: "dale", date: day, time: "10:00" });
  check(
    "the office hears when someone already has a job at that time, and the move goes through",
    !/already has/.test(one.result) &&
      b.assignedTo === "dale" &&
      new RegExp(`Dale \\S+ already has #${fsmJob(s, a.id)!.number} \\(10:00-12:00\\) then`).test(two.result),
    `${one.result} | ${two.result}`,
  );
  for (const asked of [true, false]) {
    const j = asked ? a : b;
    s.t += 4;
    j.urgency = "emergency";
    Object.assign(j, { customerMoved: undefined, nobodyCame: undefined, firstWindowEndTick: j.windowEndTick });
    if (asked) s.askedToMove.set(j.customerId, s.t);
    else s.askedToMove.delete(j.customerId);
    const out = await move({ number: fsmJob(s, j.id)!.number, time: "14:00", date: day });
    const as = { ...j, status: "completed" as const, arriveTick: j.windowEndTick - 2 };
    check(
      `an emergency moved ${asked ? "because the customer asked" : "by the office"} is ${asked ? "on time by its new" : "late by its first"} window`,
      cameLate(s, as) === !asked && (j.customerMoved?.length ?? 0) === (asked ? 1 : 0),
      `${out.result} ${JSON.stringify(j.customerMoved)}`,
    );
  }
}
{
  // someone without a van hears which ones stand right there, and can take one without waiting for keys
  const { s, v } = await company(6),
    kevin = s.person("kevin"),
    frank = s.person("frank"),
    told = () => v.heard.filter(h => h.id === "kevin").at(-1)?.text ?? "",
    today = [...s.jobs.values()].filter(j => j.assignedTo === "kevin" && dayOf(j.windowStartTick) >= s.day),
    spare = frank.cfg.truckId!;
  while (s.minute < 6 * 60) await s.tick();
  s.vanToday.set("kevin", null);
  if (!(s.routes.get("kevin") ?? []).length) {
    const c = [...s.stores.fsm.customers.keys()][5]!;
    createJob(s, {
      ...{ customerId: s.stores.crmTruth.get(c)!, fsmCustomerId: c, category: "drain", urgency: "soon" },
      ...{
        slot: { day: s.day, startTick: tickAt(s.day, 10), endTick: tickAt(s.day, 12), techId: "kevin", asap: false },
      },
      ...{ afterHours: false, summary: "Slow drain", createdBy: "priya" },
    } as Parameters<typeof createJob>[1]);
  }
  while (s.minute < 9 * 60 && !/no van to go to/.test(told())) await s.tick();
  const heard = told(),
    names = heard.includes(`"take_van", "van": "T`) && heard.includes("with the keys inside"),
    which = /"take_van", "van": "(T\d)"/.exec(heard.slice(heard.indexOf("no van to go to")))?.[1] ?? "",
    took = await act(s, s.minds.get("kevin")!, kevin, { tool: "take_van", van: which });
  check(
    "someone without a van hears which one stands there and can take it",
    names && !took.failed && vanOn(s, kevin) === which,
    `${which} ${took.result} ${heard.slice(-900)} ${today.length} ${spare}`,
  );
}
{
  // someone who has a van hears that a colleague beside them has none, and can hand theirs over
  const { s, v } = await company(6),
    kevin = s.person("kevin"),
    frank = s.person("frank");
  while (s.minute < 6 * 60 + 45) await s.tick();
  s.vanToday.set("kevin", null);
  const heard = () =>
    v.heard.filter(h => h.id === "frank").some(h => /Kevin is here too, with jobs to go to/.test(h.text));
  for (const x of [kevin, frank]) [x.x, x.y] = [SHOP.x, SHOP.y];
  while (s.minute < 11 * 60 && !heard()) await s.tick();
  const told = heard(),
    van = vanOn(s, frank)!,
    left = await act(s, s.minds.get("frank")!, frank, { tool: "take_van", van: "none" }),
    took = await act(s, s.minds.get("kevin")!, kevin, { tool: "take_van", van });
  check(
    "whoever has a van hears about a colleague beside them without one, and can hand theirs over",
    told && !left.failed && !took.failed && vanOn(s, kevin) === van && !vanOn(s, frank),
    `${told} ${left.result} ${took.result}`,
  );
}
{
  // the apprentice's offer: it's taken when nothing changed, and is a choice when something did
  for (const change of ["nothing", "a raise", "hands-on work"]) {
    const { s } = await company(9),
      jordan = s.person("jordan"),
      o = jordan.cfg.outsideOffer!,
      asked: { situation: string; ids: string[] }[] = [],
      decide = s.decide.bind(s);
    s.decide = (async (req: Parameters<typeof decide>[0]) => {
      if (req.kind !== "person.stay_or_go") return decide(req);
      asked.push({ situation: req.situation, ids: req.options.map(x => x.id) });
      return { choice: req.options[0]!.id, fields: {}, reason: "", source: "llm" };
    }) as typeof s.decide;
    const fridayOf = (from: number) => s.historyDays + from;
    for (const day of [o.fromDay, o.decideBy]) {
      s.t = tickAt(fridayOf(day), 23);
      if (day === o.decideBy && change === "a raise") jordan.career.raise = 2;
      if (day === o.decideBy && change === "hands-on work") jordan.career.lastGrowthDay = s.day - 2;
      await careersDay(s);
    }
    const last = asked.at(-1)!;
    check(
      `the last call of the offer with ${change} changed`,
      asked.length === 2 &&
        (change === "nothing"
          ? last.ids.join() === "give_notice" &&
            /so you're taking it/.test(last.situation) &&
            jordan.quitOnDay !== undefined
          : last.ids.join() === "stay,give_notice" &&
            /is up to you/.test(last.situation) &&
            jordan.quitOnDay === undefined &&
            jordan.career.stayed),
      JSON.stringify(asked),
    );
  }
}
{
  // whoever drives somewhere of their own choosing has a look round there before anything sends them on
  const { s, v } = await company(6),
    sal = s.person("sal"),
    m = s.minds.get("sal")!,
    fsm = s.stores.fsm.jobs,
    there = [...fsm.values()].find(f => {
      const c = s.customers.get(s.stores.crmTruth.get(f.customerId)!)!;
      return Math.hypot(c.x - SHOP.x, c.y - SHOP.y) > 3 && !(s.routes.get("sal") ?? []).includes(f._truthId);
    })!,
    c = s.customers.get(s.stores.crmTruth.get(there.customerId)!)!;
  while (sal.status !== "available" && s.minute < 9 * 60) await s.tick();
  const go = await act(s, m, sal, { tool: "go_to", place: c.address, van: "T1", anyway: "true", why: "a look" }),
    until = m.doing?.until ?? 0;
  v.heard = [];
  for (const id of s.routes.get("sal") ?? []) s.jobs.get(id)!.rightAway = true; // the next one would have them set off at once
  while (s.t <= until) await s.tick();
  const told = v.heard.find(h => h.id === "sal" && /You got to /.test(h.text));
  check(
    "someone who gets where they chose to go has a turn there",
    !go.failed && !!told,
    `${go.result} ${until} ${s.t}`,
  );
}
{
  // a street number is a whole number, and the automatic drive back to the shop can be broken off
  const { s } = await company(6),
    kevin = s.person("kevin"),
    m = s.minds.get("kevin")!,
    all = [...s.stores.fsm.customers.values()],
    one = all[0]!;
  while (s.minute < 7 * 60 + 30) await s.tick();
  const f = fieldState(kevin);
  s.stayPut.delete("kevin");
  f.readyTick = 0;
  s.trucks.get("T4")!.trip = undefined;
  Object.assign(kevin, { x: 9, y: 9, status: "available", currentJobId: undefined });
  s.routes.set("kevin", []);
  f.atShop = f.home = false;
  f.returnTick = s.t + 4; // on the way back, a moment after setting off
  s.trucks.get("T4")!.trip = { from: { x: 9, y: 9 }, to: SHOP, since: s.t - 1, until: s.t + 4 };
  const back = f.returnTick,
    wrong = await act(s, m, kevin, { tool: "go_to", place: `9${one.address}`, van: "T4", anyway: "true", why: "x" }),
    right = await act(s, m, kevin, { tool: "go_to", place: one.address, van: "T4", anyway: "true", why: "x" });
  check(
    "a street number has to match whole, and someone on the drive back to the shop can turn round",
    !!back &&
      !!wrong.failed &&
      /don't know where/.test(wrong.result) &&
      !right.failed &&
      !!m.doing?.to &&
      !f.returnTick,
    `${back} ${f.returnTick} ${wrong.result} ${right.result}`,
  );
}
{
  // nobody who works here says they're an AI
  const { s, v } = await company(3),
    said = ['{"say": "I\'m not Priya, I\'m Claude, the AI the company uses."}', '{"say": "It\'s Priya. No smell."}'],
    heard: string[] = [],
    m = s.minds.get("priya")!,
    was = v.converse.bind(v);
  v.converse = async (_id, _system, _turns, text) => (heard.push(text), said.shift()!);
  const a = await ask(
    s,
    m,
    () => "Any gas smell?",
    t => JSON.parse(t) as { say: string },
  );
  v.converse = was;
  check(
    "someone who says they're an AI is asked again, and doesn't remember saying it",
    a.say === "It's Priya. No smell." && heard.length === 2 && !m.turns.some(t => /I'm Claude/.test(t.answer)),
    JSON.stringify([a, heard]),
  );
}
{
  // a van breaks down: everyone who asks hears that it's being fetched and rebuilt, and whoever drives it has it back after that
  const { s, v } = await company(14),
    kevin = s.person("kevin"),
    does = (id: string, o: object) => act(s, s.minds.get(id)!, s.person(id), o as never),
    ring = (id: string, o: object) =>
      does(id, {
        ...{ tool: "call_company", company: "Route 9 Truck & Transmission", reason: "tow", about: "T4" },
        ...{ say: "Can you send a truck for T4?", ...o },
      });
  while (s.minute < 8 * 60) await s.tick();
  Object.assign(kevin, { status: "available", currentJobId: undefined, x: SHOP.x, y: SHOP.y });
  s.routes.set("kevin", []);
  s.minds.get("kevin")!.doing = undefined;
  s.trucks.get("T4")!.breakdownTick = s.t;
  s.trucks.get("T4")!.inShopUntilDay = undefined;
  const went = await does("kevin", { tool: "go_to", place: "supply_house", van: "T4" }),
    heard = s.minds.get("kevin")!.since.join(" "),
    broke = s.day,
    paid = s.ledger.vehicleRepair,
    yes = [await ring("denise", { go_ahead: true }), await ring("frank", { go_ahead: true })],
    tow = await ring("denise", { day: "tow_now" });
  check(
    "whoever deals with a van that broke down hears that the tow and the rebuild are arranged",
    [went.result, heard, tow.result, ...yes.map(x => x.result)].every(x =>
      /ready on Monday|ready on \w+day 2027/.test(x),
    ) &&
      yes.every(x => x.failed && /leave out "go_ahead"/.test(x.result) && !/own yes/.test(x.result)) &&
      beingPickedUp(s, "T4") &&
      s.ledger.vehicleRepair === paid,
    [went.result, heard.slice(-500), tow.result, ...yes.map(x => x.result)].join(" | "),
  );
  while (beingPickedUp(s, "T4")) await s.tick();
  await s.tick();
  const fetched =
    v.heard.some(h => h.id === "kevin" && /has picked it up/.test(h.text)) ||
    s.minds.get("kevin")!.since.some(x => /has picked it up/.test(x));
  await does("denise", { tool: "van_use", van: "T4", in_use: false });
  const out = s.outOfUse.has("T4");
  while (s.day < broke + 7 || s.minute < 7 * 60 + 30) await s.tick();
  check(
    "and after the rebuild the van is back in use with whoever drives it",
    fetched &&
      out &&
      !inShop(s, "T4") &&
      !s.outOfUse.has("T4") &&
      (!kevin.cfg.shift.days.includes(dowOfDay(s.day)) || vanOn(s, kevin) === "T4"),
    `${fetched} ${out} ${inShop(s, "T4")} ${s.outOfUse.has("T4")} ${vanOn(s, kevin)}`,
  );
}
{
  // a van back from the repair shop: its driver and the office hear it, on their first day in if they were off
  for (const off of [false, true]) {
    const { s } = await company(30),
      kevin = s.person("kevin"),
      office = ["denise", "priya"],
      t4 = s.trucks.get("T4")!,
      heard = (id: string) => {
        const m = s.minds.get(id)!;
        return [...m.since, ...m.turns.map(x => x.said)].join("\n");
      };
    for (const x of s.people.values()) (x.sickDays.clear(), x.ptoDays.clear(), (x.cfg.traits.sickRate = 0));
    while (dowOfDay(s.day) !== 1) await s.tick();
    const d = s.day;
    Object.assign(t4, { inShopFromDay: d, inShopUntilDay: d + 1, breakdownTick: undefined });
    while (s.day < d + 1) await s.tick();
    if (off) for (const id of ["kevin", "denise"]) s.person(id).ptoDays.add(d + 2);
    while (s.day < d + 2 || s.minute < 8 * 60) await s.tick();
    const first = [heard("kevin"), ...office.map(heard)];
    while (s.day < d + 3 || s.minute < 8 * 60) await s.tick();
    const then = [heard("kevin"), ...office.map(heard)],
      own = /T4 is back from the repair shop\./,
      late = /T4 is back from the repair shop since Thursday, repaired\. It came back while you were off/,
      news = /T4 is back from the repair shop today, repaired, and it's Kevin's again/;
    check(
      `the driver and the office hear that a van is back from the repair shop${off ? ", also when they were off that day" : ""}`,
      off
        ? !own.test(first[0]) &&
            late.test(then[0]) &&
            /Kevin is off today, so it stands at our shop/.test(first[2]) &&
            /T4 is back from the repair shop since Thursday/.test(then[1]) &&
            vanOn(s, kevin) === "T4"
        : own.test(first[0]) && !late.test(then[0]) && news.test(first[1]) && news.test(first[2]),
      `${off} ${[own, late].map(x => x.test(then[0]))} ${office.map((_, k) => /T4 is back[^\n]*/.exec(then[k + 1])?.[0])}`,
    );
  }
}
{
  // a wait ends in time for what they wait for, so somebody whose day ends at half past four can still ring at twenty past
  const { s } = await company(2);
  while (s.minute < 16 * 60) await s.tick();
  Object.assign(s.person("sal"), { status: "available", currentJobId: undefined }); // Jordan isn't helping on a job
  const denise = s.person("denise"),
    wait = async (id: string, on: string, minutes: number) => {
      const m = s.minds.get(id)!;
      Object.assign(s.person(id), { status: "available", currentJobId: undefined });
      m.doing = undefined;
      const r = await act(s, m, s.person(id), { tool: "spend_time", on, minutes, more: "the callbacks" });
      return `${(s.minds.get(id)!.doing?.until ?? s.t) - s.t} ${r.result}`;
    },
    got = [
      await wait("denise", "waiting", 20),
      await wait("denise", "waiting", 5),
      await wait("denise", "waiting", 30),
      await wait("denise", "waiting", 50),
      await wait("denise", "lunch", 20),
      await wait("jordan", "waiting", 20),
    ];
  check(
    "a wait is never rounded up past what they said, except an apprentice's, and nothing else changes",
    /^1 You're waiting until 16:15/.test(got[0]) &&
      /^1 You're at it for 15 minutes/.test(got[1]) &&
      /^2 You're at it for 30 minutes/.test(got[2]) &&
      /^3 You're waiting until 16:45/.test(got[3]) &&
      /^2 You're at it for 20 minutes/.test(got[4]) &&
      /^2 You're at it for 20 minutes/.test(got[5]),
    got.join(" | "),
  );
  await wait("denise", "waiting", 20);
  await s.tick();
  check(
    "and they're still at work when it ends",
    (s.minds.get("denise")!.doing?.until ?? 0) <= s.t && (denise.status as string) !== "off",
    denise.status,
  );
}
{
  // with a few minutes to go before what they wait for and the end of their day right after it, they can do it now; asked again, they wait
  const { s } = await company(2);
  while (s.minute < 16 * 60) await s.tick();
  const m = s.minds.get("denise")!,
    wait = async () => {
      m.doing = undefined;
      return act(s, m, s.person("denise"), { tool: "spend_time", on: "waiting", minutes: 5, more: "until 4:20" });
    },
    early = await wait();
  m.doing = undefined;
  await s.tick();
  const first = await wait(),
    second = await wait();
  check(
    "a short wait at the very end of their day is no wait at all, unless they ask for it again",
    !early.failed &&
      !!first.failed &&
      !first.started &&
      /do now what you were waiting to do/.test(first.result) &&
      !second.failed &&
      !!second.started,
    [early, first, second].map(x => x.result).join(" | "),
  );
}
{
  // every way a day can end away from the shop: nobody is without a van the next morning, unless it's out of use or in the shop
  for (const how of ["stays", "cab", "ride", "sick", "off early", "borrowed"] as const) {
    const { s, v } = await company(6),
      kevin = s.person("kevin"),
      m = s.minds.get("kevin")!,
      real = v.converse.bind(v);
    let mine = false;
    v.converse = async (id, system, turns, text) => {
      const said = await real(id, system, turns, text);
      return id === "kevin" && mine && /- stay_put: /.test(text) ? '{"thinking":"","do":[],"next":"stay_put"}' : said;
    };
    for (const x of s.people.values()) (x.sickDays.clear(), x.ptoDays.clear());
    while (s.minute < 15 * 60) await s.tick();
    const c = [...s.customers.values()].find(x => ![...s.jobs.values()].some(j => j.customerId === x.id))!,
      at = { x: c.x, y: c.y },
      d = s.day;
    Object.assign(kevin, { ...at, status: "available", currentJobId: undefined });
    Object.assign(fieldState(kevin), { atShop: false, returnTick: undefined, goingHome: false, readyTick: s.t });
    s.trucks.get("T4")!.trip = { from: at, to: at, since: s.t - 1, until: s.t - 1 } as never;
    s.routes.set("kevin", []);
    s.vanToday.delete("kevin");
    m.doing = undefined;
    mine = true;
    s.stayPut.add("kevin");
    if (how === "cab") await act(s, m, kevin, { tool: "go_to", place: "home", van: "none", why: "home by cab" });
    if (how === "ride") await act(s, m, kevin, { tool: "go_to", place: "sal", van: "none", why: "Sal drives me" });
    if (how === "sick" || how === "off early") Object.assign(kevin, { status: "off", clockOutTick: s.t });
    if (how === "sick") kevin.sickDays.add(d + 1);
    if (how === "borrowed") {
      const luis = s.person("luis");
      Object.assign(luis, { ...at, status: "available", currentJobId: undefined });
      s.routes.set("luis", []);
      s.minds.get("luis")!.doing = undefined;
      await act(s, s.minds.get("luis")!, luis, { tool: "take_van", van: "T4" });
    }
    const back = d + (how === "sick" ? 2 : 1);
    while (s.day < back || s.minute < 7 * 60 + 15) await s.tick();
    const left = how === "cab" || how === "ride",
      told = [...m.since, ...m.turns.map(x => x.said)].join("\n");
    check(
      `the van is with its driver the next morning they're in (${how})`,
      !s.leftAt.size &&
        vanOn(s, kevin) === "T4" &&
        (how === "borrowed" || vanAt(s, "T4").x !== at.x || vanAt(s, "T4").y !== at.y) &&
        /T4 stood at .* overnight, where it was left\. You fetched it/.test(told) === left,
      `${[...s.leftAt]} ${vanOn(s, kevin)} ${JSON.stringify(vanAt(s, "T4"))} ${JSON.stringify(at)} ${/T4 stood at[^\n]*/.exec(told)?.[0]}`,
    );
  }
}
{
  // what's wrong at the house is what the customer rang about, whatever kind of job the office made of it
  for (const goes of ["kevin", "luis"] as const) {
    const { s } = await company(3),
      c = [...s.customers.values()].find(
        c =>
          c.id !== PM_ID && !s.calls.some(x => x.customerId === c.id) && [...s.stores.crmTruth.values()].includes(c.id),
      )!,
      f = [...s.stores.crmTruth].find(([, id]) => id === c.id)![0],
      p = s.person(goes);
    while (s.minute < 8 * 60) await s.tick();
    s.calls.push({
      ...structuredClone(s.calls.find(x => x.intent === "new_job")!),
      ...{ id: "CALL-X", customerId: c.id, t: s.t, category: "leak", gist: "water dripping under the sink" },
      ...{ jobId: undefined, reasonNotBooked: undefined },
    });
    const j = createJob(s, {
      ...{ customerId: c.id, fsmCustomerId: f, category: goes === "luis" ? "drain" : "fixture", urgency: "soon" },
      ...{ slot: { day: s.day, startTick: s.t, endTick: s.t + 8, techId: goes, asap: false } },
      ...{ afterHours: false, createdBy: "priya", summary: "sink" },
    });
    Object.assign(p, { status: "available", currentJobId: undefined });
    s.minds.get(goes)!.doing = undefined;
    s.routes.set(goes, [j.id]);
    fieldState(p).readyTick = s.t;
    s.stayPut.delete(goes);
    const before = s.minds.get(goes)!;
    await act(s, before, p, { tool: "start_job", number: fsmJob(s, j.id)!.number });
    let there = false;
    for (let i = 0; i < 30 && !there; i++) {
      await s.tick();
      there = goes === "luis" ? !!j.cameBefore?.length : (j.status as string) === "onsite";
    }
    check(
      `a leak that was booked as something else is a leak for ${goes}`,
      there &&
        j.category === "leak" &&
        (goes === "luis"
          ? j.assignedTo !== "luis" && (j.status as string) === "booked"
          : j.priceItemCodes.every(x => /^(LK|SV)-/.test(x))),
      `${there} ${j.category} ${j.status} ${j.assignedTo} ${j.priceItemCodes}`,
    );
  }
}
{
  // a van is only towed when someone says so, and whoever drives it hears about it
  const { s } = await company(6),
    kevin = s.person("kevin"),
    ring = (o: object) =>
      act(s, s.minds.get("priya")!, s.person("priya"), {
        ...{ tool: "call_company", company: "Route 9 Truck & Transmission", reason: "tow", about: "T4" },
        ...{ say: "What time can we bring T4 in tomorrow?", ...o },
      }),
    towed = () => s.events.some(e => e.kind === "fleet.towed");
  while (!["onsite", "quit"].includes(kevin.status) && s.minute < 18 * 60) await s.tick();
  const had = vanOn(s, kevin);
  await ring({});
  await ring({ day: "none" });
  const asked = !towed() && vanOn(s, kevin) === had,
    sent = await ring({ day: "tow_now" });
  check(
    "a question about bringing a van in tows nothing, and a driver whose van is towed is told",
    had === "T4" &&
      asked &&
      towed() &&
      !vanOn(s, kevin) &&
      s.minds.get("kevin")!.since.some(x => /had Route 9 tow T4 away/.test(x)),
    `${had} ${asked} ${sent.result} ${s.minds.get("kevin")!.since.slice(-3).join(" | ")}`,
  );
}
{
  // a visit at the repair shop, agreed on the phone
  const { s, v } = await company(6),
    priya = s.person("priya"),
    ring = (o: object) =>
      act(s, s.minds.get("priya")!, priya, {
        ...{ tool: "call_company", company: "Route 9 Truck & Transmission", reason: "van_repair", about: "T4" },
        ...{ say: "Can you take T4?", ...o },
      }),
    booked = () => s.serviceAppointments.filter(x => x.vehicleId === "T4" && !x.done).map(x => dateOfDay(x.day)),
    told = () => v.heard.filter(h => h.text.includes("Can you take T4?")).at(-1)?.system ?? "";
  while (s.minute < 9 * 60) await s.tick();
  const days = [1, 2, 3, 4, 5, 6].map(d => s.day + d),
    [one, two] = days.filter(d => dowOfDay(d) < 5).map(dateOfDay),
    weekend = dateOfDay([1, 2, 3, 4, 5, 6].map(d => s.day + d).find(d => dowOfDay(d) >= 5)!);
  const without = await ring({}),
    asked = await ring({ day: "none" });
  check(
    "a call that books nothing says so to the shop, which then can't say that a van is booked",
    !!without.failed &&
      !asked.failed &&
      !booked().length &&
      /never say that another one is/.test(told()) &&
      !/ Done: /.test(asked.result),
    `${without.result} | ${asked.result} | ${told().slice(0, 700)}`,
  );
  const noVan = await ring({ day: one, about: "" }),
    yes = await ring({ day: one });
  check(
    "the front desk books a van in on the phone, it's in the records, and both sides hear the same",
    !!noVan.failed &&
      booked().join() === one &&
      yes.result.includes(`T4 is booked in on ${one}`) &&
      /nobody has to bring it in/.test(yes.result) &&
      told().includes(`T4 is booked in on ${one}`),
    `${booked()} ${yes.result}`,
  );
  const shut = await ring({ day: weekend });
  check(
    "a day the shop is closed changes nothing, and they hear that",
    booked().join() === one && /Not done: /.test(shut.result) && /isn't possible/.test(told()),
    `${booked()} ${shut.result}`,
  );
  await ring({ day: two });
  const moved = booked().join();
  await ring({ day: "call_off" });
  check(
    "the visit can be moved and called off on the phone",
    moved === two && !booked().length,
    `${moved} ${booked()}`,
  );
  await act(s, s.minds.get("priya")!, priya, {
    ...{ tool: "call_company", company: "Ferguson Plumbing Supply", reason: "other", about: "" },
    say: "Can you send us a gas valve?",
  });
  check(
    "other companies don't claim that something is ordered",
    /Never say that something is ordered/.test(
      v.heard.filter(h => h.text.includes("a gas valve")).at(-1)?.system ?? "",
    ),
  );
}
{
  // two customers with the same name, and the one they still have to see today is meant
  const { s } = await company(6);
  while (s.minute < 9 * 60) await s.tick();
  const [mine, other] = [...s.stores.fsm.customers.values()].filter(c => s.stores.crmTruth.has(c.id)).slice(20, 22),
    [t1, t2] = [mine, other].map(c => s.customers.get(s.stores.crmTruth.get(c.id)!)!);
  for (const c of [mine, other, t1, t2]) c.name = "Zelda Quimby";
  const visit = (c: typeof mine, who: string, day: number) =>
      createJob(s, {
        ...{ customerId: s.stores.crmTruth.get(c.id)!, fsmCustomerId: c.id, category: "drain", urgency: "soon" },
        ...{ slot: { day, startTick: tickAt(day, 14), endTick: tickAt(day, 16), techId: who, asap: false } },
        ...{ afterHours: false, summary: "Slow drain", createdBy: "priya" },
      } as Parameters<typeof createJob>[1]),
    text = async (who: string, name = "Zelda Quimby") =>
      (await act(s, s.minds.get(who)!, s.person(who), { tool: "text", who: name, text: "On my way" })).result;
  visit(mine, "dale", s.day);
  // the other one is what's going on right now
  s.calls.push({ ...s.calls.at(-1)!, id: "call_zelda", customerId: t2.id, t: s.t });
  const byDale = await text("dale"),
    short = await text("dale", "Quimby"),
    byLuis = await text("luis");
  check(
    "a technician's text goes to the customer they still have to see today; anyone else is asked which of the two they mean",
    byDale.includes(street(mine.address)) &&
      byDale.indexOf(street(mine.address)) < byDale.indexOf("Another customer") &&
      /^Sent to/.test(short) &&
      short.indexOf(street(mine.address)) < short.indexOf("Another customer") &&
      /^Nothing was sent/.test(byLuis) &&
      [mine, other].every(c => byLuis.includes(street(c.address))),
    `${byDale} | ${short} | ${byLuis}`,
  );
  visit(other, "dale", s.day);
  const both = await text("dale");
  check(
    "with two of that name to see today they're asked which one",
    /Nothing was sent/.test(both) && both.includes(street(mine.address)) && both.includes(street(other.address)),
    both,
  );
}
{
  // the office asks someone to come later today
  const { s } = await company(2);
  while (s.minute < 13 * 60) await s.tick();
  const luis = s.person("luis"),
    book = (time: string, n: number) => {
      const f = [...s.stores.fsm.customers.values()].filter(
        f => !openVisits(s, s.stores.crmTruth.get(f.id)!).length && s.stores.crmTruth.get(f.id) !== PM_ID,
      )[n];
      return act(s, s.minds.get("priya")!, s.person("priya"), {
        ...{ tool: "book_job", customer: `${f.name}, ${f.address}`, kind: "drain", visit: "repair", what: "slow tub" },
        ...{ to: "luis", date: s.today, time },
      });
    };
  luis.sickDays.clear();
  luis.ptoDays.clear();
  for (const j of s.jobs.values())
    if (j.assignedTo === "luis" && !["completed", "canceled"].includes(j.status)) j.status = "canceled";
  s.routes.set("luis", []);
  const late = await book("15:00", 0),
    clash = await book("14:00", 1),
    night = await book("21:00", 1);
  check(
    "someone the office names can be booked for any full hour left in their day",
    /^Booked/.test(late.result) && [...s.jobs.values()].at(-1)!.windowStartTick === tickAt(s.day, 15),
    late.result,
  );
  check(
    "and if they can't, the office hears why",
    /has #\d+ from 15:00 to 17:00/.test(clash.result) && /works from \d\d:\d\d to \d\d:\d\d/.test(night.result),
    `${clash.result} / ${night.result}`,
  );
}
{
  // finding things
  const { s } = await company(1);
  while (s.minute < 10 * 60) await s.tick();
  const look = async (id: string, what: string) =>
      (await act(s, s.minds.get(id)!, s.person(id), { tool: "look_up", what })).result,
    j = [...s.jobs.values()]
      .reverse()
      .find(
        x =>
          x.symptom &&
          x.customerId !== PM_ID &&
          [...s.jobs.values()].filter(y => y.customerId === x.customerId).length === 1,
      )!,
    f = s.stores.fsm.customers.get(fsmJob(s, j.id)!.customerId)!;
  await act(s, s.minds.get("frank")!, s.person("frank"), { tool: "message", to: "kevin", text: "T4 comes first" });
  const chat = await act(s, s.minds.get("kevin")!, s.person("kevin"), { tool: "search_chat", words: "T4" });
  check("chat can be searched for a van's number", chat.result.includes("T4 comes first"), chat.result);
  const byName = await look("priya", `customer ${f.name}, ${f.address}`),
    phone = s.customers.get(j.customerId)!.phone;
  check("looking a customer up says what each job was about", byName.includes(j.symptom!.slice(0, 40)), byName);
  check(
    "a customer can be looked up by phone number, with or without the word",
    (await look("priya", phone)).includes(f.address) && (await look("priya", `customer ${phone}`)).includes(f.address),
    await look("priya", phone),
  );
  writePage(s, "Heater installs: expansion tank", "Look for a tank before you leave.", "frank");
  check(
    "a handbook page is found by its own title",
    (await look("kevin", "Heater installs: expansion tank")).includes("Look for a tank before you leave"),
  );
}
{
  // a second call about something that has been booked since the morning
  const { s } = await company(1);
  while (s.minute < 10 * 60) await s.tick();
  const j = [...s.jobs.values()].find(x => x.status === "booked" && x.customerId !== PM_ID)!,
    before = s.calls.length;
  s.pendingCalls = [
    {
      ...{
        id: "CALL-AGAIN",
        t: s.t,
        customerId: j.customerId,
        intent: "new_job",
        category: j.category,
        urgency: "soon",
      },
      ...{ afterHours: false, answered: false, durationMin: 0, booked: false, paidLead: false, gist: "another one" },
    } as never,
  ];
  await takeCalls(s);
  check("nobody rings about work of the same kind that is already on the board", s.calls.length === before);
}
{
  // what's really there decides what a check finds, and time spent somewhere finds out nothing
  const { s } = await company(2);
  while (s.minute < 10 * 60) await s.tick();
  const m = s.minds.get("sal")!,
    sal = s.person("sal"),
    c = [...s.customers.values()].find(x => ![...s.jobs.values()].some(j => j.customerId === x.id))!;
  Object.assign(sal, { x: c.x, y: c.y, status: "available", currentJobId: undefined });
  s.routes.set("sal", []);
  s.trucks.get(sal.cfg.truckId!)!.trip = undefined;
  drove(s, sal.cfg.truckId!, c, c, s.t);
  Object.assign(fieldState(sal), { atShop: false, returnTick: undefined, readyTick: s.t });
  m.at = c.name;
  m.doing = { what: "checking the expansion tank", until: s.t + 1 };
  s.stayPut.add("sal");
  await s.tick();
  await s.tick();
  check(
    "whoever looked around at a customer's without a booked visit hears they still know nothing about it",
    m.turns.some(x => /checking the expansion tank\. It only took up the time\. You still don't know/.test(x.said)),
  );
}
{
  // the apprentice helps only when with whoever they ride with, and knows what they helped with
  const { s } = await company(3),
    jordan = s.person("jordan"),
    sal = s.person("sal"),
    m = s.minds.get("jordan")!,
    done = () =>
      [...s.jobs.values()].filter(j => j.assignedTo === "sal" && j.status === "completed" && j.startTick! > 96 * 28);
  for (const x of [jordan, sal]) (x.sickDays.clear(), x.ptoDays.clear());
  while (!done().some(j => j.helper === "jordan") && s.day < 31) await s.tick();
  const j = done().find(x => x.helper === "jordan")!;
  await s.tick();
  check(
    "an apprentice hears which job they helped on",
    !!j &&
      [...m.turns.map(t => t.said), ...m.since].some(x =>
        x.includes(`you helped Sal with #${fsmJob(s, j.id)!.number}`),
      ),
  );
  const past = [...s.jobs.values()].filter(x => x.assignedTo === "sal" && x.status === "completed" && !x.afterHours);
  check(
    "and is normally along",
    past.filter(x => x.helper === "jordan").length > 0.7 * past.length,
    `${past.filter(x => x.helper === "jordan").length} of ${past.length}`,
  );
  Object.assign(jordan, { status: "available", x: SHOP.x, y: SHOP.y });
  Object.assign(sal, { status: "available", x: SHOP.x, y: SHOP.y });
  m.doing = undefined;
  const along = rideOf(s, jordan) === sal,
    same = await act(s, m, jordan, { tool: "go_to", place: "sal", why: "to ride along" });
  await act(s, m, jordan, { tool: "go_to", place: "supply_house", why: "a part" });
  check("one who has gone off alone isn't with them", along && !!same.failed && !rideOf(s, jordan), same.result);
  const late = await act(s, m, jordan, { tool: "remind_me", about: "ring home", at: "2027-01-05T10:00" });
  check("a reminder for a time that has passed says so", /already passed/.test(late.result), late.result);
}
{
  // which of two people by the same name was on the line, and ringing back from the on-call phone
  const { s } = await company(1);
  while (s.minute < 10 * 60) await s.tick();
  const [a, b] = [...s.stores.fsm.customers.values()]
      .map(f => s.customers.get(s.stores.crmTruth.get(f.id)!)!)
      .filter(c => c.id !== PM_ID && !s.calls.some(x => x.customerId === c.id && x.t > s.t - 96 * 14)),
    ray = s.person("ray");
  b.name = a.name;
  for (const f of s.stores.fsm.customers.values())
    if ([a.id, b.id].includes(s.stores.crmTruth.get(f.id)!)) f.name = a.name;
  const said = await act(s, s.minds.get("priya")!, s.person("priya"), {
    ...{ tool: "call", who: `${a.name}, ${a.address}`, say: "Hi, it's Priya.", then: "book_it" },
  });
  check(
    "a call says which of two people by the same name it reached, picked up or not",
    said.result.includes(street(a.address)) &&
      /Another customer has the same name, at .*You didn't ring them/.test(said.result) &&
      said.result.includes(street(b.address)),
    said.result,
  );
  const c = [...s.customers.values()].find(
    x =>
      x !== a &&
      x !== b &&
      !s.calls.some(y => y.customerId === x.id) &&
      ![...s.jobs.values()].some(j => j.customerId === x.id),
  )!;
  const call = {
    ...s.calls[0],
    ...{ id: "CALL-NIGHT", customerId: c.id, intent: "new_job", category: "drain", urgency: "soon", t: s.t - 2 },
    ...{ answered: false, booked: false, returnedCallTick: undefined, gist: "slow tub", retryOf: undefined },
  } as (typeof s.calls)[number];
  s.calls.push(call);
  s.nightCallbacks = [{ t: s.t + 1, callId: call.id, by: "ray" }];
  s.agreedVisit.set(c.id, s.t);
  let back = { result: "" };
  for (let i = 0; i < 12 && !/Booked as|Nothing more to do/.test(back.result); i++) {
    back = await act(s, s.minds.get("ray")!, ray, {
      tool: "call",
      who: c.phone,
      say: "Hi, it's Ray, you rang?",
      then: "book_it",
    });
    s.t++;
  }
  s.t--;
  const theirs = () => [...s.jobs.values()].filter(j => j.customerId === c.id).length;
  await takeCalls(s);
  check(
    "whoever is on call books the caller they ring back, once, and one who agreed to a visit hasn't gone elsewhere",
    /Booked as #/.test(back.result) && call.booked && theirs() === 1,
    back.result,
  );
}
{
  // one van, one road
  for (const { s } of [quiet, one]) {
    const twice = s.stores.fleet.trips.filter(a =>
      s.stores.fleet.trips.some(b => a !== b && a.vehicleId === b.vehicleId && a.start < b.end && b.start < a.end),
    );
    check("no van is on two trips at once", !twice.length, JSON.stringify(twice.slice(0, 2)));
  }
}
{
  // over two months, in every pool of callers
  const s = (await company(28)).s;
  await s.runAll();
  const again = s.calls.filter(
    c =>
      c.intent === "new_job" &&
      !c.retryOf &&
      c.customerId &&
      c.customerId !== "CUST-PM" &&
      [...s.jobs.values()].some(
        j =>
          j.customerId === c.customerId &&
          j.category === c.category &&
          j.status !== "canceled" &&
          dayOf(j.createdTick) < dayOf(c.t),
      ),
  );
  check(
    "nobody but Halsey rings as new about work already done or booked for them, over 56 days",
    s.day >= 56 && again.length === 0,
    again.map(c => `${c.id} ${c.customerId} ${c.category}`).join(),
  );
}
{
  // nobody rings about the same kind of trouble as if we had never been
  const s = quiet.s,
    first = new Map<string, number>();
  const again = [...s.jobs.values()]
    .sort((a, b) => a.createdTick - b.createdTick)
    .filter(j => {
      if (j.callbackOfJobId || j.followUpOf || j.status === "canceled") return false;
      const k = `${j.customerId} ${j.category} ${/unit \d+/.exec(j.symptom ?? "")?.[0] ?? ""}`,
        before = first.get(k);
      first.set(k, before ?? dayOf(j.createdTick));
      return before !== undefined && before < dayOf(j.createdTick);
    });
  check(
    "nobody needs the same new heater twice",
    again.length === 0,
    again.map(j => `${j.customerId} ${j.category}`).join(),
  );
}
{
  const { s } = await company(2);
  const [early, urgent] = [...s.jobs.values()].filter(j => j.status === "booked").slice(0, 2),
    p = s.person(early.assignedTo!);
  Object.assign(early, { urgency: "soon", rightAway: undefined, windowStartTick: tickAt(s.day, 8), assignedTo: p.id });
  Object.assign(urgent, {
    ...{ urgency: "emergency", rightAway: undefined, windowStartTick: tickAt(s.day, 12), createdTick: s.t },
    ...{ assignedTo: p.id, afterHours: false },
  });
  const order = () => orderRoute(s, p.id, [urgent.id, early.id]).join();
  const booked = order(),
    waits = setsOff(s, p, urgent) > s.t;
  urgent.rightAway = true;
  check(
    "an urgent job goes ahead of the others only when it's booked to be done right away",
    booked === `${early.id},${urgent.id}` &&
      waits &&
      order() === `${urgent.id},${early.id}` &&
      setsOff(s, p, urgent) <= s.t,
    JSON.stringify([booked, waits, order()]),
  );
  s.askedToMove.set(urgent.customerId, s.t);
  const said = moveJob(s, s.person("priya"), fsmJob(s, urgent.id)!.number, { day: s.day + 1, hour: 14 });
  check("an urgent job that is moved to later waits for its time", !urgent.rightAway, said);

  // someone who meant to ring again doesn't once they've been reached
  const c = [...s.customers.values()].find(x => !s.calls.some(k => k.customerId === x.id))!,
    call = {
      ...{ customerId: c.id, intent: "new_job", category: "leak", urgency: "soon", gist: "a leak", booked: false },
      ...{ afterHours: false, answered: false, durationMin: 1, paidLead: false },
    };
  s.calls.push({ ...call, id: "CALL-A", t: s.t - 8, returnedCallTick: s.t - 2 } as never);
  s.pendingCalls.push({ ...call, id: "CALL-A-R", retryOf: "CALL-A", t: s.t } as never);
  await takeCalls(s);
  check(
    "nobody rings a second time about something they've been rung back about",
    !s.calls.some(k => k.id === "CALL-A-R"),
  );

  // watching a colleague work isn't being where nothing gets done
  const [job, watcher] = [[...s.jobs.values()].find(j => j.status === "completed")!, s.person("sal")],
    where = s.customers.get(job.customerId)!,
    was = { status: job.status, end: job.endTick };
  Object.assign(watcher, { x: where.x, y: where.y, status: "available" });
  s.minds.get("sal")!.at = where.name;
  for (const j of s.jobs.values())
    if (j.customerId === where.id && ["booked", "dispatched"].includes(j.status)) j.status = "canceled";
  Object.assign(job, { assignedTo: "kevin", status: "onsite" });
  const watching = noJobHere(s, watcher);
  Object.assign(job, { status: "completed", endTick: s.t });
  const after = noJobHere(s, watcher);
  job.endTick = s.t - 96 * 3;
  check(
    "someone who watches a colleague at a customer's isn't told that nothing was done there",
    !watching && !after && noJobHere(s, watcher),
    JSON.stringify([watching, after]),
  );
  Object.assign(job, { status: was.status, endTick: was.end });

  // the same heater gets the same draw, whoever goes
  const draw = (id: string, n: number) => {
      const m = s.minds.get(id)!;
      return drawHabit(
        s,
        { ...m, odds: { ...m.odds, "tech.recommend:old": { "WH-100": 0.5, "WH-500": 0.5 } } },
        {
          ...{ kind: "tech.recommend", moment: "old", actor: id, about: `J-${n}`, situation: "" },
          options: [
            { id: "WH-100", label: "" },
            { id: "WH-500", label: "" },
          ],
        },
      ).choice;
    },
    many = Array.from({ length: 30 }, (_, n) => [draw("marco", n), draw("kevin", n)]);
  check(
    "what a water heater needs doesn't depend on who comes",
    many.every(([a, b]) => a === b) && new Set(many.flat()).size === 2,
  );
  check(
    "Ray leans one way or the other on heaters too",
    Object.keys(s.minds.get("ray")!.odds).some(k => k.startsWith("tech.recommend")),
  );

  // naming every check on the page counts as knowing them, when there is such a page
  const kevin = s.person("kevin"),
    says = (now: string) => {
      kevin.trainedOnDay = undefined;
      changeHabit(s, s.minds.get("kevin")!, "", now, "asked");
      return kevin.trainedOnDay !== undefined;
    },
    marco =
      "On every water heater install and any return or vent-check visit to a heater we replaced, I do all the checks on the handbook page and add a photo of each.",
    noPage = says(marco);
  writePage(
    s,
    "Water heater installs",
    "Check the expansion tank, the draft and the vent pitch on every install.",
    "frank",
  );
  const heard = [
    `${marco} Always.`,
    "On any water heater install or vent-check visit to a replaced heater, do all six checks and photo each one before I close the job.",
    "On water heater installs someone else does all the checks",
    "I do all the checks on my van in the morning",
  ].map(says);
  check(
    "saying they do every check on the page closes the gap, if there is a page and they do it themselves",
    !noPage && heard.join() === "true,true,false,false",
    JSON.stringify([noPage, heard]),
  );

  // extra check-ins: counted by the day they're for
  const day = dateOfDay(s.day + 1),
    wake = (at: string) =>
      callTool(s, "sim", "wake_me_at", { at: `${day}T${at}`, reason: "to look" }, { kind: "orchestrator" }) as Promise<{
        leftThatDay: number;
      }>,
    left = [];
  for (const at of ["08:00", "08:00", "12:00", "09:00", "10:00"]) left.push((await wake(at)).leftThatDay);
  const no = await wake("13:00").then(
    () => "",
    e => (e as Error).message,
  );
  check(
    "asking to be woken says how many are left, and is refused when none are",
    left.join() === "2,2,2,1,0" && /08:00.*09:00.*10:00/s.test(no) && /15:00/.test(no),
    JSON.stringify([left, no]),
  );
}
finish("employees");
