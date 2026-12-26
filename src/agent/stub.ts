// What the stub agent puts on the owner's desk. Every number is read from the company's
// systems through the same tools Claude uses, but the arguments are canned: this tests the desk
// and gives it something real to show. It is not Claude's work and Claude never sees it.
import type { Agent, CheckinContext, CheckinResult } from "./claude-code.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const QUOTES_APP = {
  name: "quote-check-in",
  description: "Texts a customer once when a quote has been open for two days",
  permissions: ["fsm.estimates_list", "phone.send_sms"],
  runsOn: ["every_hour"],
  source: `export default {
  run(ctx) {
    if (ctx.now.slice(11, 13) !== "10") return;
    const old = q => (Date.parse(ctx.now.slice(0, 10)) - Date.parse(q.createdOn.slice(0, 10))) / 864e5 >= 2;
    const waiting = ctx.api.call("fsm.estimates_list", { status: "Open", limit: 500 }).items.filter(q => !q.followUps.length && old(q));
    for (const q of waiting) ctx.api.call("phone.send_sms", { to: q.customerId, text: "Russo Plumbing here. Any questions about the quote we left you? Call us and we'll find you a time." });
    if (waiting.length) return "texted " + waiting.length;
  },
};`,
};
const INVOICE_APP = {
  name: "send-invoices",
  description: "Sends each invoice when its job is closed",
  permissions: ["fsm.accounting_list_invoices", "fsm.accounting_send_invoice"],
  runsOn: ["every_hour"],
  source: `export default {
  run(ctx) {
    const drafts = ctx.api.call("fsm.accounting_list_invoices", { status: "Draft", limit: 500 }).items.filter(i => i.total > 0);
    for (const i of drafts) ctx.api.call("fsm.accounting_send_invoice", { id: i.id });
    if (drafts.length) return "sent " + drafts.length;
  },
};`,
};
type Call = (sys: string, name: string, args?: Record<string, unknown>) => Promise<any>;
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const hundred = (n: number) => Math.round(n / 100) * 100;
const dayAfter = (iso: string, n: number) =>
  new Date(Date.parse(iso.slice(0, 10)) + n * 864e5).toISOString().slice(0, 10);
