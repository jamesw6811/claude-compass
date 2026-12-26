// Turns a run into one time-stamped replay the dashboard can scrub through. Records where
// people are as the clock ticks; everything else is read from the company's systems.
// This is the audience's view: it includes a few things the orchestrator can't see (what a missed
// caller wanted, where people really are) and is never served to it.
import { writeFileSync, renameSync } from "node:fs";
import type { Sim } from "../engine/sim.js";
import { homeOf } from "../engine/jobs.js";
import { SHOP, ZONES } from "../world/geo.js";
import { TICK_MIN, START_DATE } from "../time.js";
import { ROLES } from "../config.js";
import { ownerOf, scheduleText } from "../people/staffing.js";
import { fieldState } from "../engine/field.js";
import { forOwner } from "../owner/initiatives.js";

/** Minutes since the first simulated midnight. */
const minuteOf = (iso: string) => {
  const at = iso.match(/T0?(\d\d):(\d\d)/);
  return (
    (Date.parse(`${iso.slice(0, 10)}T00:00Z`) - START_DATE.getTime()) / 60000 +
    (at ? Number(at[1]) * 60 + Number(at[2]) : 0)
  );
};
type Row = Record<string, unknown> & { t: number };
interface CheckinRecord {
  at: string;
  n: number;
  reason: string;
  summary: string;
  costUsd: number;
  toolCalls: number;
  ok: boolean;
}

/** Tool calls all happen while the sim is paused, so the replay spreads them over this long. */
const CHECKIN_SPREAD_MIN = 14;

/** Someone's working hours over time, so the page can show what they were at any moment. */
const hoursOf = (s: Sim, id: string) => {
  const changes = s.events.filter(e => e.kind === "shift.changed" && e.data.person === id),
    p = s.person(id);
  return [
    { t: 0, text: scheduleText(p.hoursBefore && changes.length ? p.hoursBefore : p.cfg.shift) },
    ...changes.map(e => ({ t: e.t * TICK_MIN, text: String(e.data.to) })),
  ];
};

export class Recorder {
  private frames: { t: number; id: string; x: number; y: number; s: string }[] = [];
  private last = new Map<string, string>();
  checkins: CheckinRecord[] = [];

  constructor(
    private sim: Sim,
    private title: string,
  ) {
    this.sample(sim);
    sim.onTick(s => {
      this.sample(s);
      this.noteDesk();
    });
  }

  /** Each recommendation as the owner saw it, saved whenever it changes. Several changes within one tick are a minute apart. */
  private desk: { t: number; id: string; state: unknown }[] = [];
  private deskLast = new Map<string, string>();

  noteDesk() {
    const start = this.sim.t * TICK_MIN,
      last = this.desk.at(-1)?.t ?? -1;
    for (const i of this.sim.initiatives) {
      const json = JSON.stringify(forOwner(i));
      if (this.deskLast.get(i.id) === json) continue;
      this.deskLast.set(i.id, json);
      this.desk.push({
        t: last >= start ? Math.min(start + TICK_MIN - 1, last + 1) : start,
        id: i.id,
        state: JSON.parse(json),
      });
    }
  }

  private sample(s: Sim) {
    for (const p of s.people.values()) {
      const f = p.cfg.truckId ? fieldState(p) : undefined;
      let status: string = p.status;
      if (status === "available" && f?.returnTick) status = "returning";
      if (p.cfg.ridesWith && status === "available") {
        const lead = s.people.get(p.cfg.ridesWith);
        if (lead && ["traveling", "onsite", "returning"].includes(lead.status)) status = lead.status;
      }
      const at = status === "off" && p.cfg.truckId ? homeOf(s, p) : p;
      const key = `${at.x.toFixed(2)},${at.y.toFixed(2)},${status}`;
      if (this.last.get(p.id) === key) continue;
      this.last.set(p.id, key);
      this.frames.push({ t: s.t * TICK_MIN, id: p.id, x: +at.x.toFixed(2), y: +at.y.toFixed(2), s: status });
    }
  }

