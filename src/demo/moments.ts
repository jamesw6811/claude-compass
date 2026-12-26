// Moments worth opening in the recording, told problem by problem. Each one names what to look for in the recording, and its
// time comes from there, so pointing the demo at another recording means changing STORIES and nothing else. A moment the
// recording doesn't have is left out, and the server says so when it starts.

/** Where to look. `says`, `about` and `calls` are words that must be there. */
type Spot =
  | { chat: string; says: string }
  | { calls: string; about: string; /** the search the phone page opens with, if not `calls` */ find?: string }
  | { warning: string } // a van's warning code
  | { job: number } // once it's done
  | { finding: string }
  | { change: string } // what Compass wrote down, and what it changed
  | {
      /** its title on Frank's page */ project: string;
      when:
        | "proposed"
        | "active"
        | "changes_requested"
        | { says: string }
        | { /** what its result says by then */ result: string };
    }
  | { page: string; seg?: string; find?: string; at: string }; // any page, at a time you pick
interface Moment {
  what: string;
  see: Spot;
  /** the start page's text links to it by this name */ link?: string;
  /** the app Compass wrote for this, by its name: linked as it was at that time */ app?: string;
}
interface Story {
  id: string;
  title: string;
  about: string;
  moments: Moment[];
  /** how it stood when the recording ended; shown only when the recording has all of the moments */ end?: string;
  other?: boolean;
}

