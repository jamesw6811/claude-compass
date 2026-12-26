// Runs a simulation or the dashboard on its own, apart from whatever started it, so closing the terminal or Claude
// doesn't end it. A run that dies goes on from its last save in a new folder (name-2, name-3...). The Mac is kept
// from going to sleep on its own while a run is going; closing the lid still puts it to sleep.
//   npx tsx scripts/background.ts run week [--from runs/earlier] -- --seed 7 --days 28 --budget 42
//   npx tsx scripts/background.ts dashboard [--port 4700]
//   npx tsx scripts/background.ts stop week | stop dashboard
import { spawn, type ChildProcess } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";

const STUCK = 6; // give up after this many starts in a row that got no further
const [what, ...rest] = process.argv.slice(2),
  here = fileURLToPath(import.meta.url),
  sleep = (ms: number) => new Promise(go => setTimeout(go, ms));
const cut = rest.indexOf("--"),
  own = cut < 0 ? rest : rest.slice(0, cut),
  passed = cut < 0 ? [] : rest.slice(cut + 1);
const option = (n: string) => {
  const i = own.indexOf(`--${n}`);
  return i < 0 ? undefined : own[i + 1];
};
const name = what?.endsWith("dashboard") ? "dashboard" : own[0],
  pidFile = `runs/${name}.pid`,
  notes = `runs/${name}.background.log`;
const running = () => {
  if (!existsSync(pidFile)) return;
  const pid = Number(readFileSync(pidFile, "utf8"));
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return;
  }
};
const note = (x: string) => appendFileSync(notes, `${new Date().toString().slice(0, 24)} ${x}\n`);
const saves = (run: string) =>
  existsSync(`${run}/save/journal.jsonl`)
    ? readFileSync(`${run}/save/journal.jsonl`, "utf8")
        .split("\n")
        .filter(l => l.includes('"k":"checkin"')).length
    : 0;

let child: ChildProcess | undefined;
const start = (args: string[], log: string) =>
  new Promise<number | null>(done => {
    const f = openSync(log, "a");
    child = spawn(args[0], args.slice(1), { stdio: ["ignore", f, f], detached: true });
    closeSync(f);
    child.on("error", e => {
      note(`couldn't start: ${e.message}`);
      done(1);
    });
    child.on("exit", code => done(code));
  });

async function keepRun() {
  const tried: string[] = option("from") ? [option("from")!] : [];
  let stuck = 0;
  for (;;) {
    let k = 1;
    while (existsSync(`runs/${name}${k > 1 ? `-${k}` : ""}`)) k++; // never write over a folder that's there
    const out = `runs/${name}${k > 1 ? `-${k}` : ""}`,
      best = tried.filter(saves).sort((a, b) => saves(b) - saves(a))[0],
      had = best ? saves(best) : 0;
    note(`${best ? `going on from check-in ${had} of ${best}` : "starting"} in ${out}`);
    tried.push(out);
    const code = await start(
      [
        "caffeinate",
        "-i",
        "npx",
        "tsx",
        "src/agent/cli.ts",
        ...(best ? ["--continue", best] : []),
        ...passed,
        "--out",
        out,
      ],
      `${out}.log`,
    );
    if (code === 0 && existsSync(`${out}/conjectures.md`)) return note(`finished in ${out}`);
    note(`${out} stopped early (${code ?? "killed"}) after check-in ${saves(out)}; see ${out}.log`);
    stuck = saves(out) > had ? 0 : stuck + 1;
    if (stuck >= STUCK) return note("gave up: it stops in the same place each time");
    await sleep(10_000 * 3 ** stuck); // 10 seconds after a stop, up to 40 minutes when it keeps stopping in the same place
  }
}
async function keepDashboard() {
  for (let quick = 0; quick < 5;) {
    const t = Date.now();
    note("starting");
    await start(["npx", "tsx", "src/dashboard/serve.ts", "--port", option("port") ?? "4700"], "runs/dashboard.log");
    quick = Date.now() - t < 30_000 ? quick + 1 : 0;
    note("stopped");
    await sleep(2000);
  }
  note("gave up: it stops as soon as it starts");
}

if (!name || !["run", "dashboard", "stop", "keep-run", "keep-dashboard"].includes(what)) {
  console.error("say what to do: run <name> -- <options>, dashboard, or stop <name>");
  process.exit(1);
}
mkdirSync("runs", { recursive: true });
if (what === "stop") {
  const pid = running();
  if (pid) process.kill(pid, "SIGTERM");
  console.log(pid ? `stopped ${name}` : `${name} isn't running`);
} else if (what === "run" || what === "dashboard") {
  if (running()) {
    console.error(`${name} is already running`);
    process.exit(1);
  }
  const p = spawn(process.execPath, [...process.execArgv, here, `keep-${what}`, ...rest], {
    detached: true,
    stdio: "ignore",
  });
  p.unref();
  writeFileSync(pidFile, String(p.pid));
  console.log(`${name} is running on its own; notes in ${notes}`);
} else {
  process.on("SIGTERM", () => {
    note("told to stop");
    if (child?.pid)
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    rmSync(pidFile, { force: true });
    process.exit(0);
  });
  await (what === "keep-run" ? keepRun() : keepDashboard());
  rmSync(pidFile, { force: true });
}
