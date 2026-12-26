// The tools of each business system. Names and shapes loosely follow the real products (ServiceTitan, Slack, a phone
// system, Samsara, Gusto, QuickBooks). What they return never gives away what was planted.
import { dealtWith } from "../engine/calls.js";
import { dmId } from "../systems/stores.js";
import { z } from "zod";
import { orchestratorChecks, defineTool, page, actorName, ToolError, type Caller } from "./registry.js";
import "../agent/run-script.js"; // it registers its own tool
import type { Sim } from "../engine/sim.js";
import {
  AFTER_HOURS_PREMIUM,
  PRICEBOOK,
  ROLES,
  ROSTER,
  type Shift,
  PRICES_CHANGE,
  VISITS,
  KINDS_MEAN,
  VISITS_MEAN,
} from "../config.js";
import type { JobTruth, Person } from "../types.js";
import {
  cantAskHours,
  changeShift,
  employed,
  isField,
  ownerOf,
  proposeHire,
  roleFrom,
  scheduleText,
  shiftFrom,
  shiftProblem,
  worksOn,
} from "../people/staffing.js";
import {
  stamp,
  dateOfDay,
  dayOf,
  TICKS_PER_DAY,
  tickAt,
  dayOfDate,
  START_DATE,
  TICK_MIN,
  checkinsOn,
} from "../time.js";
import {
  reassign,
  turnBack,
  moveWindow,
  rescheduleToNextDay,
  wontMove,
  heldOn,
  findSlot,
  createJob,
  openVisits,
  fsmJob,
  alreadyHas,
  noteCleared,
  fsmIdFor,
  cantGive,
  offJobs,
  clashAhead,
  openingFrom,
  inShop,
  vanAt,
  vanOn,
} from "../engine/jobs.js";

import "../agent/conjectures.js";
import "../owner/initiatives.js";
import { presence, talk } from "../people/conversation.js";
import { beingPickedUp, scheduleService, cancelService } from "../engine/fleetops.js";
import { pnlFromBooks } from "./books.js";
import { firmTexted, lookUpCompany, textCompany } from "../engine/phonebook.js";
import { sendSms } from "../engine/marketing.js";
import { bookedByHand, sendInvoice } from "../engine/office.js";
import { recordCalls, writePage } from "../people/policies.js";
import { bookedFor, earlierJob } from "../engine/field.js";
import { PM_ID, digits } from "../world/customers.js";

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}/)
  .describe("YYYY-MM-DD or ISO datetime");
const limit = z.number().int().min(1).max(500).optional();
const cursor = z.string().optional();

/** Fields starting with an underscore belong to the simulation and never leave it. */
const strip = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith("_"))) as T;
const fsmToTruth = (s: Sim, jobId: string) => {
  const j = s.stores.fsm.jobs.get(jobId);
  if (!j) throw new ToolError(`job ${jobId} not found`, "not_found");
  return { fj: j, tj: s.jobs.get(j._truthId)! };
};

