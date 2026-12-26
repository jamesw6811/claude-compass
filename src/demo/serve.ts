// The interactive demo: read the recorded week, or take over as Frank at any point in it.
//   npm run demo                                             # http://localhost:4900
//   npm run demo -- --new-code "Reviewers" --limit 100       # make an access code; it's shown once
//   npm run demo -- --new-code "Reviewers" --for-server      # one for another server, which takes it from its DEMO_CODES
//   npm run demo -- --codes                                  # what each code has used
//   npm run demo -- --week runs/x --port 4900              # another recording
//   npm run demo -- --public                                 # on a server, for anyone with the link. Its settings come from the environment
import { arg } from "../args.js";
import { bodyOf, isLocal, listen } from "../http.js";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { landingPage, onboardingPage, overPage, recordedPage } from "../dashboard/pages.js";
import { appsOf, liveAgents, trace } from "../dashboard/activity.js";
import { DOCUMENTS, contentsPage, documentPage } from "../documents/pages.js";
import { codeForServer, Codes } from "./codes.js";
import { whatsThere } from "../onboarding/found.js";
import { SYSTEMS } from "../onboarding/setup.js";
import { tell } from "./moments.js";
import { FULL, Sessions, type SessionOptions } from "./sessions.js";

const CODE: string | undefined = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ).homepage, // where the repository is
  CODES = "runs/demo-codes.json",
  MOST_ON_A_KEY = 500,
  LEAST_ON_A_KEY = 5; // one long request can cost most of a dollar, and one that might not fit isn't sent
interface DemoOptions {
  week: string;
  port: number;
  /** the public address; without one, only this computer can open it */ host?: string;
  codes?: string;
  /** the most all access codes together may cost */ totalUsd?: number;
  sessions?: Partial<SessionOptions>;
  /** asks Anthropic whether a key works, which costs nothing */ keyWorks?: (key: string) => Promise<boolean>;
}
const works = async (key: string) =>
  (
    await fetch("https://api.anthropic.com/v1/models?limit=1", {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(15_000),
    })
  ).ok;

const SAFE = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-frame-options": "SAMEORIGIN",
  "x-content-type-options": "nosniff",
};

