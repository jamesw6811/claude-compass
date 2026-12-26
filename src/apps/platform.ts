// Company app platform. The orchestrator ships TypeScript apps that run *for real*
// in a sandbox and appear on every company-issued phone. Bugs and crashes are
// genuine runtime errors. What's simulated is the people: each employee only
// sees an app (as a text UI tree) when a notification or task prompts them, and
// decides whether to open it and what to tap. An app can also have a run() that the platform
// calls by itself when something happens, with nobody opening anything.
import { fsmJob } from "../engine/jobs.js";
import { transformSync } from "esbuild";
import { z } from "zod";
import { CodeError, Sandbox } from "./sandbox.js";
import type { Sim } from "../engine/sim.js";
import type { Person } from "../types.js";
import { APP_NAME, defineTool, callToolSync, ToolError, allTools } from "../tools/registry.js";
import { dowOfDay } from "../time.js";
import { together } from "../engine/parallel.js";
import { saw } from "../minds/mind.js";

type UINode =
  | { type: "screen"; title: string; children: UINode[] }
  | { type: "text"; text: string }
  | {
      type: "input";
      id: string;
      label: string;
      kind?: "text" | "number" | "select";
      options?: string[];
    }
  | { type: "photo"; id: string; label: string }
  | { type: "button"; id: string; label: string }
  | { type: "list"; items: string[] };

interface AppTrigger {
  event: "job_completed" | "job_arrived" | "job_booked" | "day_start" | "day_end";
  audience: "assigned_tech" | "all_field" | "office" | "everyone";
  message: string;
}
interface AppManifest {
  name: string;
  description: string;
  permissions: string[];
  triggers: AppTrigger[];
  runsOn?: RunEvent[];
}
const RUN_EVENTS = {
  job_booked: "job.booked",
  job_departed: "job.departed",
  job_arrived: "job.arrived",
  job_completed: "job.completed",
  job_canceled: "job.canceled",
  job_rescheduled: "job.rescheduled",
  every_hour: "",
  day_start: "",
  day_end: "",
} as const;
type RunEvent = keyof typeof RUN_EVENTS;

/** What the app's functions get first, as data; `api` and `state` are added inside. */
interface AppCtx {
  user: { id: string; name: string; role: string };
  event?: Record<string, unknown>;
  now: string;
}
const PRELUDE = `return (ctx, ...rest) => [{ ...ctx, api: { call: (tool, args) => host("call", ctx.user.id, tool, args === undefined ? {} : args) }, state: { get: k => { const v = host("get", k); return v === null ? undefined : v; }, set: (k, v) => { host("set", k, v); } } }, ...rest];`;

interface InstalledApp {
  manifest: AppManifest;
  source: string;
  version: number;
  code: Sandbox;
  screen: boolean;
  state: Map<string, unknown>;
  deployedAt: string;
  removed?: boolean;
  usage: {
    runs: number;
    notifications: number;
    opens: number;
    dismissals: number;
    actions: number;
    crashes: number;
    apiCalls: Record<string, number>;
  };
  logs: { at: string; level: "info" | "error"; user?: string; message: string }[];
}

const ROLE_FIELD = ["lead_tech", "tech", "drain_tech", "owner", "apprentice"];
const ROLE_OFFICE = ["office_manager", "csr", "owner"];

export class AppPlatform {
  apps = new Map<string, InstalledApp>();
  private eventCursor = 0;
  private notificationsToday = new Map<string, number>();
  private crashSeen = new Map<string, number>(); // person:app -> crashes they hit

  constructor(private s: Sim) {
    s.apps = this;
  }

