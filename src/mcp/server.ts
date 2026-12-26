// MCP servers, one per fake product, plus sim control. Served over Streamable HTTP at /mcp/<system>, for any of SYSTEMS below.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { listen } from "../http.js";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { allTools, callTool, ToolError } from "../tools/registry.js";
import "../tools/defs.js";
import "../apps/platform.js";
import { recordTools } from "../agent/run-script.js";
import type { Sim } from "../engine/sim.js";

export const SYSTEMS: Record<string, { title: string; instructions: string }> = {
  fsm: {
    title: "FieldPro FSM (CRM, jobs, dispatch, invoices, pricebook)",
    instructions:
      "Field-service management system of record. Data is entered by busy people: expect duplicate customers, inconsistent phone formats, terse or missing notes.",
  },
  chat: {
    title: "Huddle team chat",
    instructions:
      "Team chat. What you post reaches real (simulated) people, who may reply, comply, grumble, quietly ignore you or push back. You can also talk with someone live.",
  },
  phone: {
    title: "RingLine business phone",
    instructions: "Call logs, voicemail transcripts and texts. Full call transcripts exist only while recording is on.",
  },
  fleet: { title: "Fleetwise telematics", instructions: "Vehicle GPS trips, fault codes and maintenance booking." },
  hr: {
    title: "PayCrew HR & payroll",
    instructions: "Employees, submitted timesheets, PTO, payroll. Timesheets are self-reported.",
  },
  accounting: {
    title: "LedgerBooks accounting",
    instructions: "Books as posted by the office manager, which lag and sometimes miscategorize.",
  },
  reviews: {
    title: "Reviews (Google/Yelp)",
    instructions: "Public reviews. The rating drives how many new customers call.",
  },
  handbook: { title: "Company handbook", instructions: "The company's written pages. Everyone can read them." },
  apps: {
    title: "Company app platform",
    instructions:
      "Write TypeScript that runs for the company: apps people open on their phones, and code that runs by itself when something happens. Code runs for real; crashes are real.",
  },
  conjectures: {
    title: "Conjectures",
    instructions:
      "Your private notebook of what you suspect about the business, the evidence for and against, and what you still don't know. Persists between sessions. Employees can't see it.",
  },
  scripts: {
    title: "Scripts",
    instructions:
      "Run your own read-only code over the company's records, to count or compare across the whole period.",
  },
  initiatives: {
    title: "Recommendations and projects",
    instructions:
      "What you put in front of the owner, and the work they delegate to you. The owner reads each recommendation as one page, with your evidence behind the words it supports, and can ask for changes, turn it down or delegate it. A delegated one becomes a project they follow here. Employees can't see it.",
  },
  sim: {
    title: "Simulation control",
    instructions: "The time, your findings, and when to be woken. Time stands still while you work.",
  },
};

interface ServeOptions {
  /** someone the orchestrator sent to look: only what reads */ helper?: { who: string; id?: string };
}

export function buildServer(sim: Sim, system: string, opts: ServeOptions = {}): McpServer {
  const meta = SYSTEMS[system];
  const server = new McpServer({ name: `plumbsim-${system}`, version: "0.1.0" }, { instructions: meta.instructions });
  for (const t of allTools().filter(
    t => t.system === system && (!opts.helper || t.system === "scripts" || recordTools().includes(t)),
  )) {
    server.registerTool(
      t.name,
      { title: t.name, description: t.description, inputSchema: t.input, annotations: { readOnlyHint: t.readOnly } },
      async (args: unknown) => {
        try {
          const out = await callTool(
            sim,
            system,
            t.name,
            args,
            opts.helper ? { kind: "helper", ...opts.helper } : { kind: "orchestrator" },
          );
          return { content: [{ type: "text" as const, text: JSON.stringify(out) }] };
        } catch (e) {
          const code = e instanceof ToolError ? e.code : "internal_error";
          return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify({ error: code, message: (e as Error).message }) }],
          };
        }
      },
    );
  }
  return server;
}

/** Serve every system at http://127.0.0.1:<port>/mcp/<system>. Returns a close() handle, and the systems the orchestrator has connected to. */
export async function startHttp(
  sim: Sim,
  port: number,
): Promise<{ close: () => Promise<void>; port: number; reached: Set<string> }> {
  const reached = new Set<string>();
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const http = createServer(async (req, res) => {
    const m = req.url?.match(/^\/mcp\/([a-z]+)(?:\/(reviewer|investigator)(?:\/(\w+))?)?/);
    if (!m || !SYSTEMS[m[1]]) {
      res.writeHead(404).end(JSON.stringify({ error: "unknown system", systems: Object.keys(SYSTEMS) }));
      return;
    }
    const sid = req.headers["mcp-session-id"] as string | undefined;
    let tr = sid ? transports.get(sid) : undefined;
    if (!tr) {
      if (!m[2]) reached.add(m[1]);
      tr = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: id => {
          transports.set(id, tr!);
        },
      });
      await buildServer(sim, m[1], { helper: m[2] ? { who: m[2], id: m[3] } : undefined }).connect(tr);
    }
    try {
      await tr.handleRequest(req, res);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500).end(String(e));
    }
  });
  return {
    port: await listen(http, port),
    reached,
    close: () =>
      new Promise(resolve => {
        for (const t of transports.values()) t.close().catch(() => {});
        http.closeAllConnections?.();
        http.close(() => resolve());
      }),
  };
}