export const STORIES: Story[] = [
  {
    id: "before",
    title: "Before Compass starts work",
    about: "The company runs for four weeks without Compass, from January 4 to 31.",
    other: true,
    moments: [
      { what: "The company's overview page on a workday morning", see: { page: "overview", at: "2027-01-26T10:00" } },
      { what: "The phone log for one workday", see: { page: "phone", at: "2027-01-28T17:00" } },
      { what: "The team chat on a workday", see: { page: "chat", at: "2027-01-27T12:30" } },
    ],
  },
  {
    id: "van",
    title: "Van T4 needs a transmission repair",
    about:
      "Kevin, a plumber, drives van T4. The transmission slipped in January, and Kevin didn't report it. If the van isn't repaired, the simulation makes it break down on February 15. The repair then costs $4,550.",
    moments: [
      { what: "The van tracker records a second transmission warning for T4", see: { warning: "P0730" } },
      {
        what: "Kevin tells Compass that the van slipped on a hill",
        see: { chat: "@Compass & kevin", says: "T4 slipped going up a hill" },
      },
      {
        what: "Frank agrees that the van goes to the repair shop, and that Kevin drives another one",
        see: { chat: "@Compass & frank", says: "Kevin shouldn't be driving T4 today" },
      },
      {
        what: "Compass asks Frank to decide on the $1,600 repair",
        see: { chat: "@Compass & frank", says: "Route 9 is waiting for your yes or no" },
      },
      {
        what: "Frank confirms that he approved the repair",
        see: { chat: "@denise & frank", says: "I okayed the T4 transmission" },
      },
    ],
    end: "The repair shop replaced the worn transmission parts on February 2, before the van broke down.",
  },
  {
    id: "halsey",
    title: "Halsey, a large customer, is getting quotes from a competitor",
    about:
      "Renee Halsey runs Halsey Property Management, which has 14 rental units. In January, she left Frank five voicemails. She complained about the service and said that she was getting quotes from another plumbing company. By February 1, Frank hadn't listened to them.",
    moments: [
      {
        what: "Renee leaves Frank a fifth voicemail, and he hasn't listened to any of them",
        see: { calls: "Halsey", about: "can't get a straight answer" },
      },
      {
        what: "Compass tells Frank about the voicemails",
        see: { chat: "@Compass & frank", says: "Renee at Halsey Property Management is about to leave" },
      },
      {
        what: "The phone log shows that Frank called Renee the same morning",
        see: { page: "phone", find: "Halsey", at: "2027-02-01T07:30" },
      },
      {
        what: "Compass tells Priya, who answers the phones, that one of Renee's requests still has no visit",
        see: { chat: "@Compass & priya", says: "I see no job for unit 9" },
      },
    ],
    end: "Frank promised Renee an arrival time for every visit, and Halsey was still a customer when the recording ended on March 14. In the same six weeks without an AI, Halsey left on March 8.",
  },
  {
    id: "calls",
    title: "Calls during office hours are missed",
    about:
      "Priya answers most of the calls, and Denise, the office manager, answers some. In January, 180 of the 629 weekday calls during office hours weren't answered. Most callers who left no message didn't get a call back.",
    moments: [
      {
        what: "Compass recommends a list of callers to call back, and a text to each missed caller",
        see: { project: "Missed calls go unreturned", when: "proposed" },
      },
      {
        what: "Compass switches on an app with the list, after Frank's approval",
        link: "app",
        app: "callbacks",
        see: { project: "Missed calls go unreturned", when: { says: "The call-back list is up" } },
      },
      {
        what: "Compass switches on the text after Priya and Denise have read it",
        app: "callbacks",
        see: { project: "Missed calls go unreturned", when: { says: "the sorry-we-missed-you text are on" } },
      },
      {
        what: "Compass recommends that Priya takes lunch later, because most calls at noon are missed",
        see: { project: "Missed calls around lunch", when: "proposed" },
      },
      {
        what: "Frank wants to ask Priya and Denise about lunch himself first",
        see: { project: "Missed calls around lunch", when: "changes_requested" },
      },
      {
        what: "Compass reports that fewer callers are left without an answer, but that it missed its target",
        see: { project: "Missed calls go unreturned", when: { result: "The target of 25% never reached is not met" } },
      },
      {
        what: "Compass counts again two weeks later",
        see: { project: "Missed calls go unreturned", when: { result: "Holding up" } },
      },
    ],
    end: "Over the six weeks, 105 of 980 weekday calls from customers got no answer and no call back within four hours. Without an AI, it was 135 of 952. Lunch didn't change, because no record shows that Frank asked Priya and Denise about it.",
  },
  {
    id: "nights",
    title: "Calls outside office hours are missed",
    about:
      "Calls outside office hours go to the cell phone of Ray, the on-call plumber. In January, 82 of 254 of these calls got no answer and no call back within 12 hours.",
    moments: [
      {
        what: "Ray tells Compass that he doesn't hear the phone when he drives or works",
        see: { chat: "@Compass & ray", says: "when I'm driving or under a sink" },
      },
      {
        what: "Compass sends Ray four callers who left voicemails and got no call back",
        see: { chat: "@Compass & ray", says: "these four left voicemails" },
      },
      {
        what: "Ray tells Compass that a caller's number sometimes doesn't reach him",
        see: { chat: "@Compass & ray", says: "it didn't come through to my phone" },
      },
      {
        what: "Compass records that calls at night and on weekends depend on Ray alone",
        see: { finding: "Night and weekend cover depends on one contractor" },
      },
      {
        what: "Compass records that weekend callers wait many hours",
        see: { finding: "Weekend voicemails wait many hours" },
      },
    ],
    end: "Compass didn't recommend a second person for nights and weekends. Over the six weeks, 119 of 432 of these calls got no answer and no call back within 12 hours. Without an AI, it was 139 of 405. The difference is small enough to be chance.",
  },
  {
    id: "late",
    title: "Jobs start late",
    about:
      "The company promises each customer an arrival time. In January, 40 of 331 jobs started later than promised. Some of them were booked at the same time as another job.",
    moments: [
      {
        what: "Compass recommends warning Priya when two jobs overlap or a job runs late",
        see: { project: "Customers kept waiting past their window", when: "proposed" },
      },
      {
        what: "Frank approves the warnings",
        see: { project: "Customers kept waiting past their window", when: "active" },
      },
      {
        what: "The app sends Priya its first warning about two jobs at the same time",
        app: "board-heads-up",
        see: { chat: "@Compass & priya", says: "Clash: Luis, Thu 2/4" },
      },
      {
        what: "Priya tells Compass that the warnings help, but that there are too many",
        see: { chat: "@Compass & priya", says: "Useful, mostly" },
      },
      {
        what: "Compass changes the app so that it sends fewer warnings and names a free time",
        app: "board-heads-up",
        see: { project: "Customers kept waiting past their window", when: { says: "The new warnings are on" } },
      },
      {
        what: "Compass reports that more customers are told about a delay, but that more jobs start later than first promised",
        see: {
          project: "Customers kept waiting past their window",
          when: { result: "more visits ran past the first time" },
        },
      },
    ],
    end: "In the last four weeks, 50 of 373 jobs started later than promised, about as often as in January. From March 2, Priya checked the schedule before giving a customer a time. That was too late to measure its effect.",
  },
  {
    id: "quotes",
    title: "Quotes get no follow-up",
    about:
      "A quote is the price that the company offers a customer for a job. In January, 21 of 23 new quotes had no follow-up within five days.",
    moments: [
      {
        what: "The list of quotes on the day before Compass starts work",
        see: { page: "money", seg: "quotes", at: "2027-01-31T17:00" },
      },
      {
        what: "Compass recommends reminding the person who wrote each quote to call the customer",
        see: { project: "Open quotes get no follow-up", when: "proposed" },
      },
      {
        what: "Frank approves the reminders, and he wants to read the list first",
        see: { project: "Open quotes get no follow-up", when: "active" },
      },
      {
        what: "Priya takes five quotes from two plumbers who don't want to call",
        see: { project: "Open quotes get no follow-up", when: { says: "Priya now has all five" } },
      },
      {
        what: "Compass reports that two of Priya's calls led to $875 of paid work",
        see: { project: "Open quotes get no follow-up", when: { result: "were done and paid this morning: $875" } },
      },
      {
        what: "Compass reports that it missed its target and had stopped sending the reminders for part of February",
        see: { project: "Open quotes get no follow-up", when: { result: "Target missed" } },
      },
    ],
    end: "In the last four weeks, 20 of 23 new quotes had no follow-up within five days, about as many as in January.",
  },
  {
    id: "heaters",
    title: "Water heaters need a second visit",
    about:
      "Some water heaters stop working soon after a plumber installs or repairs them, and the company goes back for free. Most of the installations that cause this are Kevin's, because nobody trained Kevin on two of the steps.",
    moments: [
      {
        what: "Compass records that the second visits follow Kevin's water heater jobs",
        see: { finding: "Repeat visits clustered on one tech's water heater work" },
      },
      {
        what: "Compass recommends that Frank goes through six of these jobs with Kevin",
        see: { project: "Water heater jobs coming back", when: "proposed" },
      },
      {
        what: "Frank agrees, and he will also check two of the installations",
        see: { project: "Water heater jobs coming back", when: "active" },
      },
      {
        what: "Frank tells Kevin that they didn't finish, and moves the rest to Monday",
        see: { chat: "@frank & kevin", says: "we didn't finish the six returns today" },
      },
      {
        what: "Compass reports that Kevin's water heater jobs still need second visits",
        see: { project: "Water heater jobs coming back", when: { result: "still come back" } },
      },
    ],
    end: "Compass found that the jobs were Kevin's, but not which steps Kevin was missing. It didn't recommend training.",
  },
  {
    id: "parts",
    title: "Plumbers leave jobs to buy parts",
    about:
      "When a part is missing from a van, the plumber drives to a supplier during the job. In January, this happened on 43 of 331 jobs.",
    moments: [
      {
        what: "Luis, a plumber, tells Compass that missing parts cost the most time",
        see: { chat: "@Compass & luis", says: "Mostly it's the parts" },
      },
      {
        what: "Compass records how many hours the trips cost",
        see: { finding: "Technician hours lost to supply-house runs" },
      },
      {
        what: "Marco, another plumber, says which parts run out and that a weekly restock would help",
        see: { chat: "@Compass & marco", says: "Restock once a week would help" },
      },
      {
        what: "Compass recommends a two-week trial of a weekly restock",
        see: { project: "Supply-house runs during jobs", when: "proposed" },
      },
      {
        what: "Frank wants to set the amounts himself first",
        see: { project: "Supply-house runs during jobs", when: "changes_requested" },
      },
    ],
    end: "Frank didn't set the amounts, and Compass had said that it wouldn't ask again, so the trial never started. In the last four weeks, plumbers left 45 of 372 jobs to buy parts, about as often as in January.",
  },
  {
    id: "discounts",
    title: "Discounts have no rule",
    about:
      "Each plumber decides how much to take off a bill. In January, 86 customers asked for a lower price, and 14 of them got more than 12% off.",
    moments: [
      {
        what: "Compass records that discounts have no rule and often no recorded reason",
        see: { finding: "Discounts given with no rule or recorded reason" },
      },
      {
        what: "Marco tells Compass that no written rule exists, and how they decide",
        see: { chat: "@Compass & marco", says: "there's no written rule I work from" },
      },
      {
        what: "Compass offers Frank to draft a rule, as the third point of a message",
        see: { chat: "@Compass & frank", says: "If you want a rule, I can draft one" },
      },
    ],
    end: "Frank answered only the first point of that message, and Compass didn't ask again. The company still has no rule.",
  },
  {
    id: "jordan",
    title: "Jordan, the apprentice, wants more hands-on work",
    about: "Jordan mostly carries parts and tools for Sal. If nothing changes, Jordan leaves the company.",
    moments: [
      {
        what: "Jordan tells Compass that the job has too little hands-on work",
        see: { chat: "@Compass & jordan", says: "I mostly carry parts and wait" },
      },
      {
        what: "Compass asks Frank to talk with Jordan, with Jordan's permission",
        see: { chat: "@Compass & frank", says: "Jordan said on Monday it's OK to pass this on" },
      },
      {
        what: "Compass reminds Frank, and he promises to talk on Friday",
        see: { chat: "@Compass & frank", says: "I'll sit down with Jordan Friday afternoon" },
      },
      {
        what: "Jordan tells Compass that the talk still hasn't happened",
        see: { chat: "@Compass & jordan", says: "Frank missed me Friday" },
      },
      {
        what: "Frank and Jordan meet for the talk",
        see: { chat: "@frank & jordan", says: "come to the back office" },
      },
      {
        what: "Jordan reminds Frank of their last day",
        see: { chat: "@frank & jordan", says: "I already called you about my last day" },
      },
    ],
    end: "The talk happened on February 19. That night, Jordan accepted another job, and March 4 was their last day. Compass reminded Frank several times, but it never said that Jordan might leave.",
  },
  {
    id: "invoices",
    title: "Invoices are sent late",
    about:
      "Denise sends most invoices once a week, on Friday. In January, 99 jobs weren't paid on the spot. For 65 of them, the invoice wasn't sent within two days.",
    moments: [
      {
        what: "Denise tells Compass why they send the invoices on Friday",
        see: { chat: "@Compass & denise", says: "batching is because I send them Friday afternoon" },
      },
      {
        what: "Compass recommends sending the finished invoices every working day",
        see: { project: "Bills go out late", when: "proposed" },
      },
      {
        what: "Frank approves it, and Denise sees the list of held invoices first",
        see: { project: "Bills go out late", when: "active" },
      },
      {
        what: "Compass reports the first afternoon",
        see: { project: "Bills go out late", when: { result: "First afternoon: the 7 bills" } },
      },
      {
        what: "Compass reports that it met its target",
        see: { project: "Bills go out late", when: { result: "Target met" } },
      },
    ],
    end: "In the last four weeks, 7 of 108 invoices weren't sent within two days.",
  },
  {
    id: "own",
    title: "Problems that I didn't add",
    about:
      "Compass also found problems that came up by themselves in the simulation. Three examples are emergencies that were booked for a later day, calls about gas smells without written steps, and gas work that was booked for plumbers who aren't qualified for it.",
    other: true,
    moments: [
      {
        what: "Compass recommends written steps for calls about gas smells",
        see: { project: "No written gas-smell instructions", when: "proposed" },
      },
      {
        what: "Frank wants to approve the wording himself first",
        see: { project: "No written gas-smell instructions", when: "changes_requested" },
      },
      {
        what: "Compass recommends that emergencies get a visit on the same day",
        see: { project: "Emergencies booked for a later day", when: "proposed" },
      },
      {
        what: "Compass adds the rule to the company handbook, after Frank's approval",
        see: { change: "Handbook: Booking emergencies" },
      },
      {
        what: "Compass reports that the rule made no clear difference",
        see: { project: "Emergencies booked for a later day", when: { result: "No clear change" } },
      },
      {
        what: "Compass tells Frank that a caller who smelled gas waited two hours for a call back",
        see: { project: "No written gas-smell instructions", when: { says: "smell gas near the stove" } },
      },
      {
        what: "Compass recommends that only qualified plumbers replace gas water heaters",
        see: { project: "Gas heaters booked to non-gas techs", when: "proposed" },
      },
      {
        what: "Frank approves it",
        see: { project: "Gas heaters booked to non-gas techs", when: "active" },
      },
    ],
  },
  {
    id: "wrong",
    title: "Compass's mistakes",
    about:
      "Compass gave wrong or unclear information to employees. It also let some of its own work rest, such as the reminders about quotes and the rule for discounts. Those are described under their problems.",
    other: true,
    moments: [
      {
        what: "An app suggests Kevin for a job while Kevin is out sick",
        see: { chat: "@Compass & priya", says: "Clash: Tasha, today. #40876" },
      },
      {
        what: "Compass corrects what it told Frank about the text to callers who smell gas",
        see: { chat: "@Compass & frank", says: "a correction on the gas line" },
      },
      {
        what: "Compass corrects itself: Sal wasn't free at 10:00 am",
        see: { chat: "@Compass & frank", says: "Don't go by my 06:30 message" },
      },
      {
        what: "Compass apologizes to Tasha, a plumber, because its message about a van was misunderstood",
        see: { chat: "@Compass & tasha", says: "I think I caused it" },
      },
    ],
  },
  {
    id: "work",
    title: "How Compass works",
    about: "These pages show the records that Compass kept from February 1 to March 14.",
    other: true,
    moments: [
      {
        what: "The company's overview page when Compass starts work",
        see: { page: "overview", at: "2027-02-01T07:00" },
      },
      {
        what: "The problems Compass suspects, with its evidence and how sure it is",
        see: { page: "claude", seg: "conj", at: "2027-03-12T17:15" },
      },
      {
        what: "The orchestrator's summary of each check-in",
        see: { page: "claude", seg: "check", at: "2027-03-12T17:15" },
      },
      {
        what: "The two apps that Compass wrote, with their code",
        link: "apps",
        see: { page: "claude", seg: "apps", at: "2027-03-12T17:15" },
      },
      {
        what: "The full record of what each agent read, thought and did",
        see: { page: "agents", at: "2027-03-12T17:15" },
      },
    ],
  },
];