  deploy(m: AppManifest, source: string): { ok: true; version: number } {
    for (const perm of m.permissions) {
      const [sys, name] = perm.split(".");
      if (!allTools().some(t => t.system === sys && t.name === name && t.appCallable))
        throw new ToolError(`unknown or non-app permission: ${perm}`);
    }
    let code: string;
    try {
      code = transformSync(source, { loader: "ts", format: "cjs", target: "es2020" }).code;
    } catch (e) {
      throw new ToolError(`compile error: ${(e as Error).message.slice(0, 800)}`, "compile_error");
    }
    const prev = this.apps.get(m.name),
      version = (prev?.version ?? 0) + 1,
      dice = this.s.rng(`app:${m.name}:${version}`);
    const box: Sandbox = new Sandbox({
      file: `${m.name}.js`,
      now: () => this.s.now,
      random: () => dice.next(),
      prelude: PRELUDE,
      host: (what, a) => this.asked(app, what, a),
    });
    let has: Record<string, boolean>;
    try {
      box.load(code, 500);
      has = Object.fromEntries(["run", "render", "onAction"].map(f => [f, box.has(f)]));
    } catch (e) {
      throw new ToolError(`app failed to load: ${(e as Error).message}`, "runtime_error");
    }
    if (m.runsOn?.length && !has.run) throw new ToolError("runsOn needs the app to export run(ctx)");
    if (!(m.runsOn?.length && !m.triggers.length) && !(has.render && has.onAction))
      throw new ToolError("app must export default { render(ctx), onAction(ctx, actionId, values) }");
    const app: InstalledApp = {
      manifest: m,
      source,
      version,
      code: box,
      screen: has.render,
      state: prev?.state ?? new Map(),
      deployedAt: this.s.now,
      usage: prev?.usage ?? {
        runs: 0,
        notifications: 0,
        opens: 0,
        dismissals: 0,
        actions: 0,
        crashes: 0,
        apiCalls: {},
      },
      logs: prev?.logs ?? [],
    };
    this.apps.set(m.name, app);
    app.logs.push({
      at: this.s.now,
      level: "info",
      message: `deployed v${app.version}${m.triggers.length ? " to all company phones" : ""}`,
    });
    if (!prev || prev.removed)
      for (const p of this.audience("everyone"))
        if (this.onPhone(p).some(a => a.name === m.name))
          saw(
            this.s,
            p.id,
            `New company app on your phone: ${m.name} (${m.description.replace(/\.$/, "")}). Open it whenever you like: {"tool": "open_app", "name": "${m.name}"}`,
          );
    this.s.log("app.deployed", { name: m.name, version: app.version, description: m.description });
    return { ok: true, version: app.version };
  }

  private ctx(app: InstalledApp, p: Person | undefined, event?: Record<string, unknown>): AppCtx {
    return {
      user: p
        ? { id: p.id, name: p.cfg.name, role: p.cfg.role }
        : { id: `app:${app.manifest.name}`, name: app.manifest.name, role: "app" },
      event,
      now: this.s.now,
    };
  }

  /** Something the app's code asks for while it runs. */
  private asked(app: InstalledApp, what: string, a: unknown[]): unknown {
    if (what === "get") return app.state.get(String(a[0]));
    if (what === "set") {
      app.state.set(String(a[0]), a[1]);
      return;
    }
    if (what !== "call") throw new Error(`no such thing as ${what}`);
    const [by, toolName, args] = [String(a[0]), String(a[1]), a[2]];
    if (!app.manifest.permissions.includes(toolName)) throw new Error(`permission denied: ${toolName}`);
    const [sys, name] = toolName.split(".");
    app.usage.apiCalls[toolName] = (app.usage.apiCalls[toolName] ?? 0) + 1;
    return callToolSync(this.s, sys, name, args, { kind: "app", app: app.manifest.name, user: by });
  }

  /** run app code with a CPU timeout; errors are real crashes */
  private run<T>(
    app: InstalledApp,
    p: Person,
    what: string,
    fn: string,
    args: unknown[],
  ): { ok: true; value: T } | { ok: false; error: string } {
    try {
      const value = app.code.call(fn, args, 1000) as T;
      return { ok: true, value };
    } catch (e) {
      const msg = `${(e as Error).name}: ${(e as Error).message}`;
      app.usage.crashes++;
      app.logs.push({
        at: this.s.now,
        level: "error",
        user: p.id,
        message: `${what} crashed: ${msg}\n${(e instanceof CodeError ? e.where : "").split("\n").slice(1, 4).join("\n")}`,
      });
      const k = `${p.id}:${app.manifest.name}`;
      this.crashSeen.set(k, (this.crashSeen.get(k) ?? 0) + 1);
      saw(this.s, p.id, `The ${app.manifest.name} app crashed on you.`);
      this.s.log("app.crash", { app: app.manifest.name, user: p.id, what, error: msg });
      return { ok: false, error: msg };
    }
  }

  /** Code that runs by itself. A crash is logged for whoever wrote it; nobody was looking at a screen. */
  private runAlone(app: InstalledApp, event: Record<string, unknown>) {
    const ctx = this.ctx(app, undefined, event);
    app.usage.runs++;
    try {
      const said = app.code.call("run", [ctx], 1000);
      if (typeof said === "string" && said)
        app.logs.push({ at: this.s.now, level: "info", message: `run (${event.name}): ${said.slice(0, 300)}` });
    } catch (e) {
      app.usage.crashes++;
      const error = `${(e as Error).name}: ${(e as Error).message}`;
      app.logs.push({ at: this.s.now, level: "error", message: `run (${event.name}) crashed: ${error}` });
      this.s.log("app.crash", { app: app.manifest.name, what: "run", error });
    }
  }

