// Choices a person might be asked to make differently: what to charge someone who pushes back, what
// to write about a job, whether to ring back tonight. They make these themselves, when they come up,
// with the day so far and everything they've agreed to in front of them. They're asked for the thing
// itself (a price, the note, a time), never shown a list of behaviors to pick from.
// Left entirely to itself, Claude gives the same sensible answer every time, and nobody stays who they
// are. So the first impulse is drawn from the person's odds, with dice that belong to the event, and the
// person decides whether to go with it. Agreeing to a change doesn't move the impulse; they remember it.
import type { Sim } from "../engine/sim.js";
import type { DecisionRequest, DecisionResult } from "../llm/decisions.js";
import { drawHabit } from "./odds.js";
import { ask, catchUp } from "./live.js";
import { clockText, readJson, type Mind } from "./mind.js";

interface Moment {
  /** what they do without giving it a thought, when that is their impulse: asked about it every time, everyone ends up being thorough */ byHabit?: string;
  form: string;
  gut: (choice: string, roll: number, req: DecisionRequest) => string;
  read: (answer: Record<string, unknown>, req: DecisionRequest) => { choice: string; fields: Record<string, string> };
}
const number = (v: unknown, what: string) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[$,\s]/g, "") || NaN);
  if (!Number.isFinite(n) || n < 0) throw new Error(`no ${what}`);
  return n;
};

const MOMENTS: Record<string, Moment> = {
  "tech.price_job": {
    gut: (c, roll, req) =>
      c === "pricebook"
        ? "hold the price"
        : `take about ${c === "big_discount" ? 20 + Math.round(5 * roll) : 10}% off and be done with it, so around $${Math.round(req.amount! * (1 - (c === "big_discount" ? 0.2 + 0.05 * roll : 0.1)))}`,
    form: '"say": "<what you tell the customer>", "charge": <what they pay, in dollars>',
    read: (a, req) => {
      const list = req.amount!,
        paid = Math.min(list, number(a.charge, "price")),
        share = Math.max(0, 1 - paid / list);
      return {
        choice: share < 0.01 ? "pricebook" : share <= 0.12 ? "haggle_discount" : "big_discount",
        fields: { off: String(Math.round(list * share)) },
      };
    },
  },
  "tech.closeout": {
    gut: c =>
      c === "skip"
        ? "close it now and do the notes later"
        : c === "minimal"
          ? "type one quick line and go"
          : "write it up properly, with photos",
    form: '"notes": "<exactly what you type in the notes box right now, or empty if you close it without>", "photos": [<for each photo you take, a few words on what it shows, going only by what you found and did; empty if you take none>]',
    read: a => {
      const notes = String(a.notes ?? "").trim(),
        photos = (Array.isArray(a.photos) ? a.photos : [])
          .map(x =>
            String(x ?? "")
              .trim()
              .slice(0, 120),
          )
          .filter(Boolean)
          .slice(0, 8);
      return {
        choice: !notes ? "skip" : notes.split(/\s+/).length >= 15 ? "thorough" : "minimal",
        fields: { notes, photos: JSON.stringify(photos) },
      };
    },
  },
  "on_call.tell_price": {
    byHabit: "leave_out",
    gut: c =>
      c === "tell"
        ? "tell them what coming out now costs before you set off"
        : "say you're on your way and leave the price for when you're there",
    form: '"say": "<what you tell them before you hang up>", "price_said": <true if that includes that it costs more now than in the day, false if it doesn\'t>',
    read: a => {
      if (typeof a.price_said !== "boolean" || !a.say) throw new Error("what they say, and true or false");
      return { choice: a.price_said ? "tell" : "leave_out", fields: { say: String(a.say) } };
    },
  },
  "office.urgent_today": {
    byHabit: "next_opening",
    gut: c =>
      c === "next_opening"
        ? "give them the next opening, like you always do"
        : "see if somebody can still get to them today",
    form: '"do": "<next_opening, give_time or ring_back>", "who": "<with give_time, that person\'s id>", "time": "<with give_time, when they come today, on the hour like 14:00, or now>"',
    read: a => {
      const does = ["next_opening", "give_time", "ring_back"].find(x => x === a.do);
      if (!does) throw new Error("next_opening, give_time or ring_back");
      const fields: Record<string, string> =
        does === "give_time"
          ? { who: String(a.who ?? "").toLowerCase(), time: String(a.time ?? "").toLowerCase() }
          : {};
      return { choice: does, fields };
    },
  },
  "on_call.voicemail": {
    gut: c => (c === "call_back" ? "call them back in a while" : "leave it for the office"),
    form: '"call_back": <true if you ring them back yourself tonight, false if it waits for the office>',
    read: a => {
      if (typeof a.call_back !== "boolean") throw new Error("true or false");
      return { choice: a.call_back ? "call_back" : "leave_it", fields: {} };
    },
  },
};
export const comesUp = (req: { kind: string }) => req.kind in MOMENTS;

export async function inTheMoment(s: Sim, m: Mind, req: DecisionRequest): Promise<DecisionResult> {
  const { byHabit, form, read, gut } = MOMENTS[req.kind],
    impulse = drawHabit(s, m, req);
  if (impulse.choice === byHabit && !req.pressing) return impulse;
  const feels = gut(impulse.choice, s.rng(`gut:${req.kind}:${m.id}:${req.about ?? s.t}`).next(), req);
  const r = await ask(
    s,
    m,
    () =>
      `${catchUp(s, m, false)}It's ${clockText(s)}. ${req.situation.replace(/\s+/g, " ").trim()}\nYour gut, being how you are: ${feels}.\n\nWhat do you do? Answer with only {"thinking": "<a few words>", ${form}}`,
    t => {
      const a = readJson<Record<string, unknown>>(t);
      return { ...read(a, req), why: String(a.thinking ?? ""), say: String(a.say ?? "") };
    },
  );
  s.log(
    "mind.moment",
    {
      about: req.kind,
      situation: req.situation,
      gut: feels,
      thinks: r.why,
      say: r.say || undefined,
      choice: r.choice,
      ...r.fields,
    },
    m.id,
  );
  return { choice: r.choice, fields: r.fields, reason: r.why, source: "llm" };
}
