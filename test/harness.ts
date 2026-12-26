// What the tests share: counting checks, a company to try things on, and calling its systems the way the orchestrator does.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sim, type SimOptions } from "../src/engine/sim.js";
import { buildServer, SYSTEMS } from "../src/mcp/server.js";
import { StandIn } from "../src/minds/stand-in.js";

let failures = 0,
  passes = 0;

/** One thing that has to be true. Says so only when it isn't. */
export function check(name: string, ok: boolean, detail = "") {
  if (ok) passes++;
  else {
    failures++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** The last line of every test file. */
export function finish(subject: string): never {
  console.log(`${subject}: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

export const near = (a: number, b: number, tolerance = 1) => Math.abs(a - b) <= tolerance;

/** A company where people just do their jobs. */
export const company = (o: Omit<SimOptions, "voice"> & { voice?: StandIn }) => new Sim({ voice: new StandIn(), ...o });

/** Calls the company's systems through the MCP servers, in memory. */
export class McpHarness {
  clients = new Map<string, Client>();
  errors: { tool: string; message: string }[] = [];

  static async connect(sim: Sim) {
    const h = new McpHarness();
    for (const sys of Object.keys(SYSTEMS)) {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await buildServer(sim, sys).connect(a);
      const c = new Client({ name: "test", version: "0.1.0" });
      await c.connect(b);
      h.clients.set(sys, c);
    }
    return h;
  }

  async call<T = any>(sys: string, name: string, args: Record<string, unknown> = {}): Promise<T> {
    const res = (await this.clients.get(sys)!.callTool({ name, arguments: args })) as {
      content: { type: string; text: string }[];
      isError?: boolean;
    };
    const text = res.content[0]?.text ?? "null";
    if (res.isError) {
      this.errors.push({ tool: `${sys}.${name}`, message: text });
      throw new Error(`${sys}.${name}: ${text}`);
    }
    return JSON.parse(text) as T;
  }

  async listTools() {
    const out: Record<string, string[]> = {};
    for (const [k, c] of this.clients) out[k] = (await c.listTools()).tools.map(t => t.name);
    return out;
  }

  async all<T>(sys: string, name: string, args: Record<string, unknown> = {}): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null | undefined;
    do {
      const r = await this.call<{ items: T[]; next_cursor: string | null }>(sys, name, {
        ...args,
        limit: 500,
        ...(cursor ? { cursor } : {}),
      });
      items.push(...r.items);
      cursor = r.next_cursor;
    } while (cursor);
    return items;
  }
}
