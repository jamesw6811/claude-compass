// Access codes: each pays for play up to a limit, from the key this server runs on. Only a code's fingerprint is kept.
// Together they never pay for more than the whole demo may cost.
import { createHash, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
interface Code {
  name: string;
  hash: string;
  limitUsd: number;
  /** what each session on it has used */ used: Record<string, number>;
}
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // none that look alike
const fingerprint = (code: string) =>
  createHash("sha256")
    .update(code.toUpperCase().replace(/[^A-Z0-9]/g, ""))
    .digest("hex");

const sum = (u: Code["used"]) => Object.values(u).reduce((a, b) => a + b, 0),
  used = (l: Code[]) => l.reduce((a, c) => a + sum(c.used), 0);
const MOST_ON_A_CODE = 100;
const allowed = (limitUsd: number) => {
  if (!(limitUsd > 0 && limitUsd <= MOST_ON_A_CODE))
    throw new Error(`the limit has to be from $1 to $${MOST_ON_A_CODE}`);
};
const random = () =>
  Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join("")).join(
    "-",
  );

/** For a server that nobody can run a command on: a code, and what to put in its DEMO_CODES, which holds only the code's fingerprint. */
export function codeForServer(name: string, limitUsd: number) {
  if (!/^[\w .-]+$/.test(name)) throw new Error("the name can only have letters, digits, spaces, dots and dashes");
  allowed(limitUsd);
  const code = random();
  return { code, line: `${name}:${limitUsd}:${fingerprint(code)}` };
}

export class Codes {
  constructor(
    private file: string,
    private totalUsd = Infinity,
  ) {}

  private all(): Code[] {
    return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as Code[]) : [];
  }

  private save(l: Code[]) {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(l, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** The only time the code itself can be seen. */
  make(name: string, limitUsd: number) {
    const code = random(),
      l = this.all();
    if (l.some(c => c.name === name)) throw new Error(`there is already a code called ${name}`);
    allowed(limitUsd);
    this.save([...l, { name, hash: fingerprint(code), limitUsd, used: {} }]);
    return code;
  }

  /** Takes over the codes in DEMO_CODES, separated by commas. A name it already knows gets the new code and limit, and what was used still counts. */
  take(lines: string) {
    const l = this.all();
    for (const line of lines.split(",").filter(x => x.trim())) {
      const [name, limit, hash] = line.split(":").map(x => x.trim()),
        limitUsd = Number(limit);
      if (!name || !/^[0-9a-f]{64}$/.test(hash ?? ""))
        throw new Error("DEMO_CODES has to be name:dollars:fingerprint, as --new-code prints it with --for-server");
      allowed(limitUsd);
      const known = l.find(c => c.name === name);
      if (known) Object.assign(known, { hash, limitUsd });
      else l.push({ name, hash, limitUsd, used: {} });
    }
    this.save(l);
  }

  find(code: string) {
    const h = fingerprint(code);
    return this.all().find(c => c.hash === h);
  }

  left(hash: string) {
    const l = this.all(),
      c = l.find(c => c.hash === hash);
    return c ? Math.min(c.limitUsd - used([c]), this.totalUsd - used(l)) : 0;
  }

  usedBy(hash: string, session: string) {
    return this.all().find(c => c.hash === hash)?.used[session] ?? 0;
  }

  use(hash: string, session: string, usd: number) {
    const l = this.all(),
      c = l.find(c => c.hash === hash);
    if (!c || c.used[session] === usd) return;
    c.used[session] = usd;
    this.save(l);
  }

  list() {
    return this.all().map(({ hash: _, used, ...c }) => ({
      ...c,
      usedUsd: Math.round(sum(used) * 100) / 100,
      sessions: Object.keys(used).length,
    }));
  }
}
