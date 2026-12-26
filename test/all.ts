// Runs every test file, all at once, and shows what each one said. Run: npm test
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

const here = import.meta.dirname,
  files = readdirSync(here).filter(f => f.endsWith(".ts") && !["all.ts", "harness.ts"].includes(f));
const passed = await Promise.all(
  files.map(
    f =>
      new Promise<boolean>(done => {
        const child = spawn(process.execPath, ["--import", "tsx", `${here}/${f}`], { cwd: `${here}/..` });
        let said = "";
        child.stdout.on("data", d => (said += d));
        child.stderr.on("data", d => (said += d));
        child.on("close", (code, signal) => {
          const lines = said.trim().split("\n");
          console.log(code === 0 ? lines.at(-1) : `${f} failed (${code ?? signal})\n${said.trim()}`);
          done(code === 0);
        });
      }),
  ),
);
process.exit(passed.every(Boolean) ? 0 : 1);
