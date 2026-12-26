// Someone who has agreed to fill up other people's vans. Which ones they did is theirs to say each evening, out of the vans that
// stood at the shop while they were there with their hands free, one for every quarter hour. A van that was filled up needs fewer
// trips for a part on its next working day, as if its driver had gone through it that morning.
import type { Person } from "../types.js";
import type { Mind } from "../minds/mind.js";
import { staff } from "../people/staffing.js";
import { dowOfDay } from "../time.js";
import { SHOP } from "../world/geo.js";
import { inShop, vanAt } from "./jobs.js";
import type { Sim } from "./sim.js";

const FILLS = /\b(re)?stock(s|ed|ing)?\b|\bfill(s|ed|ing)? up\b/i;
/** It's part of how they work now, and whatever their coworkers had to do for it first is done. */
export function fillsVans(s: Sim, m: Mind): boolean {
  const p = s.person(m.id),
    names = staff(s)
      .filter(x => x !== p)
      .map(x => x.cfg.name.split(" ")[0]),
    byAnother = new RegExp(`\\b(${names.join("|")})\\b (will |can |to )?((re)?stock|fill)`, "i"),
    others = (text: string) =>
      /\b(vans|(each|every|other) van)\b/i.test(text) ||
      (!p.cfg.truckId && /\bvan\b/i.test(text)) || // they have none of their own, so it's someone else's
      [...s.trucks.keys()].some(id => id !== p.cfg.truckId && new RegExp(`\\b${id}\\b`).test(text));
  if (!m.habits.some(h => FILLS.test(h) && others(h) && !byAnother.test(h))) return false;
  return !m.todos.some(t => {
    const steps = t.step && FILLS.test(t.text) && s.initiatives.find(i => i.id === t.step!.plan)?.steps;
    return (
      steps &&
      steps.slice(0, t.step!.number - 1).some(x => s.minds.has(x.who) && !["done", "skipped"].includes(x.status))
    );
  });
}
const atShop = (x: { x: number; y: number }) => x.x === SHOP.x && x.y === SHOP.y;

const othersHere = (s: Sim, p: Person) =>
  [...s.trucks.keys()].filter(
    id => id !== p.cfg.truckId && !inShop(s, id) && !s.outOfUse.has(id) && atShop(vanAt(s, id)),
  );
const driverOf = (s: Sim, id: string) =>
  staff(s)
    .find(p => p.cfg.truckId === id)
    ?.cfg.name.split(" ")[0];
const nextWorkday = (s: Sim) => {
  let next = s.day + 1;
  while (dowOfDay(next) > 4) next++;
  return next;
};
function fill(s: Sim, by: string, vans: string[], day: number) {
  for (const id of vans) s.filledFor.set(id, [...new Set([...(s.filledFor.get(id) ?? []), day])]);
  if (vans.length) s.log("van.filled", { vans, forDay: day }, by);
}
/** They take time for it at the shop: the vans they name that stand there, or whichever do, a quarter of an hour each. */
export function fillsNow(s: Sim, m: Mind, said: string, minutes: number): string[] {
  const p = s.person(m.id);
  if (s.inHistory || !atShop(p) || !fillsVans(s, m)) return [];
  const here = othersHere(s, p),
    named = [...s.trucks.keys()].filter(id => new RegExp(`\\b(${id}|${driverOf(s, id) ?? id})\\b`, "i").test(said)),
    vans = here.filter(id => !named.length || named.includes(id)).slice(0, Math.floor(minutes / 15));
  fill(s, p.id, vans, dowOfDay(s.day) < 5 && s.minute < 8 * 60 ? s.day : nextWorkday(s));
  return vans;
}

/** Every quarter hour: which vans are there with them. */
export function seeVans(s: Sim) {
  if (s.inHistory) return;
  for (const m of s.minds.values()) {
    const p = s.person(m.id);
    if (p.status !== "available" || !atShop(p) || !fillsVans(s, m)) continue;
    const here = othersHere(s, p);
    if (!here.length) continue;
    const seen = s.withVans.get(p.id) ?? { quarters: 0, vans: new Set<string>() };
    seen.quarters++;
    for (const id of here) seen.vans.add(id);
    s.withVans.set(p.id, seen);
  }
}
/** What they're asked about it in the evening, or nothing if there was no van they could have filled up. */
export function askAboutVans(s: Sim, m: Mind): string {
  const seen = s.withVans.get(m.id);
  if (!seen) return "";
  const whose = (id: string) => driverOf(s, id);
  return `\nYou fill up other people's vans now. Today you were at the shop with your hands free for about ${seen.quarters * 15} minutes, and these vans stood there for some of that time: ${[...seen.vans].map(id => `${id}${whose(id) ? ` (${whose(id)}'s)` : ""}`).join(", ")}. Going through one takes about 15 minutes. In "restocked", name only the ones you really went through and filled up today. Leave it empty if you didn't get to it, or if what you need for it isn't there yet.`;
}
export function filledUp(s: Sim, m: Mind, said: unknown) {
  const seen = s.withVans.get(m.id);
  if (!seen || !Array.isArray(said)) return;
  const vans = [...new Set(said.map(x => String(x).toUpperCase()))]
    .filter(id => seen.vans.has(id))
    .slice(0, seen.quarters);
  fill(s, m.id, vans, nextWorkday(s));
}
export const wasFilled = (s: Sim, van: string | undefined) => !!van && !!s.filledFor.get(van)?.includes(s.day);