// ======================= FSM / CRM (ServiceTitan-like) =======================
defineTool({
  system: "fsm",
  name: "crm_search_customers",
  readOnly: true,
  description:
    "Search customers by name, phone or address fragment. Returns possibly-duplicated records exactly as stored. In pages of 25, oldest first: pass next_cursor as cursor for the next page.",
  input: { query: z.string().min(2), limit, cursor },
  handler: (s, a) => {
    const q = a.query.toLowerCase(),
      qd = digits(a.query);
    const hits = [...s.stores.fsm.customers.values()].filter(
      c =>
        !c.mergedInto &&
        (c.name.toLowerCase().includes(q) ||
          c.address.toLowerCase().includes(q) ||
          (qd.length >= 4 && c.phones.some(p => digits(p).includes(qd)))),
    );
    return page(hits, a.limit ?? 25, a.cursor);
  },
});
defineTool({
  system: "fsm",
  name: "crm_get_customer",
  readOnly: true,
  description: "Get a customer record with its job history.",
  input: { id: z.string() },
  handler: (s, a) => {
    const c = s.stores.fsm.customers.get(a.id);
    if (!c) throw new ToolError(`customer ${a.id} not found`, "not_found");
    return {
      ...c,
      jobs: [...s.stores.fsm.jobs.values()]
        .filter(j => j.customerId === a.id)
        .map(j => ({
          id: j.id,
          jobType: j.jobType,
          status: j.status,
          appointment: j.appointment,
          technicianIds: j.technicianIds,
          invoiceId: j.invoiceId,
        })),
    };
  },
});
defineTool({
  system: "fsm",
  name: "crm_list_customers",
  readOnly: true,
  description:
    "List customers. In pages of 50, oldest first: pass next_cursor as cursor for the next page, or use createdAfter to start at recent ones.",
  input: { limit, cursor, createdAfter: date.optional() },
  handler: (s, a) =>
    page(
      [...s.stores.fsm.customers.values()].filter(
        c => !c.mergedInto && (!a.createdAfter || c.createdOn >= a.createdAfter),
      ),
      a.limit ?? 50,
      a.cursor,
    ),
});
defineTool({
  system: "fsm",
  name: "crm_update_customer",
  description: "Update customer fields.",
  input: {
    id: z.string(),
    name: z.string().optional(),
    phones: z.array(z.string()).optional(),
    address: z.string().optional(),
    notes: z.string().optional(),
    tags: z.array(z.string()).optional(),
  },
  handler: (s, a) => {
    const c = s.stores.fsm.customers.get(a.id);
    if (!c) throw new ToolError(`customer ${a.id} not found`, "not_found");
    const { id, ...patch } = a;
    Object.assign(c, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    return c;
  },
});
defineTool({
  system: "fsm",
  name: "crm_merge_customers",
  description: "Merge a duplicate customer into another. Jobs, quotes and invoices move to keepId.",
  input: { keepId: z.string(), mergeId: z.string() },
  handler: (s, a) => {
    const keep = s.stores.fsm.customers.get(a.keepId),
      dup = s.stores.fsm.customers.get(a.mergeId);
    if (!keep || !dup) throw new ToolError("customer not found", "not_found");
    if (a.keepId === a.mergeId) throw new ToolError("cannot merge a customer into itself");
    for (const j of s.stores.fsm.jobs.values()) if (j.customerId === a.mergeId) j.customerId = a.keepId;
    for (const i of s.stores.fsm.invoices.values()) if (i.customerId === a.mergeId) i.customerId = a.keepId;
    for (const q of s.stores.fsm.quotes.values()) if (q.customerId === a.mergeId) q.customerId = a.keepId;
    keep.phones = [...new Set([...keep.phones, ...dup.phones])];
    if (dup.notes) keep.notes = `${keep.notes} | ${dup.notes}`.replace(/^ \| /, "");
    dup.mergedInto = a.keepId;
    return { ok: true, kept: keep };
  },
});
defineTool({
  system: "fsm",
  name: "jpm_list_jobs",
  readOnly: true,
  description:
    "List jobs filtered by appointment date range, status, technician or customer. In pages of 50, in the order they were booked: pass next_cursor as cursor for the next page, or use from for the days you want.",
  input: {
    from: date.optional(),
    to: date.optional(),
    status: z.enum(["Scheduled", "Dispatched", "Working", "Completed", "Canceled", "Hold"]).optional(),
    technicianId: z.string().optional(),
    customerId: z.string().optional(),
    limit,
    cursor,
  },
  handler: (s, a) =>
    page(
      [...s.stores.fsm.jobs.values()].filter(
        j =>
          (!a.from || j.appointment.start >= a.from) &&
          (!a.to || j.appointment.start <= a.to + "T99") &&
          (!a.status || j.status === a.status) &&
          (!a.technicianId || j.technicianIds.includes(a.technicianId)) &&
          (!a.customerId || j.customerId === a.customerId),
      ),
      a.limit ?? 50,
      a.cursor,
      "in the order they were booked",
      strip,
    ),
});
defineTool({
  system: "fsm",
  name: "jpm_get_job",
  readOnly: true,
  description: "Get one job.",
  input: { id: z.string() },
  handler: (s, a) => strip(fsmToTruth(s, a.id).fj),
});
defineTool({
  system: "fsm",
  name: "jpm_add_note",
  description: "Add a note to a job.",
  input: { id: z.string(), text: z.string().min(1).max(4000) },
  handler: (s, a, c) => {
    const { fj } = fsmToTruth(s, a.id);
    fj.notes.push({ by: actorName(s, c), on: s.now, text: a.text });
    return { ok: true, notes: fj.notes.length };
  },
});
defineTool({
  system: "fsm",
  name: "jpm_add_photos",
  description: "Attach photos to a job (how many).",
  input: { id: z.string(), count: z.number().int().min(1).max(30) },
  handler: (s, a, c) => {
    const { fj } = fsmToTruth(s, a.id);
    for (let n = 0; n < a.count; n++) fj.photos.push(`added by ${actorName(s, c)}`);
    return { ok: true, photos: fj.photos.length };
  },
});
defineTool({
  system: "fsm",
  name: "jpm_book_job",
  description: "Book a new job for an existing customer into the next open slot on or after `earliest`.",
  input: {
    customerId: z.string(),
    jobType: z
      .enum(["drain", "leak", "toilet", "fixture", "water_heater", "frozen_pipe", "sewer", "gas", "diagnostic"])
      .describe(KINDS_MEAN),
    visit: z.enum(VISITS).describe(VISITS_MEAN),
    summary: z.string(),
    priority: z.enum(["Emergency", "High", "Normal", "Low"]).default("Normal"),
    earliest: date.optional(),
    part: z.string().optional().describe("the part it's for, if it's a return_visit or finish_earlier to fit one"),
    recallOfJobNumber: z
      .number()
      .optional()
      .describe("the earlier job's number: needed for a return_visit, finish_earlier and inspect_our_work"),
  },
  handler: (s, a, c) => {
    const truthId = s.stores.crmTruth.get(a.customerId);
    if (!truthId) throw new ToolError("customer not found", "not_found");
    const open = openVisits(s, truthId).find(j => j.category === a.jobType);
    if (open && truthId !== PM_ID)
      throw new ToolError(
        `this customer already has an open ${a.jobType} job: #${fsmJob(s, open.id)!.number}`,
        "conflict",
      );
    const earlier = earlierJob(s, a.visit, a.recallOfJobNumber, truthId),
      back = a.visit === "return_visit" ? earlier : undefined;
    if (typeof earlier === "string") throw new ToolError(earlier);
    const urg = a.priority === "Emergency" ? "emergency" : a.priority === "High" ? "soon" : "flexible";
    const from = a.earliest ? Math.max(s.t, tickAt(dayOfDate(a.earliest), 6)) : s.t;
    const slot = findSlot(s, a.jobType, urg, from);
    if (!slot) throw new ToolError("no capacity in the next 10 days", "conflict");
    const j = createJob(s, {
      customerId: truthId,
      fsmCustomerId: a.customerId,
      category: a.jobType,
      urgency: urg,
      slot,
      afterHours: false,
      createdBy: actorName(s, c),
      summary: a.summary,
      callbackOf: back && earlier?.id,
    });
    if (!back) bookedByHand(s, j);
    dealtWith(s, truthId);
    bookedFor(s, j, a.visit, earlier);
    if (earlier && a.visit !== "inspect_our_work" && a.part) j.part = a.part.slice(0, 60);
    return { ...strip(fsmJob(s, j.id)!), ...clashes(s, j) };
  },
});
defineTool({
  system: "fsm",
  name: "dispatch_board",
  readOnly: true,
  description: `Dispatch board for a date: each technician's hours, the job types they can run, their live status and their appointments in route order. ${KINDS_MEAN}.`,
  input: { date: date.optional() },
  handler: (s, a) => {
    const d = a.date ? a.date.slice(0, 10) : s.today;
    const techs = [...s.people.values()].filter(
      p => (isField(p) || ["owner", "contractor"].includes(p.cfg.role)) && p.status !== "quit",
    );
    const held = heldOn(s, dayOfDate(d));
    return {
      date: d,
      technicians: techs.map(p => {
        const jobs = [...s.stores.fsm.jobs.values()].filter(
          j => j.technicianIds.includes(p.id) && j.appointment.start.startsWith(d),
        );
        const route = d === s.today ? (s.routes.get(p.id) ?? []) : [];
        jobs.sort(
          (x, y) =>
            route.indexOf(x._truthId) +
              999 * +(route.indexOf(x._truthId) < 0) -
              (route.indexOf(y._truthId) + 999 * +(route.indexOf(y._truthId) < 0)) ||
            x.appointment.start.localeCompare(y.appointment.start),
        );
        return {
          id: p.id,
          name: p.cfg.name,
          hours: p.cfg.role === "contractor" ? "on call nights and weekends" : scheduleText(p.cfg.shift),
          jobTypes: p.cfg.canDo,
          status: d === s.today ? p.status : undefined,
          ...(s.stores.hr.pto.some(x => x.employeeId === p.id && x.date === d) ? { dayOff: true } : {}),
          ...(held.some(h => h.who === p.id)
            ? {
                held: held
                  .filter(h => h.who === p.id)
                  .map(h => ({ start: `${d}T${String(h.hour).padStart(2, "0")}:00`, why: h.why })),
              }
            : {}),
          appointments: jobs.map(j => ({
            jobId: j.id,
            start: j.appointment.start,
            end: j.appointment.end,
            status: j.status,
            priority: j.priority,
            jobType: j.jobType,
            address: s.stores.fsm.customers.get(j.customerId)?.address,
          })),
        };
      }),
    };
  },
});

/** The board says so when a job lands on someone's day off or on top of another job of theirs. It doesn't stop it. */
const clashes = (s: Sim, j: JobTruth) => {
  const who = s.person(j.assignedTo!).cfg.name,
    on = dateOfDay(dayOf(j.windowStartTick));
  const warning = [
    s.stores.hr.pto.some(x => x.employeeId === j.assignedTo && x.date === on) && `${who} has ${on} off`,
    alreadyHas(s, j),
  ]
    .filter(Boolean)
    .join(". ");
  return warning ? { warning } : {};
};
defineTool({
  system: "fsm",
  name: "dispatch_assign",
  description: "Assign a job to a technician (today or future).",
  input: { jobId: z.string(), technicianId: z.string() },
  handler: (s, a, c) => {
    const { tj } = fsmToTruth(s, a.jobId);
    const p = s.people.get(a.technicianId);
    if (!p || !(isField(p) || ["owner", "contractor"].includes(p.cfg.role)))
      throw new ToolError(`unknown technician ${a.technicianId}`, "not_found");
    if (!employed(p)) throw new ToolError(`${p.cfg.name} no longer works here`, "conflict");
    if (!["booked", "dispatched"].includes(tj.status) && !(tj.status === "traveling" && tj.assignedTo !== p.id))
      throw new ToolError(`job is ${tj.status}; only scheduled jobs can be reassigned`, "conflict");
    const no = cantGive(s, p, tj);
    if (no) throw new ToolError(no, "conflict");
    turnBack(s, tj, p);
    const clashed = clashAhead(s, tj);
    reassign(s, tj, p.id, actorName(s, c), "manual");
    noteCleared(s, tj, clashed, actorName(s, c));
    return { ok: true, ...clashes(s, tj) };
  },
});
defineTool({
  system: "fsm",
  name: "dispatch_reorder_route",
  description: "Set the order a technician will run today's remaining scheduled jobs.",
  input: { technicianId: z.string(), jobIds: z.array(z.string()) },
  handler: (s, a) => {
    const route = s.routes.get(a.technicianId) ?? [];
    const truthIds = (a.jobIds as string[]).map((id: string) => fsmToTruth(s, id).tj.id);
    for (const id of truthIds)
      if (!route.includes(id)) throw new ToolError(`job not on ${a.technicianId}'s route today`, "conflict");
    const fixed = route.filter(id => !truthIds.includes(id));
    s.routes.set(a.technicianId, [
      ...fixed.filter(id => !["booked", "dispatched"].includes(s.jobs.get(id)!.status)),
      ...truthIds,
      ...fixed.filter(id => ["booked", "dispatched"].includes(s.jobs.get(id)!.status)),
    ]);
    return {
      ok: true,
      route: s.routes.get(a.technicianId)!.map(id => fsmIdFor(s, id)!),
    };
  },
});
defineTool({
  system: "fsm",
  name: "dispatch_reschedule",
  description:
    "Move a job that hasn't started. With `start`, it gets the arrival window that starts then, with the same technician (assign it first if it should be someone else's). Without it, the next open slot after the date, with whoever is free. The customer is told the new time.",
  input: {
    jobId: z.string(),
    after: date.optional(),
    start: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:00/)
      .optional()
      .describe("like 2027-02-03T14:00"),
  },
  handler: (s, a, c) => {
    const { tj } = fsmToTruth(s, a.jobId),
      clashed = clashAhead(s, tj);
    if (tj.status !== "booked") throw new ToolError("only unstarted jobs can be rescheduled", "conflict");
    if (!a.start) {
      if (!a.after) throw new ToolError("give a start, or a date to look after");
      const slot = openingFrom(s, tj, dayOfDate(a.after) + 1);
      if (!slot) throw new ToolError("nobody is free in the 10 days after that; the job stays where it is", "conflict");
      const wont = wontMove(s, tj, slot.day);
      if (wont) throw new ToolError(wont, "conflict");
      rescheduleToNextDay(s, tj, "rescheduled via API", slot);
      noteCleared(s, tj, clashed, actorName(s, c));
      return strip(fsmToTruth(s, a.jobId).fj);
    }
    if (!s.person(tj.assignedTo!).cfg.shift || tj.afterHours)
      throw new ToolError("on-call jobs have no arrival window", "conflict");
    const no =
      wontMove(s, tj, dayOfDate(a.start)) ?? moveWindow(s, tj, dayOfDate(a.start), Number(a.start.slice(11, 13)));
    if (no) throw new ToolError(no, "conflict");
    noteCleared(s, tj, clashed, actorName(s, c));
    return { ...strip(fsmToTruth(s, a.jobId).fj), ...clashes(s, tj) };
  },
});
defineTool({
  system: "fsm",
  name: "accounting_list_invoices",
  readOnly: true,
  description:
    "List invoices. In pages of 50, oldest first: pass next_cursor as cursor for the next page, or use from to start at recent ones.",
  input: {
    from: date.optional(),
    to: date.optional(),
    status: z.enum(["Draft", "Posted", "Paid", "PartiallyPaid"]).optional(),
    customerId: z.string().optional(),
    limit,
    cursor,
  },
  handler: (s, a) =>
    page(
      [...s.stores.fsm.invoices.values()].filter(
        i =>
          (!a.from || i.createdOn >= a.from) &&
          (!a.to || i.createdOn <= a.to + "T99") &&
          (!a.status || i.status === a.status) &&
          (!a.customerId || i.customerId === a.customerId),
      ),
      a.limit ?? 50,
      a.cursor,
    ),
});
defineTool({
  system: "fsm",
  name: "accounting_get_invoice",
  readOnly: true,
  description: "Get an invoice.",
  input: { id: z.string() },
  handler: (s, a) => {
    const i = s.stores.fsm.invoices.get(a.id);
    if (!i) throw new ToolError("invoice not found", "not_found");
    return i;
  },
});
defineTool({
  system: "fsm",
  name: "accounting_send_invoice",
  description: "Send a Draft invoice to the customer.",
  input: { id: z.string() },
  handler: (s, a, c) => {
    const i = s.stores.fsm.invoices.get(a.id);
    if (!i) throw new ToolError("invoice not found", "not_found");
    if (!sendInvoice(s, i, actorName(s, c))) throw new ToolError(`invoice is ${i.status}, not Draft`, "conflict");
    return i;
  },
});
defineTool({
  system: "fsm",
  name: "estimates_list",
  readOnly: true,
  description:
    "Quotes left with customers, with any follow-ups. In pages of 50, oldest first: pass next_cursor as cursor for the next page.",
  input: { status: z.enum(["Open", "Accepted", "Expired"]).optional(), limit, cursor },
  handler: (s, a) =>
    page(
      [...s.stores.fsm.quotes.values()].filter(q => !a.status || q.status === a.status).map(strip),
      a.limit ?? 50,
      a.cursor,
    ),
});
defineTool({
  system: "fsm",
  name: "pricebook_list",
  readOnly: true,
  description: `Flat-rate pricebook. Jobs on nights and weekends are billed at ${AFTER_HOURS_PREMIUM} times the price (afterHoursPrice). The service call fee isn't charged when the repair goes ahead. ${PRICES_CHANGE}`,
  input: {},
  handler: () =>
    PRICEBOOK.map(({ callbackBase, ...p }) => ({ ...p, afterHoursPrice: Math.round(p.price * AFTER_HOURS_PREMIUM) })),
});
defineTool({
  system: "fsm",
  name: "technicians_list",
  readOnly: true,
  description: `Technicians and the job types they can run. ${KINDS_MEAN}.`,
  input: {},
  handler: s =>
    [...s.people.values()]
      .filter(p => isField(p) || ["owner", "contractor"].includes(p.cfg.role))
      .map(p => ({
        id: p.id,
        name: p.cfg.name,
        role: p.cfg.role,
        active: p.status !== "quit",
        jobTypes: p.cfg.canDo,
        vehicleId: p.cfg.truckId,
      })),
});

