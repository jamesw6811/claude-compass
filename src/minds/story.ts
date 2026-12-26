// What the agents did and why, written out to read.
import { writeFileSync } from "node:fs";
import type { Sim } from "../engine/sim.js";
import { stamp } from "../time.js";

export const story = (s: Sim) =>
  s.events
    .filter(e => /^(mind|referee)\./.test(e.kind))
    .map(e => {
      const d = e.data as any,
        at = `${stamp(e.t).slice(0, 16).replace("T", " ")} ${e.actor}`;
      return e.kind === "mind.step"
        ? `${at}\n  told: ${d.told}\n  thinks: ${d.thinking}${d.results.length ? `\n  ${d.results.join("\n  ")}` : ["stay_put", "go_home"].includes(d.next) ? "" : "\n  (carries on)"}${d.next === "stay_put" ? "\n  (stays put)" : d.next === "go_home" ? "\n  (goes home)" : ""}`
        : `${at} ${e.kind.replace("mind.", "").toUpperCase()} ${JSON.stringify(d)}`;
    })
    .join("\n\n");
const chatText = (s: Sim) =>
  s.stores.chat.messages
    .map(m => `${m.ts.slice(0, 16)} #${s.stores.chat.channels.get(m.channel)?.name ?? m.channel} ${m.user}: ${m.text}`)
    .join("\n");
export function writeStory(s: Sim, dir: string) {
  writeFileSync(`${dir}/story.txt`, story(s));
  writeFileSync(
    `${dir}/minds.json`,
    JSON.stringify(
      [...s.minds.values()].map(m => ({ ...m, calls: undefined, line: undefined, heard: undefined, turns: undefined })),
      null,
      1,
    ),
  );
  writeFileSync(`${dir}/chat.txt`, chatText(s));
}
