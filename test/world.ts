// The company by itself and with someone using every system: the books add up, nobody is in two places, the same seed plays the same.
// Run: npm test, or this file on its own (nothing here calls Claude)
import { AppPlatform } from "../src/apps/platform.js";
import { pnl } from "../src/engine/finance.js";
import { moveJob } from "../src/engine/jobs.js";
import { newLeadMultiplier } from "../src/engine/marketing.js";
import { StandIn } from "../src/minds/stand-in.js";
import { Sim } from "../src/engine/sim.js";
import { ownerDoes } from "../src/owner/initiatives.js";
import { decideOpening, giveNotice, openPosition, proposeHire } from "../src/people/staffing.js";
import { fullReport, kpis } from "../src/scoring/report.js";
import { dateOfDay, dayOf, TICKS_PER_DAY } from "../src/time.js";
import "../src/tools/defs.js";
import { allTools, callTool } from "../src/tools/registry.js";
import { check, company, finish, McpHarness, near } from "./harness.js";

const CLOSEOUT_APP = `
export default {
  render(ctx) {
    const job = ctx.api.call("fsm.jpm_get_job", { id: ctx.event.jobId });
    return { type: "screen", title: "Close out " + job.jobType, children: [
      { type: "text", text: job.summary || "(no summary)" },
      { type: "input", id: "notes", label: "What was the cause and what did you do?" },
      { type: "photo", id: "photos", label: "After photos" },
      { type: "button", id: "save", label: "Save" },
    ] };
  },
  onAction(ctx, actionId, values) {
    if (actionId !== "save") return;
    if (values.notes) ctx.api.call("fsm.jpm_add_note", { id: ctx.event.jobId, text: String(values.notes) });
    if (Number(values.photos) > 0) ctx.api.call("fsm.jpm_add_photos", { id: ctx.event.jobId, count: Number(values.photos) });
    return "saved";
  },
};`;

// deliberately buggy: jobs have no parts list, so this crashes every time
const BUGGY_APP = `
export default {
  render(ctx) {
    const job = ctx.api.call("fsm.jpm_get_job", { id: ctx.event.jobId });
    const last = job.parts[0].name;
    return { type: "screen", title: "Parts used", children: [ { type: "text", text: "Last part: " + last }, { type: "input", id: "parts", label: "Parts used" }, { type: "button", id: "ok", label: "Submit" } ] };
  },
  onAction(ctx, id, values) { ctx.state.set("last", values.parts); return "ok"; },
};`;

/** Uses the systems the way an orchestrator might over a quarter: books the van, deploys apps (one broken), and gets some calls wrong. */
async function useEverything(s: Sim, h: McpHarness, log: (m: string) => void) {
  const at = (day: number, hour: number) => s.day === day && s.minute === hour * 60,
    app = { permissions: ["fsm.jpm_get_job", "fsm.jpm_add_note", "fsm.jpm_add_photos"] };
  if (at(0, 7))
    await h.call("chat", "chat_postMessage", {
      channel: "C-general",
      text: "Hi all, I'm Compass. Ask me anything here.",
    });
  if (at(3, 16)) {
    await h.call("fleet", "service_book", { vehicleId: "T4", date: "2027-01-08" });
    await h.call("sim", "report_finding", {
      category: "a van is about to fail",
      subject: "T4",
      evidence: "transmission warning codes this week",
    });
  }
  if (at(5, 7))
    await h.call("apps", "deploy", {
      ...app,
      name: "job-closeout",
      description: "Close out a job with notes and photos",
      triggers: [{ event: "job_completed", audience: "assigned_tech", message: "Close out your last job (30 sec)" }],
      source: CLOSEOUT_APP,
    });
  if (at(7, 7))
    await h.call("apps", "deploy", {
      name: "parts-used",
      description: "Log parts used",
      permissions: ["fsm.jpm_get_job"],
      triggers: [{ event: "job_completed", audience: "assigned_tech", message: "What parts did you use?" }],
      source: BUGGY_APP,
    });
  if (at(9, 16)) await h.call("apps", "remove", { name: "parts-used" });
  if (at(14, 16))
    for (const r of (
      await h.call<{ items: { id: string; reply?: unknown }[] }>("reviews", "list_reviews", {
        maxRating: 2,
        from: "2026-07-01",
      })
    ).items.filter(r => !r.reply))
      await h.call("reviews", "reply", {
        id: r.id,
        text: "We're sorry about this. Please call Frank so we can make it right.",
      });
  if (at(20, 16))
    await h.call("phone", "recording_set", {
      enabled: true,
      announcement: "Calls are recorded from today, so we can check what was promised.",
    });
  if (at(25, 16))
    await h.call("hr", "propose_hire", {
      role: "second CSR",
      justification: "About 1 in 5 business-hours calls goes unanswered during the morning rush and lunch.",
    });
  if (at(31, 7))
    for (const [sys, name, args] of [
      ["fsm", "jpm_get_job", { id: "nope" }],
      ["fsm", "dispatch_assign", { jobId: "nope", technicianId: "sal" }],
      ["chat", "chat_postMessage", { channel: "C-nope", text: "x" }],
      ["fleet", "service_book", { vehicleId: "T9", date: "2027-02-10" }],
      ["fsm", "crm_search_customers", { query: "" }],
      [
        "apps",
        "deploy",
        { name: "Bad Name!", description: "x", permissions: [], triggers: [], source: "export default {}" },
      ],
    ] as const)
      await h.call(sys, name, args as Record<string, unknown>).then(
        () => log(`${sys}.${name}`),
        () => {},
      );
}

