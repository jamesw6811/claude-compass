// The only way from a visitor's session to Claude. A session knows an address on this computer with a long random name in it
// and no key. The key is added here, on the way out. What each answer cost is counted here too, from the tokens Anthropic
// reports, and a request that could go over the limit isn't sent.
import { bodyOf, listen } from "../http.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";

/** Dollars per million tokens: input, kept for 5 minutes, kept for an hour, read again, output. https://platform.claude.com/docs/en/about-claude/pricing */
type Rate = [input: number, write5m: number, write1h: number, read: number, output: number];
const SONNET: Rate = [2, 2.5, 4, 0.1, 10],
  HAIKU: Rate = [0.1, 0.125, 0.2, 0.01, 0.5],
  HAIKU_LONG: Rate = [0.5, 0.625, 1, 0.05, 2.5];
const rate = (model: string, prompt: number): Rate | undefined =>
  /^claude-sonnet-5-6\b/.test(model)
    ? SONNET
    : /^claude-haiku-5-5\b/.test(model)
      ? prompt > 100_000
        ? HAIKU_LONG
        : HAIKU
      : undefined;

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
}
function costOf(model: string, u: Usage): number {
  const read = u.cache_read_input_tokens ?? 0,
    made = u.cache_creation_input_tokens ?? 0,
    hour = u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    fresh = u.input_tokens ?? 0,
    r = rate(model, fresh + read + made);
  if (!r) return 0;
  return (
    (fresh * r[0] + Math.max(0, made - hour) * r[1] + hour * r[2] + read * r[3] + (u.output_tokens ?? 0) * r[4]) / 1e6
  );
}

/** Who pays for a session. `left` is what may still be spent; `spent` is told of every dollar as it goes. */
interface Purse {
  key: string;
  /** sessions that name the same thing here spend from the same money */ shared?: string;
  left: () => number;
  spent: (usd: number) => void;
}
interface ClaudeLine {
  purse: Purse;
  /** for requests on their way, the most they could cost */ held: { usd: number };
  refused: boolean;
}

export class Gateway {
  private lines = new Map<string, ClaudeLine>();

  private server = createServer(
    (q, s) =>
      void this.pass(q, s).catch(() => {
        if (!s.headersSent) say(s, 502, "api_error", "Claude couldn't be reached");
        else s.destroy();
      }),
  );

  private port = 0;
  constructor(private upstream = "https://api.anthropic.com") {}

  async open() {
    this.port = await listen(this.server, 0);
    return this;
  }

  close() {
    this.lines.clear();
    this.server.closeAllConnections();
    this.server.close();
  }

  /** An address for one session. */
  line(purse: Purse) {
    const name = randomBytes(24).toString("hex");
    const together = purse.shared && [...this.lines.values()].find(l => l.purse.shared === purse.shared);
    this.lines.set(name, { purse, held: together ? together.held : { usd: 0 }, refused: false });
    return name;
  }

  urlOf(name: string) {
    return `http://127.0.0.1:${this.port}/${name}`;
  }

  cut(name: string) {
    this.lines.delete(name);
  }

  /** Something was turned away because the money ran out. */
  ranOut(name: string) {
    return !!this.lines.get(name)?.refused;
  }