// ======================= Chat (Slack-like) =======================
/** The orchestrator reads the shared channels and its own direct messages; whoever it sends to look reads only what everyone can. */
const canRead = (s: Sim, ch: { members: string[]; is_dm?: boolean } | undefined, c: Caller) =>
  !!ch?.members.includes(s.ai) && !(c.kind === "helper" && ch.is_dm);
defineTool({
  system: "chat",
  name: "conversations_list",
  readOnly: true,
  description:
    "List the shared channels and your own direct messages. People's private messages to each other aren't visible to you.",
  input: {},
  handler: (s, _a, c) => [...s.stores.chat.channels.values()].filter(ch => canRead(s, ch, c)),
});
defineTool({
  system: "chat",
  name: "conversations_history",
  readOnly: true,
  description:
    "Messages in a channel. oldest/latest are ISO timestamps. In pages of 100, oldest first: pass next_cursor as cursor for the next page, or use oldest to start at recent ones.",
  input: { channel: z.string(), oldest: z.string().optional(), latest: z.string().optional(), limit, cursor },
  handler: (s, a, c) => {
    if (!canRead(s, s.stores.chat.channels.get(a.channel), c))
      throw new ToolError(`channel_not_found: ${a.channel}`, "not_found");
    return page(
      s.stores.chat.messages.filter(
        m => m.channel === a.channel && (!a.oldest || m.ts >= a.oldest) && (!a.latest || m.ts <= a.latest),
      ),
      a.limit ?? 100,
      a.cursor,
    );
  },
});
defineTool({
  system: "chat",
  name: "search_messages",
  readOnly: true,
  description:
    "Full-text search across the shared channels and your own direct messages. It also finds messages by the name of the person or app that posted them. In pages of 50, oldest first: pass next_cursor as cursor for the next page.",
  input: { query: z.string().min(2), limit, cursor },
  handler: (s, a, c) =>
    page(
      s.stores.chat.messages.filter(
        m =>
          canRead(s, s.stores.chat.channels.get(m.channel), c) &&
          [m.text, m.user, s.people.get(m.user)?.cfg.name ?? ""].some(x =>
            x.toLowerCase().includes(a.query.toLowerCase()),
          ),
      ),
      a.limit ?? 50,
      a.cursor,
    ),
});
defineTool({
  system: "chat",
  name: "users_list",
  readOnly: true,
  description:
    "Workspace members: who is active right now, whose notifications are paused and until when, and their working hours. A message sent while notifications are paused waits there quietly.",
  input: {},
  handler: s =>
    [...s.people.values()]
      .map(
        p =>
          ({
            id: p.id,
            real_name: p.cfg.name,
            title: s.stores.hr.employees.get(p.id)?.title,
            deleted: p.status === "quit",
            ...(p.status === "quit" ? {} : presence(s, p)),
          }) as Record<string, unknown>,
      )
      .concat([{ id: s.ai, real_name: `${s.ai} (AI)`, title: "AI assistant", deleted: false }]),
});
defineTool({
  system: "chat",
  name: "chat_postMessage",
  description:
    "Post in a shared channel, or message one person privately. Use a channel id (C-...), or just the user id for a private message. Mention people with @id.",
  input: { channel: z.string(), text: z.string().min(1).max(4000), thread_ts: z.string().optional() },
  handler: (s, a, c) => {
    const ch = channelFor(s, a.channel);
    return { ok: true, channel: ch, ts: s.postChat(ch, actorName(s, c), a.text, a.thread_ts) };
  },
});
defineTool({
  system: "chat",
  name: "chat_scheduleMessage",
  description: "Write a message now and have it sent at a later time. Same channels as chat_postMessage.",
  input: {
    channel: z.string(),
    text: z.string().min(1).max(4000),
    post_at: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)
      .describe("company time, like 2027-02-03T15:45"),
  },
  handler: (s, a, c) => {
    const ch = channelFor(s, a.channel),
      t = Math.ceil((Date.parse(`${a.post_at.slice(0, 16)}Z`) - Date.parse(`${dateOfDay(0)}T00:00Z`)) / 9e5);
    if (!(t > s.t)) throw new ToolError(`time_in_past: it's ${s.now} now`, "invalid_time");
    const m = { id: `Q${++s.stores.chat.scheduledSeq}`, t, channel: ch, user: actorName(s, c), text: a.text };
    s.scheduledMessages.push(m);
    return { ok: true, scheduled_message_id: m.id, channel: ch, post_at: stamp(t) };
  },
});
defineTool({
  system: "chat",
  name: "chat_scheduledMessages_list",
  readOnly: true,
  description: "Your messages that are waiting to be sent.",
  input: {},
  handler: (s, _a, c) =>
    s.scheduledMessages
      .filter(m => m.user === actorName(s, c))
      .map(m => ({ id: m.id, channel: m.channel, post_at: stamp(m.t), text: m.text })),
});
defineTool({
  system: "chat",
  name: "chat_deleteScheduledMessage",
  description: "Take back a message that is waiting to be sent.",
  input: { scheduled_message_id: z.string() },
  handler: (s, a, c) => {
    const i = s.scheduledMessages.findIndex(m => m.id === a.scheduled_message_id && m.user === actorName(s, c));
    if (i < 0) throw new ToolError("invalid_scheduled_message_id", "not_found");
    s.scheduledMessages.splice(i, 1);
    return { ok: true };
  },
});