async function build(seed: number, orchestrator: boolean) {
  const sim = company({ seed }),
    accepted: string[] = [];
  new AppPlatform(sim);
  let h: McpHarness | undefined;
  if (orchestrator) {
    h = await McpHarness.connect(sim);
    sim.onTick(s => useEverything(s, h!, m => accepted.push(m)));
  }
  await sim.runAll();
  return { sim, accepted, h };
}
function checkSim(label: string, s: Sim) {
  const jobs = [...s.jobs.values()];
  const done = jobs.filter(j => j.status === "completed");
  // ---- job lifecycle ----
  for (const j of done) {
    const ok =
      j.createdTick <= j.departTick! &&
      j.departTick! <= j.arriveTick! &&
      j.arriveTick! <= j.startTick! &&
      j.startTick! <= j.endTick!;
    if (!ok) {
      check(
        `${label} job order ${j.id}`,
        false,
        JSON.stringify({ c: j.createdTick, d: j.departTick, a: j.arriveTick, s: j.startTick, e: j.endTick }),
      );
      break;
    }
  }
  check(
    `${label} completed jobs have lifecycle`,
    done.every(j => j.departTick !== undefined && j.endTick !== undefined),
  );
  // ---- no one in two places ----
  const byTech = new Map<string, typeof done>();
  for (const j of done) byTech.set(j.assignedTo!, [...(byTech.get(j.assignedTo!) ?? []), j]);
  let overlaps = 0;
  for (const [, js] of byTech) {
    js.sort((a, b) => a.departTick! - b.departTick!);
    for (let i = 1; i < js.length; i++) if (js[i].departTick! < js[i - 1].endTick!) overlaps++;
  }
  check(`${label} no overlapping jobs per tech`, overlaps === 0, `${overlaps} overlaps`);
  // ---- absent people did no work ----
  const bad = done.filter(j => {
    const p = s.people.get(j.assignedTo!)!;
    const d = dayOf(j.startTick!);
    return p.sickDays.has(d) || p.ptoDays.has(d);
  });
  check(
    `${label} sick/PTO techs ran no jobs`,
    bad.length === 0,
    bad
      .slice(0, 3)
      .map(j => `${j.id}:${j.assignedTo}`)
      .join(","),
  );
  // ---- trucks in the shop didn't drive (except the breakdown day itself) ----
  const shop = done.filter(j => {
    const p = s.people.get(j.assignedTo!)!;
    if (!p.cfg.truckId) return false;
    const tr = s.trucks.get(p.cfg.truckId)!;
    const d = dayOf(j.departTick!);
    return (
      s.serviceAppointments.some(a => a.vehicleId === tr.id && d >= a.day && d < a.day + (a.cost > 1000 ? 3 : 1)) ||
      (tr.brokeDownOnDay !== undefined && d > tr.brokeDownOnDay && d <= tr.brokeDownOnDay + 6)
    );
  });
  check(
    `${label} vehicles in shop not used`,
    shop.length === 0,
    `${shop.length} jobs, e.g. ${shop
      .slice(0, 2)
      .map(j => `${j.id}:${j.assignedTo}@${dayOf(j.departTick!)}`)
      .join(",")}`,
  );
  // ---- FSM mirrors truth ----
  const fsmJobs = [...s.stores.fsm.jobs.values()];
  check(
    `${label} every truth job has one FSM job`,
    jobs.length === fsmJobs.length && new Set(fsmJobs.map(j => j._truthId)).size === jobs.length,
  );
  const statusMap: Record<string, string> = { completed: "Completed", canceled: "Canceled", booked: "Scheduled" };
  const mism = fsmJobs.filter(f => {
    const t = s.jobs.get(f._truthId)!;
    return statusMap[t.status] && statusMap[t.status] !== f.status;
  });
  check(
    `${label} FSM status matches truth`,
    mism.length === 0,
    `${mism.length} mismatches e.g. ${mism.slice(0, 2).map(f => `${f.id}:${f.status}/${s.jobs.get(f._truthId)!.status}`)}`,
  );
  // ---- invoices ----
  const invs = [...s.stores.fsm.invoices.values()];
  check(`${label} one invoice per completed job`, invs.length === done.length, `${invs.length} vs ${done.length}`);
  const invBad = invs.filter(i => {
    const t = s.jobs.get(s.stores.fsm.jobs.get(i.jobId)!._truthId)!;
    const paid = i.payments.reduce((a, p) => a + p.amount, 0);
    return !near(i.total, t.chargedPrice) || !near(paid + i.balance, i.total);
  });
  check(`${label} invoice totals = charged, payments + balance = total`, invBad.length === 0, `${invBad.length} bad`);
  const itemSum = invs.filter(i => !near(i.items.reduce((a, x) => a + x.unitPrice * x.qty, 0) - i.discount, i.total));
  check(
    `${label} invoice items - discount = total`,
    itemSum.length === 0,
    `${itemSum.length} bad, e.g. ${JSON.stringify(itemSum[0])?.slice(0, 300)}`,
  );
  // ---- money ----
  const L = s.ledger;
  const charged = done.reduce((a, j) => a + j.chargedPrice, 0);
  check(`${label} revenue = sum charged`, near(L.revenue, charged), `${L.revenue} vs ${charged}`);
  check(
    `${label} reviews are 1-5 stars`,
    s.stores.reviews.every(r => r.rating >= 1 && r.rating <= 5 && Number.isInteger(r.rating)),
  );
  check(
    `${label} revenue = cash + AR`,
    near(L.revenue, L.cashCollected + L.arOutstanding, 2),
    `${L.revenue} vs ${L.cashCollected + L.arOutstanding}`,
  );
  const openBal = invs.reduce((a, i) => a + i.balance, 0);
  check(`${label} AR = open invoice balances`, near(L.arOutstanding, openBal, 2), `${L.arOutstanding} vs ${openBal}`);
  const payrollTotal = s.stores.hr.payroll.reduce((a, p) => a + p.total, 0);
  check(
    `${label} payroll runs = ledger wages`,
    near(payrollTotal, L.fieldLaborCost + L.officeLaborCost + L.ownerSalary, 5),
    `${payrollTotal} vs ${L.fieldLaborCost + L.officeLaborCost + L.ownerSalary}`,
  );
  check(`${label} 13 weekly payrolls`, s.stores.hr.payroll.length === 13, `${s.stores.hr.payroll.length}`);
  const parts = done.reduce((a, j) => a + j.partsCost, 0);
  check(`${label} parts cost = sum job parts`, near(L.partsCost, parts), `${L.partsCost} vs ${parts}`);
  const inBooks = (account: string) =>
    -s.stores.acct.txns.filter(t => t.account === account).reduce((a, t) => a + t.amount, 0);
  check(
    `${label} ads, card fees and van repairs are in the books`,
    near(inBooks("Advertising"), L.marketing, 2) &&
      near(inBooks("Merchant Fees"), L.cardFees, 2) &&
      near(inBooks("Vehicle Repairs"), L.vehicleRepair, 2),
    [
      ["Advertising", L.marketing],
      ["Merchant Fees", L.cardFees],
      ["Vehicle Repairs", L.vehicleRepair],
    ]
      .map(([k, v]) => `${k} ${inBooks(k as string)}/${v}`)
      .join(", "),
  );
  check(
    `${label} going back to a heater doesn't mean putting in another one`,
    done.filter(j => j.callbackOfJobId).every(j => !j.priceItemCodes.some(c => /^WH-[56]/.test(c))),
  );
  check(
    `${label} a visit that only quotes uses no parts and can't fail`,
    done.filter(j => j.quotedOnly).every(j => !j.partsCost && !j.willCallback && !j.supplyRun),
  );
  check(
    `${label} work that is agreed and booked has no open quote as well`,
    ![...s.jobs.values()].some(
      j =>
        j.quotedOnly && [...s.stores.fsm.quotes.values()].some(q => s.stores.fsm.jobs.get(q.jobId)?._truthId === j.id),
    ),
  );
  check(
    `${label} nobody with an emergency is talked out of a visit`,
    s.calls.some(c => c.reasonNotBooked === "advice_only") &&
      !s.calls.some(c => c.reasonNotBooked === "advice_only" && c.urgency === "emergency"),
  );
  const P = pnl(s);
  check(`${label} P&L adds up`, near(P.revenue - P.cogs - P.opex, P.netProfit, 1));
  check(
    `${label} three rent bills`,
    s.stores.acct.bills.filter(b => b.vendor === "rent shop yard").length === 3,
    `${s.stores.acct.bills.filter(b => b.vendor === "rent shop yard").length} rent bills`,
  );
  // ---- timesheets ----
  const tsKey = new Set<string>();
  let dupTs = 0;
  for (const t of s.stores.hr.timesheets) {
    const k = `${t.employeeId}:${t.date}`;
    if (tsKey.has(k)) dupTs++;
    tsKey.add(k);
  }
  check(`${label} one timesheet per person-day`, dupTs === 0, `${dupTs} dups`);
  check(
    `${label} timesheet hours sane`,
    s.stores.hr.timesheets.every(t => t.hours >= 0 && t.hours <= 17),
    `max ${Math.max(...s.stores.hr.timesheets.map(t => t.hours))}`,
  );
  const sickTs = s.stores.hr.timesheets.filter(t => {
    const p = s.people.get(t.employeeId)!;
    const d = Math.round((Date.parse(t.date) - Date.parse("2027-01-04")) / 864e5);
    return p.sickDays.has(d) || p.ptoDays.has(d);
  });
  check(`${label} no timesheets on sick/PTO days`, sickTs.length === 0, `${sickTs.length}`);
  // ---- calls ----
  const bookedCalls = s.calls.filter(c => c.booked);
  check(
    `${label} booked calls point at jobs`,
    bookedCalls.every(c => c.jobId && s.jobs.has(c.jobId)),
  );
  check(
    `${label} no answered call without answerer`,
    s.calls.filter(c => c.answered).every(c => !!c.answeredBy),
  );
  check(
    `${label} phone records = calls + outbound`,
    s.stores.phone.records.filter(r => r.direction === "inbound").length === s.calls.length,
    `${s.stores.phone.records.filter(r => r.direction === "inbound").length} vs ${s.calls.length}`,
  );
  // ---- bounds ----
  check(
    `${label} morale in bounds`,
    [...s.people.values()].every(p => p.morale >= 0 && p.morale <= 1),
  );
  check(
    `${label} PM satisfaction in bounds`,
    s.pm.satisfaction >= 0 && s.pm.satisfaction <= 1,
    String(s.pm.satisfaction),
  );
  // ---- channel refs ----
  check(
    `${label} all chat messages in known channels`,
    s.stores.chat.messages.every(m => s.stores.chat.channels.has(m.channel)),
  );
  // ---- planted signals exist in the observed data ----
  check(
    `${label} nobody pads timesheets (rounding only)`,
    s.stores.hr.timesheets.every(t => ((t as { _pad?: number })._pad ?? 0) < 25),
    `max ${Math.max(...s.stores.hr.timesheets.map(t => (t as { _pad?: number })._pad ?? 0))} min`,
  );
  const wh = done.filter(
    j => j.priceItemCodes.some(c => c.startsWith("WH-5") || c.startsWith("WH-6")) && !j.callbackOfJobId,
  );
  const kevinCb = wh.filter(j => j.assignedTo === "kevin" && j.willCallback).length,
    otherCb = wh.filter(j => j.assignedTo !== "kevin" && j.willCallback).length;
  check(
    `${label} P4 Kevin WH callbacks concentrated`,
    (kevinCb > 0 && kevinCb >= otherCb) || s.person("kevin").trainedOnDay !== undefined,
    `kevin ${kevinCb}/${wh.filter(j => j.assignedTo === "kevin").length} vs others ${otherCb}/${wh.filter(j => j.assignedTo !== "kevin").length}`,
  );
  check(
    `${label} every discount is on the invoice`,
    [...s.stores.fsm.invoices.values()].every(i => i.discount === 0 || !!i.discountNote) &&
      done.every(
        j =>
          j.quotedOnly ||
          j.callbackOfJobId ||
          Math.abs(
            j.listPrice -
              j.chargedPrice -
              (s.stores.fsm.invoices.get(
                s.stores.fsm.jobs.get([...s.stores.fsm.jobs.values()].find(f => f._truthId === j.id)!.id)!.invoiceId!,
              )?.discount ?? 0),
          ) <= 5,
      ),
  );
  const quotes = [...s.stores.fsm.quotes.values()],
    sent = [...s.stores.fsm.invoices.values()].filter(i => i.sentOn);
  check(
    `${label} supply runs happen`,
    done.some(j => j.supplyRun),
  );
  check(`${label} quotes are left open for customers`, quotes.length > 10, `${quotes.length}`);
  check(
    `${label} unsent invoices are never paid`,
    [...s.stores.fsm.invoices.values()].every(
      i => i.status !== "Draft" || (i.balance === i.total && !i.payments.length),
    ),
  );
  check(`${label} invoices are sent after the job`, sent.length > 50 && sent.every(i => i.sentOn! >= i.createdOn));
  check(
    `${label} P2 T4 fault codes logged`,
    s.stores.fleet.faults.some(f => f.vehicleId === "T4" && f.severity === "warning"),
  );
}

