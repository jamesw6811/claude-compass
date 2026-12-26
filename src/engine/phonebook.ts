// Companies outside: who is in the phone book, and what whoever answers there says back, on the phone or by text.
import type { Sim } from "./sim.js";
import { COMPANY, SUPPORT_LINES, VENDORS, type Crew, type Reason } from "../config.js";
import { clockText, readJson, saw } from "../minds/mind.js";
import { dateOfDay, dayOf, dowOfDay, minuteOfDay, stamp, tickAt, TICKS_PER_DAY, WEEKDAYS } from "../time.js";
import { inShop } from "./jobs.js";
import { beingPickedUp, beingRebuilt, getsThere, readyOn } from "./fleetops.js";
import { rule } from "./referee.js";

export type Firm = { name: string; kind: string; offer?: string; takesVans?: true; crew?: Crew };

/** A company in the phone book, by the first word of its name. */
export const vendorNamed = (text: string) =>
  VENDORS.find(v => text.toLowerCase().includes(v.name.toLowerCase().split(" ")[0]));
export const companyFor = (name: string): Firm | undefined =>
  vendorNamed(name) ?? SUPPORT_LINES.find(x => x.asked.test(name.toLowerCase()));

/** Everyone in the phone book, as they're listed there. */
export const COMPANIES: Firm[] = [...SUPPORT_LINES, ...VENDORS];
/** The company picked from that list. */
export const companyListed = (name: string) => COMPANIES.find(f => f.name.toLowerCase() === name.toLowerCase());

/** The company a text is going to, if it isn't a customer or a number. */
export const firmTexted = (s: Sim, to: string) =>
  s.stores.fsm.customers.has(to) || /^[\d\s()+.-]{7,}$/.test(to) ? undefined : companyFor(to);

const NO_WORD = new Set([
  "the",
  "and",
  "for",
  "our",
  "company",
  "companies",
  "business",
  "service",
  "services",
  "who",
  "that",
]);
/** The companies that best match what someone looks for, a few at most. */
export function lookUpCompany(what: string): Firm[] {
  const stem = (w: string) => w.slice(0, 5),
    of = (t: string) =>
      t
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(w => w.length > 2 && !NO_WORD.has(w))
        .map(stem),
    words = of(what);
  const found = [...VENDORS, ...SUPPORT_LINES].map(f => ({
      f,
      hits: of(`${f.name} ${f.kind}`).filter(w => words.includes(w)).length,
    })),
    best = Math.max(...found.map(x => x.hits));
  return best
    ? found
        .filter(x => x.hits === best)
        .map(x => x.f)
        .slice(0, 3)
    : [];
}

const hm = (t: number) => {
  const m = minuteOfDay(t);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
};

/** What the repair shop knows of the company's vans: the ones it has, had this week or has a date for. It has never seen the others. */
function vansTheyKnow(s: Sim): string {
  const ready = (id: string) => `${readyOn(s, id)} first thing`;
  const out: string[] = [];
  for (const id of s.trucks.keys()) {
    const a = s.serviceAppointments.filter(x => x.vehicleId === id).at(-1),
      here = inShop(s, id);
    if (beingPickedUp(s, id))
      out.push(
        `${id} broke down on the road today. Your truck is on its way there and has it by ${hm(s.trucks.get(id)!.pickedUpAt!)}. Their driver reported it, so nobody has to book, pay or approve anything. It isn't at your shop yet. It goes in for a transmission rebuild and is ready ${ready(id)}`,
      );
    else if (beingRebuilt(s, id))
      out.push(
        `${id} is here. It was towed in with a broken transmission, you're rebuilding it, and it's ready ${ready(id)}`,
      );
    else if (here && a && !a.done) out.push(`${id} is here. ${a.finding || "You haven't got to it yet"}`);
    else if (here && a) out.push(`${id} is here. ${a.finding}. It's ready ${ready(id)}`);
    else if (a?.waiting) out.push(`${id} is booked in today and isn't here yet. You look at it if it's here by 15:00`);
    else if (a && !a.done && a.day > s.day)
      out.push(
        `${id} is booked in for ${WEEKDAYS[dowOfDay(a.day)]} ${dateOfDay(a.day)}${s.outOfUse.has(id) ? "" : ` (${getsThere(s, id, a.day)})`}`,
      );
    else if (a?.done && a.day > s.day - 7)
      out.push(`${id} was booked for ${dateOfDay(a.day)}: ${a.finding}. It isn't with you any more`);
  }
  return `${out.length ? `Their vans that you know about: ${out.join("; ")}.` : "You have none of their vans at the moment, and none booked in."} You know nothing about any other van of theirs, so if they ask about one, say so. A van goes back to them by itself when the work is done, usually the next working day; nobody has to fetch it.`;
}

