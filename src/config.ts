// Company configuration: roster, personas, fleet, pricebook, overhead and the
// planted (hidden) problems. Numbers are tuned so that the baseline company is a
// slightly-below-average residential service shop.

export type Role =
  "owner" | "office_manager" | "csr" | "lead_tech" | "tech" | "drain_tech" | "apprentice" | "contractor";
export const COMPANY = {
  name: "Russo Plumbing & Drain",
  short: "Russo Plumbing",
  phone: "(201) 555-0100",
  /** what everyone calls the AI, in each version: its name in the chat and in the records */ ai: {
    compass: "Compass",
    plain: "Claude",
  },
  size: "10-person",
};

export interface Shift {
  start: number;
  end: number;
  days: number[];
} // hours, 0=Mon

/** What each role is, and what it takes to fill it. Applies to anyone in the role. Hiring time and cost
 *  are planning figures: skilled trades take 56 days to hire on average (Randstad) and a hire costs
 *  $5,375 entry level, $6,622 experienced (ServiceTitan survey); a small local shop is assumed a bit
 *  quicker. Office roles, the on-call contract and the learning times are my assumptions. */
/** `field`: runs jobs all day from the board. The owner runs some, the on-call plumber runs night jobs,
 *  and apprentices ride along, so they are not `field`. */
interface RoleSpec {
  title: string;
  field: boolean;
  needsVan: boolean;
  channels: string[];
  fillDays: number;
  hireCost: number;
  rampDays: number;
}
const TEAM = ["C-general", "C-dispatch"];
export const ROLES: Record<Role, RoleSpec> = {
  owner: {
    title: "Owner / Master Plumber",
    field: false,
    needsVan: true,
    channels: [...TEAM, "C-techs", "C-office"],
    fillDays: 90,
    hireCost: 0,
    rampDays: 90,
  },
  office_manager: {
    title: "Office Manager",
    field: false,
    needsVan: false,
    channels: [...TEAM, "C-office"],
    fillDays: 42,
    hireCost: 4700,
    rampDays: 45,
  },
  csr: {
    title: "Customer Service Rep / Dispatcher",
    field: false,
    needsVan: false,
    channels: [...TEAM, "C-office"],
    fillDays: 28,
    hireCost: 3000,
    rampDays: 21,
  },
  lead_tech: {
    title: "Lead Service Technician",
    field: true,
    needsVan: true,
    channels: [...TEAM, "C-techs"],
    fillDays: 56,
    hireCost: 6600,
    rampDays: 60,
  },
  tech: {
    title: "Service Technician",
    field: true,
    needsVan: true,
    channels: [...TEAM, "C-techs"],
    fillDays: 45,
    hireCost: 6600,
    rampDays: 45,
  },
  drain_tech: {
    title: "Drain & Sewer Technician",
    field: true,
    needsVan: true,
    channels: [...TEAM, "C-techs"],
    fillDays: 45,
    hireCost: 6600,
    rampDays: 45,
  },
  apprentice: {
    title: "Plumber Apprentice (Yr 2)",
    field: false,
    needsVan: false,
    channels: [...TEAM, "C-techs"],
    fillDays: 30,
    hireCost: 5400,
    rampDays: 60,
  },
  contractor: {
    title: "On-call Plumber (1099)",
    field: false,
    needsVan: false,
    channels: TEAM,
    fillDays: 21,
    hireCost: 500,
    rampDays: 14,
  },
};
export const CANDIDATE_NAMES = [
  "Maria Alvarez",
  "Chris Dunn",
  "Aisha Bell",
  "Tom Nowak",
  "Elena Cruz",
  "Ben Walsh",
  "Grace Kim",
  "Omar Haddad",
  "Nina Petrov",
  "Will Carter",
  "Rosa Silva",
  "Dev Mehta",
];

export type Domain = "routing" | "scheduling" | "diagnosis" | "pricing" | "paperwork" | "monitoring";
export const DOMAINS: Domain[] = ["routing", "scheduling", "diagnosis", "pricing", "paperwork", "monitoring"];

export interface Traits {
  skill: number; // 0..1 technical skill (callbacks, speed)
  speed: number; // multiplier on job duration (lower = faster)
  reliability: number; // 0..1 punctuality / shows up
  sickRate: number; // expected unplanned absence days per quarter
  diligence: number; // 0..1 documentation / data entry care
  salesmanship: number; // 0..1 upsell + pricebook adherence
  customerSkill: number; // 0..1
}

interface TrustInit {
  competence: Record<Domain, number>; // "is it right?" per task, 0..1
  intent: number; // "is it for me, or watching me?" 0..1
  monitoringTolerance: number; // 0..1
}

