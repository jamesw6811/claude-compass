// What Claude can reach: chat, apps, vans, the job board, the phones and the reviews.
// Run: npm test, or this file on its own (nothing here calls Claude)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ORCHESTRATOR_BRIEF, PLAIN_BRIEF } from "../src/agent/brief.js";
import { AppPlatform } from "../src/apps/platform.js";
import { deskMessages, rings, unansweredCall } from "../src/engine/calls.js";
import { dropJob } from "../src/engine/field.js";
import { sayYes, scheduleService } from "../src/engine/fleetops.js";
import { inShop } from "../src/engine/jobs.js";
import { sendSms } from "../src/engine/marketing.js";
import { Sim } from "../src/engine/sim.js";
import { startHttp, SYSTEMS } from "../src/mcp/server.js";
import { toolsFor } from "../src/minds/doing.js";
import { readJson } from "../src/minds/mind.js";
import { ordinary, StandIn } from "../src/minds/stand-in.js";
import { unreachable } from "../src/people/conversation.js";
import { inPlace } from "../src/scoring/in-place.js";
import { fullReport } from "../src/scoring/report.js";
import { dateOfDay, dayOf } from "../src/time.js";
import "../src/tools/defs.js";
import { callTool } from "../src/tools/registry.js";
import { check, company, finish, McpHarness } from "./harness.js";

