// "Systems of record": what the company's software actually contains. This is
// the observed layer the orchestrator sees through MCP. It is filled by people's
// actions and what is switched on (call recording, an answering service), never copied wholesale from the truth.

export interface FsmCustomer {
  id: string;
  name: string;
  phones: string[];
  address: string;
  notes: string;
  tags: string[];
  createdOn: string;
  createdBy: string;
  mergedInto?: string;
  leadSource?: string;
}
interface FsmNote {
  by: string;
  on: string;
  text: string;
}
export interface FsmJob {
  id: string;
  number: number;
  customerId: string;
  businessUnit: string;
  jobType: string;
  summary: string;
  priority: "Emergency" | "High" | "Normal" | "Low";
  status: "Scheduled" | "Dispatched" | "Working" | "Completed" | "Canceled" | "Hold";
  appointment: { start: string; end: string };
  /** the time they were given first, if it has moved since */ firstAppointment?: { start: string; end: string };
  timesMoved: number;
  technicianIds: string[];
  createdBy: string;
  createdOn: string;
  dispatchedOn?: string;
  arrivedOn?: string;
  completedOn?: string;
  invoiceId?: string;
  notes: FsmNote[];
  /** what each photo shows, in a line */ photos: string[];
  tags: string[];
  /** what they were told about the price before anyone went out */ toldPrice?: string;
  campaign?: string;
  recallOfJobId?: string;
  /** link to truth, never exposed via MCP */
  _truthId: string;
}
interface InvoiceItem {
  code: string;
  description: string;
  qty: number;
  unitPrice: number;
}
export interface FsmInvoice {
  id: string;
  jobId: string;
  customerId: string;
  items: InvoiceItem[];
  discount: number;
  discountNote?: string;
  total: number;
  balance: number;
  status: "Draft" | "Posted" | "Paid" | "PartiallyPaid";
  createdOn: string;
  sentOn?: string;
  sentBy?: string;
  paidOn?: string;
  payments: { on: string; amount: number; method: string }[];
}

export interface FsmQuote {
  id: string;
  jobId: string;
  customerId: string;
  items: InvoiceItem[];
  total: number;
  status: "Open" | "Accepted" | "Expired";
  createdOn: string;
  createdBy: string;
  closedOn?: string;
  followUps: { on: string; by: string }[];
  /** the customer's mind, never shown in the software */ _weighed?: "own" | "asked";
  _yes?: boolean;
}

interface ChatMessage {
  ts: string;
  channel: string;
  user: string;
  text: string;
  thread_ts?: string;
}
interface ChatChannel {
  id: string;
  name: string;
  members: string[];
  is_dm: boolean;
}

interface PhoneRecord {
  id: string;
  from: string;
  to: string;
  startedAt: string;
  durationSec: number;
  direction: "inbound" | "outbound";
  disposition: "answered" | "missed" | "voicemail" | "abandoned";
  answeredBy?: string;
  forwardedTo?: string;
  voicemailTranscript?: string;
  recordingTranscript?: string;
  tags: string[];
}

interface FleetVehicle {
  id: string;
  name: string;
  odometerMiles: number;
  assignedDriver?: string;
  status: "active" | "in_shop";
}
interface FleetTrip {
  vehicleId: string;
  driver?: string;
  start: string;
  end: string;
  startLoc: string;
  endLoc: string;
  miles: number;
  idleMin: number;
}
interface FleetFault {
  vehicleId: string;
  at: string;
  code: string;
  description: string;
  severity: "info" | "warning" | "critical";
}

interface HrEmployee {
  id: string;
  name: string;
  title: string;
  payType: "hourly" | "salary" | "1099";
  rate: number;
  startDate: string;
  status: "active" | "terminated";
  ptoBalanceHrs: number;
  phone: string;
  schedule: string;
  endDate?: string;
}
interface Timesheet {
  id: string;
  employeeId: string;
  date: string;
  clockIn?: string;
  clockOut?: string;
  hours: number;
  source: "manual";
  note?: string;
}
interface PtoRequest {
  id: string;
  employeeId: string;
  date: string;
  hours: number;
  kind: "pto" | "sick";
  status: "approved" | "pending";
  note?: string;
}
interface PayrollRun {
  id: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  lines: { employeeId: string; hours: number; gross: number }[];
  total: number;
}

