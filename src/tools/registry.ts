// One registry of tools per fake product. The MCP servers and the in-sim app
// SDK both call these handlers, so an app the orchestrator built hits exactly the same
// API (and the same bugs) as the orchestrator itself.
import { z } from "zod";
import type { Sim } from "../engine/sim.js";

/** A helper is someone the orchestrator sent to look: it can read, and nothing else. */
export type Caller =
  { kind: "orchestrator" } | { kind: "helper"; who: string; id?: string } | { kind: "app"; app: string; user: string };
interface ToolDef {
  system: string; // one of SYSTEMS in mcp/server.ts
  name: string;
  description: string;
  input: z.ZodRawShape;
  readOnly: boolean;
  appCallable: boolean; // can an in-sim app call it (sync only)
  handler: (s: Sim, args: any, caller: Caller) => unknown | Promise<unknown>;
}

export class ToolError extends Error {
  constructor(
    msg: string,
    public code = "invalid_request",
  ) {
    super(msg);
  }
}

const REG: ToolDef[] = [];
/** Run before each tool the orchestrator calls; throw to refuse. */
export const orchestratorChecks: ((s: Sim, tool: string, args: Record<string, unknown>) => void)[] = [];
/** Run before each tool an app calls; throw to refuse. */
export const appChecks: typeof orchestratorChecks = [];
export function defineTool(
  d: Omit<ToolDef, "appCallable" | "readOnly"> & { readOnly?: boolean; appCallable?: boolean },
) {
  REG.push({ readOnly: false, appCallable: true, ...d });
}
export function allTools(): ToolDef[] {
  return REG;
}
export function tool(system: string, name: string): ToolDef {
  const t = REG.find(x => x.system === system && x.name === name);
  if (!t) throw new ToolError(`unknown tool ${system}.${name}`, "not_found");
  return t;
}

/** Validate and run a tool. Throws ToolError on bad input. */
export async function callTool(s: Sim, system: string, name: string, args: unknown, caller: Caller) {
  const t = tool(system, name);
  const again = caller.kind === "orchestrator" && s.tape?.replaying; // a saved step's arguments aren't checked again, in case they have changed since. Whether the owner allowed it still is
  const parsed = again
    ? { success: true as const, data: (args ?? {}) as Record<string, any> }
    : z.object(t.input).safeParse(args ?? {});
  if (!parsed.success)
    throw new ToolError(
      `invalid arguments for ${system}.${name}: ${parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  if (caller.kind === "helper" && !t.readOnly)
    throw new ToolError(`${system}.${name} changes something, and you can only look`, "forbidden");
  const go = async () => {
    if (caller.kind === "orchestrator")
      for (const check of orchestratorChecks) check(s, `${system}.${name}`, parsed.data);
    const c: Sim["toolCalls"][number] = {
      t: s.t,
      system,
      name,
      caller: calledBy(s, caller),
      args: JSON.stringify(parsed.data),
      chatSeq: s.stores.chat.tsSeq,
      ...(caller.kind === "helper" && caller.id ? { by: caller.id } : {}),
    };
    s.toolCalls.push(c);
    if (caller.kind === "helper") s.tape?.looked(c);
    try {
      return await t.handler(s, parsed.data, caller);
    } catch (e) {
      c.failed = (e as Error).message.slice(0, 200);
      throw e;
    }
  };
  return caller.kind === "orchestrator" && s.tape
    ? await s.tape.run(`${system}.${name}`, t.readOnly, parsed.data, go)
    : await go();
}
export function callToolSync(s: Sim, system: string, name: string, args: unknown, caller: Caller) {
  const t = tool(system, name);
  if (!t.appCallable) throw new ToolError(`${system}.${name} is not available to apps`, "forbidden");
  const parsed = z.object(t.input).safeParse(args ?? {});
  if (!parsed.success)
    throw new ToolError(
      `invalid arguments for ${system}.${name}: ${parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  if (caller.kind === "app") for (const check of appChecks) check(s, `${system}.${name}`, parsed.data);
  const c: Sim["toolCalls"][number] = {
    t: s.t,
    system,
    name,
    caller: calledBy(s, caller),
    args: JSON.stringify(parsed.data),
    chatSeq: s.stores.chat.tsSeq,
  };
  s.toolCalls.push(c);
  let out: unknown;
  try {
    out = t.handler(s, parsed.data, caller);
  } catch (e) {
    c.failed = (e as Error).message.slice(0, 200);
    throw e;
  }
  if (out instanceof Promise)
    throw new ToolError(`${system}.${name} is async and cannot be called from an app`, "forbidden");
  return out;
}

export const APP_NAME = /^[a-z0-9-]{3,40}$/;

/** cursor pagination helper */
/** One page of a list. `show` turns each item on it into what the reader gets. */
export function page<T>(
  items: T[],
  limit = 50,
  cursor?: string,
  order = "oldest first",
  show: (item: T) => object = x => x as object,
) {
  const start = cursor ? Number(cursor) : 0;
  const slice = items.slice(start, start + limit);
  const next = start + limit < items.length ? String(start + limit) : null;
  const n = (x: number) => x.toLocaleString("en-US"),
    showing = `Showing ${n(start + 1)} to ${n(start + slice.length)} of ${n(items.length)}, ${order}.`;
  return {
    ...(next ? { showing: `${showing} For the ones after these, pass next_cursor as cursor.` } : {}),
    items: slice.map(show),
    next_cursor: next,
    total: items.length,
  };
}

export const actorName = (s: Sim, c: Caller) => (c.kind === "app" ? c.user : s.ai);
export const calledBy = (s: Sim, c: Caller) => (c.kind === "app" ? `app:${c.app}` : c.kind === "helper" ? c.who : s.ai);
