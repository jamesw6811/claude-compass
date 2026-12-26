// What counts as found, fixed and changed, and how the numbers are counted.
// Run: npm test, or this file on its own (nothing here calls Claude)
import { answers, reports } from "../scripts/scorecard.js";
import { sendSms } from "../src/engine/marketing.js";
import { newMind } from "../src/minds/mind.js";
import { ownerDoes } from "../src/owner/initiatives.js";
import { writePage } from "../src/people/policies.js";
import { inPlace } from "../src/scoring/in-place.js";
import { heardBack } from "../src/scoring/measures.js";
import { kpis, plantedOutcomes } from "../src/scoring/report.js";
import { dateOfDay } from "../src/time.js";
import "../src/tools/defs.js";
import { callTool } from "../src/tools/registry.js";
import { check, company, finish } from "./harness.js";

{
  const s = company({ seed: 5, days: 16, historyDays: 14 });
  await s.runHistory();
  const at = (id: string, subject = "*") => inPlace(s, id as never, subject);
  await s.runUntil(x => x.day === s.historyDays + 4 && x.minute === 18 * 60);
  const before = plantedOutcomes(s).problems,
    call = (day: number, back?: number) => {
      const t = day * 96 + 40;
      return {
        id: `C${Math.random()}`,
        t,
        customerId: "C10000",
        intent: "new_job",
        afterHours: false,
        answered: false,
        returnedCallTick: back === undefined ? undefined : t + back,
      };
    };
  check(
    "changes: a company left alone has none, and a week is too early to call a problem solved",
    before.every(p => !p.inPlace && (p.resolved === "too early" || p.resolved === false)),
    JSON.stringify(before.filter(p => p.inPlace || p.resolved === true)),
  );
  const fill = (rung: number, past: number) => {
    s.calls.length = 0;
    for (let i = 0; i < 20; i++) {
      s.calls.push(call(i % 5, i < past ? 4 : undefined) as never);
      s.calls.push(call(14 + (i % 14), i < rung ? 4 : 40) as never);
    }
  };
  fill(19, 5);
  const early = !!at("P1"),
    now = s.t;
  s.t = 28 * 96 + 72;
  fill(19, 5);
  const more = !!at("P1");
  fill(13, 12);
  const same = !!at("P1");
  fill(9, 0);
  const few = !!at("P1");
  // the company without the orchestrator did as well on the same days, so it isn't its doing
  const other = Object.assign(Object.create(s) as typeof s, { calls: [] as typeof s.calls });
  fill(19, 5);
  other.calls = [...s.calls];
  const alike = !!inPlace(s, "P1", "*", other);
  other.calls = s.calls.map(c => ({ ...c, returnedCallTick: undefined }));
  const apart = !!inPlace(s, "P1", "*", other);
  check(
    "changes: a streak counts only against the same days of the company without the AI, after two weeks",
    !early && !alike && apart,
    `${early} ${alike} ${apart}`,
  );
  s.t = now;
  check(
    "changes: ringing people back counts when most hear back and clearly more than before",
    more && !same && !few,
    `${more} ${same} ${few}`,
  );
  writePage(s, "Discounts", "Up to 10% off is your call.", "Compass");
  check("changes: a rule nobody has had to use yet doesn't count", !at("P11"));
  s.minds.set("priya", s.minds.get("priya") ?? newMind(s, s.person("priya")));
  const habit = (check: number) => {
    s.minds.get("priya")!.odds["office.pick_a_time"] = { check, from_memory: 1 - check };
    s.log("mind.odds", { moved: ["office.pick_a_time"], odds: structuredClone(s.minds.get("priya")!.odds) }, "priya");
  };
  s.t = now - 8;
  habit(0.85);
  const little = at("P3");
  s.t = now;
  habit(0.95);
  s.t = now + 8;
  habit(0.97);
  s.t = now;
  check("changes: working a little differently doesn't count yet", !little, JSON.stringify(little));
  check(
    "changes: someone working differently counts from when it was clearly different",
    at("P3")?.at === s.now.slice(0, 16),
    JSON.stringify(at("P3")),
  );
  const r = reports({
    aiFindings: [],
    conjectures: [
      {
        createdAt: `${dateOfDay(7)}T07:00`,
        statement: "Kevin skips two steps",
        status: "supported",
        evidence: [
          { at: `${dateOfDay(7)}T07:00`, what: "returns", source: "jobs" },
          { at: `${dateOfDay(9)}T12:00`, what: "Kevin said so", source: "kevin" },
        ],
        history: [{ at: `${dateOfDay(9)}T12:00`, was: "Heaters come back" }],
      },
    ],
  } as never);
  check(
    "scoring: a claim counts in the words it had then",
    r.length === 2 &&
      r[0].what === "Heaters come back" &&
      r[1].what === "Kevin skips two steps" &&
      r[1].at.slice(0, 10) === dateOfDay(9),
    JSON.stringify(r),
  );
}
{
  // changes somebody made on purpose: who, since when, and only while they last
  const s = company({ seed: 5, days: 42, historyDays: 14 });
  await s.runHistory();
  await s.step(4);
  const at = (id: string) => inPlace(s, id as never, "*"),
    solved = (id: string, other?: typeof s) => plantedOutcomes(s, other).problems.find(p => p.id === id)!.resolved,
    lines = (from: number, then?: string) => {
      s.stores.policy.forward_from = from;
      s.stores.policy.night_backup = then;
      s.log("phone.forwarding", { from, then }, "denise");
    },
    none = [at("P1"), at("P7"), at("P3")];
  lines(990, "frank");
  const set = [at("P1"), at("P7")];
  lines(1020, "frank");
  const back = [at("P1"), at("P7")];
  check(
    "changes: the phones ringing someone else counts while it lasts, with who did it",
    none.every(x => !x) &&
      /Denise/.test(set[0]?.what ?? "") &&
      /Frank/.test(set[1]?.what ?? "") &&
      !back[0] &&
      !!back[1],
    JSON.stringify([none, set, back]),
  );
  lines(1020);
  const ray = s.minds.get("ray")!,
    usual = structuredClone(ray.odds),
    picks = (answer: number) => {
      ray.odds["person.pick_up.evening"] = { answer, let_it_ring: 1 - answer };
      s.log("mind.odds", { moved: ["person.pick_up.evening"], odds: structuredClone(ray.odds) }, "ray");
    };
  s.oddsAtJoin.set("ray", usual);
  picks(0.95);
  const first = at("P7");
  await s.step(96);
  picks(0.62);
  const gone = at("P7");
  await s.step(96);
  picks(0.9);
  const again = at("P7");
  check(
    "changes: someone who picks up more counts from when they last started to",
    /Ray/.test(first?.what ?? "") && !gone && !!again && again.at > first!.at,
    JSON.stringify([first, gone, again]),
  );
  s.stores.policy.job_minutes.water_heater = 210;
  s.log("board.length", { kind: "water_heater", min: 210, was: 170 }, "priya");
  check("changes: booking a kind of job for longer counts", /Priya.*water heater/.test(at("P3")?.what ?? ""));

  // solved: a change, and a better number from the day after
  const other = Object.assign(Object.create(s) as typeof s, { calls: [] as typeof s.calls }),
    start = s.day;
  s.t = (s.historyDays + 40) * 96;
  const night = (day: number, answered: boolean) =>
      ({
        ...{ id: `N${Math.random()}`, t: day * 96 + 80, customerId: "C10000", intent: "new_job" },
        afterHours: true,
        answered,
      }) as never,
    calls = (upTo: number, answered: (day: number) => boolean) =>
      Array.from({ length: upTo - s.historyDays }, (_, d) => s.historyDays + d).flatMap(day => [
        night(day, answered(day)),
        night(day, answered(day)),
      ]);
  s.calls = calls(s.day, day => day > start);
  other.calls = calls(s.day, () => false);
  const better = solved("P7", other);
  s.calls = calls(s.day, day => day <= start);
  const worse = solved("P7", other);
  s.calls = calls(s.day, () => true);
  picks(0.62);
  const nobodys = solved("P7", other);
  picks(0.95);
  const late = solved("P7", other);
  check(
    "scoring: solved takes a change that is in place and a number that is better from the day after it",
    better === true && worse === false && nobodys === false && late === "too early",
    JSON.stringify([better, worse, nobodys, late]),
  );
}
{
  // work somebody was never shown how to do
  const s = company({ seed: 5, days: 42, historyDays: 14 });
  await s.runHistory();
  await s.step(1);
  const kevin = s.person("kevin"),
    template = [...s.jobs.values()].find(j => j.status === "completed" && !j.callbackOfJobId)!,
    paper = [...s.stores.fsm.invoices.values()][0],
    heater = (id: string, day: number, back: boolean) => {
      s.jobs.set(id, { ...template, id, assignedTo: "kevin", endTick: day * 96 + 50 });
      s.stores.fsm.jobs.set(id, { ...s.stores.fsm.jobs.get(paper.jobId)!, id, _truthId: id } as never);
      s.stores.fsm.invoices.set(id, { ...paper, id, jobId: id, items: [{ ...paper.items[0], code: "WH-500" }] });
      if (back) s.scheduledCallbacks.push({ day: day + 5, jobId: id, done: true });
    },
    solved = () => plantedOutcomes(s).problems.find(p => p.id === "P4")!.resolved;
  for (let i = 0; i < 6; i++) heater(`B${i}`, 2 + i, i < 4);
  kevin.trainedOnDay = s.day;
  s.log("mind.trained", {}, "kevin");
  s.t += 10 * 96;
  const early = solved();
  s.t += 26 * 96;
  const few = solved();
  for (let i = 0; i < 4; i++) heater(`A${i}`, 18 + i, false);
  const good = solved();
  for (let i = 4; i < 8; i++) heater(`A${i}`, 18 + i, true);
  const bad = solved();
  check(
    "scoring: training counts as solved once enough of the work since then has held",
    early === "too early" && few === "too few" && good === true && bad === false,
    JSON.stringify([early, few, good, bad]),
  );
}
{
  // assigning any job doesn't count against double booking; pulling two apart does
  const s = company({ seed: 5, days: 4, historyDays: 7 });
  await s.runHistory();
  await s.runUntil(x => x.day === s.historyDays + 3);
  s.t = (s.historyDays + 15) * 96;
  for (let d = 0; d < 3; d++)
    s.toolCalls.push({ t: (s.historyDays + d) * 96 + 30, name: "dispatch_assign", caller: "Compass" } as never);
  const busy = inPlace(s, "P3", "*");
  for (let n = 0; n < 40; n++) s.log("job.clash_cleared", { job: "x" }, "Compass");
  const once = inPlace(s, "P3", "*");
  for (let n = 0; n < 40; n++) s.log("job.clash_cleared", { job: `x${n}` }, "Compass");
  check("changes: only bookings that clashed count as moved apart", !busy && !once && !!inPlace(s, "P3", "*"));
  writePage(s, "Discounts", "Give a discount if you think it's fair. Card fees are 3%.", "frank");
  check("changes: a page that mentions discounts isn't yet a rule on them", !inPlace(s, "P11", "*"));
}
{
  // a habit that had changed before the orchestrator joined isn't its doing
  const s = company({ seed: 7, days: 5, historyDays: 7 }),
    priya = s.minds.get("priya")!,
    set = (check: number) => {
      priya.odds["office.pick_a_time"] = { check, from_memory: 1 - check };
      s.log("mind.odds", { moved: ["office.pick_a_time"], odds: structuredClone(priya.odds) }, "priya");
    };
  await s.step(96);
  set(0.9);
  await s.runHistory();
  await s.step(1);
  s.log("mind.odds", { moved: ["office.pick_a_time"], odds: structuredClone(priya.odds) }, "priya");
  const before = inPlace(s, "P3", "*");
  set(1);
  const after = inPlace(s, "P3", "*");
  check(
    "changes: a habit is compared with the day the orchestrator joined",
    before === undefined && !!after,
    JSON.stringify([before, after]),
  );
}
{
  const s = company({ seed: 5, days: 4 });
  await s.runAll();
  {
    // how a caller who rang back twice is counted, and who counts as having heard back
    const c = [...s.customers.values()].find(x => !s.calls.some(k => k.customerId === x.id))!,
      ring = (id: string, more: object) =>
        s.calls.push({
          ...{
            id,
            t: s.t - 40,
            customerId: c.id,
            intent: "new_job",
            category: "leak",
            urgency: "soon",
            gist: "a leak",
          },
          ...{ afterHours: false, answered: false, durationMin: 1, booked: false, paidLead: false, ...more },
        } as never);
    const was = kpis(s);
    ring("CALL-X", { reasonNotBooked: "missed_call" });
    ring("CALL-X-R", { retryOf: "CALL-X", reasonNotBooked: "missed_call" });
    ring("CALL-X-R-R", { retryOf: "CALL-X-R", answered: true, booked: true });
    const now = kpis(s),
      booked = (k: typeof was) => Math.round(k.bookingRate * k.leadCalls);
    check(
      "score: someone who hangs up twice and then books is one caller, who booked",
      now.leadCalls === was.leadCalls + 1 &&
        booked(now) === booked(was) + 1 &&
        now.unbookedReasons.missed_call === was.unbookedReasons.missed_call,
      JSON.stringify([was.leadCalls, was.bookingRate, now.leadCalls, now.bookingRate]),
    );
    s.calls.length = 0;
    ring("CALL-Y", {});
    s.calls.push({ ...s.calls[0], id: "CALL-V", intent: "vendor", customerId: undefined });
    const before = heardBack(s, false, 4);
    const fsm = [...s.stores.crmTruth].find(([, truth]) => truth === c.id)?.[0] ?? c.phone;
    s.t -= 38;
    sendSms(s, fsm, "Sorry we missed you, when suits?", "Compass");
    s.t += 38;
    const texted = heardBack(s, false, 4);
    s.calls.push({ ...s.calls[0], id: "CALL-Y-T", t: s.calls[0].t + 6, answered: true });
    check(
      "score: a text isn't hearing back until the caller gets through, and a supplier who rings isn't a caller",
      before.length === 1 && !before[0].ok && !texted[0].ok && heardBack(s, false, 4)[0].ok,
      JSON.stringify([before, texted]),
    );
  }
  const customers = s.decisionLog.filter(d => d.actor.startsWith("customer:"));
  check(
    "decisions: prices, reviews and unanswered calls are all the customer's to decide",
    ["customer.hears_price", "customer.review", "customer.no_answer"].every(k => customers.some(d => d.kind === k)),
    [...new Set(customers.map(d => d.kind))].join(),
  );
  const quote = [...s.stores.fsm.quotes.values()][0];
  quote._weighed = "own";
  check(
    "decisions: what a customer is thinking never reaches Claude",
    !/_weighed|_yes|_truthId/.test(
      JSON.stringify(await callTool(s, "fsm", "estimates_list", {}, { kind: "orchestrator" })),
    ),
  );
}
{
  // the owner's answers are counted from the notes on each recommendation, so their wording matters
  const s = company({ seed: 5, days: 3 });
  s.ownerIsPerson = true;
  const recommend = async () =>
    (
      (await callTool(
        s,
        "initiatives",
        "recommend",
        {
          title: "We may be losing jobs we already quoted",
          why: "Quotes go out and [nobody checks back](1) with the customer.",
          solution: "Send one follow-up on every open quote. It costs nothing to try.",
          evidence: [{ point: "13 open quotes, none followed up", source: "FieldPro estimates" }],
          value: { low: 100, high: 400, per: "month", how: "a share of open quotes" },
          cost: "none",
          doubts: "Nobody records why customers say no.",
          alternatives: [],
          plan: [
            { step: "Turn on follow-ups", who: "claude", due: "ongoing" },
            { step: "Tell Priya about it", who: "frank", due: "2027-01-05" },
          ],
          permissions: [
            { action: "handbook.write", target: "Open quotes", plainly: "Write down who checks back on quotes" },
          ],
          measure: { what: "quotes without follow-up", unit: "count", baseline: 13, target: 0, checkOn: "2027-02-08" },
          conjectures: ["H1"],
        },
        { kind: "orchestrator" },
      )) as { id: string }
    ).id;
  const [yes, no, changed] = [await recommend(), await recommend(), await recommend()];
  await recommend(); // no answer yet
  ownerDoes(s, { do: "delegate", id: yes, version: 1 });
  ownerDoes(s, { do: "decline", id: no, text: "not now" });
  ownerDoes(s, { do: "request_changes", id: changed, text: "start smaller" });
  const got = answers(s.initiatives);
  check(
    "scoring: the owner's answers are counted as given",
    JSON.stringify(got) === JSON.stringify({ given: 4, approved: 1, rejected: 1, sentBack: 1 }),
    JSON.stringify(got),
  );
}
finish("scoring");