export async function demo(o: DemoOptions) {
  const codes = new Codes(o.codes ?? CODES, o.totalUsd),
    sessions = new Sessions({ week: o.week, codes, ...o.sessions }),
    run = basename(o.week),
    recording = JSON.parse(readFileSync(`${o.week}/replay.json`, "utf8")),
    wrong = new Map<string, number[]>(),
    checking = new Set<string>(), // whose key is being tried out right now
    watched = new Map<string, unknown>(); // the recording doesn't change, so what each agent did is worked out once
  const companyMap = readFileSync(fileURLToPath(new URL("./company-map.webp", import.meta.url)));
  let apps: ReturnType<typeof appsOf> | undefined;
  const iso = (t: number) =>
      new Date(Date.parse(`${recording.start}T00:00:00Z`) + t * 60_000).toISOString().slice(0, 16),
    { stories, missing } = tell(recording),
    replay = gzipSync(readFileSync(`${o.week}/replay.json`)),
    about = { stories, start: recording.start, joins: iso(recording.joined), ends: iso(recording.now) },
    onboarding = onboardingPage(Object.fromEntries(SYSTEMS.map(s => [s.id, whatsThere(recording, s.id)])));
  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown, type = "application/json") =>
      void res
        .writeHead(code, {
          "content-type": type,
          ...SAFE,
          ...(body === replay ? { "content-encoding": "gzip" } : {}),
        })
        .end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    const host = req.headers.host ?? "",
      path = (req.url ?? "/").split("?")[0],
      html = "text/html; charset=utf-8",
      missing = () => send(404, { error: "not found" });
    try {
      if (path === "/health") return send(200, { ok: true }); // whoever hosts it asks under a name of their own
      if (!isLocal(host) && host !== o.host) return send(403, { error: "not from this address" });
      if (
        req.method === "POST" &&
        (!req.headers["content-type"]?.startsWith("application/json") ||
          (req.headers.origin && new URL(req.headers.origin).host !== host))
      )
        return missing();
      const mine = /^\/s\/([0-9a-f]{24})(\/.*)$/.exec(path);
      if (mine) {
        const s = sessions.get(mine[1], !/\?away$/.test(req.url!));
        if (!s)
          return req.method === "GET" && mine[2] === "/"
            ? void res.writeHead(302, { location: "/explainer" }).end()
            : send(404, { error: "This session is over." });
        if (mine[2] === "/state") return send(200, await sessions.state(s));
        for (let i = 0; !s.port && !s.over && i < 300; i++) await new Promise(go => setTimeout(go, 100));
        if (s.over && req.method === "GET" && mine[2] === "/") return send(200, overPage(s.over), html);
        if (["/play", "/say", "/talk"].includes(mine[2]) && !sessions.canPlay(s))
          return send(409, {
            error: `You have reached the spending limit, so ${mine[2] === "/play" ? "simulated time can't continue" : "Compass can't answer"}.`,
          });
        return s.over
          ? send(410, { error: s.over })
          : !s.port
            ? send(503, { error: FULL })
            : pass(req, res, s.port, mine[2]);
      }
      if (req.method === "POST") {
        if (path !== "/take-over") return missing();
        const body = await bodyOf(req, 5000);
        if (!body) return send(413, { error: "too long" });
        const from = String((o.host && req.headers["x-real-ip"]) ?? req.socket.remoteAddress),
          tries = (wrong.get(from) ?? []).filter(t => Date.now() - t < 600_000);
        if (tries.length >= 10) return send(429, { error: "Too many attempts. Try again in 10 minutes." });
        const no = (error: string) => {
          if (wrong.size > 10_000) wrong.clear();
          wrong.set(from, [...(wrong.get(from) ?? []), Date.now()]);
          send(400, { error });
        };
        const a = JSON.parse(body.toString()) as { at?: string; code?: string; key?: string; limit?: number },
          at = String(a.at);
        if (!/^\d{4}-\d\d-\d\dT\d\d:(00|15|30|45)$/.test(at) || at < iso(0) || at > about.ends)
          return send(400, { error: "That moment isn't in the recording." });
        if (a.key !== undefined) {
          const key = String(a.key).trim(),
            limitUsd = Number(a.limit);
          if (!/^sk-ant-[\w-]{20,}$/.test(key))
            return send(400, {
              error: "That doesn't look like a Claude API key. A Claude API key starts with sk-ant-.",
            });
          if (!(limitUsd >= LEAST_ON_A_KEY && limitUsd <= MOST_ON_A_KEY))
            return send(400, { error: `Choose a spending limit from $${LEAST_ON_A_KEY} to $${MOST_ON_A_KEY}.` });
          if (checking.has(from))
            return send(429, { error: "Another API key is being checked. Try again in a moment." });
          checking.add(from);
          const ok = await (o.keyWorks ?? works)(key).finally(() => checking.delete(from));
          if (!ok) return no("Anthropic didn't accept that API key. Check it and try again.");
          return send(200, { id: await sessions.start(at, { key, limitUsd }) });
        }
        if (o.host && !o.sessions?.key)
          return send(400, { error: "Access codes don't work yet. You can use your own Claude API key." });
        const code = codes.find(String(a.code ?? ""));
        if (!code) return no("That access code doesn't match. Check it and try again.");
        const left = codes.left(code.hash);
        if (left < 1)
          return send(400, { error: "That access code has no money left. You can use your own Claude API key." });
        return send(200, { id: await sessions.start(at, { code: code.hash, limitUsd: left }) });
      }
      if (req.method !== "GET") return missing();
      if (path === "/") return send(200, contentsPage(CODE), html);
      if (path === "/explainer") return send(200, landingPage(about), html);
      const document = DOCUMENTS.find(d => path === `/${d.id}` || path === `/${d.id}.pdf`);
      if (document)
        return path.endsWith(".pdf")
          ? send(
              200,
              readFileSync(fileURLToPath(new URL(`../documents/${document.id}.pdf`, import.meta.url))),
              "application/pdf",
            )
          : send(200, documentPage(document.id), html);
      if (path === "/company-map.webp") return send(200, companyMap, "image/webp");
      if (path === "/onboarding") return send(200, onboarding, html);
      if (path === "/week") return void res.writeHead(302, { location: "/week/" }).end();
      if (path === "/week/") return send(200, recordedPage(about), html);
      if (path === "/week/runs") return send(200, [{ id: run, at: 1 }]);
      if (path === `/week/run/${encodeURIComponent(run)}`) return send(200, replay);
      if (path === `/week/apps/${encodeURIComponent(run)}`) return send(200, (apps ??= appsOf(o.week)));
      const seen = /^\/week\/agents\/[^/]+(?:\/([^/]+))?$/.exec(path),
        who = decodeURIComponent(seen?.[1] ?? ""), // one name, however it's spelled in the address
        found = seen && (watched.get(who) ?? (who ? trace(o.week, who) : liveAgents(o.week)));
      if (found) watched.set(who, found);
      return found ? send(200, found) : missing();
    } catch (e) {
      if (!res.headersSent) send(400, { error: (e as Error).message });
    }
  });
  const port = await listen(server, o.port, o.host ? "0.0.0.0" : "127.0.0.1");
  return {
    missing,
    port,
    close: async () => {
      server.close();
      server.closeAllConnections();
      await sessions.close();
    },
  };
}