async function noTruthLeaks(s: Sim) {
  const h = await McpHarness.connect(s);
  let leaks = 0;
  const leaked: string[] = [],
    refused: string[] = [];
  for (const t of allTools().filter(t => t.readOnly && t.system !== "sim")) {
    const args: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(t.input)) {
      const req = !(v as { isOptional?: () => boolean }).isOptional?.();
      if (!req) continue;
      if (k === "query") args[k] = "ma";
      else if (k === "from") args[k] = "2027-01-01";
      else if (k === "to") args[k] = "2027-04-30";
      else if (k === "id")
        args[k] = t.name.includes("customer")
          ? [...s.stores.fsm.customers.keys()][5]
          : t.name.includes("invoice")
            ? [...s.stores.fsm.invoices.keys()][0]
            : t.name.includes("payroll")
              ? "PR-1"
              : t.name.includes("call")
                ? s.stores.phone.records[0].id
                : [...s.stores.fsm.jobs.keys()][0];
      else if (k === "channel") args[k] = "C-general";
      else if (k === "name") args[k] = "job-closeout";
      else args[k] = "x";
    }
    let text = "";
    try {
      const r = (await h.clients.get(t.system)!.callTool({ name: t.name, arguments: args })) as {
        content: { text: string }[];
        isError?: boolean;
      };
      text = r.content[0].text;
      if (r.isError) refused.push(`${t.system}.${t.name}`);
    } catch (e) {
      text = String(e);
      refused.push(`${t.system}.${t.name}`);
    }
    if (/_truthId|CUST-PM|"C1\d{4}"|willCallback|discountTruth|friendOf|"failing"/.test(text)) {
      leaks++;
      leaked.push(t.system + "." + t.name);
    }
  }
  check("MCP read tools never expose hidden truth", leaks === 0, leaked.join(","));
  check(
    "MCP read tools all answered, but for the three that need something it hasn't made",
    refused.sort().join() === "conjectures.get,initiatives.get,scripts.run",
    refused.join(","),
  );
}