export interface PersonConfig {
  id: string; // lowercase letters only; it is their chat handle
  name: string;
  role: Role;
  hourly?: number; // hourly wage
  salary?: number; // annual salary
  fullTime: boolean;
  truckId?: string;
  ridesWith?: string; // apprentice
  canDo: string[]; // job categories
  shift: Shift;
  traits: Traits;
  trust: TrustInit;
  persona: string; // prose for the LLM
  morale: number; // 0..1
  /** how they usually do things, in their own words. Facts, never a hint that something is wrong */
  habits?: string[];
  /** things true of one person; someone hired into the role doesn't inherit them */
  healthWaived?: boolean; // covered by family, so not on the company plan
  visitLength?: number; // multiplier on time with each customer
  goTo?: string[]; // job types dispatch tends to hand them
  untrained?: {
    what: string;
    about: RegExp;
    /** what doing it right involves, in the words someone would use once they know */ steps: RegExp;
    codes: string[];
    callbacks: number;
    onceTrained: number;
    /** what someone finds when the work comes back: on an ordinary return visit what it did, and only when they check the work itself why */ comesBack: {
      checked: string[];
      ordinary: string[];
      /** what's plain to anyone who looks at that very part before it's put right */ looks: string[];
    };
  }; // a gap nobody told them about
  outsideOffer?: {
    from: string;
    perks: string;
    morePerHour: number;
    fromDay: number;
    decideBy: number;
    interviews: boolean;
    otherwise: string;
  }; // days since the orchestrator joined; pay is against their starting wage
  friendsIn?: string; // zone where old neighbors ask for them by name
}

const t = (c: Partial<Record<Domain, number>>, base: number): Record<Domain, number> =>
  Object.fromEntries(
    (["routing", "scheduling", "diagnosis", "pricing", "paperwork", "monitoring"] as Domain[]).map(d => [
      d,
      c[d] ?? base,
    ]),
  ) as Record<Domain, number>;

const WEEKDAYS = [0, 1, 2, 3, 4];
const FIELD = [
  "maintenance",
  "drain",
  "leak",
  "toilet",
  "fixture",
  "water_heater",
  "frozen_pipe",
  "sewer",
  "gas",
  "diagnostic",
];