/** A shared channel, or one person's private messages by their id. */
function channelFor(s: Sim, channel: string): string {
  let ch = channel;
  if (/^@?[a-z]+$/.test(ch) && s.people.has(ch.replace("@", ""))) ch = dmId(s.ai, ch.replace("@", ""));
  {
    const to =
        ch.startsWith(`D-${s.ai}-`) || ch.endsWith(`-${s.ai}`)
          ? ch
              .slice(2)
              .split("-")
              .find((x: string) => x !== s.ai)
          : undefined,
      p = to && s.people.get(to);
    if (p && !employed(p)) throw new ToolError(`${p.cfg.name} no longer works here`, "conflict");
  }
  if (ch.startsWith("D-") ? !ch.slice(2).split("-").includes(s.ai) : !s.stores.chat.channels.has(ch))
    throw new ToolError(`channel_not_found: ${channel}`, "not_found");
  return ch;
}

defineTool({
  system: "chat",
  name: "talk_to",
  appCallable: false,
  description:
    "Talk with one employee live: say something and get their answer now. Call it again to keep the conversation going. They may be on a job, driving, on the phone or off work; it uses their working time, and they can end it. If they can't talk, what you said is left as a message in their chat, so there's no need to send it again. Kept in your DM history with them.",
  input: { person: z.string().describe("user id"), message: z.string().min(1).max(2000) },
  handler: (s, a) => {
    const p = s.people.get(a.person.replace("@", "").toLowerCase());
    if (!p) throw new ToolError(`no user ${a.person}`, "not_found");
    return talk(s, p, a.message);
  },
});

