import type { Place } from "./world/geo.js";
import type { PersonConfig, Role, Shift } from "./config.js";

type PersonStatus = "off" | "available" | "traveling" | "onsite" | "sick" | "pto" | "quit";

export interface Person {
  cfg: PersonConfig;
  id: string;
  status: PersonStatus;
  /** current location (x,y in miles on the service-area grid) */
  x: number;
  y: number;
  currentJobId?: string;
  /** truth: minutes actually worked today */
  workedMinToday: number;
  extraMin?: number; // paid work after they clocked out today
  clockInTick?: number;
  clockOutTick?: number;
  lateMinToday: number;
  morale: number;
  quitOnDay?: number; // first day they no longer work here
  startDay?: number; // set for people hired during the run
  nextShift?: Shift; // agreed new hours, from the next morning
  hoursBefore?: Shift; // what they worked before the first change, so it can be put back
  trainedOnDay?: number; // the gap in cfg.untrained was closed
  career: {
    looking: boolean;
    stayed: boolean;
    growthDays: number;
    lastGrowthDay?: number;
    raise: number;
    lowDays: number;
    interviewDays: number[];
  };
  ptoDays: Set<number>;
  sickDays: Set<number>;
}

export interface Truck {
  id: string;
  label: string;
  odometer: number;
  health: number; // 0..1, truth
  hazard: number; // base daily breakdown hazard
  inShopUntilDay?: number;
  inShopFromDay?: number;
  breakdownTick?: number;
  failing?: boolean; // planted P2
  brokeDownOnDay?: number;
  /** the day it last came back from the repair shop */ backOnDay?: number;
  /** when the repair shop's truck has picked it up from where it broke down */ pickedUpAt?: number;
  /** its last trip: where from, where to, when it set off and when it got there */ trip?: {
    from: Place;
    to: Place;
    since: number;
    until: number;
  };
  leasePerMonth: number;
  rig?: Role; // set up for one kind of work, so only that role drives it
  mpg: number;
}

type CallIntent = "new_job" | "callback" | "status" | "billing" | "complaint" | "vendor" | "spam";

export interface CallTruth {
  id: string;
  t: number;
  customerId?: string; // truth customer
  intent: CallIntent;
  category?: string; // job category the caller needs (new_job / callback)
  urgency?: "emergency" | "soon" | "flexible";
  afterHours: boolean;
  answered: boolean;
  answeredBy?: string;
  durationMin: number;
  booked: boolean;
  jobId?: string;
  reasonNotBooked?: string;
  /** they rang before and hung up: that call */ retryOf?: string;
  /** the answering service picked up */ service?: boolean;
  /** it is about a job that didn't hold */ callbackOf?: string;
  /** they're asking about this visit */ visitId?: string;
  paidLead: boolean;
  /** what was actually said; only stored in the phone system if recording is on */
  gist: string;
  voicemail?: boolean;
  /** rang the owner's desk phone instead of the main line, so the office never sees it */
  desk?: boolean;
  returnedCallTick?: number;
  /** someone rang them back and they still need us; they're waiting to hear a time */ awaitsTime?: {
    by: string;
    t: number;
  };
}

type JobStatus = "booked" | "dispatched" | "traveling" | "onsite" | "completed" | "canceled";