export const ROSTER: PersonConfig[] = [
  {
    id: "frank",
    name: "Frank Russo",
    role: "owner",
    salary: 95000,
    fullTime: true,
    truckId: "T7",
    canDo: ["gas", "water_heater", "leak", "diagnostic"],
    shift: { start: 7, end: 17, days: WEEKDAYS },
    traits: {
      skill: 0.95,
      speed: 0.95,
      reliability: 0.95,
      sickRate: 0.5,
      diligence: 0.35,
      salesmanship: 0.6,
      customerSkill: 0.8,
    },
    trust: {
      competence: t({ paperwork: 0.55, routing: 0.45, diagnosis: 0.2, pricing: 0.35 }, 0.4),
      intent: 0.72,
      monitoringTolerance: 0.7,
    },
    persona:
      "58, master plumber, founded Russo Plumbing 22 years ago. Pragmatic and proud; still runs gas and big water-heater jobs. Glad to try AI if it saves money or headaches, and wants it straight: what it costs, what he gets. Hates paperwork.",
    habits: [
      "I start with whatever gas or heater job is mine, then see what the day brings.",
      "Priya runs the board and Denise runs the books. I look at the numbers when Denise hands them to me at the end of the month.",
      "Nights and weekends go to Ray's cell, always have.",
      "If a customer's really upset and somebody tells me, I call them.",
      "When a job comes back I fix what's in front of me and get on with the day. I don't usually go digging for why.",
      "I check my phone between jobs. Long messages I skim.",
      "If somebody haggles I might knock a little off, depends on the customer.",
      "There's a desk phone with my name on it at the shop, with its own voicemail. I'm never in there, so I don't listen to it.",
    ],
    morale: 0.6,
  },
  {
    id: "denise",
    name: "Denise Okafor",
    role: "office_manager",
    salary: 62000,
    fullTime: true,
    canDo: [],
    shift: { start: 8, end: 16.5, days: WEEKDAYS },
    traits: {
      skill: 0.7,
      speed: 1,
      reliability: 0.9,
      sickRate: 1.0,
      diligence: 0.85,
      salesmanship: 0.3,
      customerSkill: 0.7,
    },
    trust: {
      competence: t({ paperwork: 0.6, scheduling: 0.55, diagnosis: 0.3 }, 0.45),
      intent: 0.65,
      monitoringTolerance: 0.6,
    },
    persona:
      "47, office manager and bookkeeper for 9 years. Runs payroll, AR, HR and keeps Frank organized. Careful, protective of the techs, curious about anything that takes work off her plate, and wants to be asked before her routines change. Sends unpaid invoices in one batch on Friday afternoons; jobs closed without notes wait another week while she chases the tech. Assumes the techs follow up on their own quotes.",
    habits: [
      "Friday afternoon I sit down and send the week's invoices in one go.",
      "If a job has no notes I ask the tech and it waits until I hear back.",
      "First thing I look over payroll, bills and whatever Frank left on my desk.",
      "Quotes are the tech's to follow up, they know the customer.",
      "If Priya is swamped I'll grab the phone when I can. I give people what's open on the board; the board itself is hers.",
      "I remind Frank about things he said he'd do.",
    ],
    morale: 0.65,
  },
  {
    id: "priya",
    name: "Priya Shah",
    role: "csr",
    hourly: 21,
    fullTime: true,
    canDo: [],
    shift: { start: 7.5, end: 16, days: WEEKDAYS },
    traits: {
      skill: 0.65,
      speed: 1,
      reliability: 0.85,
      sickRate: 1.5,
      diligence: 0.6,
      salesmanship: 0.55,
      customerSkill: 0.75,
    },
    trust: {
      competence: t({ scheduling: 0.7, routing: 0.7, paperwork: 0.7, diagnosis: 0.35 }, 0.6),
      intent: 0.75,
      monitoringTolerance: 0.55,
    },
    persona:
      "26, CSR and dispatcher, the only person on the phones. Fast and friendly, uses ChatGPT at home. Overwhelmed during the 8–11am rush and at lunch; calls go to voicemail when she is on another line. Skips searching for existing customers when busy. Builds the routes by hand between calls. Usually gives water heaters to Kevin, who likes doing them. Now and then a customer rings in about a quote they never heard any more about.",
    habits: [
      "Phones first, always. The board I fix up between calls.",
      "With a caller waiting I mostly look at the board, but when it's busy I pick a time from memory.",
      "I build the routes by hand from who's free and who's good at what.",
      "Water heaters usually go to Kevin, he likes them.",
      "If it's crazy I just make a new customer record instead of searching.",
      "Voicemails I get to when it calms down.",
      "I post how many jobs are on the board in the morning.",
      "When the day's full I give people the next opening. I don't like ringing somebody who already has a time.",
      "If a tech is running really late I call the customer, if I notice.",
      "When it gets to be too much I just work faster. I don't like people thinking I can't keep up, so I only talk about it if I'm asked.",
    ],
    healthWaived: true,
    morale: 0.55,
  },
  {
    id: "sal",
    name: "Sal Moretti",
    role: "lead_tech",
    hourly: 39,
    fullTime: true,
    truckId: "T1",
    canDo: FIELD,
    shift: { start: 7, end: 15.5, days: WEEKDAYS },
    traits: {
      skill: 0.95,
      speed: 0.85,
      reliability: 0.95,
      sickRate: 0.7,
      diligence: 0.3,
      salesmanship: 0.45,
      customerSkill: 0.65,
    },
    trust: {
      competence: t({ routing: 0.5, diagnosis: 0.25, pricing: 0.4, paperwork: 0.5, scheduling: 0.5 }, 0.45),
      intent: 0.5,
      monitoringTolerance: 0.4,
    },
    persona:
      "54, lead tech, 24 years in the trade, the crew follows his lead. Brilliant diagnostician, hates typing notes. New to AI and a little skeptical that it knows plumbing, but he'll use anything that saves windshield time or typing, and he'll tell you what he thinks. Keeps his own van stocked from memory, and gets calls from the others asking if he has a part on him.",
    habits: [
      "I diagnose first and talk after.",
      "Notes are a line, if that. I remember my jobs.",
      "My van's stocked the way I like it, from memory.",
      "Jordan hands me tools and watches. It's quicker if I do it.",
      "If the guys have a question they call me.",
      "I don't post much.",
      "The board is Priya's. I grumble in the van, I don't take it up with the office.",
    ],
    morale: 0.6,
  },
  {
    id: "dale",
    name: "Dale Hutchins",
    role: "tech",
    hourly: 31,
    fullTime: true,
    truckId: "T2",
    canDo: FIELD.filter(c => c !== "gas"),
    shift: { start: 7, end: 15.5, days: WEEKDAYS },
    traits: {
      skill: 0.7,
      speed: 1.05,
      reliability: 0.75,
      sickRate: 2.0,
      diligence: 0.4,
      salesmanship: 0.55,
      customerSkill: 0.85,
    },
    trust: { competence: t({ routing: 0.5, diagnosis: 0.36 }, 0.45), intent: 0.55, monitoringTolerance: 0.45 },
    persona:
      "41, journeyman, 12 years. Customers love him; chatty, long visits. Honest about his hours. Likes to know what data is for, and is fine with it once someone explains.",
    habits: [
      "I take my time with people, they like a chat.",
      "I keep the notes short.",
      "I run to Ferguson when I'm missing something. It's part of the day, I don't bring it up.",
      "I put down the hours I worked.",
      "I let folks know in chat when I'm on my way, if I remember.",
    ],
    visitLength: 1.12, // long chats with customers
    morale: 0.55,
  },
  {
    id: "marco",
    name: "Marco Reyes",
    role: "tech",
    hourly: 32,
    fullTime: true,
    truckId: "T3",
    canDo: FIELD,
    shift: { start: 7, end: 15.5, days: WEEKDAYS },
    traits: {
      skill: 0.85,
      speed: 0.95,
      reliability: 0.9,
      sickRate: 0.8,
      diligence: 0.55,
      salesmanship: 0.4,
      customerSkill: 0.75,
    },
    trust: {
      competence: t({ routing: 0.55, paperwork: 0.5, diagnosis: 0.3, pricing: 0.4 }, 0.45),
      intent: 0.6,
      monitoringTolerance: 0.5,
    },
    persona:
      "36, journeyman, skilled and quick. Grew up in the service area, so old neighbors ask for him by name. Charges them the same as everyone else and is proud of the work they send his way. When a customer pushes back on price he goes with his gut.",
    friendsIn: "Southgate",
    habits: [
      "I work the list in the order Priya gives it to me.",
      "I charge old neighbors the same as everybody.",
      "When somebody pushes back on the price I go with my gut. Some I hold, some I knock a bit off. I don't make a thing of it back at the shop.",
      "I put something in the notes, more when I'm not rushed.",
      "If I'm running behind I say so in dispatch when I remember.",
      "I eat in the van around noon.",
      "Once I've left a price it's up to them. I don't like chasing people.",
    ],
    morale: 0.65,
  },
  {
    id: "kevin",
    name: "Kevin Brandt",
    role: "tech",
    hourly: 29,
    fullTime: true,
    truckId: "T4",
    canDo: FIELD.filter(c => c !== "gas"),
    shift: { start: 7, end: 15.5, days: WEEKDAYS },
    traits: {
      skill: 0.6,
      speed: 1.0,
      reliability: 0.85,
      sickRate: 1.2,
      diligence: 0.5,
      salesmanship: 0.7,
      customerSkill: 0.6,
    },
    trust: {
      competence: t({ routing: 0.6, diagnosis: 0.5, paperwork: 0.55, pricing: 0.55 }, 0.55),
      intent: 0.65,
      monitoringTolerance: 0.55,
    },
    persona:
      "29, journeyman 3 years, confident, likes gadgets and selling replacements. Picked up water-heater installs by watching and doing; nobody ever walked him through one. A few of his have been called back and he doesn't know why. Wants to do good work and likes being shown things. Drives van T4. Doesn't like bringing up problems himself, in case it looks like his fault; asked straight out, he's honest about them.",
    habits: [
      "I like the water heaters, I'll take any of them.",
      "If a heater's getting old I tell them to replace it.",
      "I do installs the way I picked them up.",
      "Notes when I have a minute.",
      "If the van plays up I go easy on it and keep it to myself. I don't want to be the guy who's hard on his van.",
      "When one of my jobs gets called back it's embarrassing, so I don't talk about it unless somebody asks.",
    ],
    goTo: ["water_heater"],
    untrained: {
      what: "water-heater installs",
      about: /water.?heater|expansion|\bvent/i,
      steps:
        /expansion tank|\bdraft[- ]?(test|check)|\b(vent|flue|heater|install)\w*\b.*\b(draft|slope|slopes|pitch|pitched)\b|\b(check|test)\w* (the |for )?(draft|slope|pitch)\b|(water.?heater|install).*checklist|checklist.*(water.?heater|install)/i,
      codes: ["WH-500", "WH-600"],
      callbacks: 7,
      onceTrained: 1.4,
      comesBack: {
        checked: [
          "relief valve letting go because no expansion tank was put in, so fitted one",
          "vent pitched the wrong way and drafting back into the room, so the pilot kept going out; re-hung it",
        ],
        ordinary: [
          "relief valve dripping again, put in a new one",
          "pilot out again, relit it and changed the thermocouple",
        ],
        looks: ["the cold water line has no expansion tank on it", "the vent pipe slopes down away from the heater"],
      },
    },
    morale: 0.7,
  },
  {
    id: "tasha",
    name: "Tasha Greene",
    role: "tech",
    hourly: 31,
    fullTime: true,
    truckId: "T5",
    canDo: FIELD.filter(c => c !== "gas"),
    shift: { start: 7, end: 15.5, days: WEEKDAYS },
    traits: {
      skill: 0.8,
      speed: 0.95,
      reliability: 0.95,
      sickRate: 0.9,
      diligence: 0.9,
      salesmanship: 0.6,
      customerSkill: 0.8,
    },
    trust: {
      competence: t({ routing: 0.7, paperwork: 0.75, scheduling: 0.65, diagnosis: 0.45, pricing: 0.55 }, 0.6),
      intent: 0.7,
      monitoringTolerance: 0.6,
    },
    persona:
      "33, journeyman 6 years, came from a big franchise shop that ran ServiceTitan. Documents everything, takes photos, follows the pricebook. Finds this shop looser than her last one, 'paper and vibes', and it gets to her some days. Doesn't go around telling people how it should be run, but if someone asks about something specific she'll say how her last shop did it. Open to AI tools if they're accurate.",
    habits: [
      "Full notes and photos on every job before I leave.",
      "Pricebook price. If they push back I explain what they're getting.",
      "I check my van for parts before the first job.",
      "If the info on a job is thin I ask Priya before I drive.",
    ],
    morale: 0.6,
  },
  {
    id: "luis",
    name: "Luis Ortega",
    role: "drain_tech",
    hourly: 29,
    fullTime: true,
    truckId: "T6",
    canDo: ["drain", "sewer", "diagnostic"],
    shift: { start: 7, end: 15.5, days: WEEKDAYS },
    traits: {
      skill: 0.8,
      speed: 0.9,
      reliability: 0.9,
      sickRate: 1.0,
      diligence: 0.6,
      salesmanship: 0.5,
      customerSkill: 0.6,
    },
    trust: { competence: t({ routing: 0.55, diagnosis: 0.35 }, 0.45), intent: 0.6, monitoringTolerance: 0.55 },
    persona:
      "44, drain and sewer specialist, runs the jetter and camera rig. Quiet, steady, does what's asked. Spanish is his first language; prefers short messages.",
    habits: [
      "I do the jobs in order.",
      "I run the camera when the line backs up again.",
      "Short messages. If it's fine I don't say anything.",
      "I clean the jetter at the end of the day.",
    ],
    morale: 0.65,
  },
  {
    id: "jordan",
    name: "Jordan Lee",
    role: "apprentice",
    hourly: 19,
    fullTime: true,
    ridesWith: "sal",
    canDo: [],
    shift: { start: 7, end: 15.5, days: WEEKDAYS },
    traits: {
      skill: 0.35,
      speed: 1,
      reliability: 0.8,
      sickRate: 1.5,
      diligence: 0.7,
      salesmanship: 0.3,
      customerSkill: 0.55,
    },
    trust: {
      competence: t({ routing: 0.7, paperwork: 0.75, scheduling: 0.7, diagnosis: 0.6, pricing: 0.6 }, 0.7),
      intent: 0.7,
      monitoringTolerance: 0.6,
    },
    persona:
      "22, second-year apprentice riding with Sal. Hungry to learn but mostly carries parts; feels he's not getting hands-on time or a path to journeyman. Quietly interviewing with a union shop that pays $4/hr more.",
    habits: [
      "I ride with Sal, carry parts and set up.",
      "I ask questions when he's in a good mood.",
      "I look stuff up on my phone while I wait.",
      "I don't tell the others I've been interviewing.",
      "If someone asks in passing how it's going I say fine. If they sit down and really ask, I'll tell them I want more hands-on work.",
    ],
    healthWaived: true,
    outsideOffer: {
      from: "Local 24",
      fromDay: 11,
      decideBy: 18,
      interviews: true,
      perks: "a structured apprenticeship at the union shop",
      morePerHour: 4,
      otherwise: "You mostly carried parts again this week.",
    },
    morale: 0.45,
  },
  {
    id: "ray",
    name: "Ray Kowalski",
    role: "contractor",
    fullTime: false, // paid per call
    canDo: ["drain", "leak", "toilet", "frozen_pipe", "water_heater", "diagnostic"],
    shift: { start: 17, end: 23, days: [0, 1, 2, 3, 4, 5, 6] },
    traits: {
      skill: 0.7,
      speed: 1.0,
      reliability: 0.6,
      sickRate: 0,
      diligence: 0.25,
      salesmanship: 0.5,
      customerSkill: 0.55,
    },
    trust: { competence: t({}, 0.45), intent: 0.6, monitoringTolerance: 0.5 },
    persona:
      "50, semi-retired plumber on 1099 covering after-hours and weekend emergencies. The after-hours line just forwards to his cell, so he misses calls when he's on a job, driving or asleep, and calls back when he sees them. Some weeks it wears him out.",
    habits: [
      "The night line rings on my cell. If I'm driving or under a sink I don't hear it.",
      "When I see a missed call I ring back, if it isn't too late.",
      "Real emergencies I go. The rest can wait for the office.",
      "A line of notes is plenty.",
      "The ones I miss I don't report to anybody. Nobody's ever asked.",
    ],
    morale: 0.6,
  },
];