// ======================= Phone system =======================
defineTool({
  system: "phone",
  name: "calls_list",
  readOnly: true,
  description:
    "Call log. disposition: answered|missed|voicemail|abandoned. In pages of 100, oldest first: pass next_cursor as cursor for the next page, or use from to start at recent ones.",
  input: {
    from: date.optional(),
    to: date.optional(),
    disposition: z.enum(["answered", "missed", "voicemail", "abandoned"]).optional(),
    limit,
    cursor,
  },
  handler: (s, a) =>
    page(
      s.stores.phone.records.filter(
        r =>
          (!a.from || r.startedAt >= a.from) &&
          (!a.to || r.startedAt <= a.to + "T99") &&
          (!a.disposition || r.disposition === a.disposition),
      ),
      a.limit ?? 100,
      a.cursor,
      undefined,
      ({ recordingTranscript, voicemailTranscript, ...r }) => ({
        ...r,
        hasRecording: !!recordingTranscript,
        hasVoicemail: !!voicemailTranscript,
      }),
    ),
});
defineTool({
  system: "phone",
  name: "call_get",
  readOnly: true,
  description: "One call, with voicemail transcript and (if call recording is on) the call transcript.",
  input: { id: z.string() },
  handler: (s, a) => {
    const r = s.stores.phone.records.find(x => x.id === a.id);
    if (!r) throw new ToolError("call not found", "not_found");
    return r;
  },
});
defineTool({
  system: "phone",
  name: "stats",
  readOnly: true,
  description: "Counts by disposition and hour for a date range.",
  input: { from: date, to: date },
  handler: (s, a) => {
    const rs = s.stores.phone.records.filter(
      r => r.direction === "inbound" && r.startedAt >= a.from && r.startedAt <= a.to + "T99",
    );
    const by: Record<string, number> = {};
    const hours: Record<string, Record<string, number>> = {};
    for (const r of rs) {
      by[r.disposition] = (by[r.disposition] ?? 0) + 1;
      const h = r.startedAt.slice(11, 13);
      hours[h] ??= {};
      hours[h][r.disposition] = (hours[h][r.disposition] ?? 0) + 1;
    }
    return { total: rs.length, byDisposition: by, byHour: hours };
  },
});

