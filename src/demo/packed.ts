// Whether a recording is fit to put online. scripts/pack-recording.ts takes out what is private and then seals the folder: it
// writes down what every file holds. The Docker build checks the seal, so a run that was never packed, or was changed since,
// can't be deployed.
//   npx tsx src/demo/packed.ts recording       # stops with an error if it isn't fit
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** What the account holder's email address is changed to. */
export const STAND_IN = "visitor@example.com";
const SEAL = "packed.json";

/** Private things that can be told without knowing whose they are. */
const PRIVATE: [RegExp, string][] = [
  // Claude Code tells every conversation this about whoever is signed in
  [new RegExp(`user's email address is (?!${STAND_IN.replace(".", "\\.")})[\\w.+-]+@`, "i"), "someone's email address"],
  [/sk-ant-/, "an API key"],
  [/\/Users\/\w|\/private\/var\/|\/var\/folders\//, "a folder on someone's computer"],
];

export const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile())
    .map(f => `${f.parentPath}/${f.name}`.slice(dir.length + 1))
    .filter(f => f !== SEAL)
    .sort();
const sums = (dir: string) =>
  Object.fromEntries(
    filesIn(dir).map(f => [
      f,
      createHash("sha256")
        .update(readFileSync(`${dir}/${f}`))
        .digest("hex"),
    ]),
  );

export const seal = (dir: string) => writeFileSync(`${dir}/${SEAL}`, `${JSON.stringify(sums(dir), null, 1)}\n`);

/** Why it can't go online; empty if it can. Never repeats the private thing itself. */
export function unfit(dir: string): string[] {
  const seal = `${dir}/${SEAL}`;
  if (!existsSync(seal)) return [`${dir} wasn't made by scripts/pack-recording.ts, so it may hold private details`];
  const was = JSON.parse(readFileSync(seal, "utf8")) as Record<string, string>,
    now = sums(dir);
  return [
    ...[...new Set([...Object.keys(was), ...Object.keys(now)])]
      .filter(f => was[f] !== now[f])
      .map(f => `${f} was ${!was[f] ? "added" : !now[f] ? "removed" : "changed"} after it was packed`),
    ...filesIn(dir).flatMap(f => {
      const t = readFileSync(`${dir}/${f}`, "utf8");
      return PRIVATE.filter(([is]) => is.test(t)).map(([, what]) => `${f} holds ${what}`);
    }),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? "recording",
    why = unfit(dir);
  if (why.length) {
    console.error(`${dir} can't go online:\n  ${why.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`${dir}: ${filesIn(dir).length} files, nothing private found and nothing changed since it was packed`);
}