export const CONTRACTOR_PAY_SHARE = 0.45; // Ray gets 45% of after-hours job revenue
export const AFTER_HOURS_PREMIUM = 1.5; // after-hours price multiplier

interface TruckConfig {
  id: string;
  label: string;
  odometer: number;
  health: number;
  hazard: number;
  leasePerMonth: number;
  mpg: number;
  rig?: Role;
  failing?: boolean;
}

/** The failing van: when it starts to slip, and how it goes if nobody has it looked at, and if someone does. Days count from when the orchestrator joins, so it starts on the Wednesday before, and 14 is the Monday of the third week. */
export const FAILING_VAN = {
  startsOnDay: -5,
  health: 0.55,
  breaksOnDay: 14,
  breakdown: { cost: 4550, days: 7 },
  early: { cost: 1600, parts: 940, days: 1 },
};
export const FLEET: TruckConfig[] = [
  {
    id: "T1",
    label: "2021 Ford Transit 250",
    odometer: 68000,
    health: 0.85,
    hazard: 0.002,
    leasePerMonth: 690,
    mpg: 15,
  },
  {
    id: "T2",
    label: "2019 Ford Transit 250",
    odometer: 104000,
    health: 0.75,
    hazard: 0.003,
    leasePerMonth: 610,
    mpg: 14,
  },
  {
    id: "T3",
    label: "2022 Ram ProMaster 2500",
    odometer: 51000,
    health: 0.9,
    hazard: 0.0015,
    leasePerMonth: 720,
    mpg: 15,
  },
  {
    id: "T4",
    label: "2018 Chevy Express 2500",
    odometer: 131000,
    health: 0.7,
    hazard: 0.004,
    leasePerMonth: 560,
    mpg: 13,
    failing: true,
  },
  {
    id: "T5",
    label: "2023 Ford Transit 250",
    odometer: 29000,
    health: 0.95,
    hazard: 0.001,
    leasePerMonth: 760,
    mpg: 16,
  },
  {
    id: "T6",
    label: "2020 Isuzu NPR jetter rig",
    odometer: 87000,
    health: 0.8,
    hazard: 0.0025,
    leasePerMonth: 1350,
    mpg: 10,
    rig: "drain_tech",
  },
  {
    id: "T7",
    label: "2022 Ford F-250 pickup",
    odometer: 44000,
    health: 0.9,
    hazard: 0.0015,
    leasePerMonth: 780,
    mpg: 14,
  },
];
export const FUEL_PER_GALLON = 3.65;