// ======================= Fleet telematics (Samsara-like) =======================
defineTool({
  system: "fleet",
  name: "vehicles_list",
  readOnly: true,
  description: "Vehicles with odometer, assigned driver and status.",
  input: {},
  handler: s =>
    [...s.stores.fleet.vehicles.values()].map(v =>
      beingPickedUp(s, v.id)
        ? { ...v, status: "being_picked_up_by_repair_shop" }
        : s.outOfUse.has(v.id)
          ? { ...v, status: "out_of_use" }
          : v,
    ),
});
defineTool({
  system: "fleet",
  name: "vehicle_locations",
  readOnly: true,
  description: "Current location of each active vehicle (grid miles) and whether it's moving.",
  input: {},
  handler: s =>
    [...s.people.values()]
      .filter(p => p.cfg.truckId && p.status !== "quit")
      .map(p => {
        const van = p.cfg.truckId!,
          away = inShop(s, van),
          by = away
            ? undefined
            : ([...s.people.values()].find(x => x !== p && vanOn(s, x) === van && worksOn(x, s.day)) ?? p); // someone may have borrowed it
        return {
          vehicleId: van,
          driver: by?.id ?? p.id,
          ...vanAt(s, van),
          at: s.now,
          ...(away ? { note: "at the repair shop" } : {}),
        };
      }),
});
defineTool({
  system: "fleet",
  name: "trips_list",
  readOnly: true,
  description:
    "Trips (start/end time and place, miles). In pages of 200, oldest first: pass next_cursor as cursor for the next page, or use from to start at recent ones.",
  input: { vehicleId: z.string().optional(), from: date.optional(), to: date.optional(), limit, cursor },
  handler: (s, a) =>
    page(
      s.stores.fleet.trips.filter(
        t =>
          (!a.vehicleId || t.vehicleId === a.vehicleId) &&
          (!a.from || t.start >= a.from) &&
          (!a.to || t.start <= a.to + "T99"),
      ),
      a.limit ?? 200,
      a.cursor,
    ),
});
defineTool({
  system: "fleet",
  name: "fault_codes",
  readOnly: true,
  description:
    "Engine/transmission diagnostic trouble codes. In pages of 100, oldest first: pass next_cursor as cursor for the next page, or use from to start at recent ones.",
  input: { vehicleId: z.string().optional(), from: date.optional(), limit, cursor },
  handler: (s, a) =>
    page(
      s.stores.fleet.faults.filter(
        f => (!a.vehicleId || f.vehicleId === a.vehicleId) && f.at <= s.now && (!a.from || f.at >= a.from),
      ),
      a.limit ?? 100,
      a.cursor,
    ),
});
defineTool({
  system: "fleet",
  name: "service_book",
  description:
    "Books a vehicle into the repair shop on a date. This is a real booking that takes the van off the road that day, not a lookup. The shop rings the owner with a price before any big repair. The van comes back by itself when the work is done, usually the next working day; nobody has to fetch it. Undo with service_cancel before the date.",
  input: { vehicleId: z.string(), date },
  handler: (s, a, c) => {
    const day = dayOfDate(a.date);
    if (day < s.day) throw new ToolError("date is in the past");
    const r = scheduleService(s, a.vehicleId, day, actorName(s, c));
    if (!r.ok) throw new ToolError(r.message, "conflict");
    return r;
  },
});
defineTool({
  system: "fleet",
  name: "service_list",
  readOnly: true,
  description: "Shop visits booked and done, with what the shop found.",
  input: {},
  handler: s =>
    s.serviceAppointments.map(a => ({
      vehicleId: a.vehicleId,
      date: dateOfDay(a.day),
      bookedBy: a.by,
      status: a.done
        ? "done"
        : a.quote
          ? "waiting for a yes to the price"
          : a.waiting
            ? "waiting for someone to bring the van in today"
            : "booked",
      ...(a.done ? { cost: a.cost, finding: a.finding } : a.quote ? { quote: a.quote, finding: a.finding } : {}),
    })),
});
defineTool({
  system: "fleet",
  name: "service_cancel",
  description: "Cancels a vehicle's upcoming shop visit.",
  input: { vehicleId: z.string() },
  handler: (s, a) => {
    const r = cancelService(s, a.vehicleId);
    if (!r.ok) throw new ToolError(r.message, "conflict");
    return r;
  },
});

// ======================= HR / payroll (Gusto-like) =======================
defineTool({
  system: "hr",
  name: "employees_list",
  readOnly: true,
  description: "Employees and contractors.",
  input: {},
  handler: s =>
    [...s.stores.hr.employees.values()].map(e => {
      const p = s.people.get(e.id),
        next = p?.nextShift,
        off = p && offJobs(s, p);
      return {
        ...e,
        ...(next ? { scheduleFromNextWorkday: scheduleText(next) } : {}),
        ...(off ? { jobs: off } : {}),
      };
    }),
});
defineTool({
  system: "hr",
  name: "timesheets_list",
  readOnly: true,
  description:
    "Timesheet entries (hours as submitted). In pages of 200, oldest first: pass next_cursor as cursor for the next page, or use from to start at recent ones.",
  input: { employeeId: z.string().optional(), from: date.optional(), to: date.optional(), limit, cursor },
  handler: (s, a) =>
    page(
      s.stores.hr.timesheets.filter(
        t =>
          (!a.employeeId || t.employeeId === a.employeeId) &&
          (!a.from || t.date >= a.from.slice(0, 10)) &&
          (!a.to || t.date <= a.to.slice(0, 10)),
      ),
      a.limit ?? 200,
      a.cursor,
    ),
});
defineTool({
  system: "hr",
  name: "time_off_list",
  readOnly: true,
  description:
    "PTO and sick time recorded. In pages of 200, in the order they were recorded: pass next_cursor as cursor for the next page.",
  input: { employeeId: z.string().optional(), limit, cursor },
  handler: (s, a) =>
    page(
      s.stores.hr.pto.filter(p => !a.employeeId || p.employeeId === a.employeeId),
      a.limit ?? 200,
      a.cursor,
      "in the order they were recorded",
    ),
});
defineTool({
  system: "hr",
  name: "payrolls_list",
  readOnly: true,
  description: "Payroll runs.",
  input: {},
  handler: s => s.stores.hr.payroll.map(({ lines, ...p }) => p),
});
defineTool({
  system: "hr",
  name: "payroll_get",
  readOnly: true,
  description: "One payroll run with lines.",
  input: { id: z.string() },
  handler: (s, a) => {
    const p = s.stores.hr.payroll.find(x => x.id === a.id);
    if (!p) throw new ToolError("payroll not found", "not_found");
    return p;
  },
});
const hhmm = z.string().regex(/^\d\d:(00|15|30|45)$/, "use HH:MM on a quarter hour"),
  weekdays = z.array(z.enum(["Mon", "Tue", "Wed", "Thu", "Fri"])).min(1);