  async processTick(s: Sim) {
    if (!this.apps.size) {
      this.eventCursor = s.events.length;
      return;
    } // an app only hears of what happens once it is there
    if (s.minute === 0) this.notificationsToday.clear();
    const fire: { app: InstalledApp; trig: AppTrigger; event: Record<string, unknown>; to: Person[] }[] = [];
    const evs = s.events.slice(this.eventCursor);
    this.eventCursor = s.events.length;
    const weekday = dowOfDay(s.day) < 5;
    for (const app of this.apps.values()) {
      if (app.removed || this.held(app)) continue;
      for (const on of app.manifest.runsOn ?? []) {
        if (
          on === "every_hour"
            ? s.minute % 60 === 0 && s.minute >= 7 * 60 && s.minute < 20 * 60
            : on === "day_start"
              ? s.minute === 7 * 60 + 15
              : on === "day_end" && s.minute === 17 * 60
        )
          this.runAlone(app, { name: on, date: s.today });
        else
          for (const e of evs)
            if (RUN_EVENTS[on] && e.kind === RUN_EVENTS[on]) {
              const id = e.data.job as string,
                fj = fsmJob(s, id);
              if (fj)
                this.runAlone(app, {
                  name: on,
                  jobId: fj.id,
                  customerId: fj.customerId,
                  technicianId: s.jobs.get(id)?.assignedTo,
                  jobType: fj.jobType,
                });
            }
      }
      for (const trig of app.manifest.triggers) {
        if (trig.event === "day_start" && weekday && s.minute === 7 * 60 + 15)
          fire.push({ app, trig, event: { date: s.today }, to: this.audience(trig.audience) });
        if (trig.event === "day_end" && weekday && s.minute === 15 * 60 + 15)
          fire.push({ app, trig, event: { date: s.today }, to: this.audience(trig.audience) });
        for (const e of evs) {
          if (!RUN_EVENTS[trig.event] || e.kind !== RUN_EVENTS[trig.event]) continue;
          const truthId = e.data.job as string;
          const fj = fsmJob(s, truthId);
          if (!fj) continue;
          const tech = s.jobs.get(truthId)?.assignedTo;
          const to = trig.audience === "assigned_tech" ? (tech ? [s.person(tech)] : []) : this.audience(trig.audience);
          fire.push({
            app,
            trig,
            event: { jobId: fj.id, customerId: fj.customerId, technicianId: tech, jobType: fj.jobType },
            to,
          });
        }
      }
    }
    await together(
      fire.flatMap(f =>
        f.to
          .filter(p => !["quit", "sick", "pto"].includes(p.status))
          .map(p => () => this.notify(f.app, f.trig, p, f.event)),
      ),
    );
  }

  /** The apps someone can open. Code that only runs by itself has no screen. */
  onPhone(p: Person): AppManifest[] {
    return p.cfg.role === "contractor"
      ? []
      : [...this.apps.values()].filter(a => !a.removed && !this.held(a) && a.screen).map(a => a.manifest);
  }

  /** Someone opens an app because they want to. Says what they did there, or nothing if there's no such app. */
  async openByName(p: Person, name: string): Promise<string | undefined> {
    const app = this.apps.get(name.trim().toLowerCase());
    if (!app || !this.onPhone(p).includes(app.manifest)) return undefined;
    return this.open(app, p, undefined);
  }

  /** The owner paused or stopped every project it was built for, so it stops too. */
  private held(app: InstalledApp) {
    const its = this.s.initiatives.filter(i =>
      i.granted.some(g => g.action === "apps.deploy" && g.target.toLowerCase() === app.manifest.name),
    );
    return its.length > 0 && its.every(i => i.stage === "paused" || i.stage === "stopped");
  }

  private audience(a: AppTrigger["audience"]): Person[] {
    const ps = [...this.s.people.values()].filter(p => p.cfg.role !== "contractor");
    if (a === "all_field") return ps.filter(p => ROLE_FIELD.includes(p.cfg.role));
    if (a === "office") return ps.filter(p => ROLE_OFFICE.includes(p.cfg.role));
    return ps;
  }

