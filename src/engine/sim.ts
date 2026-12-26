// The simulation core: state, clock loop and shared helpers. Domain logic lives
// in the other files of this folder, one for each part of the business.
import type { OddsTable } from "../minds/odds.js";
import { comesUp, inTheMoment } from "../minds/moments.js";
import { askTogether, together } from "./parallel.js";
import { broughtIn, shopCalls } from "./fleetops.js";
import { handedOver, type Ruling } from "./referee.js";
import { RngFactory, Rng } from "../rng.js";
import { COMPANY, ROSTER, FLEET, type PersonConfig } from "../config.js";
import { TICKS_PER_DAY, QUARTER_DAYS, dayOf, stamp, dateOfDay, minuteOfDay, dowOfDay } from "../time.js";
import { generateWeather, type DayWeather } from "../world/weather.js";
import { generateCustomers, seedCrm, PM_ID } from "../world/customers.js";
import { SHOP } from "../world/geo.js";
import { Stores, type FsmJob } from "../systems/stores.js";
import {
  newLedger,
  type CallTruth,
  type CustomerTruth,
  type JobTruth,
  type Ledger,
  type Person,
  type Truck,
  type TruthEvent,
} from "../types.js";
import type { DecisionRequest, DecisionResult } from "../llm/decisions.js";
import * as Calls from "./calls.js";
import * as Field from "./field.js";
import * as Daily from "./daily.js";
import * as Fin from "./finance.js";
import { seedReviews } from "./marketing.js";
import type { AppPlatform } from "../apps/platform.js";
import type { Comparison, Conjecture, Critic, Investigation, Investigator } from "../agent/conjectures.js";
import type { Tape } from "../agent/tape.js";
import type { Initiative } from "../owner/initiatives.js";
import { phoneSilent, type TalkState } from "../people/conversation.js";
import { A_PERSON, newMind, saysTheyreAnAI, type Mind } from "../minds/mind.js";
import { endOfDayForPeople, live, makeUpMind } from "../minds/live.js";
import { drawHabit, isEveryday } from "../minds/odds.js";
import type { Voice } from "../minds/voice.js";
import { isField, staff, type Opening } from "../people/staffing.js";

export interface SimOptions {
  seed: number;
  days?: number;
  /** days the company runs before the orchestrator arrives; `days` counts from then */ historyDays?: number;
  /** what answers for the people who work here */ voice: Voice;
  /** what everyone calls the AI */ ai?: string;
}

/** Someone is giving the apprentice real work to do, for now. */
interface HandsOn {
  lead: string;
  apprentice: string;
  untilDay: number;
}

