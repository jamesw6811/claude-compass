// Lets the orchestrator, and whoever it sends to look, run their own code over the company's records. Reading a month of calls
// or jobs page by page and judging by eye misses things; counting them doesn't. It can only read, and nothing it does is
// seen by anyone or outlives the run.
import { transformSync } from "esbuild";
import { z } from "zod";
import { Sandbox } from "../apps/sandbox.js";
import type { Sim } from "../engine/sim.js";
import { hash32 } from "../rng.js";
import { allTools, calledBy, defineTool, tool, ToolError, type Caller } from "../tools/registry.js";

const NOT_RECORDS = ["conjectures", "initiatives", "scripts", "sim"],
  LONGEST = 24_000;
export const recordTools = () => allTools().filter(t => t.readOnly && !NOT_RECORDS.includes(t.system));

/** What a script has: call for one page, all for every page, print to show something along the way. */
const PRELUDE = `
  const write = JSON.stringify; let shown = 0;
  globalThis.call = (name, args) => host("call", name, args === undefined ? {} : args);
  globalThis.all = (name, args) => { const items = []; let cursor = null; do { const r = globalThis.call(name, { ...args, ...(cursor ? { cursor } : {}) }); if (!r || !r.items) return r; items.push(...r.items); cursor = r.next_cursor || null; } while (cursor); return items; };
  globalThis.print = (...x) => { if (shown++ < 200) host("print", x.map(v => (typeof v === "string" ? v : write(v))).join(" ")); };
  return () => [];`;

function runScript(s: Sim, source: string, caller: Caller): { result: unknown; printed?: string[] } {
  const used = new Set<string>(),
    printed: string[] = [],
    unread = new Map<string, string>();
  const call = (name: string, args: unknown = {}) => {
    const [system, n] = String(name).split("."),
      t = tool(system, n);
    if (!recordTools().includes(t))
      throw new ToolError(`${name} can't be used in a script, which only reads the company's records`, "forbidden");
    const ok = z.object(t.input).safeParse(args);
    if (!ok.success)
      throw new ToolError(`${name}: ${ok.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    if (!used.has(name)) {
      used.add(name);
      const c = {
        t: s.t,
        system,
        name: n,
        caller: calledBy(s, caller),
        args: JSON.stringify(ok.data),
        ...(caller.kind === "helper" && caller.id ? { by: caller.id } : {}),
      };
      s.toolCalls.push(c);
      if (caller.kind === "helper") s.tape?.looked(c);
    }
    const out = t.handler(s, ok.data, caller) as { showing?: string } | undefined;
    if (out?.showing) unread.set(name, out.showing);
    else unread.delete(name);
    return out;
  };
  let code: string;
  try {
    code = transformSync(`exports.main = function () {\n${source}\n};`, { loader: "ts", target: "es2020" }).code;
  } catch (e) {
    throw new ToolError(`it doesn't compile: ${(e as Error).message.slice(0, 600)}`, "compile_error");
  }
  const dice = s.rng(`script:${s.t}:${hash32(source)}`),
    box = new Sandbox({
      file: "script.js",
      now: () => s.now,
      random: () => dice.next(),
      prelude: PRELUDE,
      host: (what, a) => (what === "print" ? void printed.push(String(a[0])) : call(String(a[0]), a[1])),
    });
  let result: unknown;
  try {
    box.load(code, 1000);
    result = box.call("main", [], 8000);
  } catch (e) {
    throw new ToolError(`it failed: ${(e as Error).message}`.slice(0, 600), "runtime_error");
  }
  // a script that read one page and stopped hears that there was more
  for (const [name, showing] of unread)
    printed.push(`${name}: ${showing} In a script, all(name, args) reads every page.`);
  const text = JSON.stringify(result) + printed.join("\n");
  if (text.length > LONGEST)
    throw new ToolError(
      `that is ${text.length} characters; count, group or pick fields so it comes to under ${LONGEST}`,
      "too_long",
    );
  return { result, ...(printed.length ? { printed } : {}) };
}

defineTool({
  system: "scripts",
  name: "run",
  readOnly: true,
  appCallable: false,
  description: `Run a short piece of TypeScript over the company's records, once, and get back what it returns. Use it to count, compare or join things over the whole period. Write the body of a function: call("system.tool", args) gives one page exactly as the tool does, all("system.tool", args) goes through every page and gives the whole list, print(...) shows something along the way, and return gives the answer. It reads any record you can read and can't change or send anything; nobody sees it. Look at one record first so you know its fields. Example: const jobs = all("fsm.jpm_list_jobs"); const by = {}; for (const j of jobs) by[j.status] = (by[j.status] ?? 0) + 1; return by;`,
  input: { source: z.string().min(10).max(12_000) },
  handler: (s, a, c) => runScript(s, a.source, c),
});