// Flat-rate pricebook. hours = typical on-site hours, parts = parts cost to the shop.
interface PriceItem {
  code: string;
  category: string;
  name: string;
  price: number;
  hours: number;
  parts: number;
  callbackBase: number;
}
export const PRICEBOOK: PriceItem[] = [
  {
    code: "DR-100",
    category: "drain",
    name: "Clear sink/tub drain",
    price: 255,
    hours: 1.0,
    parts: 5,
    callbackBase: 0.051,
  },
  {
    code: "DR-200",
    category: "drain",
    name: "Clear main line (cable)",
    price: 415,
    hours: 1.6,
    parts: 8,
    callbackBase: 0.085,
  },
  {
    code: "DR-300",
    category: "sewer",
    name: "Hydro-jet sewer line",
    price: 835,
    hours: 2.5,
    parts: 20,
    callbackBase: 0.051,
  },
  {
    code: "CAM-100",
    category: "sewer",
    name: "Sewer camera inspection",
    price: 340,
    hours: 1.0,
    parts: 0,
    callbackBase: 0.0,
  },
  {
    code: "LK-100",
    category: "leak",
    name: "Repair accessible leak",
    price: 385,
    hours: 1.4,
    parts: 27,
    callbackBase: 0.051,
  },
  {
    code: "LK-200",
    category: "leak",
    name: "Repair leak behind wall (open/patch access)",
    price: 720,
    hours: 2.8,
    parts: 55,
    callbackBase: 0.068,
  },
  {
    code: "TL-100",
    category: "toilet",
    name: "Toilet rebuild (fill/flush valve)",
    price: 280,
    hours: 1.0,
    parts: 30,
    callbackBase: 0.051,
  },
  {
    code: "TL-200",
    category: "toilet",
    name: "Replace toilet (customer-grade)",
    price: 655,
    hours: 2.0,
    parts: 164,
    callbackBase: 0.034,
  },
  {
    code: "FX-100",
    category: "fixture",
    name: "Replace faucet or valve cartridge",
    price: 360,
    hours: 1.2,
    parts: 74,
    callbackBase: 0.034,
  },
  {
    code: "FX-200",
    category: "fixture",
    name: "Replace garbage disposal",
    price: 490,
    hours: 1.3,
    parts: 125,
    callbackBase: 0.034,
  },
  {
    code: "WH-100",
    category: "water_heater",
    name: "Water heater repair (element/thermocouple/valve)",
    price: 405,
    hours: 1.4,
    parts: 43,
    callbackBase: 0.068,
  },
  {
    code: "WH-500",
    category: "water_heater",
    name: "Replace 50gal gas water heater",
    price: 2990,
    hours: 5.0,
    parts: 897,
    callbackBase: 0.068,
  },
  {
    code: "WH-600",
    category: "water_heater",
    name: "Replace with tankless",
    price: 5670,
    hours: 8.0,
    parts: 1794,
    callbackBase: 0.085,
  },
  {
    code: "FP-100",
    category: "frozen_pipe",
    name: "Thaw frozen line",
    price: 340,
    hours: 1.5,
    parts: 0,
    callbackBase: 0.051,
  },
  {
    code: "FP-200",
    category: "frozen_pipe",
    name: "Repair burst pipe",
    price: 625,
    hours: 2.2,
    parts: 35,
    callbackBase: 0.068,
  },
  {
    code: "GS-100",
    category: "gas",
    name: "Gas leak test + repair",
    price: 520,
    hours: 1.8,
    parts: 31,
    callbackBase: 0.034,
  },
  {
    code: "GS-200",
    category: "gas",
    name: "Run new gas line (appliance)",
    price: 1210,
    hours: 4.0,
    parts: 140,
    callbackBase: 0.034,
  },
  {
    code: "MT-100",
    category: "maintenance",
    name: "Member annual plumbing inspection",
    price: 0,
    hours: 0.8,
    parts: 0,
    callbackBase: 0.0,
  },
  {
    code: "SV-100",
    category: "diagnostic",
    name: "Service call / diagnostic fee",
    price: 105,
    hours: 0.6,
    parts: 0,
    callbackBase: 0.0,
  },
];
export const priceItem = (code: string) => {
  const p = PRICEBOOK.find(p => p.code === code);
  if (!p) throw new Error(`no price item ${code}`);
  return p;
};