interface AcctTxn {
  id: string;
  date: string;
  account: string;
  amount: number;
  memo: string;
  vendor?: string;
  customer?: string;
}
interface AcctBill {
  id: string;
  vendor: string;
  date: string;
  amount: number;
  memo: string;
  paid: boolean;
}

/** What the company has switched on. */
interface Settings {
  call_recording: boolean; // phone calls transcribed
  after_hours_answering_service: boolean; // someone picks up after hours and pages whoever is on call
  forward_from: number; // minute of a weekday from which a call nobody at the shop picks up rings whoever is on call
  night_backup?: string; // who the line rings next when whoever is on call doesn't pick up
  job_minutes: Record<string, number>; // how long the office books a kind of job for, where it has set that itself
}
/** An arrival window the office keeps free on someone's board. */
export interface Hold {
  who: string;
  day: number;
  hour: number;
  why: string;
  by: string;
  /** a booking for an urgent job may take it */ forUrgent: boolean;
  /** from this minute of that day it's free again */ release?: number;
}

export interface Review {
  id: string;
  platform: "Google" | "Yelp";
  at: string;
  rating: number;
  author: string;
  text: string;
  reply?: { at: string; text: string };
}
interface Sms {
  id: string;
  at: string;
  to: string;
  customerId?: string;
  from: string;
  text: string;
  direction: "outbound" | "inbound";
}

export class Stores {
  reviews: Review[] = [];
  sms: Sms[] = [];

  fsm = {
    customers: new Map<string, FsmCustomer>(),
    jobs: new Map<string, FsmJob>(),
    invoices: new Map<string, FsmInvoice>(),
    quotes: new Map<string, FsmQuote>(),
    jobSeq: 40211,
    invSeq: 88310,
    custSeq: 0,
  };

  chat = { channels: new Map<string, ChatChannel>(), messages: [] as ChatMessage[], tsSeq: 0, scheduledSeq: 0 };
  phone = { records: [] as PhoneRecord[] };
  fleet = { vehicles: new Map<string, FleetVehicle>(), trips: [] as FleetTrip[], faults: [] as FleetFault[] };

  hr = {
    employees: new Map<string, HrEmployee>(),
    timesheets: [] as Timesheet[],
    pto: [] as PtoRequest[],
    payroll: [] as PayrollRun[],
    notes: [] as { employeeId: string; on: string; by: string; text: string }[],
  };

  acct = { txns: [] as AcctTxn[], bills: [] as AcctBill[], seq: 0 };
  /** Written rules and how-tos, in whatever words the person who wrote them used. Empty to start with. */
  handbook: { title: string; text: string; by: string; at: string; version: number }[] = [];
  policy: Settings = {
    call_recording: false,
    after_hours_answering_service: false,
    forward_from: 17 * 60,
    job_minutes: {},
  };
  holds: Hold[] = [];
  policyHistory: { at: string; by: string; change: Partial<Settings>; announcement?: string }[] = [];
  /** fsm customer id -> truth customer id (hidden) */
  crmTruth = new Map<string, string>();

  newCustomerId(): string {
    return `cust_${(++this.fsm.custSeq).toString(36).padStart(5, "0")}`;
  }

  nextTs(stamp: string): string {
    return `${stamp}:${String(++this.chat.tsSeq).padStart(6, "0")}`;
  }

  addTxn(t: Omit<AcctTxn, "id">) {
    this.acct.txns.push({ id: `TX${++this.acct.seq}`, ...t });
  }
}

export const dmId = (a: string, b: string) => `D-${[a, b].sort().join("-")}`;
