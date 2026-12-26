// Play the company for a while, with no orchestrator, and write down everything they did.
//   npx tsx scripts/agents-week.ts --days 7 --out runs/agents-week
//   npx tsx scripts/agents-week.ts --days 0 --out runs/history   # only the month before the orchestrator joins
import { mkdirSync, writeFileSync } from "node:fs";
import { Sim } from "../src/engine/sim.js";
import { AppPlatform } from "../src/apps/platform.js";
import { ClaudeVoice } from "../src/minds/voice.js";
import { Recorder } from "../src/dashboard/recorder.js";
import { story, writeStory } from "../src/minds/story.js";
import { fullReport } from "../src/scoring/report.js";
import { arg } from "../src/args.js";
import "../src/tools/defs.js";
const seed = Number(arg("seed", "7")),
  days = Number(arg("days", "7")),
  dir = arg("out", "runs/agents-week");
const voice = new ClaudeVoice({ budgetUsd: Number(arg("budget-usd", "5")), cacheDir: arg("cache", ".cache") });
const sim = new Sim({ seed, days, historyDays: Number(arg("history", "28")), voice });
new AppPlatform(sim);
mkdirSync(dir, { recursive: true });
const recorder = new Recorder(sim, dir.split("/").pop()!); // watch it with: npm run dashboard
const t0 = Date.now();
let wrote = 0;
sim.onTick(s => {
  if (s.minute % 60 === 0) {
    recorder.save(dir, true);
    const n = s.events.length;
    if (n !== wrote) {
      wrote = n;
      writeFileSync(`${dir}/story.txt`, story(sim));
    }
  }
});
sim.onDay((s, d) =>
  console.log(`day ${d - s.historyDays} after ${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify(voice.stats())),
);
await sim.runAll();
recorder.save(dir);
writeStory(sim, dir);
writeFileSync(`${dir}/report.json`, JSON.stringify(fullReport(sim), null, 1));
console.log(`done in ${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify(voice.stats()));
