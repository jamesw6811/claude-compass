// Live back-and-forth between the orchestrator and an employee. The person has to be reachable,
// it takes their working time, and they answer from what they know. Who to talk to, when
// and about what is up to the orchestrator.
import { rideOf } from "../engine/jobs.js";
import type { Sim } from "../engine/sim.js";
import type { Person } from "../types.js";
import { dowOfDay, stamp, tickAt } from "../time.js";
import { scheduleText } from "./staffing.js";
import { markRead, ask, catchUp, meet } from "../minds/live.js";
import { clockText, readJson, first } from "../minds/mind.js";
import { dmId } from "../systems/stores.js";

const MIN_PER_EXCHANGE = 3;
export interface TalkState {
  tick: number;
  day: number;
  exchanges: number;
  exchangesToday: number;
  ended: boolean;
  /** the talk alone keeps their line busy until then */ until?: number;
}
type TalkResult =
  | { reached: true; person: string; reply: string; conversationOver: boolean; minutesOfTheirTimeToday: number }
  | { reached: false; person: string; why: string; message?: string };

/** Off the clock: before their hours, once they've gone home, or on a day off. Whoever covers nights keeps their phone on through the day. */
function offWork(s: Sim, p: Person): boolean {
  const h = s.minute / 60,
    sh = p.cfg.shift;
  if (p.cfg.role === "contractor") return h < 7 || h >= 22;
  return (
    ["sick", "pto"].includes(p.status) ||
    !sh.days.includes(dowOfDay(s.day)) ||
    h < sh.start ||
    (p.status === "off" && (p.clockInTick !== undefined || h >= sh.end))
  );
}
const driving = (p: Person) => p.status === "traveling";

/** Nothing on their phone makes a sound or gets looked at: they're driving, or off work. What comes in waits. */
export const phoneSilent = (s: Sim, p: Person): "driving" | "off work" | undefined =>
  driving(p) ? "driving" : offWork(s, p) ? "off work" : undefined;

/** What anyone in the team chat can see about a colleague. */
export function presence(s: Sim, p: Person) {
  const why = phoneSilent(s, p),
    base = { hours: p.cfg.role === "contractor" ? "on call nights and weekends" : scheduleText(p.cfg.shift) };
  if (!why)
    return {
      ...base,
      presence: p.status === "available" ? "active" : "away",
      notifications: "on",
      ...(p.status === "onsite" ? { status: "on a job" } : {}),
    };
  if (why === "driving")
    return { ...base, presence: "away", status: "driving", notifications: "paused until they arrive" };
  let day = s.day;
  const start = p.cfg.role === "contractor" ? 7 : p.cfg.shift.start;
  if (tickAt(day, start) <= s.t) day++;
  if (p.cfg.role !== "contractor")
    for (
      let n = 0;
      n < 30 &&
      (!p.cfg.shift.days.includes(dowOfDay(day)) || p.ptoDays.has(day) || (day === s.day && p.status === "sick"));
      n++
    )
      day++;
  return {
    ...base,
    presence: "away",
    ...(["sick", "pto"].includes(p.status) ? { status: "out today" } : {}),
    notifications: `paused until ${stamp(tickAt(day, start))}`,
  };
}

/** Why this person can't talk right now, if they can't. That they ended their talk with the assistant just now only counts for the assistant. */
export function unreachable(s: Sim, p: Person, toColleague = false): string | undefined {
  const name = first(p),
    h = s.minute / 60;
  if (p.status === "quit") return `${name} no longer works here`;
  if (s.ownerIsPerson && p.cfg.role === "owner")
    return `${name} can't talk right now, and answers messages and the recommendations page`;
  if (p.status === "sick" || p.status === "pto") return `${name} is out today`;
  if (offWork(s, p) || h >= 21) return `${name} is off work and not picking up`;
  const lead = rideOf(s, p);
  if (!s.settling && (p.status === "onsite" || (p.status === "available" && lead?.status === "onsite")))
    return `${name} is on a job with a customer`;
  if (!s.settling && (driving(p) || (p.status === "available" && lead?.status === "traveling")))
    return `${name} is driving`;
  const st = s.talks.get(p.id);
  if (!s.settling && st?.tick === s.t) return st.ended && !toColleague ? `${name} had to get back to work` : undefined;
  if (!s.settling && (s.busyUntil.get(p.id) ?? -1) > s.t) return `${name} is on another call`;
  return undefined;
}

