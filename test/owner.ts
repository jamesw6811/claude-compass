// The owner's desk: recommendations, what needs a yes, what a yes covers, and the page a person uses.
// Run: npm test, or this file on its own (nothing here calls Claude)
import { readFileSync } from "node:fs";
import { AppPlatform } from "../src/apps/platform.js";
import { scheduleService } from "../src/engine/fleetops.js";
import { Sim } from "../src/engine/sim.js";
import type { DecisionRequest } from "../src/llm/decisions.js";
import { newMind } from "../src/minds/mind.js";
import { ownerDesk } from "../src/owner/frank.js";
import {
  DID,
  forOwner,
  inFront,
  opening,
  ownerDoes,
  ownerUndo,
  partOf,
  unclear,
  waitingAsks,
} from "../src/owner/initiatives.js";
import { GATED, ONGOING } from "../src/owner/permissions.js";
import { OwnerPage } from "../src/owner/serve.js";
import { unreachable } from "../src/people/conversation.js";
import { changeShift, decideOpening, giveNotice } from "../src/people/staffing.js";
import "../src/tools/defs.js";
import { allTools, callTool } from "../src/tools/registry.js";
import { dmId } from "../src/systems/stores.js";
import { check, company, finish } from "./harness.js";

const me = { kind: "orchestrator" as const };
const refused = async (f: () => unknown) => {
  try {
    await f();
    return "";
  } catch (e) {
    return (e as { code?: string }).code ?? "error";
  }
};
const rec = {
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
  permissions: [{ action: "handbook.write", target: "Open quotes", plainly: "Write down who checks back on quotes" }],
  measure: { what: "quotes without follow-up", unit: "count", baseline: 13, target: 0, checkOn: "2027-02-08" },
  conjectures: ["H1"],
};
{
  const s = company({ seed: 5, days: 5 }),
    call = (n: string, a: unknown) => callTool(s, "initiatives", n, a, me) as Promise<any>;
  s.requireDelegation = true;
  s.ownerIsPerson = true;
  const other = (await call("recommend", { ...rec, title: "Quotes nobody follows" })).id,
    dm = dmId("Compass", "frank"),
    yes = (said: string) => refused(() => call("yes_in_chat", { id: other, said }));
  s.postChat(dm, "Compass", "It's on your page: one follow-up on every open quote.");
  const made_up = await yes("Yes, go ahead"),
    not_his = await yes("one follow-up on every open quote");
  s.postChat(dm, "frank", "Yes, go ahead with the quotes.");
  await call("revise", { id: other, changes: { cost: "none at all" }, whatChanged: "It costs nothing" });
  const before = await yes("Yes, go ahead");
  s.postChat(dm, "frank", "Yes, go ahead, still fine.");
  const i = s.initiatives.find(x => x.id === other)!;
  check(
    "desk: his own yes in chat counts, if it's to the version that's up",
    [made_up, not_his, before].every(x => x === "not_found") &&
      (await yes("Yes, go ahead")) === "" &&
      i.stage === "active" &&
      /still fine/.test(i.log.at(-1)!.text + i.log.at(-2)!.text),
    [made_up, not_his, before, i.stage].join(),
  );
  // and so does his yes to a question on a project that's running
  s.postChat(dm, "frank", "Yes, post it.");
  const { id: q } = await call("ask", {
      id: other,
      question: "Shall I post this reply to the review that is waiting?",
      why: "The customer is waiting for an answer from us.",
      options: ["Yes, post it", "No, leave it"],
      recommended: "Yes, post it",
      grants: { action: "reviews.reply", target: "review replies", plainly: "Post this one reply" },
    }).catch((e: Error) => ({ id: e.message })),
    answer = (said: string, question?: string) => refused(() => call("yes_in_chat", { id: other, question, said })),
    old = await answer("Yes, post it", q),
    granted = i.granted.length;
  s.postChat(dm, "frank", "Yes, post it. Looks good.");
  const unnamed = await answer("Yes, post it"),
    named = await answer("Yes, post it. Looks good", q);
  check(
    "desk: his yes in chat answers an open question on a running project, if it came after the question",
    old === "not_found" &&
      unnamed === "conflict" &&
      named === "" &&
      i.asks[0].answer === "Yes, post it" &&
      i.granted.length === granted + 1,
    [q, old, unnamed, named, i.asks[0]?.answer].join(),
  );
}
{
  const s = company({ seed: 5, days: 5 });
  const call = (n: string, a: unknown, sys = "initiatives") => callTool(s, sys, n, a, me) as Promise<any>;
  const turnOn = (title: string, on = true) =>
    on
      ? call("write", { title, text: "Priya checks back two days after a quote." }, "handbook")
      : call("remove", { title }, "handbook");
  s.requireDelegation = true;
  s.ownerIsPerson = true;
  check(
    "desk: a company-wide change is refused until the owner delegates it",
    (await refused(() => turnOn("Open quotes"))) === "not_delegated",
  );
  const { id } = await call("recommend", rec);
  check(
    "desk: recommending something doesn't allow it",
    (await refused(() => turnOn("Open quotes"))) === "not_delegated",
  );
  ownerDoes(s, { do: "request_changes", id, text: "start smaller" });
  await call("revise", { id, changes: { cost: "none, two-week trial" }, whatChanged: "Now a two-week trial" });
  check(
    "desk: the owner can't approve a version they haven't seen",
    (await refused(() => ownerDoes(s, { do: "delegate", id, version: 1 }))) === "stale",
  );
  ownerDoes(s, { do: "delegate", id, version: 2 });
  await turnOn("Open quotes");
  check(
    "desk: delegating allows exactly the listed change",
    s.stores.handbook[0]?.title === "Open quotes" && (await refused(() => turnOn("Timesheets"))) === "not_delegated",
  );
  check(
    "desk: Claude can't change what was approved",
    (await refused(() => call("revise", { id, changes: { permissions: [] }, whatChanged: "sneaky edit" }))) ===
      "wrong_stage",
  );
  ownerDoes(s, { do: "pause", id });
  check(
    "desk: pausing stops changes but not undoing them",
    (await refused(() => turnOn("Open quotes"))) === "paused" &&
      (await refused(() => turnOn("Open quotes", false))) === "",
  );
  ownerDoes(s, { do: "resume", id });
  const q = await call("ask", {
    id,
    question: "Turn on job photos as well?",
    why: "It would help with notes",
    options: ["Yes", "No"],
    recommended: "Yes",
    grants: { action: "handbook.write", target: "Job photos", plainly: "Require photos" },
  });
  const drafts = {
    id,
    question: "OK to post these two replies?",
    why: "Nothing goes up until you say.",
    options: ["Post both", "Leave them"],
    recommended: "Post both",
  };
  check(
    "desk: words the owner can't follow are sent back",
    (await refused(() => call("ask", { ...drafts, question: "OK to post the two drafts above?" }))) !== "" &&
      (await refused(() => call("comment", { id, text: "Posted thanks on rv_203." }))) !== "" &&
      (await refused(() =>
        call("recommend", { ...rec, why: "[TX147](1) matches BILL-9 but nobody can say if it was paid." }),
      )) !== "",
  );
  check(
    "desk: ordinary words aren't mistaken for codes",
    [
      "Send a check to anyone owed above $500",
      "3 stars and below",
      "Van T4 is at 185/60R15 tires",
      "Call (201) 555-0100 by Feb 5",
    ].every(t => !unclear(t)),
  );
  const shown = await call("ask", {
    ...drafts,
    show: [{ title: "To Kevin, who thought the bill was unfair", text: "Thanks for telling us, Kevin." }],
  });
  check(
    "desk: what the owner is approving comes with the question, and Claude sees it as they will",
    shown.ownerSees.includes("Thanks for telling us, Kevin.") && s.initiatives[0].asks.at(-1)!.show!.length === 1,
  );
  s.initiatives[0].asks.pop();
  {
    const two = [
        ...rec.evidence,
        {
          point: "Priya says nobody has that job",
          source: "Priya, by chat on Monday",
          quote: "nobody's job, really",
        },
      ],
      said = async (a: unknown) => {
        try {
          await call("recommend", a);
          return "";
        } catch (e) {
          return (e as Error).message;
        }
      };
    check(
      "desk: every link opens some evidence, and all of it is linked from somewhere",
      /points at evidence 3/.test(await said({ ...rec, why: "Quotes go out and [nobody](1) checks [back](3)." })) &&
        /nothing links to evidence 2/.test(await said({ ...rec, evidence: two })),
    );
    const all = await said({
      ...rec,
      evidence: two,
      value: { low: 100, high: 200, per: "month" },
      people: [{ who: "Priya", view: "She likes it" }],
    });
    check(
      "desk: everything missing from a recommendation is said at once",
      [/evidence 2/, /value\.how/, /talked with Priya/].every(x => x.test(all)),
      all,
    );
    check(
      "desk: money needs a reason, and what someone thinks needs a conversation",
      /value.how/.test(await said({ ...rec, value: { low: 1, high: 9, per: "month" } })) &&
        /how and when you talked with Priya/.test(
          await said({ ...rec, people: [{ who: "Priya", weighedIn: true, view: "Likes it" }] }),
        ),
    );
    const i = s.initiatives[0],
      had = i.evidence.length,
      extra = [{ point: "Four people booked after a text", source: "FieldPro, Feb 2 to 5" }],
      late = async (n: number) => {
        try {
          await call("update", { id, note: `Four people [have booked](${n}).`, evidence: extra });
          return "";
        } catch (e) {
          return (e as Error).message;
        }
      };
    check(
      "desk: evidence found later is numbered on from what was there, and links stay out of the conversation",
      /start at 2/.test(await late(1)) &&
        i.evidence.length === had &&
        (await late(had + 1)) === "" &&
        i.evidence.length === had + 1 &&
        i.update!.text.includes("](2)") &&
        i.log.at(-1)!.text === "Four people have booked.",
    );
  }
  {
    const i = s.initiatives[0],
      show = async (progress: unknown) => {
        try {
          return (await call("update", { id, progress })).ownerSees as string;
        } catch (e) {
          return `refused: ${(e as Error).message}`;
        }
      };
    const root = {
        isConnected: true,
        contains: () => false,
        querySelector: () => null,
        querySelectorAll: () => [],
        closest: () => null,
        addEventListener() {},
        innerHTML: "",
      },
      page = (x: object) => {
        new Function(
          "document",
          "root",
          "state",
          `${readFileSync("src/dashboard/shared.js", "utf8")}\n${readFileSync("src/owner/client-view.js", "utf8")}\nclientView(root, {}).show(state)`,
        )({ addEventListener() {} }, root, {
          now: s.now,
          joined: true,
          owner: "frank",
          people: {},
          vans: {},
          initiatives: [structuredClone(x)],
        });
        return root.innerHTML;
      };
    check(
      "desk: a project starts with no progress display, and says what the problem and the solution are",
      !i.progress &&
        !page(i).includes('class="progress"') &&
        page(i).includes("<b>Problem:</b> Quotes go out and nobody checks back with the customer.</p>") &&
        page(i).includes("<b>Solution:</b> Send one follow-up on every open quote.</p>"),
    );
    const at = s.now,
      ask = { at, by: "owner", kind: "comment", text: "What does Denise say?" },
      note = { at, by: "claude", kind: "change", text: "Added a view." },
      answer = { at, by: "claude", kind: "comment", text: "Denise would rather it was someone else." },
      said = (...log: object[]) =>
        page({ ...i, log })
          .split('<ul class="talk">')[1]
          .split("</ul>")[0]
          .split("<li>")
          .slice(1);
    check(
      "desk: an answer and the revision that came with it are one message, and a revision without an answer is a message",
      [said(ask, note, answer), said(ask, answer, note)].every(
        l =>
          l.length === 2 &&
          /<\/small>Denise would rather/.test(l[0]) &&
          /<summary>Recommendation updated<\/summary>Added a view\.<\/details>/.test(l[0]),
      ) &&
        said(ask, note).length === 2 &&
        /<\/small>Added a view\.<p class="upd">Recommendation updated/.test(said(ask, note)[0]) &&
        said(ask, note, ask, answer).length === 4,
      said(ask, note, answer).join(" | "),
    );
    const bar = await show({ show: "bar", title: "0 of 13 quotes have had a follow-up", done: 0, of: 13 }),
      drawn = page(i);
    check(
      "desk: a bar at 0 shows where it starts and the goal",
      /\[Progress\] 0 of 13 .*\n  a bar, 0 of 13/.test(bar) &&
        drawn.includes("<span>0</span><span>Goal: 13</span>") &&
        drawn.match(/<u /g)!.length === 14,
    );
    const trend = await show({
      show: "trend",
      title: "Fewer quotes go quiet",
      unit: "percent",
      points: [
        { label: "January", value: 60 },
        { label: "This week", value: 40 },
      ],
    });
    check(
      "desk: a trend replaces the bar",
      trend.includes("January: 60%, This week: 40%") &&
        !page(i).includes("Goal: 13") &&
        page(i).includes("<span>This week</span>"),
    );
    const list = await show({
      show: "list",
      title: "Two people are still waiting",
      items: [
        { what: "Kevin's quote", when: "since Monday" },
        { what: "Priya called Ana", done: true },
      ],
      more: 3,
    });
    check(
      "desk: a list ticks off only what can be done",
      list.includes("[x] Priya called Ana") &&
        page(i).match(/class="mark"/g)!.length === 1 &&
        page(i).includes("And 3 more"),
    );
    const wrong = await Promise.all(
      [
        { show: "bar", title: "Quotes with a follow-up", done: 3 },
        { show: "bar", title: "Quotes with a follow-up", done: 14, of: 13 },
        { show: "list", title: "Still [waiting](1) for us", items: [{ what: "Kevin's quote" }] },
      ].map(show),
    );
    check(
      "desk: a progress display that doesn't add up is sent back",
      wrong.every(x => x.startsWith("refused")) && i.progress!.show === "list",
      wrong.join("; "),
    );
    const asked = page({
      ...i,
      people: [
        {
          who: "Priya",
          talked: "by chat on Monday, but not about this",
          learned: "Priya books the visits.",
          weighedIn: false,
        },
        { who: "Sal", talked: "asked by chat today, no answer yet", weighedIn: false },
        { who: "Denise", talked: "by chat on Monday", weighedIn: true, view: "Works for Denise." },
      ],
    });
    check(
      "desk: someone who hasn't been asked about a change is said to be so once",
      asked.includes("Talked by chat on Monday. Not asked about this change yet.</p>") &&
        !asked.includes("but not about this") &&
        asked.includes(">Asked by chat today, no answer yet.</p>") &&
        asked.includes("<b>About this change:</b> Works for Denise."),
    );
    check(
      "desk: Compass can take the progress display down",
      !(await show({ show: "nothing" })).includes("[Progress]") && !i.progress,
    );
    check(
      "desk: the first sentence isn't cut at an initial",
      opening("Sal told J. Hall to wait. Nobody rang back.") === "Sal told J. Hall to wait" &&
        page({ ...i, why: "Sal told J. Hall to wait. Nobody rang back." }).includes(
          "</b> Sal told J. Hall to wait.</p>",
        ),
    );
  }
  const phoned = await call("ask", drafts),
    closed = await call("close_question", { id, question: phoned.id, why: "You told me on the phone to post both." });
  check(
    "desk: a question settled some other way comes off the owner's page, with the reason kept",
    closed.stillAskingTheOwner.length === 1 &&
      !waitingAsks(s.initiatives[0]).some(x => x.id === phoned.id) &&
      s.initiatives[0].log.at(-1)!.text.includes("on the phone") &&
      (await refused(() => call("close_question", { id, question: phoned.id, why: "You told me again." }))) ===
        "not_found",
  );
  s.initiatives[0].asks.pop();
  const before = await refused(() => turnOn("Job photos"));
  ownerDoes(s, { do: "answer", id, ask: q.id, choice: "Yes" });
  check(
    "desk: answering a question can allow one more thing",
    before === "not_delegated" && (await refused(() => turnOn("Job photos"))) === "",
  );
  const second = (await call("recommend", rec)).id;
  ownerDoes(s, { do: "delegate", id: second, version: 1, withhold: [0] });
  check("desk: a permission the owner held back isn't granted", s.initiatives[1].granted.length === 0);
  ownerDoes(s, { do: "stop", id });
  check("desk: stopping ends the permission", (await refused(() => turnOn("Open quotes"))) === "not_delegated");
  for (let i = 0; i < 5; i++) await call("recommend", rec);
  check("desk: any number can wait for the owner", s.initiatives.filter(i => i.stage === "proposed").length === 5);
  check(
    "desk: the owner's page doesn't expose the notebook",
    !JSON.stringify(s.initiatives.map(forOwner)).includes('"conjectures"'),
  );
  const page = await OwnerPage.open(s, 0, { run: "none", replay: () => ({}) }),
    at = `http://127.0.0.1:${page.port}`,
    post = (path: string, body: unknown, headers = {}) =>
      fetch(at + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
  const working = await post("/act", { do: "comment", id: "R3", text: "x" }),
    early = await post("/play", {});
  page.begin();
  const told = page.hold();
  const ok = await post("/act", { do: "comment", id: "R3", text: "why now?" }),
    evil = await post("/act", { do: "comment", id: "R3", text: "x" }, { origin: "http://example.com" }),
    wrote = await post("/message", { to: "ray", text: "Would you be OK with Dale picking up at night?" });
  await post("/play", {});
  check(
    "desk: the page works, and only from itself",
    working.status === 409 &&
      ok.status === 200 &&
      evil.status === 404 &&
      early.status === 409 &&
      (await told) &&
      s.ownerSaid.at(-1)!.text === "why now?",
  );
  check(
    "desk: what a person writes as Frank reaches the crew, and Frank knows he wrote it",
    wrote.status === 200 &&
      s.stores.chat.messages.some(m => m.channel === "D-frank-ray" && m.user === "frank") &&
      s.minds.get("frank")!.since.some(x => /You wrote to Ray/.test(x)),
  );
  {
    s.ownerHeard = s.ownerSaid.length;
    const tick = s.t,
      q = s.initiatives.find(i => i.id === "R3")!,
      had = q.log.length,
      stops = page.hold(); // someone needs him, or not: a chat needs the clock stopped, so stop it
    await post("/stop", {});
    const held = await Promise.race([stops.then(() => "ran"), new Promise(go => setTimeout(() => go("held"), 50))]);
    const again = held === "ran" ? page.hold() : stops;
    const nothing = await post("/talk", {}),
      gone = await post("/say", { id: "R3", part: "ask nope", text: "x" }),
      first = await post("/say", { id: "R3", part: "solution", text: "What would this cost me?" });
    const heard = await again,
      while1 = await post("/act", { do: "comment", id: "R3", text: "x" }),
      while2 = await post("/say", { text: "And good morning" });
    const st = (await while2.json()) as any;
    check(
      "chat: Compass is asked at once, with the clock stopped, and told what he was replying to",
      nothing.status === 409 &&
        gone.status === 400 &&
        first.status === 200 &&
        heard &&
        page.talking &&
        s.t === tick &&
        q.log.at(-1)!.about!.label === "the proposed solution" &&
        s.ownerSaid.at(-1)!.about!.includes(q.solution),
      `${held} ${nothing.status} ${gone.status} ${first.status} ${s.ownerSaid.at(-1)!.about}`,
    );
    check(
      "chat: what he writes and decides meanwhile waits",
      while1.status === 200 &&
        while2.status === 200 &&
        st.talking &&
        st.queued.length === 2 &&
        q.log.length === had + 1,
    );
    s.ownerHeard = s.ownerSaid.length;
    page.answered(true);
    const next = await page.hold();
    check(
      "chat: it is sent when the answer is there",
      next && page.talking && s.stores.chat.messages.at(-1)!.text === "And good morning",
    );
    s.ownerHeard = s.ownerSaid.length;
    page.answered(false);
    const after = page.hold(),
      then = (await (await fetch(`${at}/state`)).json()) as any;
    check(
      "chat: the clock stays stopped afterwards, and it says when Compass didn't finish",
      !then.busy && !then.talking && /stopped before it finished/.test(then.chatTrouble) && s.t === tick,
      JSON.stringify([then.busy, then.talking, then.chatTrouble]),
    );
    await post("/play", {});
    check("chat: nothing is told twice", !(await after));
    const parts = ["all", "why", "solution", "said 0"].map(p => partOf(q, p));
    check(
      "chat: each part has a name",
      parts.every(p => p.label && p.full),
    );
  }
  await page.close();
  s.ownerHeard = s.ownerSaid.length;
  const said = s.ownerSaid.length;
  ownerDoes(s, { do: "decline", id: "R3", text: "no" });
  ownerUndo(s);
  check(
    "desk: the owner can undo until Claude has seen it",
    s.initiatives[2].stage === "proposed" &&
      s.ownerSaid.length === said &&
      (ownerDoes(s, { do: "decline", id: "R3", text: "no" }),
      (s.ownerHeard = s.ownerSaid.length),
      await refused(() => ownerUndo(s))) === "too_late",
  );
}
{
  const s = company({ seed: 5, days: 5 });
  s.requireDelegation = true;
  const go = (n: string, a: unknown) => callTool(s, "initiatives", n, a, me) as Promise<any>;
  await s.runUntil(x => x.minute === 10 * 60 && [...x.people.values()].some(p => p.status === "onsite"));
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push((await go("recommend", rec)).id);
  const line = await go("line_up", { order: [ids[4]] }),
    read: string[] = [],
    onJob = [...s.people.values()].find(p => p.status === "onsite")!,
    at = s.t,
    busy = !!unreachable(s, onJob);
  let rounds = 0,
    reached = false;
  const decide = s.decide.bind(s);
  s.decide = (async (r: DecisionRequest) => {
    if (!r.kind.startsWith("owner.")) return decide(r);
    read.push(r.situation);
    return {
      choice: read.length === 2 || (/version 2/.test(r.situation) && read.length < 6) ? "changes" : "delegate",
      fields: { note: "who did you ask?" },
      reason: "",
      source: "llm",
    };
  }) as never;
  await ownerDesk(s, async () => {
    rounds++;
    reached = !unreachable(s, onJob);
    const id = s.initiatives.find(i => i.stage === "changes_requested")!.id;
    await go("comment", { id, text: "I asked Priya" });
    await go("revise", { id, changes: { cost: `try ${rounds}` }, whatChanged: "Answered your question" });
  });
  const active = () =>
    s.initiatives
      .filter(i => i.stage === "active")
      .map(i => i.id)
      .join();
  check(
    "desk: the owner gets three new ones in a sitting, in the order Claude lined up, and sends things back until they're settled with the clock stopped",
    rounds === 2 &&
      read.length === 5 &&
      s.t === at &&
      active() === "R1,R2,R5" &&
      line.ownerGetsNext.map((x: string) => x.slice(0, 2)).join() === "R5,R1,R2" &&
      line.waitingInLine.length === 2 &&
      /It wrote back: I asked Priya/.test(read[3]!),
    `${rounds} ${read.length} ${active()}`,
  );
  await ownerDesk(s, async () => {});
  check("desk: the rest wait for another day", read.length === 5);
  const seen = () =>
    s.minds
      .get("frank")!
      .since.filter(x => /Compass's page/.test(x))
      .join("\n");
  s.minds.set("frank", newMind(s, s.person("frank")));
  await go("update", {
    id: "R1",
    note: "The texts are switched on.",
    result: "Four of nine people who were texted have booked, against none before.",
  });
  await go("update", { id: "R2", note: "Waiting for Priya to say which day." });
  await go("comment", { id: "R2", text: "Priya and Sal were asked." });
  await s.runUntil(x => x.day === 1 && x.minute === 12 * 60);
  s.minds.get("frank")!.since = [];
  read.length = 10;
  await ownerDesk(s, async () => {});
  const first = seen();
  s.minds.get("frank")!.since = [];
  await ownerDesk(s, async () => {});
  check(
    "desk: the next day he gets the rest, after what has come of the ones he said yes to, told once",
    read.length === 12 &&
      active() === "R1,R2,R3,R4,R5" &&
      /Results so far[^]*Four of nine[^]*wrote back[^]*Priya and Sal/.test(first) &&
      /switched on/.test(first) &&
      !/which day/.test(first) &&
      !/Four of nine|Priya and Sal/.test(seen()),
    `${read.length} ${first}`,
  );
  check("desk: people on a job can be reached only while the clock is stopped", reached && busy);
}
{
  const s = company({ seed: 5, days: 3 });
  s.requireDelegation = true;
  new AppPlatform(s);
  const go = (system: string, n: string, a: unknown) => callTool(s, system, n, a, me) as Promise<any>,
    [keepId, mergeId] = [...s.stores.fsm.customers.keys()],
    code = async (f: () => Promise<unknown>) => {
      try {
        await f();
        return "";
      } catch (e) {
        return (e as { code?: string }).code ?? String(e);
      }
    };
  const changes = allTools()
    .filter(t => !t.readOnly && !["sim", "conjectures", "initiatives", "scripts"].includes(t.system))
    .map(t => `${t.system}.${t.name}`);
  const FREE = [
    "fsm.crm_update_customer",
    "fsm.jpm_add_note",
    "fsm.jpm_add_photos",
    "chat.chat_postMessage",
    "chat.chat_scheduleMessage",
    "chat.chat_deleteScheduledMessage",
    "chat.talk_to",
    "hr.propose_hire",
  ]; // notes, talking, and asking for something the owner decides anyway
  check(
    "desk: everything that changes something either needs the owner's yes or is on the short list that doesn't",
    changes.every(t => t in GATED !== FREE.includes(t)) && Object.keys(GATED).every(t => changes.includes(t)),
    changes.filter(t => t in GATED === FREE.includes(t)).join(),
  );
  const merge = () => go("fsm", "crm_merge_customers", { keepId, mergeId }),
    remove = () => go("apps", "remove", { name: "ticker" }),
    before = [await code(merge), await code(remove)];
  const { id } = await go("initiatives", "recommend", {
    ...rec,
    permissions: [
      {
        action: "fsm.crm_merge_customers",
        target: "duplicate customers",
        plainly: "Merge customers who are in the system twice",
      },
      { action: "apps.remove", target: "ticker", plainly: "Take the old app off everyone's phones" },
    ],
  });
  ownerDoes(s, { do: "delegate", id, version: 1 });
  check(
    "desk: merging customers and removing an app need a yes",
    before.join() === "not_delegated,not_delegated" &&
      (await code(merge)) === "" &&
      (await code(remove)) !== "not_delegated",
    before.join(),
  );
}
{
  const s = company({ seed: 5, days: 5 });
  s.requireDelegation = true;
  s.ownerIsPerson = true;
  const go = (n: string, a: unknown, sys = "initiatives") => callTool(s, sys, n, a, me) as Promise<any>;
  const cust = [...s.stores.fsm.customers.keys()][0],
    text = () => go("send_sms", { to: cust, text: "Any questions about your quote?" }, "phone"),
    van = (id: string) => go("service_book", { vehicleId: id, date: "2027-01-06" }, "fleet");
  check(
    "desk: texting customers, moving jobs and booking vans need a yes",
    (await refused(text)) === "not_delegated" &&
      (await refused(() => go("dispatch_assign", { jobId: "x", technicianId: "sal" }, "fsm"))) === "not_delegated" &&
      (await refused(() => van("T2"))) === "not_delegated",
  );
  check(
    "desk: talking with staff and reading records don't",
    (await refused(() =>
      go(
        "chat_postMessage",
        { channel: "priya", text: "Two customers from this morning are still waiting on a call back." },
        "chat",
      ),
    )) === "" && (await refused(() => go("jpm_list_jobs", {}, "fsm"))) === "",
  );
  check(
    "desk: a permission that wouldn't work is caught early",
    (await refused(() =>
      go("recommend", {
        ...rec,
        permissions: [{ action: "phone.send_sms", target: "texts", plainly: "Text customers about quotes" }],
      }),
    )) !== "",
  );
  const third = (
    await go("recommend", {
      ...rec,
      permissions: [
        { action: "phone.send_sms", target: "texting customers", plainly: "Text customers about open quotes" },
        { action: "fsm.dispatch", target: "job schedule", plainly: "Move jobs between techs" },
        { action: "fleet.service_book", target: "T4", plainly: "Book T4 into the shop" },
      ],
    })
  ).id;
  ownerDoes(s, { do: "delegate", id: third, version: 1 });
  check(
    "desk: a yes to ongoing work covers it, and only the van that was named",
    (await refused(text)) === "" &&
      (await refused(() => go("dispatch_assign", { jobId: "x", technicianId: "sal" }, "fsm"))) !== "not_delegated" &&
      (await refused(() => van("T4"))) === "" &&
      (await refused(() => van("T2"))) === "not_delegated",
  );
  {
    const i = s.initiatives.at(-1)!,
      bare = await refused(() =>
        go("finish", {
          id: third,
          verdict: "worked",
          result: "Every open quote got a text.",
          learned: "Most people answer the same day.",
        }),
      );
    await go("finish", {
      id: third,
      verdict: "worked",
      final: 1,
      result: "Every open quote got a text.",
      learned: "Most people answer the same day.",
    });
    const lasting = await refused(text),
      booking = await refused(() => ownerDoes(s, { do: "turn_off", id: third, permission: 2 }));
    ownerDoes(s, { do: "turn_off", id: third, permission: 0 });
    check(
      "desk: a finished project says where the number ended, and the owner can turn off what it still allows",
      bare !== "" &&
        i.readings.at(-1)!.value === 1 &&
        lasting === "" &&
        booking !== "" &&
        (await refused(text)) === "not_delegated" &&
        (await refused(() => go("dispatch_assign", { jobId: "x", technicianId: "sal" }, "fsm"))) !== "not_delegated",
    );
  }
  const app = (name: string, permissions: string[]) =>
      go(
        "deploy",
        {
          name,
          description: "x",
          permissions,
          runsOn: ["every_hour"],
          source: `export default { run(ctx) { return ctx.api.call("fsm.dispatch_assign", { jobId: "x", technicianId: "sal" }); } }`,
        },
        "apps",
      ),
    plan = { action: "apps.deploy", target: "planner", plainly: "Run a small program that plans the day" };
  const moves = {
      action: "fsm.dispatch",
      target: "job schedule",
      plainly: "Move jobs that will run late to later the same day, without asking each time",
    },
    tries = (stage: string) => {
      s.initiatives.at(-1)!.stage = stage as never;
      return (s.apps as any).asked(s.apps!.apps.get("planner"), "call", [
        "app:planner",
        "fsm.dispatch_assign",
        { jobId: "x", technicianId: "sal" },
      ]);
    };
  const code = (f: () => unknown) => {
    try {
      f();
      return "";
    } catch (e) {
      return (e as { code?: string }).code ?? String(e);
    }
  };
  s.initiatives.length = 0;
  new AppPlatform(s);
  const only = (await go("recommend", { ...rec, permissions: [plan] })).id;
  ownerDoes(s, { do: "delegate", id: only, version: 1 });
  const sneaky = await refused(() => app("planner", ["fsm.dispatch_assign"]));
  const both = (await go("recommend", { ...rec, permissions: [plan, moves] })).id;
  ownerDoes(s, { do: "delegate", id: both, version: 1 });
  const fine = await refused(() => app("planner", ["fsm.dispatch_assign"]));
  check(
    "desk: an app may only move jobs if the owner said yes to moving jobs",
    sneaky === "not_delegated" && fine === "",
    `${sneaky} / ${fine}`,
  );
  check(
    "desk: a standing yes outlives the project, and pausing or stopping ends it, apps included",
    code(() => tries("done")) === "not_found" &&
      code(() => tries("paused")) === "paused" &&
      code(() => tries("stopped")) === "not_delegated",
    ["done", "paused", "stopped"].map(x => code(() => tries(x))).join(" "),
  );
}
{
  const s = company({ seed: 5, days: 7 });
  s.requireDelegation = true;
  new AppPlatform(s);
  const go = (system: string, n: string, a: unknown) => callTool(s, system, n, a, me) as Promise<any>,
    plan = (target: string) => ({
      ...rec,
      permissions: [{ action: "apps.deploy", target, plainly: "Run a small program" }],
    });
  await s.runUntil(x => [...x.people.values()].some(p => p.status === "onsite" && p.cfg.truckId));
  const out = [...s.people.values()].find(p => p.status === "onsite" && p.cfg.truckId)!;
  check(
    "vans: nobody can hand over a van that's out on a job, or on a Saturday",
    !scheduleService(s, out.cfg.truckId!, s.day, "x").ok &&
      !scheduleService(s, "T1", 5, "x").ok &&
      scheduleService(s, out.cfg.truckId!, s.day + 1, "x").ok,
  );
  check(
    "desk: an app's name has to be one it can be deployed under",
    (await refused(() => go("initiatives", "recommend", plan("The planner app")))) !== "",
  );
  const { id } = await go("initiatives", "recommend", plan("ticker"));
  ownerDoes(s, { do: "delegate", id, version: 1 });
  await go("apps", "deploy", {
    name: "ticker",
    description: "x",
    permissions: [],
    triggers: [],
    runsOn: ["every_hour"],
    source: "export function run() { return 'ran'; }",
  });
  const ran = () => s.apps!.apps.get("ticker")!.logs.length,
    hour = async () => {
      const n = ran(),
        t = s.t;
      await s.runUntil(x => x.t >= t + 8);
      return ran() - n;
    },
    on = await hour();
  ownerDoes(s, { do: "pause", id });
  const off = await hour();
  ownerDoes(s, { do: "resume", id });
  check(
    "desk: pausing a project stops the code it put in place",
    on > 0 && off === 0 && (await hour()) > 0,
    `${on} ${off}`,
  );
  const q = await go("initiatives", "ask", {
    id,
    question: "Tell the crew on Monday?",
    why: "They should hear it first",
    options: ["Yes", "No"],
    recommended: "Yes",
  });
  s.ownerHeard = s.ownerSaid.length;
  let asked = 0;
  s.decide = (async (r: { kind: string }) => {
    if (r.kind === "owner.question") asked++;
    return { choice: "write_back", fields: { note: "Ask Sal first" }, reason: "", source: "llm" };
  }) as never;
  await ownerDesk(s, async () => {});
  await ownerDesk(s, async () => {});
  const open = s.initiatives[0].asks.find(x => x.id === q.id)!;
  check(
    "desk: an owner who wants something else first hasn't said yes",
    asked === 1 && !open.answer && /Ask Sal first/.test(s.initiatives[0].log.at(-1)!.text),
  );
  const two = (
      await go("initiatives", "recommend", {
        ...rec,
        plan: [{ step: "Ring the three oldest quotes", who: "priya", due: "2027-01-08" }],
      })
    ).id,
    todo = () => s.minds.get("priya")!.todos.filter(t => t.step?.plan === two).length;
  ownerDoes(s, { do: "delegate", id: two, version: 1 });
  const given = todo();
  ownerUndo(s);
  check(
    "desk: taking back a yes takes the tasks off people's lists",
    given === 1 && todo() === 0,
    `${given} ${todo()}`,
  );
}
{
  // hiring answers, short pay periods, hours put back, and a late day next to a normal one
  const cop = (s: Sim, sys: string, name: string, args: Record<string, unknown>) =>
    callTool(s, sys, name, args, { kind: "orchestrator" }) as Promise<any>;
  {
    const s = company({ seed: 3 });
    s.ownerIsPerson = true;
    await s.step(40);
    giveNotice(s, s.person("tasha"));
    decideOpening(s, s.openings[0].id, false);
    check(
      "owner: turning down a replacement doesn't tell Claude someone gave notice",
      s.ownerSaid.length === 0 && s.openings[0].status === "declined",
    );
    let undone = true;
    try {
      ownerUndo(s);
    } catch {
      undone = false;
    }
    check("owner: Undo can't quietly drop a hiring answer", !undone);
  }
  {
    const s = company({ seed: 3, days: 60 });
    await s.runAll();
    const last = s.stores.hr.payroll.at(-1)!,
      d = last.lines.find(l => l.employeeId === "denise")!;
    check(
      "pay: a short last period pays only the days in it",
      last.periodEnd === "2027-03-04" && d.hours === 32,
      JSON.stringify([last.periodStart, last.periodEnd, d]),
    );
  }
  {
    const s = company({ seed: 3 });
    s.requireDelegation = true;
    await s.step(40);
    await changeShift(s, s.person("denise"), { start: 8.5, end: 17, days: [0, 1, 2, 3] }, "Compass", "x");
    s.initiatives.push({
      id: "R1",
      stage: "done",
      granted: [{ action: "hr.shift_set", target: "denise 08:30-17:00 Mon Tue Wed Thu", plainly: "x" }],
    } as never);
    let ok = false;
    try {
      await cop(s, "hr", "shift_set", { employeeId: "denise", start: "08:00", end: "16:30", why: "put it back" });
      ok = true;
    } catch {
      /* not the original week */
    }
    check("shifts: putting hours back means the original days too", !ok);
  }
  {
    const s = company({ seed: 3 });
    s.requireDelegation = true;
    await s.step(40);
    const go = (n: string, x: unknown) => cop(s, "initiatives", n, x as Record<string, unknown>) as Promise<any>,
      { id } = await go("recommend", {
        ...rec,
        plan: [{ step: "Ring back everyone who left a message", who: "priya", due: "2027-02-20" }],
      });
    ownerDoes(s, { do: "delegate", id, version: 1 });
    const list = () => s.minds.get("priya")!.todos.filter(t => t.step?.plan === id).length,
      given = list();
    await go("update", { id, steps: [{ number: 1, status: "done" }] });
    const off = list();
    await go("update", { id, steps: [{ number: 1, status: "doing" }] });
    check("desk: a step that is opened again is back on their list", given === 1 && off === 0 && list() === 1);
  }
  const run = async (slow: boolean) => {
    const s = company({ seed: 7, days: 28 });
    new AppPlatform(s);
    if (slow) for (const p of s.fieldPeople()) p.cfg.visitLength = 1.5;
    await s.runAll();
    return s;
  };
  const a = await run(false),
    b = await run(true),
    both = [...a.jobs.keys()].filter(k => b.jobs.has(k)),
    moved = both.filter(k => a.jobs.get(k)!.arriveTick !== b.jobs.get(k)!.arriveTick).length,
    changed = both.filter(k => a.jobs.get(k)!.asksForLess !== b.jobs.get(k)!.asksForLess).length;
  check(
    "decisions: a job running late doesn't change what an unrelated customer decides",
    moved > 0 && changed <= both.length * 0.03,
    `${changed} of ${both.length}, ${moved} moved`,
  );
  check("calls: nobody redials all night", Math.max(...a.calls.map(x => (x.id.match(/-R/g) ?? []).length)) <= 2);
}
// the page has its own copy of a few things, since it runs in a browser
{
  const page = readFileSync("src/owner/client-view.js", "utf8"),
    list = (name: string) => new Function(`return ${new RegExp(`\\b${name} = ([\\[{][^]*?[\\]}])`).exec(page)![1]}`)();
  check(
    "page: it says the same as the server about what was done and what goes on after a project",
    JSON.stringify(list("DID")) === JSON.stringify(DID) &&
      JSON.stringify(list("STANDING").sort()) === JSON.stringify(Object.keys(ONGOING).sort()),
    `${list("STANDING")} | ${Object.keys(ONGOING)}`,
  );
  const now = "2027-02-03T10:00",
    waitingFor = new Function(`${page.slice(0, page.indexOf("\n}\n") + 2)}; return waitingFor;`)(),
    order = (all: { id: string }[]) => all.map(i => i.id).join(" "),
    day = [
      ["R1", "proposed", 5],
      ["R2", "proposed", 2, "2027-02-03"],
      ["R3", "active", 1, "2027-02-03"],
      ["R4", "proposed", 4],
      ["R5", "proposed", 3, "2027-02-02"],
      ["R6", "declined", 0],
    ].map(([id, stage, place, readOn]) => ({ id, stage, place, readOn, asks: [] })) as never[];
  check(
    "page: it shows the same recommendations as the server says are in front of the owner",
    order(waitingFor(day, now)) === "R2 R5" && order(inFront(day, now.slice(0, 10))) === "R2 R5",
    `${order(waitingFor(day, now))} | ${order(inFront(day, now.slice(0, 10)))}`,
  );
}
finish("owner");