export class Sim {
  readonly seed: number;
  days: number; // total, history included
  readonly historyDays: number;
  ledgerAtJoin: Ledger = newLedger();
  /** how often each person did things which way when the orchestrator joined */
  oddsAtJoin = new Map<string, OddsTable>();
  readonly rf: RngFactory;
  t = 0;
  weather: DayWeather[];
  people = new Map<string, Person>();
  trucks = new Map<string, Truck>();
  customers = new Map<string, CustomerTruth>();
  crmCustomerIds: string[] = []; // truth ids that exist in the CRM
  friendIds: string[] = [];
  nonCrmCustomerIds: string[] = [];
  calls: CallTruth[] = []; // all calls so far (truth)
  pendingCalls: CallTruth[] = []; // calls arriving later today
  jobs = new Map<string, JobTruth>();
  jobSeq = 0;
  callSeq = { n: 0 };
  ledger: Ledger = newLedger();
  events: TruthEvent[] = [];
  stores = new Stores();
  handsOn: HandsOn[] = [];
  routes = new Map<string, string[]>(); // personId -> ordered job ids for today
  busyUntil = new Map<string, number>(); // phone line busy until tick (by person id)
  nightCallbacks: { t: number; callId: string; by: string }[] = [];
  phoneMin = new Map<string, { t: number; min: number }>(); // how long their last call took, and when
  voicemailQueue: string[] = []; // call ids awaiting call-back
  pm = { satisfaction: 0.5, churned: false, churnedDay: undefined as number | undefined };
  comparisons: Comparison[] = []; // every one the orchestrator tried (agent/conjectures.ts)
  /** What people said about the orchestrator at the end of each day. Only for whoever reads the run afterwards. */
  feedback: { day: string; who: string; score: number; why: string; wrong: string }[] = [];
  aiFindings: { t: number; category: string; subject: string; evidence: string }[] = [];
  openings: Opening[] = []; // positions proposed, open and filled
  recruitingBilled = 0;
  /** everyone who works here, and what answers for them */
  minds = new Map<string, Mind>();
  voice: Voice;
  apps?: AppPlatform;
  /** what the referee decided so far, oldest first */ rulings: Ruling[] = [];
  /** things someone has with them for a job, a person or the shop */
  carried: { by: string; what: string; t: number; job?: string; who?: string; done?: boolean }[] = [];
  /** companies that said they'd ring back */ ringBacks: { t: number; to: string; from: string; about: string }[] = [];
  /** who rang a voicemail back, and how that ended */ rangBack = new Map<
    string,
    { by: string; t: number; how: string }
  >();
  scheduledCallbacks: { day: number; jobId: string; done?: boolean }[] = [];
  againstRecording = new Set<string>(); // people who dislike having calls recorded
  chatQueue: { t: number; channel: string; user: string; text: string; whileOut?: boolean }[] = [];
  /** messages that were written to go out later */
  scheduledMessages: { id: string; t: number; channel: string; user: string; text: string }[] = [];
  /** who had their phone on silent when a message came in, by message */
  cameSilently = new Map<string, Set<string>>();
  /** When each person saw a chat message. */
  readAt = new Map<string, Map<string, number>>();
  flags: Record<string, number | undefined> = {};
  ar: Fin.ArItem[] = [];
  postedInvoices = new Set<string>();
  contractorPaid = 0;
  partsBilled = 0;
  fuelBilled = 0;
  charged: Partial<Record<keyof Ledger, number>> = {};

  serviceAppointments: {
    vehicleId: string;
    day: number;
    by: string;
    cost: number;
    finding: string;
    done: boolean;
    quote?: number;
    askAt?: number;
    waiting?: boolean; // its driver is off that day, so the shop looks at it if someone else brings it in
  }[] = [];

  reviewQueue: { t: number; review: import("../systems/stores.js").Review }[] = [];
  /** the orchestrator's own notebook and reviewer; employees never see either */
  conjectures: Conjecture[] = [];
  /** recommendations to the owner and the projects they became */
  initiatives: Initiative[] = [];
  requireDelegation = false; // company-wide changes need the owner's yes first
  ownerIsPerson = false; // someone is playing Frank, so the simulated one stays out of it
  deskSeen = new Map<string, string>();
  deskTold = new Map<string, number>(); // how far into each project's notes the simulated owner has read
  settling = false; // the owner and the orchestrator are settling recommendations, and the clock is stopped
  ownerHeard = 0; // how much of `ownerSaid` Claude has been told
  ownerUndo?: { did: string; before: Initiative; said: number; lists: Map<string, Pick<Mind, "todos" | "since">> }; // the owner's last step, until Claude sees it

  ownerSaid: {
    id: string;
    title: string;
    text: string;
    /** someone on the team, when it wasn't the owner */ who?: string;
    /** what the owner was replying to, in full */ about?: string;
  }[] = [];