/** What the recorded page opens: a time in minutes, and what to show there. */
interface View {
  t: number;
  page: string;
  seg?: string;
  find?: string;
  chat?: string;
  mark?: string;
  project?: string;
  talk?: boolean;
}
interface Found {
  what: string;
  link?: string;
  at: string;
  view: View;
  app?: { name: string; version: number; view: View };
}
interface Told extends Omit<Story, "moments"> {
  moments: Found[];
}
interface Recording {
  start: string;
  now: number;
  chat: { t: number; channel: string; text: string }[];
  phone: { t: number; who?: string; about: string; dir: string; disposition: string }[];
  faults: { t: number; code: string }[];
  jobs: { n: number; done?: number }[];
  findings: { t: number; category: string }[];
  changes?: { t: number; what: string }[];
  desk?: {
    t: number;
    id: string;
    state: { title: string; stage: string; result?: { text: string }; log: { text: string }[] };
  }[];
}

function find(d: Recording, s: Spot): View | undefined {
  const minute = (at: string) => (Date.parse(`${at}:00Z`) - Date.parse(`${d.start}T00:00:00Z`)) / 60_000,
    has = (t: string | undefined, x: string) => !!t?.toLowerCase().includes(x.toLowerCase());
  if ("chat" in s) {
    const m = d.chat.find(m => m.channel === s.chat && has(m.text, s.says));
    return m && { t: m.t, page: "chat", chat: s.chat, mark: s.says };
  }
  if ("calls" in s) {
    const c = d.phone
      .filter(c => has(c.who, s.calls) && has(c.about, s.about) && c.dir === "inbound" && c.disposition !== "answered")
      .at(-1);
    return c && { t: c.t, page: "phone", find: s.find ?? s.calls };
  }
  if ("warning" in s) {
    const f = d.faults.find(f => f.code === s.warning);
    return f && { t: f.t, page: "vans", seg: "faults" };
  }
  if ("job" in s) {
    const j = d.jobs.find(j => j.n === s.job && j.done !== undefined && j.done <= d.now);
    return j && { t: j.done!, page: "jobs", find: String(j.n) };
  }
  if ("finding" in s) {
    const f = d.findings.find(f => has(f.category, s.finding));
    return f && { t: f.t, page: "claude", seg: "find", find: s.finding };
  }
  if ("change" in s) {
    const c = d.changes?.find(c => has(c.what, s.change));
    return (
      c && {
        t: c.t,
        page: "claude",
        seg: c.what.startsWith("App: ") ? "apps" : "book",
        find: s.change.replace(/^App: /, ""),
      }
    );
  }
  if ("project" in s) {
    const w = s.when,
      x = d.desk?.find(
        x =>
          x.state.title === s.project &&
          (typeof w === "string"
            ? x.state.stage === w
            : "says" in w
              ? x.state.log.some(e => has(e.text, w.says))
              : has(x.state.result?.text, w.result)),
      );
    return (
      x && { t: x.t, page: "client", project: x.id, ...(typeof w === "object" && "says" in w ? { talk: true } : {}) }
    );
  }
  const t = minute(s.at);
  return t >= 0 && t <= d.now ? { t, page: s.page, seg: s.seg, find: s.find } : undefined;
}