export interface JobTruth {
  id: string;
  rightAway?: boolean; // booked for whoever can go now, ahead of what they have planned
  movedTick?: number; // last time dispatch gave it to someone else from chat
  movedBy?: string;
  toldRate?: boolean; // they heard on the phone that nights and weekends cost more
  symptom?: string; // what the customer said was wrong
  customerId: string;
  createdTick: number;
  category: string;
  urgency: "emergency" | "soon" | "flexible";
  windowStartTick: number; // promised arrival window start
  windowEndTick: number;
  nobodyCame?: number; // the end of a window that had opened with nobody there yet when the visit was moved to a later one
  cameBefore?: { arrived: number; windowEnd: number; by: string; left: number }[]; // visits that ended with the work unfinished or on hold, only for the scoring
  customerMoved?: { at: number; windowEnd: number }[]; // moves the customer had asked for, only for the scoring
  firstWindowEndTick: number; // the end of the first window they were given, wherever the job has moved since
  assignedTo?: string;
  helper?: string;
  status: JobStatus;
  afterHours: boolean;
  departTick?: number;
  arriveTick?: number;
  startTick?: number;
  endTick?: number;
  /** truth outcome */
  priceItemCodes: string[];
  listPrice: number; // pricebook total
  chargedPrice: number; // what the customer actually paid / owes
  discountTruth: number; // dollars off vs list (truth)
  discountReason?: "haggle";
  partsCost: number;
  laborMin: number;
  callbackOfJobId?: string;
  onlyCheck?: boolean; // booked to look over earlier work of ours; stays set when nothing turns out to be wrong
  checkOf?: string; // the earlier work of ours that gets looked over, at no charge
  finishes?: string; // the earlier job of ours this visit finishes or adds to
  alreadyThere?: boolean; // what the booking wanted added was there
  putsRight?: boolean; // doing it closes the gap that install was left with
  onHold?: number; // ticks of work left, for a job that was stopped partway
  heldOn?: number; // the day someone put it on hold; that day it waits for them to say when
  flawBy?: string; // whose install left the gap
  foundCause?: boolean; // whoever came back checked the work itself, saw what was wrong with it and put that right
  part?: string; // what the booking says it's there to fit
  priceOnly?: boolean; // booked to give a price, with no work done that day
  workIn?: string; // the day the work was done, when somebody comes back only to test it
  partIsIn?: boolean; // an earlier visit ended for want of a part, which is there now
  willCallback: boolean;
  found?: string; // what was wrong there, known once someone has looked
  declinedWork?: boolean;
  asksForLess?: boolean; // the customer pushed back on the price
  quotedItems?: string[]; // work the customer wants to think about
  supplyRun?: boolean; // left mid-job for a part
  customerSatisfaction?: number; // 0..1
  notes?: string;
  presetItems?: string[];
  followUpOf?: string;
  quotedOnly?: boolean;
  flaw?: number; // which of the things that come back was wrong with this install
  omwSent?: boolean;
  reviewed?: boolean;
  reviewAsked?: boolean; // they were texted and asked for a review of this visit
}

export interface CustomerTruth {
  id: string;
  name: string;
  phone: string;
  address: string;
  zone: string;
  x: number;
  y: number;
  kind: "homeowner" | "renter" | "landlord" | "property_manager";
  units: number;
  priceSensitivity: number; // 0..1
  patience: number; // 0..1 willingness to wait / call back
  loyalty: number; // 0..1 will they call us again
  friendOf?: string; // tech they know and ask for by name
  houseAge: number;
  waterHeaterAge: number;
}

export interface Ledger {
  // truth P&L accumulators (dollars)
  revenue: number;
  partsCost: number;
  fieldLaborCost: number; // wages paid to field staff (as reported)
  officeLaborCost: number;
  ownerSalary: number;
  burden: number;
  health: number;
  contractorCost: number;
  fuel: number;
  vehicleLease: number;
  vehicleRepair: number;
  marketing: number;
  cardFees: number;
  overhead: number;
  recruiting: number; // ads, agency and screening while a position is open
  cashCollected: number;
  arOutstanding: number;
  paddedPaidMin: number; // memo: minutes paid from rounding up
}

export const newLedger = (): Ledger => ({
  revenue: 0,
  partsCost: 0,
  fieldLaborCost: 0,
  officeLaborCost: 0,
  ownerSalary: 0,
  burden: 0,
  health: 0,
  contractorCost: 0,
  fuel: 0,
  vehicleLease: 0,
  vehicleRepair: 0,
  marketing: 0,
  cardFees: 0,
  overhead: 0,
  recruiting: 0,
  cashCollected: 0,
  arOutstanding: 0,
  paddedPaidMin: 0,
});

export interface TruthEvent {
  t: number;
  kind: string;
  actor?: string;
  data: Record<string, unknown>;
}