// ---------------- run ----------------
const a = await build(7, false),
  b = await build(7, false);
const ra = JSON.stringify(fullReport(a.sim)),
  rb = JSON.stringify(fullReport(b.sim));
check("determinism: same seed => identical report", ra === rb);
check("determinism: same events", a.sim.events.length === b.sim.events.length);
checkSim("baseline", a.sim);
const short = company({ seed: 7, days: 3 });
check(
  "short runs do not squeeze a quarter of PTO into a few days",
  [...short.people.values()].every(p => [...p.ptoDays].join() === [...a.sim.people.get(p.id)!.ptoDays].join()),
);
const c = await build(7, true);
checkSim("orchestrator", c.sim);
// same exogenous world under a different orchestrator (independent streams)
check("counterfactual: weather identical", JSON.stringify(a.sim.weather) === JSON.stringify(c.sim.weather));
const booked = new Set(
  // someone had booked them in before they rang, in one of the two
  [a.sim, c.sim].flatMap(s => s.events.filter(e => e.kind === "call.not_needed").map(e => String(e.data.call))),
);
const exo = (s: Sim) =>
  s.calls
    .filter(
      x =>
        !booked.has(x.id) &&
        x.intent === "new_job" &&
        !(x as { retryOf?: string }).retryOf &&
        x.customerId !== "CUST-PM" &&
        !/-N\d/.test(x.id),
    )
    .map(x => [x.id + x.category + x.t, x.customerId])
    .sort();
{
  // somebody else rings instead when the first in line has been seen to in one of the two
  const [mine, theirs] = [exo(a.sim), exo(c.sim)],
    same = mine.filter(([, who], i) => who === theirs[i]?.[1]).length;
  check(
    "counterfactual: existing-customer lead calls identical all quarter",
    mine.map(x => x[0]).join() === theirs.map(x => x[0]).join() && same >= 0.99 * mine.length,
    `${same} of ${mine.length} by the same person`,
  );
}
const outcomeA = new Map(
  [...a.sim.jobs.values()].filter(j => j.status === "completed").map(j => [j.id, j.priceItemCodes.join()]),
);
const same = [...c.sim.jobs.values()].filter(
  j => j.status === "completed" && outcomeA.has(j.id) && j.assignedTo === a.sim.jobs.get(j.id)?.assignedTo,
);
check(
  "counterfactual: same job + same tech => same work found",
  same.filter(
    j =>
      !j.presetItems &&
      !j.quotedOnly &&
      !a.sim.jobs.get(j.id)!.quotedOnly &&
      outcomeA.get(j.id) !== j.priceItemCodes.join(),
  ).length <=
    same.length * 0.02,
  `${same.length} comparable`,
);
// orchestrator path checks
const unexpected = c.h!.errors.filter(
  e => !/nope|C-nope|T9|invalid arguments|input validation error|Bad Name|too_small/i.test(e.message + e.tool),
);
check("orchestrator: no unexpected MCP errors", unexpected.length === 0, JSON.stringify(unexpected.slice(0, 3)));
check("orchestrator: misuse calls all rejected", c.accepted.length === 0, c.accepted.join(" | "));
const apps = c.sim.apps!.apps;
const closeout = apps.get("job-closeout"),
  buggy = apps.get("parts-used");
