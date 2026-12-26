// A person playing Frank: taking over from the simulated one, writing to the crew, and handing back. Whatever they do is
// told to the simulated Frank too, so he knows what he decided when Claude plays him again.
import type { Sim } from "../engine/sim.js";
import { saw } from "../minds/mind.js";
import { employed, ownerOf } from "../people/staffing.js";
import { inFront, handOutToOwner, opening, ownerDoes, waitingAsks, type OwnerAction } from "./initiatives.js";
import { dmId } from "../systems/stores.js";

const DAY_FROM = 7 * 60,
  DAY_TO = 19 * 60; // nothing stops the clock for him at night

/** From here on a person decides for Frank, or Claude does again. */
export function whoPlaysFrank(s: Sim, person: boolean) {
  if (s.ownerIsPerson === person) return;
  s.ownerIsPerson = person;
  if (!person) handOutToOwner(s);
}

/** What a person did on Frank's page. */
export function personDoes(s: Sim, a: OwnerAction) {
  const i = ownerDoes(s, a),
    it = `"${i.title}" (${opening(i.solution)})`,
    words = "text" in a && a.text ? `: "${a.text}"` : "";
  const did = {
    comment: `wrote to ${s.ai} about ${it}${words}`,
    request_changes: `asked ${s.ai} for changes to ${it}${words}`,
    decline: `turned down ${it}${words}`,
    delegate: `told ${s.ai} to go ahead with ${it}${words}`,
    answer: `answered ${s.ai} on ${it}: ${i.log.at(-1)?.text}`,
    step_done: `did your part of ${it}: ${i.log.at(-1)?.text}`,
    turn_off: `took back a permission from ${it}: ${i.log.at(-1)?.text}`,
    pause: `paused ${it}${words}`,
    resume: `resumed ${it}${words}`,
    stop: `stopped ${it}${words}`,
  }[a.do];
  saw(s, ownerOf(s).id, `You ${did}`);
}

/** Everyone and every channel Frank can write to. */
export const reachable = (s: Sim) => {
  const me = ownerOf(s).id;
  return [
    ...(s.inHistory ? [] : [{ id: s.ai, name: s.ai }]),
    ...[...s.people.values()]
      .filter(p => p.id !== me && employed(p))
      .map(p => ({ id: p.id, name: p.cfg.name.split(" ")[0] })),
    ...[...s.stores.chat.channels.values()]
      .filter(c => !c.is_dm && c.members.includes(me))
      .map(c => ({ id: c.id, name: `#${c.name}` })),
  ];
};
export function personWrites(s: Sim, to: string, text: string) {
  text = text.trim();
  const me = ownerOf(s).id,
    who = reachable(s).find(x => x.id === to);
  if (!who) throw new Error("There's nobody by that name to write to.");
  if (!text) throw new Error("Write a message first.");
  if (text.length > 2000) throw new Error("That message is too long.");
  s.postChat(to.startsWith("C-") ? to : dmId(me, to), me, text);
  saw(s, me, `You wrote to ${who.name}: "${text}"`);
}

/** What Frank sees on his phone: his private messages and the channels he's in. */
export function frankPhone(s: Sim) {
  const me = ownerOf(s).id,
    chans = s.stores.chat.channels;
  return s.stores.chat.messages
    .filter(m => chans.get(m.channel)?.members.includes(me))
    .slice(-300)
    .map(m => {
      const c = chans.get(m.channel)!,
        other = c.members.find(x => x !== me)!;
      return { id: m.ts, at: m.ts.slice(0, 16), with: c.is_dm ? other : m.channel, from: m.user, text: m.text };
    });
}

/** Why the clock stops, and where on the page that is: a recommendation or project, or the chat with someone. */
export interface Reason {
  what: string;
  id?: string;
  /** which part of it: its conversation */ fold?: "talk";
  with?: string;
}
/** What someone is waiting on Frank for, or has answered him. A new one stops the clock. */
export function needsFrank(s: Sim): Map<string, Reason> {
  const need = new Map<string, Reason>(),
    me = ownerOf(s).id;
  if (s.minute < DAY_FROM || s.minute > DAY_TO) return need;
  for (const i of inFront(s.initiatives, s.today))
    if (i.stage === "proposed")
      need.set(`${i.id} ${i.version}`, {
        what: i.version > 1 ? `Compass changed "${i.title}"` : `Compass recommends "${i.title}"`,
        id: i.id,
      });
  for (const i of s.initiatives) {
    if (["active", "paused"].includes(i.stage))
      for (const q of waitingAsks(i)) need.set(q.id, { what: `Compass has a question about "${i.title}"`, id: i.id });
    const his = i.log
        .map(e => e.by === "owner" && ["comment", "decision"].includes(e.kind) && !!e.own)
        .lastIndexOf(true),
      back = his < 0 ? -1 : i.log.findIndex((e, n) => n > his && e.by === "claude" && e.kind === "comment");
    if (back >= 0)
      need.set(`${i.id} reply ${back}`, { what: `Compass wrote back about "${i.title}"`, id: i.id, fold: "talk" });
  }
  for (const o of s.openings)
    if (o.status === "proposed") need.set(o.id, { what: "There's a hiring decision to make" });
  // the first answer to something he wrote; what else is said can be read any time
  const last = new Map<string, string>();
  for (const m of s.stores.chat.messages) {
    const c = s.stores.chat.channels.get(m.channel);
    if (!c?.is_dm || !c.members.includes(me)) continue;
    if (m.user !== me && last.get(m.channel) === me)
      need.set(`answer ${m.ts}`, {
        what: `${m.user === s.ai ? s.ai : (s.people.get(m.user)?.cfg.name.split(" ")[0] ?? m.user)} answered you`,
        with: m.user,
      });
    last.set(m.channel, m.user);
  }
  return need;
}