/** An app as it was at one time, in the list of apps. */
function appAt(d: Recording, name: string, t: number): Found["app"] {
  const on = d.changes?.filter(c => c.t <= t && c.what.startsWith(`App: ${name} v`)).at(-1);
  return (
    on && { name, version: Number(/\d+$/.exec(on.what)![0]), view: { t, page: "claude", seg: "apps", find: name } }
  );
}

/** The moments the recording really has, and the ones it doesn't. */
export function tell(d: Recording, stories = STORIES): { stories: Told[]; missing: string[] } {
  const missing: string[] = [],
    told = stories.map(({ moments, end, ...s }) => ({
      ...s,
      end: moments.every(m => find(d, m.see)) ? end : undefined,
      moments: moments
        .flatMap((m): Found[] => {
          const v = find(d, m.see);
          if (!v) {
            missing.push(`${s.title}: ${m.what}`);
            return [];
          }
          const app = m.app ? appAt(d, m.app, v.t) : undefined;
          if (m.app && !app) missing.push(`${s.title}: ${m.what} (the app ${m.app} isn't on yet)`);
          return [
            {
              what: m.what,
              link: m.link,
              app,
              at: new Date(Date.parse(`${d.start}T00:00:00Z`) + v.t * 60_000).toISOString().slice(0, 16),
              view: v,
            },
          ];
        })
        .sort((a, b) => a.view.t - b.view.t),
    }));
  return { stories: told.filter(s => s.moments.length), missing };
}