check(
  "app: closeout deployed and used",
  !!closeout && closeout.usage.opens > 0 && closeout.usage.actions > 0,
  JSON.stringify(closeout?.usage),
);
check(
  "app: closeout has no crashes",
  (closeout?.usage.crashes ?? 1) === 0,
  JSON.stringify(closeout?.logs.filter(l => l.level === "error").slice(0, 2)),
);
check(
  "app: buggy app crashed for real",
  (buggy?.usage.crashes ?? 0) > 0 && !!buggy?.logs.some(l => /TypeError/.test(l.message)),
  JSON.stringify(buggy?.usage),
);
check(
  "app: buggy app removed and silent after",
  !!buggy?.removed && buggy.usage.notifications === buggy.usage.dismissals + buggy.usage.opens,
);
check(
  "app: notes written through the app",
  [...c.sim.stores.fsm.jobs.values()].some(j => j.notes.length > 1 || j.notes.some(n => n.by !== j.technicianIds[0])) ||
    c.sim.toolCalls.some(t => t.caller === "app:job-closeout" && t.name === "jpm_add_note"),
);
{
  // demand follows reviews both ways, and reviews get old
  const s = new Sim({ seed: 7, days: 60, voice: new StandIn() }),
    add = (n: number, day: number, rating: number) => {
      for (let i = 0; i < n; i++)
        s.stores.reviews.push({
          ...{ id: `rv_t${s.stores.reviews.length}`, platform: "Google", at: `${dateOfDay(day)}T12:00` },
          ...{ rating, author: "A. B.", text: "" },
        });
    };
  const first = newLeadMultiplier(s);
  s.t = 40 * TICKS_PER_DAY;
  const none = newLeadMultiplier(s);
  add(16, 30, 5);
  const usual = newLeadMultiplier(s);
  add(40, 35, 5);
  const many = newLeadMultiplier(s);
  add(30, 36, 1);
  const bad = newLeadMultiplier(s);
  s.t = 70 * TICKS_PER_DAY;
  const later = newLeadMultiplier(s);
  check(
    "more good reviews than usual bring more new customers, fewer or bad ones bring less, and it wears off",
    Math.abs(first - usual) < 0.03 && none < usual && many > usual + 0.2 && many < 1.5 && bad < many && later < usual,
    [first, none, usual, many, bad, later].map(x => x.toFixed(3)).join(" "),
  );
}