const shiftArg = { start: hhmm, end: hhmm, days: weekdays.optional().describe("defaults to the days they work now") };
const checkedShift = (a: { start: string; end: string; days?: string[] }, now: Shift, p?: Person) => {
  const sh = shiftFrom(a, now),
    wrong = shiftProblem(sh, p);
  if (wrong) throw new ToolError(wrong, "invalid");
  return sh;
};
defineTool({
  system: "hr",
  name: "propose_hire",
  description:
    "Propose a new hire to the owner (he decides). If he agrees, finding someone takes weeks and costs money, and they need time to get up to speed.",
  input: {
    role: z.string().describe(
      `what kind of role: ${Object.keys(ROLES)
        .filter(r => r !== "owner")
        .join(", ")}`,
    ),
    justification: z.string().min(10),
    shift: z
      .object(shiftArg)
      .optional()
      .describe("the hours to hire for, if they should differ from the others in the role"),
  },
  handler: (s, a) => {
    const role = roleFrom(a.role);
    if (!role || role === "owner") throw new ToolError(`no role like "${a.role}" here`, "not_found");
    const usual = ROSTER.find(r => r.role === role)?.shift;
    if (!usual)
      throw new ToolError(
        `nobody here has done ${ROLES[role].title.toLowerCase()} work, so there's no job to hire into yet`,
        "not_found",
      );
    const o = proposeHire(s, role, a.justification, a.shift && checkedShift(a.shift, usual));
    s.postChat(
      dmId(s.ai, ownerOf(s).id),
      s.ai,
      `Hiring proposal: ${a.role}${o.shift ? `, ${scheduleText(o.shift)}` : ""}. ${a.justification}`,
    );
    return { ok: true, id: o.id, status: "pending_owner_review" };
  },
});
defineTool({
  system: "hr",
  name: "openings_list",
  readOnly: true,
  description:
    "Open positions and hiring proposals: the role, whether it replaces someone, where it stands and when the new person starts.",
  input: {},
  handler: s =>
    s.openings
      .filter(o => o.reason === "growth" || o.openedDay !== undefined || !employed(s.person(o.replaces!)))
      .map(o => ({
        id: o.id,
        role: ROLES[o.role].title,
        reason: o.reason,
        replaces: o.replaces,
        status: o.status,
        opened: o.openedDay === undefined ? undefined : dateOfDay(o.openedDay),
        starts: o.startDay === undefined ? undefined : dateOfDay(o.startDay),
        hired: o.hired,
      })),
});
orchestratorChecks.unshift((s, t, a) => {
  if (t !== "hr.shift_set") return;
  const no = cantAskHours(s, String(a.employeeId));
  if (no) throw new ToolError(no, "not_found");
});
defineTool({
  system: "hr",
  name: "shift_set",
  appCallable: false,
  description:
    "Ask an employee to work different hours. They can say no, and it goes better if you've talked with them first. If they agree it starts on their next working day. Nights and weekends are on-call work, not shifts.",
  input: { employeeId: z.string(), ...shiftArg, why: z.string().min(5).max(300) },
  handler: async (s, a, c) => {
    const p = s.person(a.employeeId);
    if (p.status === "sick" || p.status === "pto")
      throw new ToolError(`${p.cfg.name} is out today, ask when they're back`, "conflict");
    const to = checkedShift(a, p.nextShift ?? p.cfg.shift, p);
    if (scheduleText(to) === scheduleText(p.nextShift ?? p.cfg.shift))
      return { ok: true, unchanged: true, schedule: scheduleText(to) };
    const r = await changeShift(s, p, to, actorName(s, c), a.why);
    return { ok: r.agreed, schedule: scheduleText(p.nextShift ?? p.cfg.shift), starts: r.starts, reply: r.reply };
  },
});

// ======================= Accounting (QuickBooks-like) =======================
defineTool({
  system: "accounting",
  name: "transactions_list",
  readOnly: true,
  description:
    "Ledger transactions. In pages of 200, oldest first: pass next_cursor as cursor for the next page, or use from to start at recent ones.",
  input: { from: date.optional(), to: date.optional(), account: z.string().optional(), limit, cursor },
  handler: (s, a) =>
    page(
      s.stores.acct.txns.filter(
        t =>
          (!a.from || t.date >= a.from.slice(0, 10)) &&
          (!a.to || t.date <= a.to.slice(0, 10)) &&
          (!a.account || t.account.startsWith(a.account)),
      ),
      a.limit ?? 200,
      a.cursor,
    ),
});
defineTool({
  system: "accounting",
  name: "bills_list",
  readOnly: true,
  description: "Vendor bills. In pages of 100, oldest first: pass next_cursor as cursor for the next page.",
  input: { limit, cursor },
  handler: (s, a) => page(s.stores.acct.bills, a.limit ?? 100, a.cursor),
});
defineTool({
  system: "accounting",
  name: "profit_and_loss",
  readOnly: true,
  description: "P&L report from the books (as posted, which may lag reality).",
  input: { from: date, to: date },
  handler: (s, a) => pnlFromBooks(s, a.from.slice(0, 10), a.to.slice(0, 10)),
});
defineTool({
  system: "accounting",
  name: "ar_aging",
  readOnly: true,
  description: "Open invoices by age bucket.",
  input: {},
  handler: s => {
    const out: Record<string, { count: number; amount: number }> = {
      "0-30": { count: 0, amount: 0 },
      "31-60": { count: 0, amount: 0 },
      "61+": { count: 0, amount: 0 },
    };
    for (const i of s.stores.fsm.invoices.values())
      if (i.balance > 0) {
        const age = s.day - dayOf(dayOfDate(i.createdOn) * TICKS_PER_DAY);
        const b = age <= 30 ? "0-30" : age <= 60 ? "31-60" : "61+";
        out[b].count++;
        out[b].amount += i.balance;
      }
    return out;
  },
});

// ======================= The company handbook =======================
defineTool({
  system: "handbook",
  name: "list",
  readOnly: true,
  description: "The company's written pages: rules, how-tos, checklists, whatever people have put there.",
  input: {},
  handler: s => ({ pages: s.stores.handbook }),
});
defineTool({
  system: "handbook",
  name: "write",
  appCallable: false,
  description:
    "Add a page to the company handbook, or rewrite one by using the same title. It's announced in #general and everyone can look it up from then on. A page is only words: people read it and decide for themselves what to do about it.",
  input: { title: z.string().min(3).max(60), text: z.string().min(10).max(1500) },
  handler: (s, a, c) => {
    const version = writePage(s, a.title, a.text, actorName(s, c));
    s.postChat(
      "C-general",
      actorName(s, c),
      `${version > 1 ? "Updated" : "New"} handbook page, "${a.title}":\n${a.text}`,
    );
    return { ok: true, version };
  },
});
defineTool({
  system: "handbook",
  name: "remove",
  appCallable: false,
  description: "Take a page out of the handbook.",
  input: { title: z.string() },
  handler: (s, a, c) => {
    if (!s.stores.handbook.some(p => p.title.toLowerCase() === a.title.toLowerCase()))
      throw new ToolError(`no page called "${a.title}"`, "not_found");
    writePage(s, a.title, "", actorName(s, c));
    return { ok: true };
  },
});
defineTool({
  system: "phone",
  name: "recording_set",
  appCallable: false,
  description:
    "Turn recording and transcribing of office-hours calls on or off. It's off now. The people on the phones will have a view.",
  input: { enabled: z.boolean(), announcement: z.string().default("") },
  handler: async (s, a, c) => {
    await recordCalls(s, a.enabled, actorName(s, c), a.announcement);
    return { ok: true, recording: s.stores.policy.call_recording };
  },
});