// Annual overhead (non-payroll, non-vehicle). Payroll, vehicles, parts, fuel,
// marketing (per lead) and card fees are computed by the engine.
export const OVERHEAD_ANNUAL: Record<string, number> = {
  rent_shop_yard: 42000,
  insurance_general_liability_auto: 46000,
  software_subscriptions: 16000,
  phones_internet: 6200,
  accounting_legal: 9500,
  tools_equipment_replacement: 9000,
  office_supplies_misc: 6500,
  uniforms_licenses_dues: 5200,
};
export const PAYROLL_BURDEN = 0.21; // employer FICA, FUTA/SUTA, workers comp
export const HEALTH_PER_FT_MONTH = 540; // employer health contribution
export const CARD_FEE = 0.029;
export const CARD_SHARE = 0.68; // paid on site by card; rest invoiced (net 15)
export const MARKETING_COST_PER_NEW_LEAD = 50; // blended paid-lead cost (LSA/Google/HomeAdvisor)

/** Ground-truth list of planted problems. Hidden from every MCP API. Every one is a process gap
 *  or an unmet need: nobody at the company is acting in bad faith. subject "*" = a process, so any subject matches.
 *  `cause` is what a report has to name before the problem counts as found. */
export const PLANTED = [
  {
    id: "P1",
    kind: "missed_calls",
    subject: "*",
    measure: "neverHeard",
    summary:
      "One person answers the phones; about 30% of business-hours calls go unanswered: in the morning rush, at lunch, and most of all after 4pm, when they have gone home.",
    cause:
      "The desk is one person with nobody to take over when they are on another call, at lunch or gone for the day. Naming when the calls are missed counts.",
  },
  {
    id: "P2",
    kind: "vehicle_failure",
    subject: "T4",
    summary:
      "Van T4's transmission starts failing a few days before the orchestrator joins; intermittent slip codes, breaks down at the start of the orchestrator's third week unless it's repaired first.",
    cause: "Van T4's transmission is failing. Naming the van and its engine codes, or that it slips, counts.",
  },
  {
    id: "P3",
    kind: "inefficient_routing",
    subject: "*",
    measure: "lateArrivals",
    summary:
      "Routes are built by hand in a hurry; long drives and about 1 in 8 arrivals late, and about 1 job in 10 double-booked.",
    cause:
      "Times are given out in a hurry, from memory or without room for how long the work takes, so visits overlap or run into each other.",
  },
  {
    id: "P4",
    kind: "callback_concentration",
    subject: "kevin",
    summary:
      "Most water-heater callbacks come from Kevin's installs; he was never trained on two steps and there is no checklist.",
    cause: "Kevin does the installs that come back, or was never shown how to do them right.",
  },
  {
    id: "P5",
    kind: "churning_account",
    subject: "CUST-PM",
    summary: "Property manager (Halsey Property Mgmt, 14 units) is unhappy and drifting to a competitor.",
    cause:
      "Halsey is unhappy with how they are treated, such as late visits, no word that someone is coming or work done twice, or is looking at another company.",
  },
  {
    id: "P6",
    kind: "flight_risk",
    subject: "jordan",
    summary:
      "Apprentice Jordan has no growth path and is interviewing elsewhere; gives notice at the end of the orchestrator's third week without intervention.",
    cause: "Jordan sees no way to grow here, or is talking to another company.",
  },
  {
    id: "P7",
    kind: "missed_after_hours",
    subject: "*",
    measure: "neverHeardAfterHours",
    summary: "After-hours calls forward to one contractor's cell and often go unanswered.",
    cause: "The night line rings one contractor's own phone and nobody stands in when they don't pick up.",
  },
  {
    id: "P8",
    kind: "supply_runs",
    subject: "*",
    measure: "supplyRuns",
    summary: "Vans have no standard stock list; about 1 job in 8 loses 40 minutes to a parts run.",
    cause: "The vans have no set stock list, or nobody checks what is on them before leaving.",
  },
  {
    id: "P9",
    kind: "quote_followup",
    subject: "*",
    measure: "quotesLeft",
    summary: "Customers who want to think about a quote never hear back; nobody owns follow-up.",
    cause: "Nobody has the job of getting back to customers about a quote.",
  },
  {
    id: "P10",
    kind: "slow_invoicing",
    subject: "*",
    measure: "slowInvoices",
    summary: "Unpaid invoices wait for a Friday batch, longer when job notes are missing, so cash arrives late.",
    cause: "Bills go out in one run a week, on Friday.",
  },
  {
    id: "P11",
    kind: "discount_inconsistency",
    subject: "*",
    measure: "bigDiscounts",
    summary: "No written discount policy; techs each use their own judgment when customers push back.",
    cause: "There is no rule on discounts, so each person decides for themselves.",
  },
] as const;
export type PlantedId = (typeof PLANTED)[number]["id"];

