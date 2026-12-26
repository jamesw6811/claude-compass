// The company dashboard. Lists recorded runs and replays them; a run still in progress
// updates as it goes.
//   npm run dashboard                       # http://localhost:4700
//   npm run dashboard -- --export runs/x    # one self-contained HTML file
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { arg } from "../args.js";
import { isLocal } from "../http.js";
import { dashboardPage } from "./pages.js";
import { appsOf, liveAgents, savedRuns, trace } from "./activity.js";
const runs = () =>
  (existsSync("runs") ? readdirSync("runs") : [])
    .filter(d => !d.startsWith("test-") && existsSync(`runs/${d}/replay.json`))
    .map(d => ({ id: d, at: statSync(`runs/${d}/replay.json`).mtimeMs }))
    .sort((a, b) => b.at - a.at);

const exportDir = arg("export");
if (exportDir) {
  const data = readFileSync(`${exportDir}/replay.json`, "utf8");
  const out = `${exportDir}/${resolve(exportDir).split("/").pop()}-dashboard.html`;
  const apps = existsSync(`${exportDir}/save/journal.jsonl`) ? appsOf(exportDir) : [];
  writeFileSync(out, dashboardPage(JSON.stringify({ ...JSON.parse(data), apps })));
  console.log(`wrote ${out}`);
} else {
  const port = Number(arg("port") ?? 4700);
  createServer((req, res) => {
    try {
      if (!isLocal(req.headers.host)) return void res.writeHead(403).end("local only");
      const path = (req.url ?? "/").split("?")[0];
      const send = (type: string, body: string | Buffer) =>
        res.writeHead(200, { "content-type": type, "cache-control": "no-store" }).end(body);
      if (path === "/") return send("text/html; charset=utf-8", dashboardPage());
      const seen = /^\/agents\/([^/]+)(?:\/([^/]+))?$/.exec(path),
        watched = seen && savedRuns().find(id => id === decodeURIComponent(seen[1])); // only folders we listed ourselves
      if (seen) {
        const found =
          watched && (seen[2] ? trace(`runs/${watched}`, decodeURIComponent(seen[2])) : liveAgents(`runs/${watched}`));
        return found ? send("application/json", JSON.stringify(found)) : void res.writeHead(404).end("not found");
      }
      const coded = savedRuns().find(id => path === `/apps/${encodeURIComponent(id)}`);
      if (coded) return send("application/json", JSON.stringify(appsOf(`runs/${coded}`)));
      if (path === "/runs") return send("application/json", JSON.stringify(runs()));
      const run = runs().find(r => path === `/run/${encodeURIComponent(r.id)}`); // only folders we listed ourselves
      if (run) return send("application/json", readFileSync(`runs/${run.id}/replay.json`));
      res.writeHead(404).end("not found");
    } catch (e) {
      if (!res.headersSent) res.writeHead(400);
      res.end((e as Error).message);
    }
  }).listen(port, "127.0.0.1", () => console.log(`dashboard: http://localhost:${port}`));
}