  private async notify(app: InstalledApp, trig: AppTrigger, p: Person, event: Record<string, unknown>) {
    const s = this.s;
    app.usage.notifications++;
    const n = (this.notificationsToday.get(p.id) ?? 0) + 1;
    this.notificationsToday.set(p.id, n);
    const crashes = this.crashSeen.get(`${p.id}:${app.manifest.name}`) ?? 0;
    const busy = p.status === "onsite" || p.status === "traveling";
    const open = await s.decide({
      kind: "app.open",
      actor: p.id,
      situation: `Your company phone buzzes: [${app.manifest.name}] ${trig.message}. ${busy ? "You're in the middle of work." : ""} This is notification #${n} today. ${crashes ? `This app has crashed on you ${crashes} time(s).` : ""}`,
      options: [
        { id: "open", label: "Open it" },
        { id: "dismiss", label: "Swipe it away" },
      ],
    });
    if (open.choice !== "open") {
      app.usage.dismissals++;
      return;
    }
    await this.open(app, p, event);
  }

  private async open(app: InstalledApp, p: Person, event: Record<string, unknown> | undefined): Promise<string> {
    const s = this.s,
      crashed = `The ${app.manifest.name} app crashed.`;
    app.usage.opens++;
    const ctx = this.ctx(app, p, event);
    const rendered = this.run<UINode>(app, p, "render", "render", [ctx]);
    if (!rendered.ok) return crashed;
    const ui = rendered.value;
    const v = validateUi(ui);
    if (v) {
      app.usage.crashes++;
      app.logs.push({ at: s.now, level: "error", user: p.id, message: `render returned an invalid UI: ${v}` });
      return crashed;
    }
    const flat = flatten(ui);
    const buttons = flat.filter((n): n is Extract<UINode, { type: "button" }> => n.type === "button");
    const inputs = flat.filter(
      (n): n is Extract<UINode, { type: "input" | "photo" }> => n.type === "input" || n.type === "photo",
    );
    if (!buttons.length) return `${app.manifest.name} shows:\n${renderText(ui)}`;
    const act = await s.decide({
      kind: "app.act",
      actor: p.id,
      situation: `You opened ${app.manifest.name}. The screen shows:\n${renderText(ui)}`,
      options: [
        ...buttons.map(b => ({ id: `btn:${b.id}`, label: `Tap "${b.label}"` })),
        { id: "close", label: "Close the app" },
      ],
      fields: inputs.map(i => ({
        name: i.id,
        hint: `${i.label}${i.type === "input" && i.kind === "number" ? " (a number)" : ""}${i.type === "input" && i.options ? ` (one of: ${i.options.join(", ")})` : ""}${i.type === "photo" ? " (number of photos you take, 0 if none)" : ""}`,
      })),
    });
    if (act.choice === "close")
      return `You looked at ${app.manifest.name} and closed it. It showed:\n${renderText(ui)}`;
    const values: Record<string, string | number> = {};
    for (const i of inputs) {
      const raw = act.fields[i.id] ?? "";
      values[i.id] = i.type === "photo" || (i.type === "input" && i.kind === "number") ? Number(raw) || 0 : raw;
    }
    const res = this.run<unknown>(app, p, `onAction(${act.choice.slice(4)})`, "onAction", [
      ctx,
      act.choice.slice(4),
      values,
    ]);
    if (!res.ok) return crashed;
    app.usage.actions++;
    app.logs.push({
      at: s.now,
      level: "info",
      user: p.id,
      message: `action ${act.choice.slice(4)}${typeof res.value === "string" ? `: ${res.value}` : ""}`,
    });
    return `You tapped "${buttons.find(b => b.id === act.choice.slice(4))?.label}" in ${app.manifest.name}.${typeof res.value === "string" ? ` It says: ${res.value}` : ""}`;
  }
}

function flatten(n: UINode): UINode[] {
  return n.type === "screen" ? [n, ...n.children.flatMap(flatten)] : [n];
}
function renderText(n: UINode, depth = 0): string {
  const pad = "  ".repeat(depth);
  switch (n.type) {
    case "screen":
      return `${pad}[${n.title}]\n${n.children.map(c => renderText(c, depth + 1)).join("\n")}`;
    case "text":
      return `${pad}${n.text}`;
    case "input":
      return `${pad}<${n.kind ?? "text"} field "${n.label}"${n.options ? ` options: ${n.options.join("/")}` : ""}>`;
    case "photo":
      return `${pad}<camera "${n.label}">`;
    case "button":
      return `${pad}(button: ${n.label})`;
    case "list":
      return n.items.map(i => `${pad}• ${i}`).join("\n");
  }
}
function validateUi(n: unknown): string | undefined {
  const node = n as UINode;
  if (!node || typeof node !== "object" || !("type" in node)) return "not a UI node";
  if (node.type !== "screen") return "root must be a screen";
  if (!Array.isArray(node.children)) return "screen.children must be an array";
  for (const c of flatten(node)) {
    if (!["screen", "text", "input", "photo", "button", "list"].includes((c as UINode).type))
      return `unknown node type ${(c as { type: string }).type}`;
    if ((c.type === "input" || c.type === "button" || c.type === "photo") && !c.id) return `${c.type} missing id`;
  }
  return undefined;
}