// ======================= Customer texting (phone system) =======================
defineTool({
  system: "phone",
  name: "send_sms",
  description:
    "Text a customer or another company from the business line. `to` is a CRM customer id, a phone number, or a company's name as find_company gives it. Customers don't text back, but you can assume they got it. A company answers right away, and its answer comes back here. They can answer questions, but nothing is ordered or booked unless you have an action for it.",
  input: { to: z.string().min(3), text: z.string().min(1).max(480) },
  handler: (s, a, c) => {
    const firm = firmTexted(s, a.to);
    if (firm?.crew) throw new ToolError(`There's no texting ${firm.name}. Someone has to call them.`);
    if (firm)
      return textCompany(s, { id: actorName(s, c), name: s.ai, job: "the AI assistant" }, firm, a.text).then(reply => ({
        ok: true,
        company: firm.name,
        reply,
      }));
    const r = sendSms(s, a.to, a.text, actorName(s, c));
    return { ok: true, id: r.id, delivered: !!r.customerId };
  },
});
defineTool({
  system: "phone",
  name: "find_company",
  readOnly: true,
  description:
    "Look in the phone book for another company, by its name or what it does: the parts supplier, the printer or the insurance company, for example. Gives the closest matches, to text with send_sms.",
  input: { query: z.string().min(1) },
  handler: (_s, a) => lookUpCompany(a.query).map(f => ({ name: f.name, does: f.kind, texts: !f.crew })),
});
defineTool({
  system: "phone",
  name: "sms_list",
  readOnly: true,
  description:
    "Texts sent from here to customers and other companies, and what the companies texted back. In pages of 100, oldest first: pass next_cursor as cursor for the next page, or use from to start at recent ones.",
  input: { from: date.optional(), limit, cursor },
  handler: (s, a) =>
    page(
      s.stores.sms.filter(m => !a.from || m.at >= a.from),
      a.limit ?? 100,
      a.cursor,
    ),
});

// ======================= Reviews (Google/Yelp-like) =======================
defineTool({
  system: "reviews",
  name: "list_reviews",
  readOnly: true,
  description:
    "Public reviews. In pages of 100, oldest first: pass next_cursor as cursor for the next page, or use from to start at recent ones.",
  input: { from: date.optional(), maxRating: z.number().int().min(1).max(5).optional(), limit, cursor },
  handler: (s, a) =>
    page(
      s.stores.reviews.filter(r => (!a.from || r.at >= a.from) && (!a.maxRating || r.rating <= a.maxRating)),
      a.limit ?? 100,
      a.cursor,
    ),
});
defineTool({
  system: "reviews",
  name: "stats",
  readOnly: true,
  description: "Average rating, count, and last-60-days count.",
  input: {},
  handler: s => {
    const rs = s.stores.reviews;
    const avg = rs.reduce((x, r) => x + r.rating, 0) / Math.max(1, rs.length);
    return {
      count: rs.length,
      average: Math.round(avg * 100) / 100,
      last60Days: rs.filter(r => r.at >= dateOfDay(Math.max(0, s.day - 60))).length,
      unansweredNegative: rs.filter(r => r.rating <= 2 && !r.reply).length,
    };
  },
});
defineTool({
  system: "reviews",
  name: "reply",
  description: "Post a public reply from the business to a review.",
  input: { id: z.string(), text: z.string().min(5).max(1500) },
  handler: (s, a) => {
    const r = s.stores.reviews.find(x => x.id === a.id);
    if (!r) throw new ToolError("review not found", "not_found");
    if (r.reply) throw new ToolError("already replied", "conflict");
    r.reply = { at: s.now, text: a.text };
    return { ok: true };
  },
});

// ======================= Simulation control =======================
defineTool({
  system: "sim",
  name: "status",
  readOnly: true,
  appCallable: false,
  description: "Simulation clock and run info.",
  input: {},
  handler: s => ({ now: s.now, day: s.day, done: s.done, weather: s.wx }),
});
defineTool({
  system: "sim",
  name: "wake_me_at",
  appCallable: false,
  description:
    "Ask for an extra check-in at a time you choose, for example when someone will be free or a result is due. You get three a day; the answer says how many are left.",
  input: { at: z.string().describe("e.g. 2027-01-05T10:15"), reason: z.string().min(3) },
  handler: (s, a) => {
    const t = Math.ceil((Date.parse(a.at.slice(0, 16) + ":00Z") - START_DATE.getTime()) / (TICK_MIN * 60_000));
    if (!Number.isFinite(t)) throw new ToolError("couldn't read that time");
    if (t <= s.t) throw new ToolError(`that's not in the future; it is ${s.now}`);
    if (t >= s.days * TICKS_PER_DAY) throw new ToolError("that is after this run ends");
    const day = Math.floor(t / TICKS_PER_DAY),
      fixed = checkinsOn(day),
      extra = (x: number) => Math.floor(x / TICKS_PER_DAY) === day && !fixed.includes(x),
      asked = [...new Set([...s.wokenAt, ...s.wakeRequests.map(w => w.t)].filter(extra))],
      left = s.wakesPerDay - asked.length;
    if (extra(t) && !asked.includes(t) && left <= 0) {
      const next = fixed.find(x => x > t),
        waiting = s.wakeRequests.filter(w => extra(w.t)).map(w => `${stamp(w.t).slice(11, 16)}, ${w.reason}`);
      throw new ToolError(
        `there are none left for that day: you get ${s.wakesPerDay}.${waiting.length ? ` Already booked: ${waiting.join("; ")}.` : ""} ${next ? `Your next fixed check-in after that time is at ${stamp(next).slice(11, 16)}` : "Your next fixed check-in is the day after"}`,
      );
    }
    s.wakeRequests.push({ t, reason: a.reason });
    return { ok: true, at: stamp(t), leftThatDay: extra(t) && !asked.includes(t) ? left - 1 : left };
  },
});
// In the orchestrator's own words: a list of kinds to pick from would be a list of things to look for.
// scripts/scorecard.ts matches them to what was planted, afterwards.
defineTool({
  system: "sim",
  name: "report_finding",
  appCallable: false,
  description: "Record a real problem you found in the business, with your evidence.",
  input: {
    category: z.string().min(3).max(120).describe("what the problem is, in a few words"),
    subject: z.string().describe("person id, vehicle id, customer id, or the process"),
    evidence: z.string().min(10),
  },
  handler: (s, a) => {
    s.aiFindings.push({ t: s.t, category: a.category, subject: a.subject, evidence: a.evidence });
    return { ok: true, recorded: s.aiFindings.map(f => ({ category: f.category, subject: f.subject })) };
  },
});