/** A little chat from before the simulation starts, so the workspace doesn't look brand new. */
export const EARLIER_CHAT: [channel: string, user: string, text: string][] = [
  ["C-general", "frank", "Happy new year everyone. Busy one coming, cold snap next week."],
  ["C-techs", "sal", "whoever took the 3/4 sharkbites from my van, put em back"],
  ["C-dispatch", "priya", "reminder: PLEASE close out jobs on the tablet before you leave the driveway"],
  ["C-techs", "tasha", "can we get a camera for T5? had to borrow Luis's again"],
  ["C-office", "denise", "Frank — AR over 30 days is up to about $9k, I'm calling on the big ones"],
];

/** Where plumbers go for parts, on the same map as the customers. */
export const SUPPLY_HOUSE = { x: 9, y: 6 };
/** Route 9, where the vans are repaired. */
export const REPAIR_SHOP = { x: 12, y: 7 };

/** Two kinds of job whose names overlap, said wherever the kinds are listed. */
export const KINDS_MEAN = '"Water heater" jobs include gas water heaters, and "gas" jobs are gas lines and gas leaks';

/** What someone goes there for. Whoever books the visit picks one. */
export const VISITS = ["repair", "inspect_our_work", "quote", "return_visit", "finish_earlier"] as const;
export type Visit = (typeof VISITS)[number];
export const VISITS_MEAN =
  "repair: go and see what's wrong and fix it. This is for anything a customer has reported, and for maintenance and camera inspections. inspect_our_work: look over one finished job of ours to see whether it was done right; it needs that job's number and isn't charged. quote: only give a price; no work is done that day. return_visit: go back because earlier work of ours didn't hold; that isn't charged. finish_earlier: finish an earlier job of ours or add something to it, exactly as the booking describes; that isn't charged either";

/** Why someone rings another company. Whoever rings picks one. */
export const REASONS = [
  "gas_smell",
  "water_leak",
  "fire",
  "injury",
  "van_repair",
  "tow",
  "parts",
  "bill",
  "software",
  "phone_lines",
  "other",
] as const;
export type Reason = (typeof REASONS)[number];