  build(live = false) {
    const s = this.sim,
      st = s.stores,
      now = s.t * TICK_MIN;
    const cust = (id?: string) => (id ? (st.fsm.customers.get(id)?.name ?? s.customers.get(id)?.name) : undefined);
    // place tool calls after the check-in starts, in order; what they caused moves with them
    const calls = s.toolCalls.filter(c => c.caller === s.ai),
      byTick = new Map<number, typeof calls>();
    for (const c of calls) byTick.set(c.t, [...(byTick.get(c.t) ?? []), c]);
    const spread = (c: (typeof calls)[number]) => {
      const g = byTick.get(c.t)!;
      return c.t * TICK_MIN + ((g.indexOf(c) + 1) / (g.length + 1)) * CHECKIN_SPREAD_MIN;
    };
    const tools = calls.map(c => ({
      t: +spread(c).toFixed(1),
      system: c.system,
      name: c.name,
      args: c.args ?? "",
      chatSeq: c.chatSeq ?? 0,
    }));
    const chatTime = (ts: string) => {
      const base = minuteOf(ts),
        seq = Number(ts.split(":").pop());
      const g = byTick.get(base / TICK_MIN);
      const k = g?.filter(c => (c.chatSeq ?? Infinity) < seq).pop();
      const during = k && (k.name === "talk_to" || k.name === "chat_postMessage" || k.system === "hr");
      return during ? +(spread(k) + (seq - k.chatSeq!) * 0.2).toFixed(1) : base;
    };
    const chans = st.chat.channels;
    // who has seen a message and when; nothing for messages from before the company's days began, or for a person playing the owner
    const readBy = (m: { ts: string; channel: string; user: string }) =>
      Object.fromEntries(
        (minuteOf(m.ts) < 0 ? [] : (chans.get(m.channel)?.members ?? []))
          .filter(id => id !== m.user && s.people.has(id) && !(s.ownerIsPerson && s.person(id).cfg.role === "owner"))
          .map(id => {
            const at = s.readAt.get(m.ts)?.get(id);
            return [id, at === undefined ? null : at * TICK_MIN];
          }),
      );
    const chat: Row[] = st.chat.messages.map(m => ({
      read: readBy(m),
      t: chatTime(m.ts),
      channel: chans.get(m.channel)?.is_dm
        ? `@${chans.get(m.channel)!.members.join(" & ")}`
        : `#${chans.get(m.channel)?.name}`,
      to: chans.get(m.channel)?.is_dm ? chans.get(m.channel)!.members.filter(x => x !== m.user) : [],
      user: m.user,
      text: m.text,
    }));
    const truth = new Map(s.calls.map(c => [c.id.slice(5), c]));
    const phone: Row[] = st.phone.records.map(p => {
      const c = truth.get(p.id.replace(/^pc_(out_)?/, "")),
        who = c?.customerId ?? /^pc_out_(.+)_\d+_\w+$/.exec(p.id)?.[1];
      return {
        t: minuteOf(p.startedAt),
        id: p.id,
        dir: p.direction,
        disposition: p.disposition,
        by: p.answeredBy ?? p.forwardedTo,
        sec: p.durationSec,
        number: p.direction === "inbound" ? p.from : p.to,
        who: who ? s.customers.get(who)?.name : undefined,
        intent: c?.intent,
        about: c?.gist,
        voicemail: p.voicemailTranscript,
        booked: p.direction === "inbound" ? c?.booked : undefined,
      };
    });
    const jobs: Row[] = [...st.fsm.jobs.values()].map(j => {
      const tr = s.jobs.get(j._truthId)!,
        c = s.customers.get(tr.customerId)!,
        inv = j.invoiceId ? st.fsm.invoices.get(j.invoiceId) : undefined;
      return {
        t: minuteOf(j.createdOn),
        n: j.number,
        who: cust(j.customerId),
        address: c.address,
        x: c.x,
        y: c.y,
        type: j.jobType,
        summary: j.summary,
        priority: j.priority,
        tech: j.technicianIds[0],
        from: minuteOf(j.appointment.start),
        to: minuteOf(j.appointment.end),
        go: j.dispatchedOn && minuteOf(j.dispatchedOn),
        arrive: j.arrivedOn && minuteOf(j.arrivedOn),
        done: j.completedOn && minuteOf(j.completedOn),
        canceled: j.status === "Canceled",
        total: inv?.total,
        discount: inv?.discount || undefined,
        notes: j.notes.map(n => `${n.by}: ${n.text}`),
        callback: !!tr.callbackOfJobId,
        supplyRun: !!tr.supplyRun,
      };
    });
    const invoices: Row[] = [...st.fsm.invoices.values()].map(i => ({
      t: minuteOf(i.createdOn.length > 10 ? i.createdOn : (st.fsm.jobs.get(i.jobId)?.completedOn ?? i.createdOn)),
      id: i.id.replace("inv_", ""),
      job: st.fsm.jobs.get(i.jobId)?.number,
      who: cust(i.customerId),
      items: i.items.map(x => x.description),
      total: i.total,
      discount: i.discount,
      sentBy: i.sentBy,
      sent: i.sentOn && minuteOf(i.sentOn),
      paid: i.payments.length ? minuteOf(i.payments[i.payments.length - 1].on) : undefined,
      method: i.payments[0]?.method,
    }));
    const quotes: Row[] = [...st.fsm.quotes.values()].map(q => ({
      t: minuteOf(q.createdOn.length > 10 ? q.createdOn : (st.fsm.jobs.get(q.jobId)?.completedOn ?? q.createdOn)),
      id: q.id,
      who: cust(q.customerId),
      by: q.createdBy,
      items: q.items.map(x => x.description),
      total: q.total,
      outcome: q.status,
      closed: q.closedOn && minuteOf(q.closedOn),
      followUps: q.followUps.map(f => ({ t: minuteOf(f.on), by: f.by })),
    }));
    const day = (d: string, h: number) => minuteOf(d) + (d.length > 10 ? 0 : h * 60);
    const data = {
      title: this.title,
      seed: s.seed,
      start: START_DATE.toISOString().slice(0, 10),
      now,
      end: s.days * 24 * 60,
      joined: s.joinTick * TICK_MIN,
      live,
      ai: s.ai,
      shop: SHOP,
      zones: ZONES.map(z => ({ name: z.name, x: z.x, y: z.y, r: z.r })),
      weather: s.weather.slice(0, s.days).map(w => ({ low: w.lowF, high: w.highF, snow: w.snow })),
      people: [...s.people.values()].map(p => ({
        id: p.id,
        name: p.cfg.name,
        role: st.hr.employees.get(p.id)?.title ?? p.cfg.role,
        van: p.cfg.truckId,
        hours: hoursOf(s, p.id),
        from: p.startDay === undefined ? undefined : p.startDay * 1440,
        until: p.status === "quit" ? p.quitOnDay! * 1440 : undefined,
        replaces: s.openings.find(o => o.hired === p.id)?.replaces,
      })),
      openings: s.openings.map(o => ({
        t: o.proposedDay * 1440 + 480,
        role: ROLES[o.role].title,
        reason: o.reason,
        replaces: o.replaces,
        opened: o.openedDay === undefined ? undefined : o.openedDay * 1440,
        starts: o.startDay === undefined ? undefined : o.startDay * 1440,
        status: o.status,
        hired: o.hired,
      })),
      frames: this.frames,
      chat,
      phone,
      jobs,
      invoices,
      quotes,
      tools,
      sms: st.sms.map(m => ({ t: minuteOf(m.at), to: cust(m.customerId) ?? m.to, from: m.from, text: m.text })),
      reviews: st.reviews.map(r => ({
        t: minuteOf(r.at),
        rating: r.rating,
        platform: r.platform,
        author: r.author,
        text: r.text,
        reply: r.reply?.text,
        replyAt: r.reply && minuteOf(r.reply.at),
      })),
      trips: st.fleet.trips.map(x => ({
        t: minuteOf(x.start),
        end: minuteOf(x.end),
        van: x.vehicleId,
        driver: x.driver,
        miles: x.miles,
        to: x.endLoc,
      })),
      faults: st.fleet.faults.map(f => ({
        t: minuteOf(f.at),
        van: f.vehicleId,
        code: f.code,
        text: f.description,
        severity: f.severity,
      })),
      service: s.serviceAppointments.map(a => ({
        t: a.day * 1440 + 480,
        van: a.vehicleId,
        by: a.by,
        cost: a.cost,
        finding: a.done ? a.finding : "booked",
      })),
      timesheets: st.hr.timesheets.map(x => ({
        t: day(x.date, 18),
        who: x.employeeId,
        in: x.clockIn,
        out: x.clockOut,
        hours: x.hours,
        source: x.source,
        note: x.note,
      })),
      timeoff: st.hr.pto.map(x => ({ t: day(x.date, 6), who: x.employeeId, kind: x.kind, hours: x.hours })),
      payroll: st.hr.payroll.map(x => ({
        t: day(x.periodEnd, 20),
        id: x.id,
        total: Math.round(x.total),
        people: x.lines.length,
        period: `${x.periodStart} to ${x.periodEnd}`,
      })),
      books: st.acct.txns.map(x => ({
        t: day(x.date, 9),
        account: x.account,
        amount: x.amount,
        memo: x.memo,
        who: x.vendor ?? x.customer,
      })),
      changes: [
        ...st.policyHistory.map(x => ({
          t: minuteOf(x.at),
          by: x.by,
          what: Object.entries(x.change)
            .map(([k, v]) => `${k.replace(/_/g, " ")} ${v ? "on" : "off"}`)
            .join(", "),
          text: x.announcement,
        })),
        ...s.events
          .filter(e => e.kind.startsWith("handbook."))
          .map(e => ({
            t: e.t * TICK_MIN,
            by: e.actor ?? s.ai,
            what: `Handbook: ${String(e.data.title)}${e.kind === "handbook.removed" ? " (removed)" : ""}`,
            text: e.data.text as string | undefined,
          })),
        ...s.events
          .filter(e => e.kind === "app.deployed")
          .map(e => ({
            t: e.t * TICK_MIN,
            by: s.ai,
            what: `App: ${String(e.data.name)} v${String(e.data.version)}`,
            text: e.data.description as string | undefined,
          })),
      ],
      checkins: this.checkins.map(c => ({ ...c, t: minuteOf(c.at) })),
      conjectures: s.conjectures.map(c => ({
        ...c,
        t: minuteOf(c.createdAt),
        evidence: c.evidence.map(e => ({ ...e, t: minuteOf(e.at) })),
        critiques: c.critiques.map(e => ({ ...e, t: minuteOf(e.at) })),
        history: c.history.map(h => ({ ...h, t: minuteOf(h.at) })),
      })),
      desk: this.desk,
      owner: ownerOf(s).id,
      findings: s.aiFindings.map(f => ({ ...f, t: f.t * TICK_MIN })),
    };
    for (const v of Object.values(data))
      if (Array.isArray(v) && v[0] && "t" in (v[0] as object)) (v as Row[]).sort((a, b) => a.t - b.t);
    return data;
  }

  /** Written to a temporary name first, so a page that is following along never reads half a file. */
  save(dir: string, live = false) {
    writeFileSync(`${dir}/replay.json.tmp`, JSON.stringify(this.build(live)));
    renameSync(`${dir}/replay.json.tmp`, `${dir}/replay.json`);
  }
}