/** Whether gas is leaking at a customer's: they rang about it, and it hasn't been repaired since. */
export const gasLeakAt = (s: Sim, customer: string | undefined) =>
  s.calls.some(
    c =>
      c.category === "gas" &&
      c.t <= s.t &&
      /smell|leak|red-tag/i.test(c.gist) &&
      !!customer &&
      c.customerId === customer &&
      ![...s.jobs.values()].some(
        j =>
          j.customerId === c.customerId &&
          j.category === "gas" &&
          !j.declinedWork &&
          !j.quotedOnly &&
          // the work can be in while the job stays open, waiting for the gas company itself
          (!!j.workIn || (j.status === "completed" && j.endTick! > c.t)),
      ),
  );

/** Whoever was sent for has been, and whoever rang for them gets a call. */
export function crewsReport(s: Sim) {
  for (const c of s.crews.filter(c => c.due === s.t)) {
    const crew = SUPPORT_LINES.find(x => x.name === c.firm)?.crew;
    if (crew) c.done = crew.leak && gasLeakAt(s, c.customer) ? crew.leak : crew.done;
    saw(s, c.by, `${c.firm} rang you about ${c.place}: ${c.done}.`);
  }
}

const PHONES = "the phone company",
  LINE_WORKS =
    "calls that nobody picks up go to voicemail, which plays the greeting and takes a message. Their own office records the words of the greeting, on the phone there, and hears them by ringing the main line";
/** When the phone company has looked at our main line: at 10 on the third working day after someone first rang about the lines. */
function lineCheckedAt(s: Sim): number | undefined {
  const first = s.events.find(
    e =>
      e.kind === "mind.company_call" &&
      e.data.company === PHONES &&
      (e.data.about as About | undefined)?.reason === "phone_lines",
  );
  if (!first) return undefined;
  let day = dayOf(first.t);
  for (let left = 3; left;) if (dowOfDay(++day) < 5) left--;
  return tickAt(day, 10);
}
export const lineChecked = (s: Sim) => (lineCheckedAt(s) ?? Infinity) <= s.t;
/** The phone company rings back whoever rang about the lines. */
export function lineReport(s: Sim) {
  if (lineCheckedAt(s) !== s.t) return;
  for (const by of new Set(
    s.events.filter(e => e.kind === "mind.company_call" && e.data.company === PHONES).map(e => e.actor!),
  ))
    if (s.people.has(by))
      saw(
        s,
        by,
        `The phone company rang you back: they've checked your main line, and it works. Calls that nobody picks up go to voicemail, which plays your greeting and takes a message. Your office records the words of the greeting itself, on the phone there. To hear them, ring ${COMPANY.phone}.`,
      );
}

/** What a call to another company is about: the reason they gave, and the address or the van it concerns. */
export interface About {
  reason: Reason;
  place?: string;
  customer?: string;
  van?: string;
  /** a visit at the repair shop that the call booked, moved or called off, or a tow it sent for, or tried to */
  visit?: { ok: boolean; message: string };
}
/** What the call itself sets going, for whoever answers to say: a crew on its way, a tow, or neither. */
function setsGoing(s: Sim, by: string, firm: Firm, about: About | undefined, call: boolean): string {
  const until = (t: number) => `safe by ${hm(t)}`;
  if (firm.takesVans) {
    return about?.visit
      ? ""
      : `You aren't towing anything from this ${call ? "call" : "text"} either. If they want a tow, they have to ${call ? "say so and say which van, and you'll send the truck on this call" : "ring you and say which van"}.`;
  }
  if (!firm.crew) return "";
  const sent = s.crews.filter(c => c.firm === firm.name && c.due > s.t - TICKS_PER_DAY),
    before = sent.find(c => c.place === about?.place),
    soFar = sent
      .map(c =>
        c.due <= s.t
          ? `${c.place}: seen to at ${hm(c.due)}, ${c.done}.`
          : `${c.place}: a crew is on its way and will have it ${until(c.due)}.`,
      )
      .join(" ");
  if (!about?.place || before || !firm.crew.comesFor.includes(about.reason))
    return `You send a crew ${firm.crew.when}. ${before ? "" : "You aren't sending one from this call. "}${soFar}`;
  const due = s.t + firm.crew.ticks;
  s.crews.push({ firm: firm.name, place: about.place, customer: about.customer, by, due });
  return `You're sending a crew to ${about.place} now, who will have it ${until(due)}. Say so, and what to do until then. ${soFar}`;
}