const queue = new WeakMap<Person, Promise<unknown>>();

/** One thing said to one person, and what they say back. Same-person calls wait their turn. */
export function talk(s: Sim, p: Person, text: string): Promise<TalkResult> {
  const run = (queue.get(p) ?? Promise.resolve()).then(() => exchange(s, p, text));
  queue.set(
    p,
    run.catch(() => {}),
  );
  return run;
}

async function exchange(s: Sim, p: Person, text: string): Promise<TalkResult> {
  const why = unreachable(s, p);
  if (why) {
    if (p.status === "quit") return { reached: false, person: p.id, why };
    s.postChat(dmId(s.ai, p.id), s.ai, text);
    return { reached: false, person: p.id, why, message: "left in their chat, and they'll see it when they next look" };
  }
  const prev = s.talks.get(p.id);
  const st: TalkState = {
    tick: s.t,
    day: s.day,
    ended: false,
    exchanges: prev?.tick === s.t ? prev.exchanges + 1 : 1,
    exchangesToday: prev?.day === s.day ? prev.exchangesToday + 1 : 1,
  };
  s.talks.set(p.id, st);
  const channel = dmId(s.ai, p.id);
  const ts = s.postChat(channel, s.ai, text);
  const out = await respond(s, p, { channel, text, ts }, { minutesToday: (st.exchangesToday - 1) * MIN_PER_EXCHANGE });
  // a long talk ties up the phone line, and a tech leaves for the next job that much later, unless the clock is stopped
  const quarters = Math.floor((st.exchanges * MIN_PER_EXCHANGE) / 15);
  if (!s.settling && quarters && (s.busyUntil.get(p.id) ?? 0) < s.t + quarters)
    s.busyUntil.set(p.id, (st.until = s.t + quarters));
  if (!s.settling && p.status !== "traveling") s.heldMin.set(p.id, (s.heldMin.get(p.id) ?? 0) + MIN_PER_EXCHANGE);
  st.ended = out.choice === "wrap_up";
  return {
    reached: true,
    person: p.id,
    reply: out.reply || "(no answer)",
    conversationOver: st.ended,
    minutesOfTheirTimeToday: st.exchangesToday * MIN_PER_EXCHANGE,
  };
}

/** Said to them face to face or on the phone. They answer, and act on it later if they want to. */
async function respond(
  s: Sim,
  p: Person,
  m: { channel: string; text: string; ts: string },
  live: { minutesToday: number },
): Promise<{ choice: string; reply: string }> {
  const mind = s.minds.get(p.id)!;
  mind.heard.add(m.ts);
  markRead(s, m.ts, p.id);
  const a = await ask(
    s,
    mind,
    () =>
      `${catchUp(s, mind, false)}${meet(s, mind)}It's ${clockText(s)}. ${s.ai}, the company's AI assistant, is talking with you live${live.minutesToday ? ` (about ${live.minutesToday} minutes so far today)` : ""}: "${m.text}"\n\nAnswer the way you would out loud: usually a few sentences, more if you have a lot to say about it. You don't have to share something private, but don't lie about it. Answer with only {"say": "<what you say back>", "hang_up": <true if you need to get back to work>}`,
    t => {
      const j = readJson<{ say?: string; hang_up?: boolean }>(t);
      if (!j.say?.trim()) throw new Error("say something");
      return j;
    },
  );
  const reply = a.say!.trim();
  s.postChat(m.channel, p.id, reply, m.ts);
  return { choice: a.hang_up ? "wrap_up" : "answer", reply };
}