const say = (iso: string) =>
  new Date(iso.slice(0, 10)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const all = async (call: Call, sys: string, name: string, args: Record<string, unknown>) => {
  const out: any[] = [];
  let cursor: string | undefined;
  do {
    const r = await call(sys, name, { ...args, limit: 500, ...(cursor ? { cursor } : {}) });
    out.push(...r.items);
    cursor = r.next_cursor ?? undefined;
  } while (cursor);
  return out;
};
const quotes = async (call: Call) => await all(call, "fsm", "estimates_list", {});
const drafts = async (call: Call) => await all(call, "fsm", "accounting_list_invoices", { status: "Draft" });
const lateCalls = async (call: Call, from: string, to: string) => {
  const inbound = (await all(call, "phone", "calls_list", { from, to })).filter(
    c => c.direction === "inbound" && [1, 2, 3, 4, 5].includes(new Date(c.startedAt.slice(0, 10)).getUTCDay()),
  );
  const at = (h: number) => inbound.filter(c => Number(c.startedAt.slice(11, 13)) === h),
    got = (cs: any[]) => cs.filter(c => c.disposition === "answered").length;
  return {
    hours: Array.from({ length: 11 }, (_, i) => i + 8).map(h => ({ h, total: at(h).length, answered: got(at(h)) })),
  };
};

async function firstRecommendations(call: Call, now: string) {
  const today = now.slice(0, 10),
    from = dayAfter(today, -28),
    last = dayAfter(today, -1);
  const open = (await quotes(call)).filter(q => q.status === "Open"),
    total = open.reduce((a, q) => a + q.total, 0),
    untouched = open.filter(q => !q.followUps.length).length;
  if (open.length)
    await call("initiatives", "recommend", {
      title: "We may be losing jobs we already quoted",
      why: `Techs left ${open.length} written quotes worth ${usd(total)} over the last four weeks. ${untouched === open.length ? "None" : `Only ${open.length - untouched}`} [got a follow-up](1), and [nobody has the job of checking back](2).`,
      solution:
        "I'd text each customer once about a quote they haven't answered, two days after we leave it. A text costs nothing extra and takes nobody away from the phones.",
      evidence: [
        {
          point: `${untouched} of ${open.length} open quotes show no follow-up by text or call.`,
          source: `FieldPro estimates, ${say(from)} to ${say(last)}`,
          records: "quotes",
        },
        { point: "Nothing in the handbook says whose job it is to check back.", source: "Company handbook" },
      ],
      value: {
        low: hundred(total * 0.15 * 0.5),
        high: hundred(total * 0.35 * 0.5),
        per: "month",
        how: `If 15% to 35% of ${usd(total)} in quotes a month turn into jobs that wouldn't have, at roughly half the price left after labor and parts.`,
      },
      cost: "Nothing extra. Priya may get a few more calls.",
      doubts:
        "Nobody records why a customer said no, so the 15% to 35% is an assumption. Some of these people may already have hired someone else.",
      alternatives: [
        {
          option: "Have Priya call each one",
          whyNot: "More personal, but she is already missing calls in the afternoon.",
        },
        { option: "Leave it", whyNot: `About ${usd(total)} in quotes goes quiet each month.` },
      ],
      plan: [
        { step: "Tell the team in chat what customers will receive", who: "claude", due: "ongoing" },
        { step: "Turn on a small program that texts two days after a quote", who: "claude", due: "ongoing" },
        { step: "Count accepted quotes every week and report back", who: "claude", due: "ongoing" },
      ],
      permissions: [
        {
          action: "apps.deploy",
          target: "quote-check-in",
          plainly: "Run a small program that texts customers once about an open quote",
        },
        {
          action: "phone.send_sms",
          target: "texting customers",
          plainly: "Text customers once about an open quote, two days after we leave it",
        },
      ],
      measure: {
        what: "Open quotes with no follow-up",
        unit: "count",
        baseline: untouched,
        target: 0,
        checkOn: dayAfter(today, 7),
      },
    });

  const { hours } = await lateCalls(call, from, last),
    late = hours.filter(x => x.h >= 16 && x.h < 18),
    lateTotal = late.reduce((a, x) => a + x.total, 0),
    lateGot = late.reduce((a, x) => a + x.answered, 0);
  if (lateTotal > lateGot)
    await call("initiatives", "recommend", {
      title: "We miss most calls after 4, and some are new jobs",
      why: `Between 4 and 6 we answered ${lateGot} of ${lateTotal} weekday calls in the last four weeks. [The others](1) went to voicemail or rang out. [The drop starts at 4](2).`,
      solution:
        "Priya and Denise would split the late afternoon so that someone is always there to answer. They know the schedule, so they can book the job while the customer is on the phone.",
      evidence: [
        {
          point: `${lateTotal - lateGot} calls between 4 and 6 went to voicemail or rang out.`,
          source: `RingLine call log, weekdays ${say(from)} to ${say(last)}`,
          records: "phone",
        },
        {
          point: "The drop starts at 4 and shows up in the log across the four weeks.",
          source: "RingLine call log, by hour",
        },
      ],
      value: {
        low: hundred((lateTotal - lateGot) * 0.15 * 250),
        high: hundred((lateTotal - lateGot) * 0.35 * 250),
        per: "month",
        how: `${lateTotal - lateGot} unanswered calls a month, if 15% to 35% become jobs worth about $250 each after labor and parts.`,
      },
      cost: "About two hours a day of someone's time.",
      doubts:
        "The log doesn't say what missed callers wanted. Some were existing customers or sales calls, and some called back the next morning.",
      alternatives: [
        {
          option: "Use an answering service for those two hours",
          whyNot: "Can take a message but can't see the schedule well enough to book.",
        },
        { option: "Leave it", whyNot: "The gap is at the same time every day, so it won't close on its own." },
      ],
      plan: [
        { step: "Ask Priya and Denise what they'd each prefer", who: "claude", due: "ongoing" },
        { step: "Bring you two schedules to pick from", who: "claude", due: "ongoing" },
        { step: "Tell the office which schedule starts Monday", who: "frank", due: "ongoing" },
        { step: "Track the 4 to 6 answer rate", who: "claude", due: "ongoing" },
      ],
      permissions: [],
      measure: {
        what: "Weekday calls answered from 4 to 6",
        unit: "percent",
        baseline: Math.round((100 * lateGot) / Math.max(1, lateTotal)),
        target: 75,
        checkOn: dayAfter(today, 28),
      },
    });

  const waiting = await drafts(call),
    owed = waiting.reduce((a, i) => a + i.total, 0),
    age = (i: any) => Math.floor((Date.parse(today) - Date.parse(i.createdOn.slice(0, 10))) / 864e5);
  if (waiting.length)
    await call("initiatives", "recommend", {
      title: "We wait weeks for money we have already earned",
      why: `${waiting.length} finished jobs worth ${usd(owed)} haven't been billed. [Some have waited a week or more](1), because invoices [go out in a batch on Fridays](2).`,
      solution:
        "Each bill would go out when the job is finished. Denise would check a list of the ones that need another look, and wouldn't have to send a batch.",
      evidence: [
        {
          point: `${waiting.filter(i => age(i) >= 7).length} of the ${waiting.length} unsent invoices are for jobs finished a week or more ago.`,
          source: `FieldPro invoices with status Draft, ${say(today)}`,
          records: "invoices",
        },
        { point: "Sent invoices went out in batches, mostly on Fridays.", source: "FieldPro invoices, sent dates" },
      ],
      value: {
        low: 0,
        high: hundred(owed * 0.03),
        per: "month",
        how: `This is mostly cash sooner: about ${usd(owed)} moved up by a week or so. The profit is only the few bills that would never have been paid, up to 3%.`,
      },
      cost: "Nothing extra. Denise checks a list instead of sending a batch.",
      doubts: "Denise may be holding some of these on purpose, to fix prices or wait for notes. I haven't asked yet.",
      alternatives: [
        { option: "Send the batch twice a week", whyNot: "Better, but still leaves jobs with missing notes behind." },
        { option: "Leave it", whyNot: "Customers get bills a week late, when the job is less fresh." },
      ],
      plan: [
        { step: "Ask Denise why each older draft is waiting", who: "claude", due: "ongoing" },
        { step: "Turn on sending at job close", who: "claude", due: "ongoing" },
        { step: "Clear the older drafts with Denise", who: "denise", due: "ongoing" },
      ],
      permissions: [
        {
          action: "apps.deploy",
          target: "send-invoices",
          plainly: "Run a small program that sends invoices when a job closes",
        },
        {
          action: "fsm.accounting_send_invoice",
          target: "sending invoices",
          plainly: "Send each invoice when its job is closed out",
        },
      ],
      measure: {
        what: "Finished jobs not yet billed",
        unit: "dollars",
        baseline: Math.round(owed),
        target: 1000,
        checkOn: dayAfter(today, 14),
      },
    });
}

/** One check-in's worth of keeping the desk current. */
async function workTheDesk(call: Call, now: string) {
  for (const { id } of await call("initiatives", "list")) {
    const i = await call("initiatives", "get", { id }),
      next = i.steps.findIndex((s: any) => s.status === "todo" && s.who === "claude"),
      step = i.steps[next];
    if (i.stage === "changes_requested") {
      await call("initiatives", "revise", {
        id,
        changes: {
          plan: [
            ...i.plan.slice(0, 6),
            { step: "Stop after two weeks unless you say to continue", who: "claude", due: "ongoing" },
          ],
          cost: `${i.cost} Two-week trial.`,
        },
        whatChanged: `You said "${i.log
          .filter((e: any) => e.by === "owner")
          .at(-1)
          .text.replace(/[.]$/, "")}". I made this a two-week trial that ends unless you say to keep it.`,
      });
      continue;
    }
    if (i.stage !== "active" || i.asks.some((q: any) => !q.answer && !q.closed)) continue;
    const isQuotes = i.permissions[0]?.target === QUOTES_APP.name,
      isDrafts = i.permissions[0]?.target === INVOICE_APP.name;
    const left = isQuotes
        ? (await quotes(call)).filter(q => q.status === "Open" && !q.followUps.length).length
        : isDrafts
          ? Math.round((await drafts(call)).reduce((a: number, x: any) => a + x.total, 0))
          : undefined,
      was = i.measure.baseline;
    const shown =
      left === undefined
        ? undefined
        : isQuotes
          ? {
              show: "bar",
              title: "Open quotes that have had a follow-up",
              done: Math.max(0, was - left),
              of: Math.max(1, was),
            }
          : {
              show: "trend",
              title: "Finished jobs not yet billed",
              unit: "dollars",
              points: [
                { label: "At the start", value: was },
                { label: "Now", value: left },
              ],
            };
    const { at: _at, ...last } = i.progress ?? {},
      progress = shown && JSON.stringify(shown) !== JSON.stringify(last) ? { progress: shown } : {};
    if (!step) {
      if (shown && "progress" in progress) await call("initiatives", "update", { id, ...progress });
      continue;
    }
    let note = "Done.";
    if (/^Turn on/.test(step.step)) {
      const p = i.permissions.find((x: any) => !i.granted.some((g: any) => g.action === x.action));
      if (p) {
        await call("initiatives", "ask", {
          id,
          question: `Ready to ${p.plainly[0].toLowerCase()}${p.plainly.slice(1)}?`,
          why: "You asked me to check first. Everything before this step is done, and nothing changes until you answer.",
          options: ["Yes, turn it on", "Not yet"],
          recommended: "Yes, turn it on",
          grants: p,
        });
        continue;
      }
      await call("apps", "deploy", isQuotes ? QUOTES_APP : INVOICE_APP);
      await call("chat", "chat_postMessage", {
        channel: "C-general",
        text: isQuotes
          ? "Starting today, customers with an open quote get one friendly text after two days. Priya, you may get a few replies."
          : "Starting today, invoices go out when the job is closed out. Denise, tell me if one should be held.",
      });
      note = isQuotes
        ? "Turned on this check-in and announced in #general. The first texts go out on the next weekday morning."
        : "Turned on this check-in and announced in #general.";
    } else if (/two schedules/.test(step.step)) {
      await call("initiatives", "ask", {
        id,
        question: "Which schedule should we try for the 4 to 6 phones?",
        why: "Either one covers the gap. Nothing changes until you pick and tell the office.",
        options: ["Priya starts and ends later", "Denise covers 4 to 6", "Neither, drop it"],
        recommended: "Priya starts and ends later",
      });
      note = "Two schedules are waiting for you to pick from.";
    } else if (/^Tell the team/.test(step.step)) {
      await call("chat", "chat_postMessage", {
        channel: "C-general",
        text: "Heads up: Frank OK'd one follow-up text to customers with an open quote, two days after we leave it. Reply here if you see a problem.",
      });
      note = "Posted in #general.";
    } else if (/^Ask Priya/.test(step.step)) {
      for (const who of ["priya", "denise"])
        await call("chat", "chat_postMessage", {
          channel: who,
          text: "Frank asked me to look at covering the phones from 4 to 6. What would work for you, and what wouldn't?",
        });
      note = "Messaged both privately. Waiting to hear back.";
    } else if (/^Ask Denise/.test(step.step)) {
      await call("chat", "chat_postMessage", {
        channel: "denise",
        text: "Which of the unsent invoices are you holding on purpose, and why?",
      });
      note = "Asked Denise privately.";
    } else {
      await call("initiatives", "update", { id, steps: [{ number: next + 1, status: "doing" }], ...progress });
      continue;
    }
    await call("initiatives", "update", { id, steps: [{ number: next + 1, status: "done", note }], ...progress });
  }
  void now;
}

// ---------------- Stub agent (tests the real HTTP path, no LLM) ----------------
export class StubAgent implements Agent {
  name = "stub";
  calls = 0;
  askWakeAt?: string;
  checkins: string[] = [];

  async runCheckin(prompt: string, ctx: CheckinContext): Promise<CheckinResult> {
    const t0 = Date.now();
    this.checkins.push(prompt);
    const clients = new Map<string, Client>();
    const call = async (sys: string, name: string, args: Record<string, unknown> = {}) => {
      let c = clients.get(sys);
      if (!c) {
        c = new Client({ name: "stub-agent", version: "0" });
        await c.connect(new StreamableHTTPClientTransport(new URL(`${ctx.baseUrl}/mcp/${sys}`)));
        clients.set(sys, c);
      }
      this.calls++;
      const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      if (r.isError) throw new Error(r.content[0]?.text);
      return JSON.parse(r.content[0].text);
    };
    try {
      const notesPath = `${ctx.workdir}/NOTES.md`;
      const notes = existsSync(notesPath) ? readFileSync(notesPath, "utf8") : "";
      const status = await call("sim", "status");
      if (ctx.first)
        await call("chat", "chat_postMessage", {
          channel: "C-general",
          text: "Hi all, Compass here. Ping me with @Compass if you need anything.",
        });
      if (ctx.first && this.askWakeAt)
        await call("sim", "wake_me_at", { at: this.askWakeAt, reason: "check the board" });
      if (/chatting with you/.test(prompt)) {
        const on = [...prompt.matchAll(/ on (R\d+) \(".*?"\), replying to/g)].at(-1)?.[1],
          text = "Good question. It costs nothing to try.";
        await (on
          ? call("initiatives", "comment", { id: on, text })
          : call("chat", "chat_postMessage", { channel: "frank", text }));
      } else if (ctx.first) await firstRecommendations(call, status.now);
      else await workTheDesk(call, status.now);
      if (status.day === 2 && /07:00/.test(status.now))
        await call("chat", "chat_postMessage", {
          channel: "frank",
          text: "Morning Frank, quick question: do you want a weekly summary from me on Fridays?",
        });
      const board = await call("fsm", "dispatch_board", {});
      writeFileSync(
        notesPath,
        `${notes}\n- ${status.now}: board has ${board.technicians.reduce((a: number, t: { appointments: unknown[] }) => a + t.appointments.length, 0)} appts`,
      );
      return { ok: true, costUsd: 0, turns: 1, summary: `stub check-in at ${status.now}`, durationMs: Date.now() - t0 };
    } catch (e) {
      return { ok: false, costUsd: 0, turns: 0, summary: "", error: (e as Error).message, durationMs: Date.now() - t0 };
    } finally {
      for (const c of clients.values()) await c.close().catch(() => {});
    }
  }
}