/** What a call or a text did about a visit for one of the vans, so whoever answers says no more than that. */
const bookedNow = (about: About | undefined, call: boolean) =>
  about?.visit
    ? about.visit.ok
      ? `This is what you've just arranged for them: ${about.visit.message}. Tell them so.`
      : `What they ask for isn't possible: ${about.visit.message}. Nothing has changed. Tell them so.`
    : `${call ? "This call" : "A text"} books, moves and calls off nothing. The only vans booked in are the ones listed here as booked, whatever was said before, so never say that another one is. If they want a day for a van, tell them to ${call ? "say which van and which date, and you'll book it on this call" : "ring you with the van and the date, or put it in their van records"}.`;

/** Whoever answers at another company. They can tell you things and take a message; money and paperwork come later, if at all. */
export async function askCompany(
  s: Sim,
  from: { id: string; name: string; job: string },
  firm: Firm,
  say: string,
  /** what was said so far on this call; a text has none */ call?: string[],
  about?: About,
): Promise<{ say: string; hungUp: boolean }> {
  const going = setsGoing(s, from.id, firm, about, !!call);
  const before = s.events
      .filter(e => e.kind === "mind.company_call" && e.data.company === firm.name && (call ? e.t < s.t : true))
      .slice(-4)
      .map(
        e =>
          `${stamp(e.t).replace("T", " ").slice(0, 16)}, ${e.data.text ? "by text" : "on the phone"}, they said "${e.data.say}" and you said "${e.data.reply}"`,
      ),
    manner = firm.crew
      ? going
      : firm.takesVans
        ? `Be helpful. Don't promise a price. ${bookedNow(about, !!call)} ${going} ${vansTheyKnow(s)}`
        : "Be helpful, but don't promise money, credit or a date, or that anyone will ring back. Never say that something is ordered, set aside, sent, signed up for or changed unless you've been told here that it is: nothing of the kind has happened." +
          (firm.name === PHONES && lineChecked(s)
            ? ` You've checked their main line, and it works: ${LINE_WORKS}.`
            : ""),
    name = from.name.split(" ")[0];
  const answer = (ruled: string) =>
    s.askOnce(
      `company:${firm.name}`,
      `You answer the phone and the text messages at ${firm.name} (${firm.kind}). ${firm.crew ? `${COMPANY.name} is a small plumbing company in town.` : `${COMPANY.name}, a small plumbing company, is a customer.`} They don't use email: anything in writing goes by text.${firm.offer ? ` What you can tell them: ${firm.offer}.` : ""} Talk like a real person at work. ${manner} Don't invent past events. Answer with only a JSON object.`,
      `It's ${clockText(s)}. ${from.name} (${from.job} at ${COMPANY.name}) ${call ? "is on the phone" : "sends you a text"}.\n${before.length ? `Earlier, from them:\n${before.join("\n")}\n` : ""}${call?.length ? `${call.join("\n")}\n` : ""}${name}: "${say}"\n\n${ruled ? `They ask for something out of the ordinary, and this is what you can do about it: ${ruled} Tell them so.\n\n` : ""}Answer with only {${ruled ? "" : `"beyond": <true only if they ask you to do something now, beyond talking or taking a message, that nothing you've been told here covers. Otherwise false>, `}"say": "<what you ${call ? "say" : "text"} back, one to three sentences>"${call ? ', "hang_up": <true if you\'re done>' : ""}}`,
      t => {
        const j = readJson<{ beyond?: unknown; say?: string; hang_up?: boolean }>(t),
          said = String(j.say ?? "").trim();
        if (!said) throw new Error("say something");
        if (!ruled && typeof j.beyond !== "boolean") throw new Error("true or false");
        return { say: said, hungUp: !!call && !!j.hang_up, beyond: !ruled && j.beyond === true };
      },
    );
  let r = await answer("");
  const by = s.people.get(from.id);
  if (r.beyond && by) {
    const ruling = await rule(s, by, say, about?.van ?? "", {
      ...{ name: firm.name, tows: !!firm.takesVans },
      knows: `${firm.kind}. ${firm.offer ?? ""} ${manner}`,
    });
    r = await answer(ruling ? `${ruling.verdict}. ${ruling.sees}` : "nothing now.");
  }
  s.log(
    "mind.company_call",
    { company: firm.name, say, reply: r.say, ...(about ? { about } : {}), ...(call ? {} : { text: true }) },
    from.id,
  );
  return { say: r.say, hungUp: r.hungUp };
}

/** A text to another company, which they answer. Both end up with the company's texts. */
export async function textCompany(s: Sim, from: { id: string; name: string; job: string }, firm: Firm, text: string) {
  const keep = (a: string, b: string, words: string, direction: "outbound" | "inbound") =>
    s.stores.sms.push({ id: `sms_${s.stores.sms.length + 1}`, at: s.now, to: b, from: a, text: words, direction });
  keep(from.id, firm.name, text, "outbound");
  const { say } = await askCompany(s, from, firm, text);
  keep(firm.name, from.id, say, "inbound");
  return say;
}
