// Checks on someone filling up other people's vans. Run: npm test (nothing here calls Claude)
import { wasFilled } from "../src/engine/restock.js";
import { Sim } from "../src/engine/sim.js";
import { changeHabit } from "../src/minds/live.js";
import { act } from "../src/minds/doing.js";
import { SHOP } from "../src/world/geo.js";
import { StandIn } from "../src/minds/stand-in.js";
import { inPlace } from "../src/scoring/in-place.js";
import "../src/tools/defs.js";
import { check, finish } from "./harness.js";

/** A company where Jordan answers the evening question about the vans with these. */
async function company(says: string[], days = 7) {
  const v = new StandIn(() => [], true),
    usual = v.converse.bind(v);
  v.converse = async (id, system, turns, text) => {
    const a = await usual(id, system, turns, text);
    return /"restocked": \[/.test(text) ? JSON.stringify({ ...JSON.parse(a), restocked: says }) : a;
  };
  const s = new Sim({ seed: 7, days, historyDays: 28, voice: v });
  await s.runHistory();
  for (const p of s.people.values()) p.cfg.traits.sickRate = 0;
  v.heard = [];
  return { s, v };
}
const day = async (s: Sim) => {
    const d = s.day;
    while (s.day === d) await s.tick();
  },
  asked = (v: StandIn) => v.heard.filter(h => /"restocked": \[/.test(h.text)),
  AGREES = "At the end of each shift, restock the vans from Sal's written list",
  agree = (s: Sim, now = AGREES, who = "jordan") => changeHabit(s, s.minds.get(who)!, "", now, "Frank said yes");

const [none, all, waits, sals, one] = await Promise.all([
  company(["T2", "T3", "T5", "T6"]),
  company(["T2", "t3", "T5", "T99", "T6"], 14),
  company(["T2"]),
  company(["T2"]),
  company(["T1"]),
]);
{
  await day(none.s);
  check(
    "nobody is asked about filling up vans unless they've agreed to do it",
    !asked(none.v).length && !none.s.filledFor.size,
  );
}
{
  const { s, v } = all;
  agree(s);
  await day(s);
  const q = asked(v);
  check(
    "whoever fills up other people's vans is asked which ones they did, once a day",
    q.length === 1 &&
      q[0].id === "jordan" &&
      /T2 \(Dale's\)/.test(q[0].text) &&
      /\bT1\b/.test(/for some of that time: (.*?)\./.exec(q[0].text)?.[1] ?? ""),
    q.map(x => x.text.slice(-900)).join(" | "),
  );
  const filled = s.events.filter(e => e.kind === "van.filled").map(e => (e.data as { vans: string[] }).vans),
    minutes = Number(/about (\d+) minutes, and these/.exec(q[0]?.text ?? "")?.[1]);
  check(
    "only vans that stood there count, and no more than there was time for",
    filled.length === 1 && filled[0].length > 0 && filled[0].length <= minutes / 15 && !filled[0].includes("T99"),
    `${JSON.stringify(filled)} in ${minutes} minutes`,
  );
  check("those vans start the next working day filled up", wasFilled(s, filled[0]?.[0]) && !wasFilled(s, "T7"));
  await day(s);
  check("one day of it isn't yet how the company works", !inPlace(s, "P8", "*"));
  while (s.day < 41) await day(s);
  // four of the seven vans, whatever there was time for
  for (const id of ["T2", "T3", "T5", "T6"])
    s.filledFor.set(
      id,
      Array.from({ length: s.day }, (_, d) => d).filter(d => d > 28),
    );
  const now = inPlace(s, "P8", "*");
  check(
    "half the vans filled up on most days is",
    /^4 of 7 vans .* 4 of them by Jordan/.test(now?.what ?? ""),
    now?.what,
  );
  for (const id of ["T2", "T3", "T5", "T6"]) s.filledFor.set(id, [29, 30]);
  check("and it stops counting when they stop", !inPlace(s, "P8", "*"));
}
{
  const { s, v } = waits,
    list = { step: "Write the van stock list", who: "sal", status: "doing" };
  agree(s);
  s.initiatives.push({
    id: "I9",
    title: "Parts",
    stage: "active",
    steps: [list, { step: "Restock the vans", who: "jordan", due: "ongoing", status: "todo" }],
    log: [],
    asks: [],
    granted: [],
    changed: [],
  } as never);
  s.minds.get("jordan")!.todos.push({
    id: 900,
    text: "Restock the vans from the list",
    since: s.t,
    step: { plan: "I9", number: 2, ongoing: true },
  });
  await day(s);
  const before = asked(v).length;
  list.status = "done";
  await day(s);
  check(
    "it waits until the coworker's part before it is done",
    before === 0 && asked(v).length === 1,
    `${before}, ${asked(v).length}`,
  );
}
{
  const { s, v } = one;
  agree(s, "I'll restock the van from the list at the end of each shift, from what we used that day");
  agree(s, "I keep the van stocked and fill it up from the list", "dale");
  await day(s);
  check(
    '"the van" is someone else\'s for whoever has none, and their own for a driver',
    asked(v).length === 1 && asked(v)[0].id === "jordan",
    asked(v)
      .map(x => x.id)
      .join(),
  );
}
{
  const { s, v } = sals;
  agree(s, "Write the stock list and have it in each van by Tuesday, so Jordan restocks from it", "sal");
  await day(s);
  check("writing the list for someone else to go by isn't filling up vans", !asked(v).length);
}
{
  // the same two weeks with every van filled up each day
  const runs = await Promise.all(
    [false, true].map(async filled => {
      const { s } = await company([], 14);
      if (filled)
        for (const id of s.trucks.keys())
          s.filledFor.set(
            id,
            Array.from({ length: 50 }, (_, d) => d),
          );
      await s.runAll();
      const jobs = [...s.jobs.values()].filter(j => j.status === "completed" && j.endTick! >= s.joinTick);
      return jobs.filter(j => j.supplyRun).length / jobs.length;
    }),
  );
  check(
    "a filled-up van needs fewer trips for a part",
    runs[1] < runs[0] * 0.6,
    runs.map(x => x.toFixed(3)).join(" and "),
  );
}
{
  // done at the shop there and then
  const { s } = await company([]);
  while (s.minute < 13 * 60) await s.tick();
  const jordan = s.person("jordan"),
    m = s.minds.get("jordan")!,
    fills = (more: string, minutes: number) =>
      act(s, m, jordan, { tool: "spend_time", on: "restocking the van", minutes, more } as never),
    put = () => {
      Object.assign(jordan, { x: SHOP.x, y: SHOP.y, status: "available", currentJobId: undefined });
      m.doing = undefined;
      s.busyUntil.delete("jordan");
      for (const id of ["T2", "T3"]) s.trucks.get(id)!.trip = undefined;
      const lead = s.person("sal");
      Object.assign(lead, { status: "off", currentJobId: undefined });
    };
  put();
  await fills("T2", 30);
  const before = s.filledFor.size;
  agree(s);
  put();
  const did = await fills("Dale's and T3, from the list", 30);
  check(
    "going through vans at the shop fills them up, for someone who has agreed to do it",
    before === 0 && [...s.filledFor.keys()].sort().join() === "T2,T3" && /T2 and T3/.test(did.result),
    `${before} ${[...s.filledFor.keys()]} ${did.result}`,
  );
}
finish("restock");
