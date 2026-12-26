// Checks on turning what people write about how they work into how often they do things. Run: npm test (nothing here calls Claude)
import { Sim } from "../src/engine/sim.js";
import { redrawOdds } from "../src/minds/odds.js";
import { StandIn } from "../src/minds/stand-in.js";
import "../src/tools/defs.js";
import { check, finish } from "./harness.js";

const KIND = "office.pick_a_time",
  v = new StandIn(),
  usual = v.converse.bind(v);
let script: { check: number; changed: boolean }[] = [],
  asked: string[] = [];
v.converse = async (id, system, turns, text) => {
  if (!id.startsWith("reader")) return usual(id, system, turns, text);
  asked.push(text);
  const x = script[Math.min(asked.length, script.length) - 1],
    m = s.minds.get("priya")!;
  return JSON.stringify({
    odds: { ...m.odds, [KIND]: { check: x.check, from_memory: 100 - x.check } },
    changed: x.changed ? [{ item: KIND, because: "I look at the board" }] : [],
  });
};
const s = new Sim({ seed: 7, days: 3, historyDays: 28, voice: v });
await s.runHistory();
const m = s.minds.get("priya")!;
async function read(from: number, ...answers: [number, boolean][]) {
  m.odds[KIND] = { check: from / 100, from_memory: 1 - from / 100 };
  script = answers.map(([check, changed]) => ({ check, changed }));
  asked = [];
  await redrawOdds(s, m, "They look at the board now");
  return [Math.round(100 * m.odds[KIND].check), asked.length].join(" after ");
}
const got = [
  await read(85, [95, true]),
  await read(85, [85, true], [95, true]),
  await read(85, [85, true], [85, false]),
  await read(85, [85, true], [70, true]),
  await read(85, [85, true], [85, true], [85, true]),
  await read(85, [85, false]),
  await read(100, [100, true]),
];
check(
  "an answer that agrees with itself is taken as it is",
  got[0] === "95 after 1" && got[5] === "85 after 1",
  got.join("; "),
);
check(
  "one that names a change and gives the old numbers is asked again, and the next one that agrees counts, whichever way it goes",
  got[1] === "95 after 2" && got[2] === "85 after 2" && got[3] === "70 after 2",
  got.join("; "),
);
check("after three it's left as it was", got[4] === "85 after 3", got.join("; "));
check("what's already at its limit can't move, so nobody asks again", got[6] === "100 after 1", got.join("; "));
await read(85, [85, true], [95, true]);
check(
  "the second question doesn't say what to answer",
  !/board|check the|rise|more|less|higher|lower|office\./i.test(asked[1]),
  asked[1],
);
const written = s.events.filter(e => e.kind === "mind.odds" && e.actor === "priya").slice(-7),
  numbers = written.map(e => Math.round(100 * (e.data as { odds: typeof m.odds }).odds[KIND].check));
check("each evening's record keeps that evening's numbers", new Set(numbers).size > 2, numbers.join());
finish("odds");
