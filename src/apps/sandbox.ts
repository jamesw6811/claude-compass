// Runs the orchestrator's code where it can't reach this program, the files on this computer or the real date. Nothing of ours is
// handed in: everything crosses as text, through one function that its code can't get hold of. What it calls "now" is the
// simulation's, and its random numbers come from the run's seed.
// Node doesn't promise that its vm holds against code written to break out, so on a public server this isn't the only wall:
// each visitor's run is also its own user on the computer, with no key to find (src/demo/sessions.ts).
import vm from "node:vm";

interface Outside {
  file: string; // the name in its error messages
  now: () => string; // e.g. 2027-02-01T08:15
  random: () => number;
  host: (what: string, args: unknown[]) => unknown; // what it may ask us to do; an error thrown here reaches the code as an ordinary Error
  prelude: string; // our own code, run inside first: it has `host` and gives back what turns the arguments of `call` into those of the function it calls
}
export class CodeError extends Error {
  constructor(
    name: string,
    message: string,
    public where = "",
  ) {
    super(message);
    this.name = name;
  }
}

const inside = (prelude: string) => `(function (outside) {
  "use strict";
  const { parse, stringify } = JSON, RealDate = Date, text = String;
  // an error made out here, such as running out of stack on the way, would lead its code to everything we have
  const ask = (what, args) => { try { return outside(what, args); } catch { throw new Error("that couldn't be asked"); } };
  const host = (what, ...args) => { const r = parse(ask(what, stringify(args))); if (r.error) { const e = new Error(r.error.message); e.name = r.error.name; throw e; } return r.value; };
  const now = () => RealDate.parse(host("now"));
  const Clock = new Proxy(RealDate, { construct: (t, a, n) => Reflect.construct(t, a.length ? a : [now()], n), apply: () => new RealDate(now()).toString(), get: (t, k) => (k === "now" ? now : t[k]) });
  RealDate.prototype.constructor = Clock; globalThis.Date = Clock; Math.random = () => host("random");
  globalThis.console = { log() {} }; globalThis.module = { exports: {} }; globalThis.exports = globalThis.module.exports;
  const make = (() => { ${prelude} })();
  // anything can be thrown, and even reading its message can run more of its code, so that is done in here, within the time limit
  const failed = e => { try { return { name: text((e && e.name) || "Error"), message: text(e && e.message !== undefined ? e.message : e), where: text((e && e.stack) || "") }; } catch { return { name: "Error", message: "it failed without saying why", where: "" }; } };
  const mine = () => { const m = globalThis.module.exports; return (m && m.default) || m || {}; };
  let result;
  const ours = (name, f) => Object.defineProperty(globalThis, name, { value: f });
  ours("__load", code => { result = "{}"; try { code(); } catch (e) { result = stringify({ error: failed(e) }); } });
  ours("__has", name => { try { return typeof mine()[name] === "function"; } catch { return false; } });
  ours("__call", (name, args) => {
    result = stringify({ error: { name: "Error", message: "it waits for something that never comes", where: "" } });
    const done = v => { result = stringify({ value: v === undefined ? null : v }); }, broke = e => { result = stringify({ error: failed(e) }); };
    try { const v = mine()[name](...make(...parse(args))); if (v && typeof v.then === "function") v.then(done).catch(broke); else done(v); } catch (e) { broke(e); }
  });
  ours("__result", () => result);
})`;

// a promise in its code that fails with nobody waiting for it is its own business and mustn't end this program; one of ours still does
process.on("unhandledRejection", (e, p) => {
  if (Object.getPrototypeOf(p) === Promise.prototype) throw e;
});

export class Sandbox {
  private context: vm.Context;

  constructor(private o: Outside) {
    // promises settle before a run is over, inside its time limit
    this.context = vm.createContext(Object.create(null) as object, {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate",
    });
    const outside = (what: unknown, args: unknown): string => {
      try {
        if (typeof what !== "string" || typeof args !== "string") throw new Error("only text gets out");
        return JSON.stringify({
          value:
            (what === "now" ? o.now() : what === "random" ? o.random() : o.host(what, JSON.parse(args) as unknown[])) ??
            null,
        });
      } catch (e) {
        return JSON.stringify({ error: { name: (e as Error).name, message: (e as Error).message } });
      }
    };
    Object.setPrototypeOf(outside, null); // no way from it to anything of ours
    (vm.runInContext(inside(o.prelude), this.context, { filename: "inside.js" }) as (f: unknown) => void)(outside);
  }

  private run(code: string, ms: number): unknown {
    return vm.runInContext(code, this.context, { timeout: ms, filename: this.o.file });
  }

  load(code: string, ms: number) {
    if (/\bimport(?:\s|\/\*[^]*?\*\/|\/\/.*\n)*(?:\.\s*\w+\s*)?\(/.test(code))
      throw new CodeError("SyntaxError", "it can't import anything"); // the error an import gives is made out here
    this.run(`__load(function () { ${code}\n});0`, ms);
    this.result();
  }

  has(name: string) {
    return this.run(`__has(${JSON.stringify(name)})`, 100) === true;
  }

  /** Call one of its functions. What comes back is plain data. */
  call(name: string, args: unknown[], ms: number): unknown {
    this.run(`__call(${JSON.stringify(name)}, ${JSON.stringify(JSON.stringify(args))});0`, ms);
    return this.result();
  }

  private result(): unknown {
    const text = this.run("__result()", 100);
    if (typeof text !== "string") throw new CodeError("Error", "it gave back nothing readable");
    const r = JSON.parse(text) as { value?: unknown; error?: { name: string; message: string; where: string } };
    if (r.error) throw new CodeError(String(r.error.name), String(r.error.message), String(r.error.where));
    return r.value;
  }
}