  private async pass(req: IncomingMessage, res: ServerResponse) {
    const [, name, path] = /^\/([0-9a-f]{48})(\/[^?]*)/.exec(req.url ?? "") ?? [],
      line = name && this.lines.get(name);
    if (!line) return say(res, 404, "not_found_error", "not found");
    if (path === "/api/hello") return void res.writeHead(200).end();
    const counts = path === "/v1/messages/count_tokens";
    if (req.method !== "POST" || !(counts || path === "/v1/messages"))
      return say(res, 404, "not_found_error", "not found");
    const body = await bodyOf(req, 30e6);
    if (!body) return say(res, 413, "request_too_large", "too long");
    let a: { model?: string; max_tokens?: number; inference_geo?: string; speed?: string; tools?: { type?: string }[] };
    try {
      a = JSON.parse(body.toString("utf8"));
    } catch {
      return say(res, 400, "invalid_request_error", "not JSON");
    }
    const model = String(a.model),
      r = rate(model, body.length / 2); // at least two bytes to a token
    if (!r) return say(res, 400, "invalid_request_error", `${model.slice(0, 80)} isn't used here`);
    if (a.speed || a.inference_geo || a.tools?.some(t => /^(web_|code_execution|computer|browser)/.test(t.type ?? "")))
      return say(res, 400, "invalid_request_error", "that isn't used here"); // these have prices of their own
    const most = counts ? 0 : ((body.length / 3) * r[2] + (a.max_tokens ?? 0) * r[4]) / 1e6; // it's text and code, at more than three bytes to a token
    const left = line.purse.left();
    if (most > left || left <= 0) {
      line.refused = true;
      return say(res, 403, "permission_error", "The spending limit is used up.");
    }
    // the others on their way will mostly cost less than they could, so this one may still fit once they're back
    if (most > left - line.held.usd) return say(res, 429, "rate_limit_error", "Waiting for other requests", true);
    line.held.usd += most;
    const stop = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) stop.abort();
    });
    const seen = new Meter();
    let answered = false;
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-api-key": line.purse.key,
        "accept-encoding": "identity",
      };
      for (const [k, v] of Object.entries(req.headers))
        if (
          typeof v === "string" &&
          (/^(anthropic-|x-stainless-|x-app$)/.test(k) || k === "accept" || k === "user-agent")
        )
          headers[k] = v;
      const up = await fetch(`${this.upstream}${path}${/\?beta=true$/.test(req.url!) ? "?beta=true" : ""}`, {
          method: "POST",
          headers,
          body,
          signal: stop.signal,
          redirect: "error",
        }),
        back: Record<string, string> = {};
      answered = !up.ok;
      up.headers.forEach((v, k) => {
        if (/^(content-type|retry-after|request-id|x-should-retry|anthropic-(?!organization).*)$/.test(k)) back[k] = v;
      });
      res.writeHead(up.status, back);
      res.flushHeaders();
      if (up.body)
        for await (const c of up.body) {
          answered = true;
          if (up.ok && !counts) seen.hear(c);
          if (!res.write(c))
            await new Promise<void>(go => {
              res.once("drain", go);
              res.once("close", go);
            });
        }
      res.end();
    } finally {
      line.held.usd -= most;
      // broken off before a word came back: what was asked has been read all the same
      const unheard = stop.signal.aborted && !answered && !counts,
        usd = unheard ? ((body.length / 4) * r[0]) / 1e6 : costOf(model, seen.usage());
      if (usd > 0) line.purse.spent(usd);
    }
  }
}
const say = (res: ServerResponse, code: number, type: string, message: string, again = false) =>
  void res
    .writeHead(code, { "content-type": "application/json", "x-should-retry": String(again) })
    .end(JSON.stringify({ type: "error", error: { type, message } }));

/** Reads what an answer used while it goes by, whether it comes in pieces or whole. */
class Meter {
  private text = "";
  private u: Usage = {};
  private said = 0;
  private over = false;
  private decoder = new TextDecoder();

  hear(c: Uint8Array) {
    this.text += this.decoder.decode(c, { stream: true });
    if (/^\s*\{/.test(this.text)) return; // whole
    for (let i; (i = this.text.indexOf("\n")) >= 0; this.text = this.text.slice(i + 1)) {
      const l = this.text.slice(0, i);
      if (!l.startsWith("data:")) continue;
      let e: { type?: string; usage?: Usage; message?: { usage?: Usage } };
      try {
        e = JSON.parse(l.slice(5));
      } catch {
        continue;
      }
      if (e.type === "message_start") this.u = { ...e.message?.usage };
      else if (e.type === "message_delta") this.u = { ...this.u, ...known(e.usage) };
      else if (e.type === "message_stop") this.over = true;
      else this.said += l.length;
    }
  }

  /** One that was broken off has been paid for as far as it got, which is guessed from how much of it came. */
  usage(): Usage {
    if (/^\s*\{/.test(this.text))
      try {
        return (JSON.parse(this.text) as { usage?: Usage }).usage ?? {};
      } catch {
        return {};
      }
    return this.over
      ? this.u
      : { ...this.u, output_tokens: Math.max(this.u.output_tokens ?? 0, Math.ceil(this.said / 20)) };
  }
}
const known = (u: Usage = {}) => Object.fromEntries(Object.entries(u).filter(([, v]) => v !== null && v !== undefined));