  critic?: Critic;
  investigations: Investigation[] = []; // what the orchestrator sent someone to look into (agent/conjectures.ts)
  investigator?: Investigator;
  tape?: Tape; // writes the run down as it plays, so it can go on later
  wakeRequests: { t: number; reason: string }[] = [];
  wokenAt: number[] = []; // check-ins it had asked for
  wakesPerDay = 3;
  /** live conversations with the orchestrator, and minutes they still have to make up */
  talks = new Map<string, TalkState>();
  heldMin = new Map<string, number>();
  /** customers who agreed on the phone that someone comes, and when they did */
  agreedVisit = new Map<string, number>();
  /** who has chosen to stay where they are: they and their van don't move until they choose otherwise */
  /** vans that stood at the shop today with someone who fills them up, and for how many quarter hours */
  withVans = new Map<string, { quarters: number; vans: Set<string> }>();
  /** the days each van starts out filled up by someone other than its driver */
  filledFor = new Map<string, number[]>();
  stayPut = new Set<string>();
  /** who has said today what comes next */ choseToday = new Set<string>();
  /** visits that ended as unfinished although the work was done, as they stood then, for when someone corrects it */
  wasDone = new Map<string, { by: string; job: JobTruth; record?: FsmJob }>();
  /** people the owner or the office has taken off jobs, until they say otherwise: none at all, or only along with someone else */ offJobs =
    new Map<string, { by: string; along: boolean }>();
  /** vans the owner or the office has taken out of use, which nobody drives until they say so */ outOfUse =
    new Set<string>();
  /** who drives something other than their usual van today, or null for no van at all */
  vanToday = new Map<string, string | null>();
  /** vans whose driver went home without them, standing where they were left */
  leftAt = new Set<string>();
  /** whoever another company sent out: a crew to make a place safe or a tow for a van, and when it's done */
  crews: { firm: string; place: string; customer?: string; by: string; due: number; done?: string }[] = [];
  smsTruth = new Map<string, string>(); // which customer a text went to
  notNoticed = new Set<string>(); // texts about a quote that the customer never took in
  /** customers someone here rang, when, and who */
  onThePhone = new Map<string, { t: number; by: string }>();
  /** customers who asked for their visit to be moved, and when */
  askedToMove = new Map<string, number>();

  toolCalls: {
    t: number;
    system: string;
    name: string;
    caller: string;
    args?: string;
    chatSeq?: number;
    by?: string;
    /** why it was refused */ failed?: string;
  }[] = [];

  private hooks: {
    tick: ((s: Sim) => Promise<void> | void)[];
    day: ((s: Sim, day: number) => Promise<void> | void)[];
  } = { tick: [], day: [] };

  decisionLog: { t: number; kind: string; actor: string; choice: string; source: string; reason?: string }[] = [];

  /** What everyone calls the AI: its name in the chat, and who did something in the records. */
  readonly ai: string;
  /** Is the AI mentioned by name, with or without an @? */
  namesAI = (text: string) => new RegExp(`\\b${this.ai}\\b`, "i").test(text);

  constructor(opts: SimOptions) {
    this.seed = opts.seed;
    this.ai = opts.ai ?? COMPANY.ai.compass;
    this.historyDays = opts.historyDays ?? 0;
    this.days = this.historyDays + (opts.days ?? QUARTER_DAYS);
    this.rf = new RngFactory(opts.seed);
    this.voice = opts.voice;
    this.weather = generateWeather(this.rf, this.days + 14);
    this.init();
    for (const p of this.people.values()) this.minds.set(p.id, newMind(this, p));
  }

  // ---------- init ----------
  private init() {
    for (const c of ROSTER) this.people.set(c.id, this.makePerson(c));
    for (const f of FLEET)
      this.trucks.set(f.id, {
        id: f.id,
        label: f.label,
        odometer: f.odometer,
        health: f.health,
        hazard: f.hazard,
        leasePerMonth: f.leasePerMonth,
        mpg: f.mpg,
        rig: f.rig,
      });
    for (const c of generateCustomers(this.rf)) this.customers.set(c.id, c);
    const s = this.stores;
    const inCrm = new Set<string>();
    for (const seed of seedCrm(this.rf, [...this.customers.values()])) {
      const id = s.newCustomerId();
      s.fsm.customers.set(id, {
        id,
        name: seed.record.name,
        phones: [seed.record.phone],
        address: seed.record.address,
        notes: seed.record.notes,
        tags: seed.record.tags,
        createdOn: seed.record.createdAt,
        createdBy: "import",
      });
      s.crmTruth.set(id, seed.truthId);
      inCrm.add(seed.truthId);
    }
    this.crmCustomerIds = [...inCrm].filter(id => id !== PM_ID);
    this.friendIds = [...this.customers.values()].filter(c => c.friendOf).map(c => c.id);
    this.nonCrmCustomerIds = [...this.customers.keys()].filter(id => !inCrm.has(id));
    for (const p of this.people.values())
      if (p.cfg.outsideOffer?.interviews) {
        // interviews show up as late mornings
        const r = this.rf.stream(`${p.id}:interviews`),
          days = p.career.interviewDays;
        p.career.looking = true;
        for (let i = 0, d = r.int(2, 4); i < 2; i++, d += r.int(4, 6)) {
          const x = this.historyDays + d;
          days.push(x + (dowOfDay(x) >= 5 ? 7 - dowOfDay(x) : 0));
        }
        if (this.historyDays >= 14) days.unshift(this.historyDays - 11); // already started looking
      }
    Daily.initSystems(this);
    seedReviews(this);
  }