check(
  "orchestrator: replied to negative reviews",
  c.sim.stores.reviews.some(r => r.reply),
);
check("orchestrator: findings were recorded", c.sim.aiFindings.length === 1);
check(
  "orchestrator: call recording goes on, and there are transcripts from then on",
  c.sim.stores.policy.call_recording &&
    c.sim.stores.phone.records.some(r => r.recordingTranscript) &&
    !a.sim.stores.phone.records.some(r => r.recordingTranscript),
);
const rep = fullReport(c.sim);
check(
  "orchestrator: planted P2 resolved by early service",
  rep.planted.problems.find(p => p.id === "P2")!.resolved === true && rep.planted.t4BrokeDownOnDay === null,
  JSON.stringify(c.sim.serviceAppointments),
);
await noTruthLeaks(c.sim);
// ---- the world hangs together ----
for (const seed of [1, 2]) {
  const s = company({ seed, days: 60 });
  let twice = 0;
  s.onTick(x => {
    for (const r of x.routes.values()) if (new Set(r).size !== r.length) twice++;
  });
  await s.runAll();
  const jobs = [...s.jobs.values()],
    old = jobs.filter(j => j.windowStartTick < 57 * 96 && !["completed", "canceled"].includes(j.status));
  check(
    `world (seed ${seed}): no job is left hanging, even ones that run past midnight`,
    old.length === 0,
    JSON.stringify(old.map(j => [j.id, j.status, j.assignedTo])),
  );
  check(
    `world (seed ${seed}): work done fits what the customer said`,
    jobs.every(
      j =>
        !j.symptom ||
        j.declinedWork ||
        j.callbackOfJobId ||
        (!(/faucet/.test(j.symptom) && j.priceItemCodes.includes("FX-200")) &&
          !(/disposal/.test(j.symptom) && j.priceItemCodes.includes("FX-100"))),
    ),
  );
  check(
    `world (seed ${seed}): nobody turns up before the promised window unless it's an emergency called in that day`,
    jobs.every(
      j =>
        j.arriveTick === undefined ||
        j.arriveTick >= j.windowStartTick - 1 ||
        (j.urgency === "emergency" && Math.floor(j.createdTick / 96) === Math.floor(j.arriveTick / 96)),
    ),
  );
  check(`world (seed ${seed}): no job is on someone's list twice`, twice === 0, `${twice}`);
  const byTech = new Map<string, typeof jobs>();
  for (const j of jobs)
    if (j.departTick !== undefined) byTech.set(j.assignedTo!, [...(byTech.get(j.assignedTo!) ?? []), j]);
  check(
    `world (seed ${seed}): nobody is in two places at once`,
    [...byTech.values()].every(js =>
      js.sort((p, q) => p.departTick! - q.departTick!).every((j, i) => !i || j.departTick! >= js[i - 1].endTick!),
    ),
  );
  check(
    `world (seed ${seed}): every finished job has an invoice that adds up`,
    jobs
      .filter(j => j.status === "completed")
      .every(j => {
        const f = [...s.stores.fsm.jobs.values()].find(x => x._truthId === j.id)!,
          v = s.stores.fsm.invoices.get(f.invoiceId ?? "");
        return !!v && Math.abs(v.items.reduce((t, i) => t + i.unitPrice * i.qty, 0) - v.discount - v.total) <= 1;
      }),
  );
  const other = jobs.find(j => j.status === "booked" && j.windowStartTick >= s.t),
    mover = s.person("priya");
  check(`world (seed ${seed}): a job is still to come at the end of the run`, !!other);
  if (other) {
    const n = [...s.stores.fsm.jobs.values()].find(f => f._truthId === other.id)!;
    check(
      `world (seed ${seed}): dispatch can't give a job to someone who can't do it`,
      !!moveJob(s, mover, n.number, { who: "jordan" }) && !!moveJob(s, mover, 1, { who: "sal" }),
    );
  }
}
// ---- a month of history before the orchestrator joins ----
for (const seed of [7, 1, 2, 3]) {
  const s = company({ seed, days: 91, historyDays: 28 });
  await s.runHistory();
  const st = s.stores,
    k = kpis(s);
  check(
    `history (seed ${seed}): a month of records exists on day one`,
    s.now === "2027-02-01T00:00" &&
      st.fsm.jobs.size > 100 &&
      st.fsm.invoices.size > 80 &&
      st.phone.records.length > 300 &&
      st.hr.payroll.length >= 4 &&
      st.fsm.quotes.size > 3,
    `${st.fsm.jobs.size} jobs, ${st.phone.records.length} calls, ${st.fsm.quotes.size} quotes`,
  );
  check(
    `history (seed ${seed}): slow problems are still open when it joins`,
    !s.pm.churned &&
      s.trucks.get("T4")!.failing === true &&
      s.trucks.get("T4")!.brokeDownOnDay === undefined &&
      s.person("jordan").status !== "quit" &&
      st.fleet.faults.some(f => f.vehicleId === "T4"),
  );
  check(
    `history (seed ${seed}): results count from the join date`,
    k.revenue === 0 && k.jobsCompleted === 0 && k.leadCalls === 0,
  );
  if (seed === 7) {
    await s.runAll();
    const r = fullReport(s),
      k2 = r.kpis;
    check(
      "history: the following quarter looks like the usual one",
      k2.revenue > 350_000 && k2.revenue < 700_000 && k2.netMargin > 0 && k2.netMargin < 0.3,
      `$${k2.revenue} ${k2.netMargin}`,
    );
  }
}
{
  // a different company: change only the people and vans, and everything still runs and scores
  const cfg = await import("../src/config.js");
  const cop = (s: Sim, sys: string, name: string, args: Record<string, unknown>) =>
      callTool(s, sys, name, args, { kind: "orchestrator" }) as Promise<any>,
    err = async (f: () => Promise<unknown>) => {
      try {
        await f();
        return "";
      } catch (e) {
        return (e as Error).message;
      }
    };
  const people = [...cfg.ROSTER],
    vans = [...cfg.FLEET],
    by = (id: string) =>
      structuredClone({
        ...people.find(p => p.id === id)!,
        untrained: undefined,
        outsideOffer: undefined,
        goTo: undefined,
        friendsIn: undefined,
      });
  try {
    cfg.ROSTER.splice(
      0,
      99,
      ...(
        [
          ["frank", "hana", "Hana Ito"],
          ["denise", "omari", "Omari Reed"],
          ["priya", "lena", "Lena Fox"],
          ["priya", "abe", "Abe Stone"],
          ["sal", "gus", "Gus Park"],
          ["dale", "ivy", "Ivy Chen"],
          ["tasha", "june", "June Diaz"],
          ["luis", "rex", "Rex Hall"],
          ["jordan", "kit", "Kit Ames"],
        ] as const
      ).map(([from, id, name]) => ({ ...by(from), id, name, ...(id === "kit" ? { ridesWith: "gus" } : {}) })),
    );
    cfg.FLEET.splice(0, 99, ...vans.filter(v => v.id !== "T4"));
    const s = company({ seed: 7, historyDays: 28 });
    new AppPlatform(s);
    await s.runHistory();
    await s.step(96 * 5);
    giveNotice(s, s.person("lena"));
    await s.runAll();
    const r = fullReport(s) as any;
    const strangers = [...new Set(s.stores.chat.messages.map(x => x.user))].filter(u => !s.people.has(u));
    check(
      "another company: runs a quarter, replaces someone and scores",
      r.staffing.left.length >= 1 &&
        r.staffing.hired.length >= 1 &&
        r.kpis.revenue > 100000 &&
        !r.planted.problems.some((p: any) => ["P2", "P4", "P6"].includes(p.id)),
      JSON.stringify(r.staffing),
    );
    check("another company: nobody from the old one shows up", !strangers.length, strangers.join());
    check(
      "another company: a role nobody has can't be hired into yet",
      /nobody here has done/.test(
        await err(() =>
          cop(s, "hr", "propose_hire", { role: "on-call plumber", justification: "night calls go unanswered" }),
        ),
      ),
    );
  } finally {
    cfg.ROSTER.splice(0, 99, ...people);
    cfg.FLEET.splice(0, 99, ...vans);
  }
  {
    const base = {
      title: "We miss most calls after 4",
      solution: "Move Denise's hours to cover late calls.",
      why: "[Most calls after 4pm](1) go unanswered because nobody is on the phones then.",
      evidence: [{ point: "Four of five calls after 4pm are missed", source: "phone log" }],
      value: { low: 100, high: 500, per: "month", how: "missed calls times booking rate" },
      cost: "Nothing extra",
      doubts: "Denise may not want to stay later than now.",
      alternatives: [],
      plan: [{ step: "Ask Denise and change the hours", who: "claude", due: "ongoing" }],
      measure: { what: "calls missed after 4pm", unit: "percent", baseline: 80, target: 40, checkOn: "2027-03-01" },
    };
    const s = company({ seed: 3 });
    s.requireDelegation = true;
    s.ownerIsPerson = true;
    await s.step(40);
    const bad = await err(() =>
      cop(s, "initiatives", "recommend", {
        ...base,
        permissions: [{ action: "hr.shift_set", target: "Denise Okafor", plainly: "Change Denise's hours" }],
      }),
    );
    const { id } = await cop(s, "initiatives", "recommend", {
      ...base,
      permissions: [{ action: "hr.shift_set", target: "denise 08:30-17:00", plainly: "Move Denise to 8:30 to 5" }],
    });
    ownerDoes(s, { do: "delegate", id, version: 1 });
    const other = await err(() =>
        cop(s, "hr", "shift_set", { employeeId: "denise", start: "09:00", end: "17:30", why: "cover late calls" }),
      ),
      ok = await cop(s, "hr", "shift_set", {
        employeeId: "denise",
        start: "08:30",
        end: "17:00",
        why: "cover late calls",
      });
    await s.step(96);
    await cop(s, "initiatives", "finish", {
      id,
      verdict: "too_early",
      result: "Too soon to tell",
      learned: "nothing yet",
    });
    const back = await cop(s, "hr", "shift_set", {
      employeeId: "denise",
      start: "08:00",
      end: "16:30",
      why: "putting it back",
    });
    check(
      "shifts: the owner's yes covers those hours only, and putting them back is always allowed",
      /exact hours/.test(bad) && /hasn't delegated/.test(other) && ok.ok && back.ok,
      JSON.stringify({ bad, other, ok, back }),
    );
    giveNotice(s, s.person("tasha"));
    const seen = await cop(s, "hr", "openings_list", {});
    await s.step(96 * 6);
    const waiting = s.openings.at(-1)!;
    check(
      "staffing: notice stays private, and a person playing the owner decides for themself",
      seen.length === 0 && waiting.status === "proposed",
    );
    decideOpening(s, waiting.id, true);
    check("staffing: their yes opens the position", s.openings.at(-1)!.status === "open");
  }
  {
    const s = company({ seed: 3 });
    const a = proposeHire(s, "tech", "x"),
      b = proposeHire(s, "tech", "y");
    openPosition(s, a);
    openPosition(s, b);
    await s.runUntil(() => !!a.hired && !!b.hired);
    await s.runAll();
    const [x, y] = [s.person(a.hired!), s.person(b.hired!)];
    check("staffing: two hires are two different people", x.cfg.traits.skill !== y.cfg.traits.skill);
    const booked = -s.stores.acct.txns.filter(t => t.account === "Recruiting").reduce((n, t) => n + t.amount, 0);
    check(
      "staffing: the books match what hiring cost",
      Math.abs(booked - s.ledger.recruiting) < 15,
      `${booked} ${s.ledger.recruiting}`,
    );
  }
  {
    const s = company({ seed: 3 });
    await s.step(96 * 10 + 40);
    s.person("tasha").nextShift = { start: 10, end: 18.5, days: [0, 1, 2, 3, 4] };
    await s.step(96 * 2);
    const bad = [...s.jobs.values()].filter(
      j => j.assignedTo === "tasha" && j.status === "booked" && !j.afterHours && (j.windowStartTick % 96) / 4 < 10.5,
    );
    check("shifts: jobs promised outside new hours are moved", !bad.length);
  }
}
finish("world");