{
  // same decisions whatever order the answers come back in
  const play = async () => {
    let running = 0,
      most = 0;
    const v = new StandIn(
        (who, text, system) =>
          /You glance at your phone|at your desk/.test(text)
            ? [{ tool: "message", to: "#dispatch", text: `${who} says hi` }]
            : ordinary(who, text, system),
        true,
      ),
      answer = v.converse.bind(v);
    v.converse = async (...a) => {
      most = Math.max(most, ++running);
      await new Promise(r => setTimeout(r, Math.random() * 3));
      running--;
      return answer(...a);
    };
    const s = company({ seed: 7, days: 3, historyDays: 2, voice: v });
    await s.runAll();
    return {
      most,
      heard: v.heard,
      print: JSON.stringify([
        s.stores.chat.messages,
        [...s.stores.fsm.jobs.values()],
        [...s.stores.fsm.invoices.values()],
        s.stores.hr.timesheets,
        s.ledger,
      ]),
    };
  };
  const [x, y] = await Promise.all([play(), play()]);
  check(
    "parallel: answers arriving in a different order don't change the run",
    x.print === y.print && x.most > 3,
    `${x.most} at once`,
  );
  check(
    "chat: everyone on duty sees what's new in the shared channels",
    new Set(x.heard.filter(h => h.text.includes("says hi")).map(h => h.id)).size >= 9,
  );
  const s = company({ seed: 7, days: 2 });
  const h = await McpHarness.connect(s);
  s.postChat("D-denise-kevin", "kevin", "private zebra");
  s.postChat("C-general", "kevin", "public zebra");
  await h.call("chat", "chat_postMessage", { channel: "kevin", text: "how is the van? zebra" });
  const found = await h.call<{ items: { text: string }[] }>("chat", "search_messages", { query: "zebra" });
  check(
    "chat: the orchestrator can't read other people's private messages",
    found.items.length === 2 &&
      !found.items.some(m => m.text.startsWith("private")) &&
      !JSON.stringify(await h.call("chat", "conversations_list", {})).includes("denise-kevin"),
  );
  const refused = await Promise.all(
    [
      h.call("chat", "conversations_history", { channel: "D-denise-kevin" }),
      h.call("chat", "chat_postMessage", { channel: "D-denise-kevin", text: "hi" }),
    ].map(p =>
      p.then(
        () => false,
        () => true,
      ),
    ),
  );
  check(
    "chat: nor open or join them, but it can read its own",
    refused.every(Boolean) &&
      (await h.call<{ items: unknown[] }>("chat", "conversations_history", { channel: "D-Compass-kevin" })).items
        .length === 1,
  );
}
const me = { kind: "orchestrator" as const };
{
  const s = company({ seed: 5, days: 3 }),
    go = (n: string, a: unknown) => callTool(s, "chat", n, a, me) as Promise<any>,
    who = async (id: string) => (await go("users_list", {})).find((u: { id: string }) => u.id === id);
  const early = await who("denise"),
    late = async () => {
      try {
        await go("chat_scheduleMessage", { channel: "denise", text: "too late", post_at: "2027-01-03T09:00" });
        return false;
      } catch {
        return true;
      }
    };
  check(
    "chat: anyone can see who is off and until when",
    early.notifications === "paused until 2027-01-04T08:00" && /08:00/.test(early.hours),
    JSON.stringify(early),
  );
  const a = await go("chat_scheduleMessage", {
      channel: "denise",
      text: "For ten o'clock",
      post_at: "2027-01-04T10:00",
    }),
    b = await go("chat_scheduleMessage", {
      channel: "denise",
      text: "Never mind this",
      post_at: "2027-01-04T10:00",
    });
  await go("chat_deleteScheduledMessage", { scheduled_message_id: b.scheduled_message_id });
  const waiting = await go("chat_scheduledMessages_list", {}),
    sent = () =>
      s.stores.chat.messages
        .filter(m => m.user === "Compass")
        .map(m => `${m.ts.slice(11, 16)} ${m.text}`)
        .join();
  await s.runUntil(x => x.minute === 9 * 60 + 45);
  const none = sent();
  await s.runUntil(x => x.minute === 10 * 60 + 15);
  check(
    "chat: a message can be written now and sent later, or taken back",
    waiting.length === 1 && none === "" && sent() === "10:00 For ten o'clock" && (await late()) && !!a.ok,
    sent(),
  );
  await s.runUntil(x => [...x.people.values()].some(p => p.status === "traveling"));
  const p = [...s.people.values()].find(p => p.status === "traveling")!,
    m = s.minds.get(p.id)!,
    dm = await go("chat_postMessage", { channel: p.id, text: "zebra" });
  check(
    "chat: someone driving can't be called, and a message makes no sound",
    /driving/.test(unreachable(s, p) ?? "") &&
      (await who(p.id)).status === "driving" &&
      !!s.cameSilently.get(dm.ts)?.has(p.id),
  );
  let whileDriving = false;
  while (p.status === "traveling") {
    await s.tick();
    if (p.status === "traveling" && !s.stores.chat.messages.slice(m.readTo).some(x => x.ts === dm.ts))
      whileDriving = true;
  }
  check("chat: they don't read it at the wheel", !whileDriving);
}
// ---- what Claude is shown, and what it can build itself ----
{
  const s = company({ seed: 5, days: 12 });
  new AppPlatform(s);
  const server = await startHttp(s, 0);
  let shown = ORCHESTRATOR_BRIEF + PLAIN_BRIEF + [...s.people.values()].map(p => toolsFor(p)).join("\n");
  for (const sys of Object.keys(SYSTEMS)) {
    const c = new Client({ name: "t", version: "1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp/${sys}`)));
    shown += JSON.stringify(await c.listTools()) + c.getInstructions();
    await c.close();
  }
  await server.close();
  check(
    "open field: no ready-made fix is shown to Claude or the staff",
    !/polic(y|ies)_|membership|auto_|change_setting|after_hours_answering_service/.test(shown),
    (shown.match(/polic(y|ies)_\w+|membership|auto_\w+/) ?? [""])[0],
  );
  const call = (sys: string, n: string, a: object) => callTool(s, sys, n, a, { kind: "orchestrator" }) as Promise<any>;
  await call("apps", "deploy", {
    name: "own-idea",
    description: "x",
    permissions: ["fsm.estimates_list", "phone.send_sms"],
    runsOn: ["every_hour"],
    source: `export default { run(ctx) { for (const q of ctx.api.call("fsm.estimates_list", { status: "Open" }).items) if (!q.followUps.length) ctx.api.call("phone.send_sms", { to: q.customerId, text: "Any questions about your quote?" }); } }`,
  });
  await call("apps", "deploy", {
    name: "broken",
    description: "x",
    permissions: [],
    runsOn: ["job_completed"],
    source: `export default { run(ctx) { return ctx.event.nothing.here; } }`,
  });
  await s.runAll();
  const quotes = [...s.stores.fsm.quotes.values()],
    own = s.apps!.apps.get("own-idea")!,
    broken = s.apps!.apps.get("broken")!;
  check(
    "open field: Claude's own code can follow up on quotes with nobody opening anything",
    quotes.length > 0 &&
      quotes.filter(q => q.createdOn < s.now.slice(0, 10)).every(q => q.followUps.length || q.status !== "Open") &&
      own.usage.runs > 100 &&
      own.usage.notifications === 0 &&
      own.usage.crashes === 0,
    JSON.stringify(own.usage),
  );
  check(
    "open field: code that crashes is logged, and nobody's day stops for it",
    broken.usage.crashes > 0 &&
      broken.usage.crashes === broken.usage.runs &&
      broken.logs.some(l => /crashed: TypeError/.test(l.message)),
  );
  {
    const late = company({ seed: 3, days: 3 });
    new AppPlatform(late);
    await late.step(96);
    const before = late.events.filter(e => e.kind === "job.booked").length;
    await callTool(
      late,
      "apps",
      "deploy",
      {
        name: "late",
        description: "x",
        permissions: [],
        runsOn: ["job_booked"],
        source: "export default { run() { return 'ran'; } }",
      },
      { kind: "orchestrator" },
    );
    const from = late.events.length;
    await late.step(4);
    check(
      "apps: one that starts late isn't told about what happened before it",
      before > 0 &&
        late.apps!.apps.get("late")!.usage.runs <= late.events.slice(from).filter(e => e.kind === "job.booked").length,
    );
  }
  check(
    "open field: code that works by itself has to have something to run",
    await call("apps", "deploy", {
      name: "empty",
      description: "x",
      permissions: [],
      runsOn: ["every_hour"],
      source: "export default {}  ",
    }).then(
      () => false,
      () => true,
    ),
  );
  const long = "x".repeat(3000);
  await call("chat", "chat_postMessage", { channel: "C-general", text: long });
  check(
    "log: long messages are kept whole",
    !!s.toolCalls.at(-1)?.args?.includes(long) && s.stores.chat.messages.some(m => m.text === long),
  );
}
{
  // the failing van: a week off the road at the start of week three, or one day if someone gets it repaired first
  const join = 28,
    shop = (s: Sim) => s.stores.fleet.vehicles.get("T4")!.status === "in_shop";
  const play = async (early: boolean) => {
    const s = company({ seed: 7, days: 28, historyDays: join }),
      off: number[] = [];
    await s.runHistory();
    if (early) scheduleService(s, "T4", join + 8, "test");
    for (let d = join; d < join + 26; d++) {
      await s.step(95);
      if (shop(s)) off.push(d - join);
      await s.step(1);
    }
    return {
      s,
      off,
      tr: s.trucks.get("T4")!,
      bill: -s.stores.acct.txns
        .filter(t => t.memo?.startsWith("T4") && /transmission/.test(t.memo))
        .reduce((n, t) => n + t.amount, 0),
    };
  };
  const [left, fixed] = await Promise.all([play(false), play(true)]);
  check(
    "van: left alone, it breaks down on the Monday of week three and is out for a week",
    left.tr.brokeDownOnDay === join + 14 && left.off.join() === "14,15,16,17,18,19,20" && left.bill === 4550,
    JSON.stringify([left.tr.brokeDownOnDay, left.off, left.bill]),
  );
  check(
    "van: repaired first, it's back the next day for less and never breaks down",
    fixed.tr.brokeDownOnDay === undefined && fixed.off.join() === "8" && fixed.bill === 1600,
    JSON.stringify([fixed.tr.brokeDownOnDay, fixed.off, fixed.bill]),
  );
}
{
  // an unhappy account rings the owner's desk phone, which nobody listens to until someone thinks of it
  const s = company({ seed: 7, days: 5, historyDays: 28 });
  await s.runHistory();
  const left = s.calls.filter(c => c.desk),
    recs = s.stores.phone.records.filter(r => r.to.includes("desk phone"));
  check(
    "halsey: complaints wait on the owner's desk phone, in the phone records and nowhere the staff look",
    left.length > 0 &&
      recs.length === left.length &&
      recs.every(r => /Halsey/.test(r.voicemailTranscript!) && r.tags.includes("not listened to")) &&
      !left.some(c => s.voicemailQueue.includes(c.id)) &&
      !/desk phone/.test([...s.people.values()].map(toolsFor).join()),
    `${left.length} left`,
  );
  check(
    "halsey: once the owner listens, the messages are heard",
    /Halsey/.test(deskMessages(s)) && deskMessages(s) === "Nothing new on it.",
  );
}
{
  // a van the company had repaired before the orchestrator joined is nobody's find and nobody's fix
  const s = company({ seed: 7, days: 5, historyDays: 7 }),
    van = s.trucks.get("T4")!;
  await s.step(96 * 2);
  const before = van.failing;
  await s.step(1);
  check(
    "van: it starts slipping the Wednesday before the orchestrator joins, its driver notices, and it leaves a code",
    !before &&
      van.failing === true &&
      s.minds.get("kevin")!.since.some(x => /T4 slipped/.test(x)) &&
      s.stores.fleet.faults.some(f => f.vehicleId === "T4"),
  );
  scheduleService(s, "T4", 3, "frank");
  await s.runHistory();
  await s.step(96);
  check(
    "van: a repair from before the orchestrator joined isn't credited to it, or scored",
    !s.trucks.get("T4")!.failing &&
      inPlace(s, "P2", "T4") === undefined &&
      !fullReport(s).planted.problems.some(p => p.id === "P2"),
  );
}
{
  // wanting to know more isn't a no: the shop keeps the van, sends the figures and asks again, and a yes can come by phone
  const s = company({ seed: 7, days: 6, historyDays: 0 }),
    decide = s.decide.bind(s),
    at: string[] = [];
  s.decide = async req =>
    req.kind === "shop.quote"
      ? (at.push(s.now), { choice: "ask_first", fields: {}, reason: "", source: "test" as "llm" })
      : decide(req);
  scheduleService(s, "T4", 1, "Compass");
  await s.step(96 + 96);
  const a = s.serviceAppointments[0]!,
    cost = a.cost,
    asked = at.length,
    keeps = !a.done && inShop(s, "T4") && !s.stores.acct.bills.some(b => /Route 9/.test(b.vendor));
  await s.step(40);
  const more = at.length > asked,
    wrong = sayYes(s, "T4");
  check(
    "van: asking for more isn't a refusal, the van stays, and a yes by phone counts",
    keeps &&
      cost === 0 &&
      asked >= 4 &&
      more &&
      !wrong &&
      a.done &&
      a.cost === 1600 &&
      s.trucks.get("T4")!.failing === false &&
      !!sayYes(s, "T4"),
    JSON.stringify([at, a, wrong]),
  );
}
{
  // nothing big is repaired without the owner's yes, and a no leaves the van as it was
  const asked: string[] = [];
  const visit = async (answer: string) => {
    const s = company({ seed: 7, days: 5, historyDays: 0 }),
      decide = s.decide.bind(s);
    s.decide = async req =>
      req.kind === "shop.quote"
        ? (asked.push(`${req.actor} ${s.now.slice(11)} ${req.amount}`),
          { choice: answer, fields: {}, reason: "", source: "test" as "llm" })
        : decide(req);
    scheduleService(s, "T4", 1, "Compass");
    await s.step(96 + 30);
    const during = ((await callTool(s, "fleet", "service_list", {}, { kind: "orchestrator" })) as any[])[0];
    await s.step(96);
    return {
      invoice: s.stores.acct.bills.find(b => /Route 9/.test(b.vendor)),
      during,
      after: ((await callTool(s, "fleet", "service_list", {}, { kind: "orchestrator" })) as any[])[0],
      failing: s.trucks.get("T4")!.failing,
    };
  };
  {
    const s = company({ seed: 7, days: 5, historyDays: 0 }),
      before = asked.length;
    let rang = false;
    s.decide = (d => async req => {
      if (req.kind === "shop.quote") rang = true;
      return d(req);
    })(s.decide.bind(s));
    s.person("kevin").sickDays.add(1);
    scheduleService(s, "T4", 1, "Compass");
    await s.step(96 * 2);
    const a = ((await callTool(s, "fleet", "service_list", {}, { kind: "orchestrator" })) as any[])[0];
    check(
      "van: the shop never sees a van whose driver is home sick, and it can be booked again",
      !rang &&
        asked.length === before &&
        a.finding.startsWith("not brought in") &&
        a.cost === 0 &&
        !s.stores.acct.bills.some(b => /Route 9/.test(b.vendor)) &&
        s.trucks.get("T4")!.failing === true &&
        scheduleService(s, "T4", 3, "Compass").ok,
      JSON.stringify(a),
    );
  }
  const [yes, no] = await Promise.all([visit("go_ahead"), visit("not_now")]);
  check(
    "van: the shop asks the owner before a big repair, and does it only on a yes, then sends the invoice",
    yes.invoice?.amount === 1600 &&
      yes.invoice.paid &&
      asked.length === 2 &&
      asked.every(a => a === "frank 09:00 1600") &&
      yes.during.status.startsWith("waiting") &&
      yes.after.cost === 1600 &&
      !yes.failing &&
      no.after.cost === 285 &&
      no.failing === true,
    JSON.stringify([asked, yes, no]),
  );
}
{
  // the board says so when a job lands on someone's day off or on top of another job, and lets it through
  const s = company({ seed: 7, days: 5 });
  await s.step(60);
  const j = [...s.jobs.values()].find(
      x =>
        x.status === "booked" &&
        !x.afterHours &&
        s.people.get("tasha")!.cfg.canDo.includes(x.category) &&
        x.assignedTo !== "tasha",
    )!,
    id = [...s.stores.fsm.jobs.values()].find(f => f._truthId === j.id)!.id;
  const give = () =>
      callTool(
        s,
        "fsm",
        "dispatch_assign",
        { jobId: id, technicianId: "tasha" },
        { kind: "orchestrator" },
      ) as Promise<any>,
    plain = await give();
  s.stores.hr.pto.push({
    id: "PTO-t",
    employeeId: "tasha",
    date: dateOfDay(dayOf(j.windowStartTick)),
    hours: 8,
    kind: "pto",
    status: "approved",
  });
  const off = await give();
  check(
    "board: warns about a day off without blocking",
    plain.ok &&
      !/ off/.test(plain.warning ?? "") &&
      off.ok &&
      /Tasha .* off/.test(off.warning) &&
      j.assignedTo === "tasha",
    JSON.stringify([plain, off]),
  );
  const two = [...s.jobs.values()]
      .filter(
        x => x.status === "booked" && !x.afterHours && x !== j && s.people.get("sal")!.cfg.canDo.includes(x.category),
      )
      .slice(0, 2),
    ids = two.map(x => [...s.stores.fsm.jobs.values()].find(f => f._truthId === x.id)!);
  two[1].windowStartTick = two[0].windowStartTick;
  two[1].windowEndTick = two[0].windowEndTick;
  const both = [];
  for (const f of ids)
    both.push(
      (await callTool(
        s,
        "fsm",
        "dispatch_assign",
        { jobId: f.id, technicianId: "sal" },
        { kind: "orchestrator" },
      )) as any,
    );
  const board = (await callTool(s, "fsm", "dispatch_board", {}, { kind: "orchestrator" })) as any,
    sal = board.technicians.find((t: any) => t.id === "sal");
  check(
    "board: warns about a double booking without blocking, and shows hours and job types",
    both[1].ok &&
      both[1].warning?.includes(`#${ids[0].number}`) &&
      two[1].assignedTo === "sal" &&
      /7/.test(sal.hours) &&
      sal.jobTypes.includes("gas"),
    JSON.stringify([both, sal]),
  );
}
{
  // small things that once went unnoticed
  const s = company({ seed: 7, days: 12 });
  await s.step(96 * 3);
  const done = [...s.jobs.values()].filter(j => j.status === "completed" && !j.quotedOnly && !j.reviewed),
    file = (truth: string) => [...s.stores.crmTruth].find(([, t]) => t === truth)![0],
    had = s.reviewQueue.length;
  for (const j of done)
    for (let i = 0; i < 2; i++) sendSms(s, file(j.customerId), "Thanks! Would you leave us a review?", "Compass");
  const wrote = s.reviewQueue.length - had;
  check(
    "reviews: asking by text gets some, and at most one a visit",
    wrote > 0 && wrote < done.length / 2 && done.filter(j => j.reviewed).length === wrote,
    `${wrote} of ${done.length}`,
  );
  const due = [...s.jobs.values()].find(j => j.status === "booked")!;
  due.windowStartTick = s.t + 4;
  sendSms(s, file(due.customerId), "Here are the details of your visit", "Compass");
  const details = !!due.omwSent;
  sendSms(s, file(due.customerId), "ETA 20 minutes", "Compass");
  check("texts: only word that someone is coming counts as that", !details && !!due.omwSent);

  const c = [...s.customers.values()].find(x => !s.calls.some(k => k.customerId === x.id))!,
    by = s.person("frank"),
    before = s.stores.phone.records.length;
  s.calls.push({
    id: "CALL-B",
    t: s.t - 9,
    customerId: c.id,
    intent: "billing",
    gist: "a bill",
    answered: false,
  } as never);
  s.voicemailQueue.push("CALL-B");
  rings(s, by, c, false);
  const still = !!unansweredCall(s, c.id);
  s.t++;
  rings(s, by, c, true);
  check(
    "calls: someone who rings a customer is in the phone log, and the customer has then heard back",
    still &&
      !unansweredCall(s, c.id) &&
      !s.voicemailQueue.includes("CALL-B") &&
      s.stores.phone.records
        .slice(before)
        .map(r => `${r.direction} ${r.disposition}`)
        .join() === "outbound missed,outbound answered",
  );
  s.t--;

  await s.runUntil(x => [...x.people.values()].some(p => p.status === "onsite" && p.currentJobId));
  const p = [...s.people.values()].find(p => p.status === "onsite" && p.currentJobId)!,
    j = s.jobs.get(p.currentJobId!)!;
  Object.assign(j, { quotedOnly: true, declinedWork: true, willCallback: true });
  const fu = (n: string) =>
    s.jobs.set(`${j.id}-FU${n}`, { ...j, id: `${j.id}-FU${n}`, followUpOf: j.id, status: "booked" });
  fu("");
  fu("2");
  dropJob(s, p, "felt ill");
  check(
    "jobs: every return visit it had booked is called off with it",
    [...s.jobs.values()].filter(x => x.followUpOf === j.id).every(x => x.status === "canceled"),
  );
  check(
    "jobs: nothing a dropped visit came to stays on the job",
    !j.quotedOnly && !j.declinedWork && !j.willCallback && !j.priceItemCodes.length && !j.arriveTick,
  );

  const van = s.trucks.get("T2")!,
    day = [5, 6, 7, 8, 9].map(d => s.day + d).find(d => d % 7 < 5)!;
  scheduleService(s, "T2", day, "Compass");
  Object.assign(van, { inShopFromDay: s.day, inShopUntilDay: s.day + 1, brokeDownOnDay: s.day });
  await s.runUntil(x => x.day === day && x.minute === 12 * 60);
  check(
    "van: a service that was booked still happens after a breakdown before it",
    s.serviceAppointments.some(a => a.vehicleId === "T2" && a.day === day && a.done),
    JSON.stringify(s.serviceAppointments),
  );
  check(
    "answers: what someone wrote is kept as written, and a loose none still reads as nothing",
    readJson<{ a: string }>('{"a": "leaks: none, all fine"}').a === "leaks: none, all fine" &&
      readJson<{ a: null }>('{"a": none}').a === null,
  );
}
finish("systems");