  addPerson(c: PersonConfig): Person {
    const p = this.makePerson(c);
    this.people.set(c.id, p);
    this.minds.set(c.id, newMind(this, p));
    return p;
  }

  private makePerson(c: PersonConfig): Person {
    if (!/^[a-z]+$/.test(c.id) || c.id === this.ai.toLowerCase())
      throw new Error(`"${c.id}" can't be a person's id: use lowercase letters only`);
    const r = this.rf.stream(`person:${c.id}:init`);
    const p: Person = {
      cfg: { ...c, shift: { ...c.shift, days: [...c.shift.days] } },
      id: c.id,
      status: "off",
      x: SHOP.x,
      y: SHOP.y,
      workedMinToday: 0,
      lateMinToday: 0,
      morale: c.morale,
      ptoDays: new Set(),
      sickDays: new Set(),
      career: { looking: false, stayed: false, growthDays: 0, raise: 0, lowDays: 0, interviewDays: [] },
    };
    if (c.fullTime) {
      // pre-planned PTO: ~1–3 days in the quarter
      const n = r.int(1, 3) + (this.historyDays >= 21 ? 1 : 0),
        last = QUARTER_DAYS + this.historyDays;
      for (let i = 0; i < n; i++) {
        let d = r.int(3, last - 3);
        while (dowOfDay(d) >= 5) d++;
        if (c.shift.days.includes(dowOfDay(d))) p.ptoDays.add(d);
      }
    }
    return p;
  }

  // ---------- helpers ----------
  get day() {
    return dayOf(this.t);
  }

  get now() {
    return stamp(this.t);
  }

  get today() {
    return dateOfDay(this.day);
  }

  get minute() {
    return minuteOfDay(this.t);
  }

  get wx(): DayWeather {
    return this.weather[this.day];
  }

  rng(key: string): Rng {
    return this.rf.stream(key);
  }

  person(id: string): Person {
    const p = this.people.get(id);
    if (!p) throw new Error(`no person ${id}`);
    return p;
  }

  log(kind: string, data: Record<string, unknown>, actor?: string) {
    this.events.push({ t: this.t, kind, actor, data });
  }

  fieldPeople(): Person[] {
    return staff(this).filter(isField);
  }

  onTick(fn: (s: Sim) => Promise<void> | void) {
    this.hooks.tick.push(fn);
  }

  onDay(fn: (s: Sim, day: number) => Promise<void> | void) {
    this.hooks.day.push(fn);
  }

  get activeDays() {
    return this.days - this.historyDays;
  }

  get joinTick() {
    return this.historyDays * TICKS_PER_DAY;
  }

  /** Before the orchestrator arrives. The slow-burning problems hold steady so they are still there to be caught. */
  get inHistory() {
    return this.day < this.historyDays;
  }

  /** Run the company without the orchestrator up to the day it joins. `before` gets a say ahead of every quarter of an hour. */
  async runHistory(before?: () => Promise<void>) {
    if (!this.inHistory) return;
    while (this.inHistory) {
      await before?.();
      await this.tick();
    }
    this.ledgerAtJoin = { ...this.ledger };
    this.oddsAtJoin = new Map([...this.minds.values()].map(m => [m.id, structuredClone(m.odds)]));
    this.decisionLog = [];
    this.toolCalls = [];
  }

  get done() {
    return this.day >= this.days;
  }