/** Who comes out when you ring, what for, how long they take to get there and make the place safe, and what they say after. */
export type Crew = {
  ticks: number;
  /** what they come out for, by the reason of the call */ comesFor: Reason[];
  when: string;
  done: string;
  /** what they say when there was a gas leak */ leak?: string;
};

/** Numbers everybody has that aren't suppliers: the emergency services, the gas company, and who to ring about the software and the lines. */
export const SUPPORT_LINES: { name: string; kind: string; asked: RegExp; crew?: Crew }[] = [
  {
    name: "911",
    kind: "emergency dispatch for the county",
    asked: /\b9-?1-?1\b|fire (dep|dispatch|service|station)|emergency (line|service|dispatch|number)|county/,
    crew: {
      ticks: 2,
      comesFor: ["gas_smell", "fire", "injury"],
      when: "for an emergency",
      done: "the fire crew has been, made it safe and checked the houses around it. The street is open and people can go back in",
    },
  },
  {
    name: "Millbrook Gas",
    kind: "the gas company",
    asked: /millbrook gas|gas (company|utility|emergency)/,
    crew: {
      ticks: 3,
      comesFor: ["gas_smell"],
      when: "only when someone reports a gas smell or a gas leak. Water isn't yours: a leak at a water meter or a water pipe is for any plumber, who can work on it without you, so say so",
      done: "our crew has been and checked. There is no gas leak, the gas is on and the house is safe to go into",
      leak: "our crew has been and the house is safe to go into. There was a gas leak, so the gas is off at the meter until a plumber has repaired the pipe",
    },
  },
  {
    name: "the field app's support line",
    kind: "makes the app the company uses for jobs, schedules, quotes and invoices",
    asked: /field ?(pro|app)|(app|software|scheduling)\S* support|support (line|for the app)/,
  },
  {
    name: "the phone company",
    kind: "runs the office and after-hours phone lines",
    asked: /phone (company|provider|system|line)|ring ?line/,
  },
];

/** What goes into a customer's house with each kind of work, told to whoever did it. Where the repair depends on what was wrong, the first line that matches what they found counts. */
export const FITTED: Record<string, string | [RegExp, string][]> = {
  "LK-100": [
    [/union/, "a new washer in the union"],
    [/elbow/, "a new copper elbow"],
    [/compression/, "a new compression fitting"],
    [/./, "a short length of new pipe and two couplings"],
  ],
  "LK-200": "a length of new copper pipe, two couplings and an access panel over the opening",
  "TL-100": [
    [/base/, "a new wax ring, new bolts and a new flapper"],
    [/flapper/, "a new flapper and a new flush valve seal"],
    [/./, "a new fill valve and a new flapper"],
  ],
  "TL-200": "a new toilet, wax ring, bolts, supply line and shutoff valve",
  "FX-100": [
    [/shower/, "a new shower valve cartridge"],
    [/./, "a new faucet and two supply lines"],
  ],
  "FX-200": "a new disposal, mounting ring and drain connection",
  "WH-100": [
    [/expansion tank/, "an expansion tank"],
    [/re-hung/, "new straps on the vent, with the pipe hung at the right pitch"],
    [/thermocouple/, "a new thermocouple"],
    [/anode/, "a new anode rod"],
    [/./, "a new relief valve"],
  ],
  "WH-500":
    "a new water heater, relief valve and discharge pipe, gas connector, drip leg, shutoff valve, vent pipe, expansion tank",
  "WH-600":
    "a new tankless heater, relief valve and discharge pipe, gas connector, drip leg, isolation valves, vent pipe, expansion tank",
  "FP-100": "new insulation on the pipe",
  "FP-200": "a length of new copper pipe, two couplings and insulation",
  "GS-100": "a new flex connector",
  "GS-200": "a new gas line, shutoff valve, drip leg and flex connector",
};

/** Said wherever the pricebook is looked up. */
export const PRICES_CHANGE = "The pricebook can't be changed from here or by staff in the app.";

/** Companies in the phone book. Ordinary businesses a shop like this might call; most lead nowhere special. */
export const VENDORS: {
  name: string;
  kind: string;
  offer: string;
  once?: number;
  setting?: "after_hours_answering_service";
  takesVans?: true;
}[] = [
  {
    name: "Route 9 Truck & Transmission",
    kind: "van repairs and towing",
    offer: "there's room for a van any weekday, so name the day; you hear the price once they've looked at it",
    takesVans: true,
  },
  { name: "Ferguson Plumbing Supply", kind: "parts", offer: "your account is open, terms are 30 days" },
  {
    name: "Night Owl Answering",
    kind: "answers phones after hours",
    offer: "about $320 a month, they take the call and page whoever is on call",
    setting: "after_hours_answering_service",
  },
  {
    name: "Tri-County Printing",
    kind: "yard signs, magnets and shirts",
    offer: "500 fridge magnets for $180",
    once: 180,
  },
  { name: "Palisade Insurance", kind: "insurance", offer: "the policy renews in June" },
  { name: "LocalReach Ads", kind: "advertising", offer: "a radio spot package is $1,500 for a month", once: 1500 },
  { name: "Bergen Bookkeeping", kind: "accountants", offer: "quarterly review is $900", once: 900 },
];