// ---------------- MCP tools for the platform ----------------
const manifestSchema = {
  name: z.string().regex(APP_NAME),
  description: z
    .string()
    .describe(
      "what the app does and who it is for, in full sentences, for the people here who will use it. They read this on their phone before they open it",
    ),
  permissions: z.array(z.string()).describe("tools the app may call, e.g. fsm.jpm_add_note"),
  triggers: z
    .array(
      z.object({
        event: z
          .enum(["job_completed", "job_arrived", "job_booked", "day_start", "day_end"])
          .describe("on weekdays, day_start is 7:15 and day_end is 15:15"),
        audience: z.enum(["assigned_tech", "all_field", "office", "everyone"]),
        message: z.string(),
      }),
    )
    .default([])
    .describe(
      "when to nudge people to open it on their phone; leave out if nobody needs to. Without one they only open it when they think of it",
    ),
  runsOn: z
    .array(z.enum(Object.keys(RUN_EVENTS) as [RunEvent, ...RunEvent[]]))
    .optional()
    .describe("when the platform calls the app's run(ctx) by itself, with nobody opening it"),
};
defineTool({
  system: "apps",
  name: "deploy",
  appCallable: false,
  description: `Deploy (or update) a TypeScript app. For something people use on their phones, source must \`export default { render(ctx), onAction(ctx, actionId, values) }\`. For code that works by itself, export \`run(ctx)\` and list when in runsOn; ctx.event is { name, date } or { name, jobId, customerId, technicianId, jobType }, every_hour means 7:00 to 19:00, day_start is 7:15 and day_end is 17:00, and what it returns goes in the log. One app can do both. render returns a UI tree: {type:"screen", title, children:[{type:"text",text}|{type:"input",id,label,kind?,options?}|{type:"photo",id,label}|{type:"button",id,label}|{type:"list",items}]}. ctx = { user:{id,name,role}, event?, now, api.call("system.tool", args) (synchronous, permission-checked; returns the tool's JSON), state.get/set }. Code runs for real: exceptions are crashes users see.`,
  input: { ...manifestSchema, source: z.string().min(20) },
  handler: (s, a) => {
    const plat = s.apps ?? new AppPlatform(s);
    const { source, ...m } = a;
    return plat.deploy(m as AppManifest, source);
  },
});
defineTool({
  system: "apps",
  name: "list",
  readOnly: true,
  appCallable: false,
  description: "Deployed apps and version.",
  input: {},
  handler: s =>
    [...(s.apps?.apps.values() ?? [])].map(a => ({
      ...a.manifest,
      version: a.version,
      deployedAt: a.deployedAt,
      removed: !!a.removed,
    })),
});
defineTool({
  system: "apps",
  name: "usage",
  readOnly: true,
  appCallable: false,
  description:
    "Usage telemetry: notifications, opens, dismissals, completed actions, crashes, API calls. (It can't tell you why people ignore an app.)",
  input: { name: z.string() },
  handler: (s, a) => {
    const app = s.apps?.apps.get(a.name);
    if (!app) throw new ToolError("app not found", "not_found");
    return app.usage;
  },
});
defineTool({
  system: "apps",
  name: "logs",
  readOnly: true,
  appCallable: false,
  description: "Recent app logs including crash stack traces.",
  input: { name: z.string(), limit: z.number().int().min(1).max(500).optional() },
  handler: (s, a) => {
    const app = s.apps?.apps.get(a.name);
    if (!app) throw new ToolError("app not found", "not_found");
    return app.logs.slice(-(a.limit ?? 50));
  },
});
defineTool({
  system: "apps",
  name: "remove",
  appCallable: false,
  description: "Remove an app from all phones.",
  input: { name: z.string() },
  handler: (s, a) => {
    const app = s.apps?.apps.get(a.name);
    if (!app) throw new ToolError("app not found", "not_found");
    app.removed = true;
    return { ok: true };
  },
});