  private asked = 0;

  /** One question with no history: a customer on the phone, or reading what someone wrote. */
  askOnce<T>(
    who: string,
    system: string,
    prompt: string,
    read: (answer: string) => T,
    again: string | ((why: Error) => string) = "Answer with only the JSON object you were asked for.",
  ): Promise<T> {
    return askTogether(async () => {
      let next = "";
      const id = `${who}#${this.asked++}`,
        turns: { said: string; answer: string }[] = [];
      try {
        for (let said = prompt; ; said = next) {
          const answer = await this.voice.converse(id, system, turns, said);
          turns.push({ said, answer });
          if (saysTheyreAnAI(answer) && turns.length === 1) {
            said = A_PERSON;
            const better = await this.voice.converse(id, system, turns, said);
            turns.push({ said, answer: better });
          }
          try {
            return read(turns.at(-1)!.answer);
          } catch (e) {
            if (turns.length >= 3) {
              this.voice.forget?.(id);
              throw e;
            }
            next = typeof again === "string" ? again : again(e as Error);
          }
        }
      } finally {
        this.voice.hangUp(id);
      }
    });
  }

  /** Someone who works here makes up their own mind. */
  async decide(req: DecisionRequest): Promise<DecisionResult> {
    const mind = this.minds.get(req.actor);
    if (!mind) throw new Error(`nobody can decide ${req.kind} for ${req.actor}`);
    const res = comesUp(req)
      ? await inTheMoment(this, mind, req)
      : isEveryday(mind, req)
        ? drawHabit(this, mind, req)
        : await makeUpMind(this, mind, req);
    const { choice, source, reason } = res;
    this.decisionLog.push({ t: this.t, kind: req.kind, actor: req.actor, choice, source, reason });
    return res;
  }

  /** A customer does what they'd normally do, drawn from fixed odds. */
  async customerDecides<T extends string>(kind: string, customerId: string, normally: () => T): Promise<T> {
    const choice = await askTogether(async () => normally()); // in turn with everyone deciding at the same moment
    this.decisionLog.push({ t: this.t, kind, actor: `customer:${customerId}`, choice, source: "odds" });
    return choice;
  }

  // ---------- loop ----------
  async step(ticks = 1) {
    for (let i = 0; i < ticks && !this.done; i++) await this.tick();
  }

  async runUntil(predicate: (s: Sim) => boolean) {
    while (!this.done && !predicate(this)) await this.tick();
  }

  async runAll() {
    await this.runHistory();
    while (!this.done) await this.tick();
    Fin.closeQuarter(this);
  }

  async tick() {
    const m = this.minute;
    if (m === 0) {
      await Daily.startOfDay(this);
      for (const fn of this.hooks.day) await fn(this, this.day);
    }
    await Calls.processTick(this);
    await together(Field.processTick(this));
    await Daily.processTick(this);
    broughtIn(this);
    handedOver(this);
    await shopCalls(this);
    if (this.apps) await this.apps.processTick(this);
    await live(this);
    for (const fn of this.hooks.tick) await fn(this);
    if (m === 23 * 60 + 45) {
      await Daily.endOfDay(this);
      await endOfDayForPeople(this);
    }
    this.t++;
    if (this.done) for (const id of this.minds.keys()) this.voice.hangUp(id);
  }

  /** Post to the chat system. People read it when they look at their phone. */
  postChat(channel: string, user: string, text: string, thread_ts?: string): string {
    const st = this.stores;
    if (!st.chat.channels.has(channel) && channel.startsWith("D-")) {
      const members = channel.slice(2).split("-");
      st.chat.channels.set(channel, { id: channel, name: members.join(","), members, is_dm: true });
    }
    const ch = st.chat.channels.get(channel);
    if (!ch) throw new Error(`no channel ${channel}`);
    const ts = st.nextTs(this.now);
    st.chat.messages.push({ ts, channel, user, text, thread_ts });
    const silent = ch.members.filter(id => id !== user && this.people.has(id) && phoneSilent(this, this.person(id)));
    if (silent.length) this.cameSilently.set(ts, new Set(silent));
    return ts;
  }
}