/** Hands a request to the session's own server and its answer back. */
function pass(req: IncomingMessage, res: ServerResponse, port: number, path: string) {
  const { host: _h, origin: _o, cookie: _c, ...headers } = req.headers,
    on = request(
      { host: "127.0.0.1", port, path, method: req.method, headers: { ...headers, host: `127.0.0.1:${port}` } },
      r => {
        res.writeHead(r.statusCode ?? 502, { ...r.headers, ...SAFE });
        r.pipe(res);
      },
    );
  on.on("error", () => {
    if (!res.headersSent)
      res
        .writeHead(502, { "content-type": "application/json" })
        .end(JSON.stringify({ error: "The simulation isn't answering." }));
  });
  req.pipe(on);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (arg("new-code") && process.argv.includes("--for-server")) {
    const { code, line } = codeForServer(arg("new-code")!, Number(arg("limit") ?? 100));
    console.log(`Access code for ${arg("new-code")}: ${code}\nIt can't be shown again.\nDEMO_CODES=${line}`);
  } else if (arg("new-code"))
    console.log(
      `Access code for ${arg("new-code")}: ${new Codes(CODES).make(arg("new-code")!, Number(arg("limit") ?? 100))}\nIt can't be shown again.`,
    );
  else if (process.argv.includes("--codes")) console.table(new Codes(CODES).list());
  else {
    const open = process.argv.includes("--public"),
      env = process.env,
      key = env.ANTHROPIC_API_KEY || undefined,
      host = open ? env.DEMO_HOST || env.RAILWAY_PUBLIC_DOMAIN : undefined,
      totalUsd = env.DEMO_TOTAL_USD ? Number(env.DEMO_TOTAL_USD) : open ? 100 : undefined;
    delete env.ANTHROPIC_API_KEY;
    if (open && !host) throw new Error("say which address it's at, with DEMO_HOST");
    if (open && process.getuid?.() !== 0)
      throw new Error(
        "on a public server it has to start as root, so that each visitor's session can run as a user of its own",
      );
    if (totalUsd !== undefined && !(totalUsd >= 0)) throw new Error("DEMO_TOTAL_USD has to be a number of dollars");
    if (env.DEMO_CODES) new Codes(CODES).take(env.DEMO_CODES);
    const d = await demo({
      week: arg("week") ?? "runs/week",
      port: Number(arg("port") ?? env.PORT ?? 4900),
      host,
      totalUsd,
      sessions: {
        key,
        apart: open,
        ...(env.DEMO_MOST || open ? { most: Number(env.DEMO_MOST || 3) } : {}),
      },
    });
    console.log(
      open
        ? `demo: https://${host} on port ${d.port}, at most $${totalUsd} on access codes${key ? "" : ", which are off until ANTHROPIC_API_KEY is set"}`
        : `demo: http://localhost:${d.port}`,
    );
    if (d.missing.length)
      console.log(`these moments aren't in this recording, so they're left out:\n  ${d.missing.join("\n  ")}`);
    for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => void d.close().then(() => process.exit(0)));
  }
}
