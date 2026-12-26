// Copies a saved run into the folder the public demo is built from, without what is private to the computer it was made on.
//   npx tsx scripts/pack-recording.ts runs/<a saved run>       # writes recording/
// Compass's conversation only grows, so it's kept once with how long it was at each check-in, instead of once for each. The
// files it wrote hardly change either, so each is kept once, with which ones there were at each check-in.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename } from "node:path";
import { STAND_IN, filesIn, seal, unfit } from "../src/demo/packed.js";
import { accountEmail } from "../src/llm/claude-cli.js";

const [run, to = "recording"] = process.argv.slice(2);
if (!run || !existsSync(`${run}/save/setup.json`)) throw new Error("say which saved run");
if (existsSync(to) && !existsSync(`${to}/save/setup.json`))
  throw new Error(`${to} is there already and isn't a recording`);
const git = (k: string) => {
  try {
    return execSync(`git config ${k}`, { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};
const setup = JSON.parse(readFileSync(`${run}/save/setup.json`, "utf8")) as { workdir: string },
  name = basename(setup.workdir),
  here = process.cwd(),
  coded = (p: string) => p.replace(/[^a-zA-Z0-9]/g, "-");
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  emails = new Set(
    [
      git("user.email"),
      accountEmail(),
      ...(readFileSync(lastConversation(), "utf8").match(
        /(?<=user's email address is )[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
      ) ?? []),
    ].filter(Boolean),
  ),
  names = [...emails].map(e => e.split("@")[0]).filter(n => n.length > 5); // said out loud, an address has no @ in it

/** What to change, longest first. */
const swaps: [RegExp, string][] = [
  [setup.workdir.slice(0, -name.length - 1), "/tmp"],
  [coded(setup.workdir.slice(0, -name.length - 1)), "-tmp"],
  [`${here}/${run}`, "/app/runs/week"],
  [coded(here), "-app"],
  [here, "/app"],
  [homedir(), "/home/demo"],
  [coded(homedir()), "-home-demo"],
  [tmpdir().replace(/\/$/, ""), "/tmp"],
  ...[...emails].map((e): [string, string] => [e, STAND_IN]),
  ...names.map((n): [string, string] => [n, STAND_IN.split("@")[0]]),
  [git("user.name"), "a visitor"],
  [userInfo().username, "demo"],
]
  .filter(([a]) => a!.length > 2)
  .map(([a, b]) => [new RegExp(esc(a!), emails.has(a!) || names.includes(a!) ? "gi" : "g"), b!]);
const clean = (t: string) => swaps.reduce((x, [a, b]) => x.replace(a, b), t);

/** A conversation line by line: what was thought in it is signed word for word, so it can't be changed. */
const cleanLine = (l: string) => {
  const now = clean(l);
  if (now === l || !l.includes('thinking"')) return now;
  const was = JSON.parse(l).message?.content,
    e = JSON.parse(now);
  if (Array.isArray(was))
    was.forEach((b: { type: string }, n: number) => {
      if (/thinking$/.test(b.type)) e.message.content[n] = b;
    });
  return JSON.stringify(e);
};
const cleanLines = (t: string) => t.split("\n").map(cleanLine).join("\n");

const checkins = readdirSync(`${run}/save`)
    .filter(d => /^\d+$/.test(d))
    .sort(),
  last = lastConversation(),
  whole = readFileSync(last, "utf8");
rmSync(to, { recursive: true, force: true });
for (const f of [
  "replay.json",
  "report.json",
  "people-live.jsonl",
  "helpers",
  "compass",
  "save/setup.json",
  "save/journal.jsonl",
  "save/answers.jsonl",
  "save/session-files",
  ...checkins.map(n => `save/${n}/session.json`),
])
  if (existsSync(`${run}/${f}`)) cpSync(`${run}/${f}`, `${to}/${f}`, { recursive: true });
for (const f of existsSync(`${to}/helpers`) ? readdirSync(`${to}/helpers`) : [])
  if (f.endsWith(".json")) rmSync(`${to}/helpers/${f}`); // only how the helpers were connected
/** A run that goes on from a save goes on in a copy of the conversation, which differs only in its id. */
const idOf = (f: string) => (JSON.parse(readFileSync(f, "utf8")) as { id?: string }).id ?? "",
  named = (id: string) => `"sessionId":"${id}"`,
  id = idOf(last.replace(/jsonl$/, "json"));
for (const n of checkins) {
  const f = `${run}/save/${n}/session.jsonl`,
    kept = `${to}/save/${n}/session.json`,
    part = existsSync(f) ? readFileSync(f, "utf8").replaceAll(named(idOf(kept)), named(id)) : "";
  if (!part) continue;
  const work = `${run}/save/${n}/workspace`,
    written = Object.fromEntries(
      (existsSync(work) ? filesIn(work) : []).map(f => {
        const bytes = readFileSync(`${work}/${f}`),
          copy = createHash("sha256").update(bytes).digest("hex").slice(0, 20);
        mkdirSync(`${to}/save/files`, { recursive: true });
        writeFileSync(`${to}/save/files/${copy}`, bytes);
        return [f, copy];
      }),
    );
  if (!whole.startsWith(part)) throw new Error(`${f} isn't the beginning of ${last}`);
  writeFileSync(
    kept,
    JSON.stringify({
      ...JSON.parse(readFileSync(kept, "utf8")),
      id,
      lines: part.split("\n").length - 1,
      files: written,
    }),
  );
}
mkdirSync(`${to}/save`, { recursive: true });
writeFileSync(`${to}/save/session.jsonl`, whole);
for (const f of files(to)) {
  const t = readFileSync(f, "utf8"),
    now = /\.jsonl$/.test(f) ? cleanLines(t) : clean(t);
  if (now !== t) writeFileSync(f, now);
}

// nothing of this computer or its owner may be left
const left = [
    homedir(),
    userInfo().username,
    git("user.name"),
    ...emails,
    ...names,
    "sk-ant-",
    "/private/var/",
    "/var/folders/",
  ].filter(x => x.length > 2),
  found = files(to).flatMap(f => {
    const t = readFileSync(f, "utf8");
    return left
      .filter(x => t.toLowerCase().includes(x.toLowerCase()))
      .map(x => `${f}: ${/@|^sk-/.test(x) || names.includes(x) ? "an address or key" : x}`);
  });
if (found.length) {
  console.error(`still in it:\n  ${found.join("\n  ")}`);
  process.exit(1);
}
seal(to);
const why = unfit(to);
if (why.length) {
  console.error(`not fit to go online:\n  ${why.join("\n  ")}`);
  process.exit(1);
}
console.log(
  `${to}: ${files(to).length} files, ${Math.round(files(to).reduce((a, f) => a + statSync(f).size, 0) / 1e6)} MB, nothing private found`,
);

function files(d: string): string[] {
  return filesIn(d).map(f => `${d}/${f}`);
}
function lastConversation() {
  return `${run}/save/${readdirSync(`${run}/save`)
    .filter(d => existsSync(`${run}/save/${d}/session.jsonl`))
    .sort()
    .at(-1)}/session.jsonl`;
}
