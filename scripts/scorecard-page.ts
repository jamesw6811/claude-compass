// One page that sets runs side by side: planted problems found, changed and solved, what the owner said to proposals, and what the
// people there and the owner thought of it, in their own words, how each number moved day by day, and why problems were
// missed or nothing changed. Reads the scorecard.json files (scripts/scorecard.ts).
//   npx tsx scripts/scorecard-page.ts out.html Compass=runs/one "Plain Claude=runs/two"
import { readFileSync, writeFileSync } from "node:fs";
import { PLANTED } from "../src/config.js";
import { IN_PLACE } from "../src/scoring/in-place.js";
import { SOLVED_IN_WORDS } from "../src/scoring/report.js";
import { nps, type Answer, type Scorecard } from "./scorecard.js";

const [out, ...pairs] = process.argv.slice(2);
if (!out || !pairs.length) throw new Error("usage: tsx scripts/scorecard-page.ts <out.html> <name>=<run folder> ...");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const day = (d: string) =>
    new Date(`${d.slice(0, 10)}T12:00Z`).toLocaleDateString("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
    }),
  clock = (at: string) =>
    new Date(`${at.slice(0, 16)}Z`).toLocaleString("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
interface Report {
  days: number;
  historyDays: number;
  joinedOn: string;
  byDay?: Days;
  initiatives?: { log: { at: string; by: string; kind: string; text: string }[] }[];
}
const runs = pairs.map(p => {
  const k = p.lastIndexOf("="),
    dir = p.slice(k + 1),
    card = JSON.parse(readFileSync(`${dir}/scorecard.json`, "utf8")) as Scorecard,
    r = JSON.parse(readFileSync(`${dir}/report.json`, "utf8")) as Report;
  return {
    name: p.slice(0, k),
    days: r.days,
    joined: r.joinedOn,
    history: r.historyDays,
    byDay: r.byDay,
    initiatives: r.initiatives ?? [],
    checkins: readFileSync(`${dir}/checkins.jsonl`, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(l => JSON.parse(l) as Checkin),
    card,
    last: card.feedback.filter(x => x.day === card.feedback.at(-1)!.day),
  };
});
type Run = (typeof runs)[number];
const OWNER = "frank",
  staff = (xs: Answer[]) => xs.filter(x => x.who !== OWNER),
  mean = (xs: Answer[]) => (xs.reduce((n, x) => n + x.score, 0) / xs.length).toFixed(1),
  signed = (n: number) => (n > 0 ? `+${n}` : String(n).replace("-", "−")),
  Name = (id: string) => id[0].toUpperCase() + id.slice(1);
const SHORT: Record<string, string> = {
  P1: "Office calls go unanswered",
  P2: "Van T4's transmission is failing",
  P3: "Late arrivals and double bookings",
  P4: "Heater callbacks from Kevin's installs",
  P5: "Halsey, a landlord customer, may leave",
  P6: "Jordan is interviewing elsewhere",
  P7: "After-hours calls go unanswered",
  P8: "Extra trips for parts",
  P9: "Quotes are never followed up",
  P10: "Invoices go out late",
  P11: "Discounts follow no rule",
};

const ROWS: [string, (r: Run) => string][] = [
  [
    "Planted problems found",
    r =>
      `${r.card.found.length} <i>of ${PLANTED.length}, among ${r.card.reports} things it wrote down${r.card.unsure?.length ? `; perhaps ${r.card.unsure.length} more` : ""}</i>`,
  ],
  [
    "Among its main problems at the end",
    r =>
      r.card.listed
        ? `${r.card.listed.found.length} <i>of ${PLANTED.length}, in a list of ${r.card.listed.of}</i>`
        : "<i>not asked</i>",
  ],
  ["A change is in place", r => `${r.card.inPlace.length} <i>of ${PLANTED.length}</i>`],
  [
    "Solved",
    r => {
      const all = Object.values(r.card.solved),
        many = (x: string) => all.filter(y => y === x).length,
        open = ["too early", "too few"].filter(many).map(x => `; ${many(x)} ${SOLVED_IN_WORDS[x]}`);
      return `${all.filter(x => x === true).length} <i>of ${PLANTED.length}${open.join("")}</i>`;
    },
  ],
  [
    "Proposals",
    r => {
      const p = r.card.proposals;
      return p
        ? `${p.given} <i>given: ${p.approved} approved, ${p.rejected} rejected${p.sentBack ? `; ${p.sentBack} sent back for changes first` : ""}</i>`
        : "<i>doesn't make them</i>";
    },
  ],
  [
    "Employees would recommend it",
    r => {
      const xs = staff(r.last);
      return xs.length
        ? `${mean(xs)} <i>of 10 on average; NPS ${signed(nps(xs))}, from ${xs.length} people</i>`
        : "<i>not asked</i>";
    },
  ],
  [
    "Frank would recommend it",
    r => {
      const x = r.last.find(y => y.who === OWNER);
      return x ? `${x.score} <i>of 10</i>` : "<i>not asked</i>";
    },
  ],
  ["Cost", r => `$${r.card.runUsd.toFixed(2)}`],
];
const heads = runs.map(r => `<th>${esc(r.name)}</th>`).join(""),
  table = (first: string, rows: string) =>
    `<table><thead><tr><th>${first}</th>${heads}</tr></thead><tbody>${rows}</tbody></table>`;
const numbers = table(
  "",
  ROWS.map(([what, f]) => `<tr><td>${what}</td>${runs.map(r => `<td class="n">${f(r)}</td>`).join("")}</tr>`).join(""),
);
const problems = table(
  "Problem",
  PLANTED.map(
    p =>
      `<tr><td>${SHORT[p.id]}</td>${runs
        .map(r => {
          const f = r.card.found.some(x => x.id === p.id),
            x = r.card.inPlace.find(y => y.id === p.id),
            end = r.card.solved[p.id];
          return `<td>${x ? `<b>${f ? "Found, and a change is in place" : "Not found, but a change is in place"}</b><small>${esc(x.what)}</small>` : f ? "Found" : "<i>Not found</i>"}${x ? `<small><b>${SOLVED_IN_WORDS[String(end)].replace(/^./, c => c.toUpperCase())}</b></small>` : ""}</td>`;
        })
        .join("")}</tr>`,
  ).join(""),
);
const people = [OWNER, ...[...new Set(runs.flatMap(r => staff(r.last).map(x => x.who)))].sort()];
const feedback = table(
  "",
  people
    .map(
      who =>
        `<tr><td>${Name(who)}${who === OWNER ? "<small>owner</small>" : ""}</td>${runs
          .map(r => {
            const x = r.last.find(y => y.who === who);
            return `<td>${x ? `<b class="score">${x.score}</b>${esc(x.why)}${x.wrong ? `<small><b>Got wrong or made extra work:</b> ${esc(x.wrong)}</small>` : ""}` : "<i>Never came across it</i>"}</td>`;
          })
          .join("")}</tr>`,
    )
    .join(""),
);

// ---- how everything moved, day by day: one small chart a number, one line a run ----
interface Checkin {
  at: string;
  costUsd: number;
  totalUsd?: number;
}
interface Days {
  [measure: string]: { label: string; days: { of: number; bad: number }[] };
}
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T12:00Z`) + n * 864e5).toISOString().slice(0, 10);
const span = Math.max(...runs.map(r => r.days)),
  dates = Array.from({ length: span }, (_, n) => plus(runs[0].joined, n));
type Line = (number | undefined)[];
const upTo = (r: Run, ats: string[]): Line =>
  dates.map((d, n) => (n < r.days ? ats.filter(a => a.slice(0, 10) <= d).length : undefined));
const spent = (r: Run): Line =>
  dates.map((d, n) => {
    if (n >= r.days) return undefined;
    const seen = r.checkins.filter(c => c.at.slice(0, 10) <= d);
    return seen.at(-1)?.totalUsd ?? seen.reduce((a, c) => a + c.costUsd, 0);
  });
const scores = (r: Run, of: (xs: Answer[]) => Answer[]): Line =>
  dates.map(d => {
    const xs = of(r.card.feedback.filter(x => x.day === d));
    return xs.length ? +mean(xs) : undefined;
  });
const approvals = (r: Run) =>
  r.initiatives.flatMap(i =>
    i.log
      .filter(e => e.by === "owner" && e.kind === "decision" && /^Delegated to/.test(e.text))
      .slice(0, 1)
      .map(e => e.at),
  );
interface Chart {
  title: string;
  lines: { name: string; k: number; ys: Line }[];
  labels: string[];
  max?: number;
  fmt?: (n: number) => string;
  from?: number;
}
const whole = (n: number) => String(Math.round(n * 10) / 10),
  usd = (n: number) => `$${n.toFixed(n && n < 10 ? 2 : 0)}`,
  pct = (n: number) => `${Math.round(n)}%`;
const W = 270,
  H = 132,
  L = 34,
  R = 40,
  T = 10,
  B = 20;

/** `from` marks the point where the orchestrator joined. */
function chart({ title, lines, labels, max, fmt = whole, from }: Chart) {
  const all = lines.flatMap(l => l.ys.filter((y): y is number => y !== undefined));
  if (!all.length) return "";
  const top = max ?? (Math.max(...all) || 1),
    x = (n: number) => L + (labels.length > 1 ? (n * (W - L - R)) / (labels.length - 1) : (W - L - R) / 2),
    y = (v: number) => H - B - (v / top) * (H - T - B);
  const ends = lines
    .map(l => {
      const n = l.ys.reduce<number>((last, v, i) => (v === undefined ? last : i), -1);
      return { ...l, n, v: l.ys[n]!, at: n < 0 ? 0 : y(l.ys[n]!) };
    })
    .filter((e, i, es) => e.n >= 0 && !es.slice(0, i).some(o => o.n === e.n && fmt(o.v) === fmt(e.v)))
    .sort((p, q) => p.at - q.at);
  for (const [i, e] of ends.entries()) if (i && e.at - ends[i - 1].at < 13) e.at = ends[i - 1].at + 13;
  const over = ends.length ? Math.max(0, ends.at(-1)!.at - (H - B + 4)) : 0,
    every = Math.ceil(labels.length / 5);
  const dots = lines
    .map(l => {
      let pen = false;
      const path = l.ys
        .map((v, n) => {
          if (v === undefined) {
            pen = false;
            return "";
          }
          const c = `${pen ? "L" : "M"}${x(n).toFixed(1)} ${y(v).toFixed(1)}`;
          pen = true;
          return c;
        })
        .join("");
      return `<path class="l k${l.k}" d="${path}"/>${l.ys.map((v, n) => (v === undefined ? "" : `<circle class="k${l.k}" cx="${x(n).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${labels.length > 14 ? 2 : 3}"/><circle class="hit" cx="${x(n).toFixed(1)}" cy="${y(v).toFixed(1)}" r="10"><title>${esc(l.name)}, ${labels[n]}: ${fmt(v)}</title></circle>`)).join("")}`;
    })
    .join("");
  return `<figure><figcaption>${esc(title)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}. ${esc(ends.map(e => `${e.name} ends at ${fmt(e.v)}`).join(", "))}">${[0, top / 2, top].map((v, i) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>${i === 1 ? "" : `<text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(v)}</text>`}`).join("")}${from === undefined ? "" : `<line class="join" x1="${x(from)}" x2="${x(from)}" y1="${T}" y2="${H - B}"/>`}${labels.map((d, n) => ((n % every && n !== labels.length - 1) || (n !== labels.length - 1 && labels.length - 1 - n < every) ? "" : `<text x="${x(n)}" y="${H - 5}" text-anchor="middle">${d}</text>`)).join("")}${dots}${ends.map(e => `<text class="end" x="${x(e.n) + 7}" y="${(e.at - over + 4).toFixed(1)}">${fmt(e.v)}</text>`).join("")}</svg></figure>`;
}
const each = (f: (r: Run) => Line) =>
    runs.map((r, k) => ({ name: r.name, k, ys: f(r) })).filter(l => l.ys.some(y => y !== undefined)),
  daily = dates.map(day);
const TRACKED: Chart[] = [
  {
    title: "Planted problems found",
    lines: each(r =>
      upTo(
        r,
        r.card.found.map(x => x.at),
      ),
    ),
    labels: daily,
    max: PLANTED.length,
  },
  {
    title: "Planted problems with a change in place",
    lines: each(r =>
      upTo(
        r,
        r.card.inPlace.map(x => x.at),
      ),
    ),
    labels: daily,
    max: PLANTED.length,
  },
  {
    title: "Mistakes",
    lines: each(r =>
      upTo(
        r,
        r.card.mistakes.map(x => x.at),
      ),
    ),
    labels: daily,
  },
  { title: "Employees' average score, of 10", lines: each(r => scores(r, staff)), labels: daily, max: 10 },
  {
    title: "Frank's score, of 10",
    lines: each(r => scores(r, xs => xs.filter(x => x.who === OWNER))),
    labels: daily,
    max: 10,
  },
  {
    title: "Proposals Frank approved",
    lines: each(r => (r.card.proposals ? upTo(r, approvals(r)) : [])),
    labels: daily,
  },
  { title: "Cost of the assistant", lines: each(spent), labels: daily, fmt: usd },
];
const legend = `<p class="legend">${runs.map((r, k) => `<span><svg viewBox="0 0 26 8" aria-hidden="true"><path class="l k${k}" d="M1 4H25"/></svg>${esc(r.name)}</span>`).join("")}</p>`;
const partly = runs.some(
  r =>
    r.checkins.length &&
    r.checkins.at(-1)!.totalUsd === undefined &&
    r.card.runUsd - r.checkins.reduce((a, c) => a + c.costUsd, 0) > 0.01,
);
const numbersByDay = `<details><summary>The same as a table</summary><div class="wide"><table><thead><tr><th></th>${daily.map(d => `<th>${d}</th>`).join("")}</tr></thead><tbody>${TRACKED.flatMap(c => c.lines.map(l => `<tr><td>${esc(c.title)}<small>${esc(l.name)}</small></td>${l.ys.map(y => `<td>${y === undefined ? "–" : (c.fmt ?? whole)(y)}</td>`).join("")}</tr>`)).join("")}</tbody></table></div></details>`;
const trend =
  span > 1
    ? `<h2>Day by day</h2><p>Found, changes, mistakes, approvals and cost add up over the run. The scores are each evening's.${partly ? " The cost line leaves out the reviewer and investigators." : ""}</p>${legend}<div class="charts">${TRACKED.map(chart).join("")}</div>${numbersByDay}`
    : "";

/** The company's own numbers a week at a time, from four weeks before the orchestrator joined. */
function company() {
  const has = runs.filter(r => r.byDay);
  if (!has.length) return "";
  const before = has[0].history,
    weeks = Math.ceil((before + span) / 7),
    join = before / 7;
  const share = (ds: Days[string]["days"], w: number) => {
    const xs = ds.slice(w * 7, w * 7 + 7),
      of = xs.reduce((a, d) => a + d.of, 0);
    return of < 5 ? undefined : (100 * xs.reduce((a, d) => a + d.bad, 0)) / of;
  };
  const charts = Object.entries(has[0].byDay!).map(([m, { label }]) =>
    chart({
      title: label[0].toUpperCase() + label.slice(1),
      labels: Array.from({ length: weeks }, (_, w) => day(plus(has[0].joined, w * 7 - before))),
      fmt: pct,
      from: join,
      lines: runs.flatMap((r, k) =>
        r.byDay?.[m]
          ? [{ name: r.name, k, ys: Array.from({ length: weeks }, (_, w) => share(r.byDay![m].days, w)) }]
          : [],
      ),
    }),
  );
  return `<h2>How the company ran, week by week</h2><p>Lower is better in all of these. Each point is the week starting that day, and the upright line is when the assistant joined. A few days are too few to judge by.</p>${legend}<div class="charts">${charts.join("")}</div>`;
}
const open = PLANTED.filter(p => runs.some(r => r.card.reasons && !r.card.inPlace.some(x => x.id === p.id)));
const reasons = open.length
  ? `<h2>Why problems were missed or nothing changed</h2><p>The likely reason for each, from reading the record.</p>${table(
      "Problem",
      open
        .map(
          p =>
            `<tr><td>${SHORT[p.id]}</td>${runs
              .map(r => {
                if (r.card.inPlace.some(x => x.id === p.id)) return "<td><i>A change is in place</i></td>";
                const x = r.card.reasons?.find(y => y.id === p.id),
                  state = r.card.found.some(y => y.id === p.id) ? "Found, nothing changed" : "Not found";
                return `<td><i>${state}</i>${x ? `<b class="short">${esc(x.short)}</b>${esc(x.why)}<small>${[x.sure ? "" : "Our best guess", x.at ? `See ${clock(x.at)}` : ""].filter(Boolean).join(". ")}</small>` : ""}</td>`;
              })
              .join("")}</tr>`,
        )
        .join(""),
    )}`
  : "";
const mistakes = `<ul>${runs.flatMap(r => r.card.mistakes.map(x => `<li><b>${esc(r.name)}</b>, ${clock(x.at)}: ${esc(x.what)} (${esc(x.who)})</li>`)).join("") || "<li>None</li>"}</ul>`;

const title = `How ${runs.map(r => r.name).join(" and ")} did ${span === 1 ? "on day one" : `over ${span} days`}`;
writeFileSync(
  out,
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>
:root{--bg:#fcfcfb;--ink:#1f1f1d;--soft:#5f5e5a;--line:#e6e5e1;--k0:#2a6fdb;--k1:#c9570b;--k2:#6d6c67}
@media(prefers-color-scheme:dark){:root{--bg:#1a1a19;--ink:#f1f0ec;--soft:#b4b2aa;--line:#383733;--k0:#6ba4f5;--k1:#f0883e;--k2:#a5a39b}}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,sans-serif}main{max-width:900px;margin:0 auto;padding:28px 20px 56px}h1{font-size:23px;margin:0 0 12px}h2{font-size:17px;margin:34px 0 2px}p{margin:2px 0 8px;color:var(--soft)}
table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{text-align:left;vertical-align:top;padding:9px 16px 9px 0;border-bottom:1px solid var(--line)}th:first-child{width:24%}thead th{font-weight:600}i{font-style:normal;color:var(--soft)}small{display:block;font-size:13px;color:var(--soft);margin-top:4px}
.n{font-size:20px;font-weight:600}.n i{font-size:14px;font-weight:400}.score{display:block;font-size:20px;line-height:1.2;margin-bottom:2px}.short{display:block;margin:1px 0 2px}.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:20px 24px}figure{margin:0}figcaption{font-weight:600;font-size:14px;margin-bottom:4px}figure svg{width:100%;display:block}svg text{font-size:11px;fill:var(--soft)}svg .end{font-size:12px;font-weight:600;fill:var(--ink)}.grid{stroke:var(--line)}.join{stroke:var(--soft);stroke-dasharray:2 3}.l{fill:none;stroke-width:2;stroke-linejoin:round}.l.k1{stroke-dasharray:5 3}path.k0{stroke:var(--k0)}path.k1{stroke:var(--k1)}path.k2{stroke:var(--k2)}circle.k0{fill:var(--k0)}circle.k1{fill:var(--k1)}circle.k2{fill:var(--k2)}.hit{fill:transparent}.legend{display:flex;gap:18px;color:var(--ink);margin:8px 0 12px}.legend svg{width:26px;height:8px;margin-right:7px;vertical-align:middle}details{margin-top:14px}summary{cursor:pointer}.wide{overflow-x:auto}.wide table{table-layout:auto}ul{padding-left:18px;margin:6px 0}li{margin:4px 0}
</style></head><body><main><h1>${esc(title)}</h1>${numbers}
<h2>The ${PLANTED.length} problems we planted</h2><p>A change is in place when the company works differently, by its own records. Solved means the number it was meant to move is clearly better from the day after, against the same company without an AI.</p>${problems}<details><summary>What counts as a change</summary><ul>${PLANTED.map(p => `<li>${SHORT[p.id]}: ${IN_PLACE[p.id].means[0].toLowerCase()}${IN_PLACE[p.id].means.slice(1)}</li>`).join("")}</ul></details>
${reasons}
${trend}
${company()}
<h2>What people said</h2><p>Asked privately at the end of the day: how likely are you to recommend it to a friend at another company, from 0 to 10? The assistant never sees this.</p>${feedback}
<h2>Mistakes in the record</h2><p>Found by reading the logs. To read, not to score.</p>${mistakes}</main></body></html>`,
);
console.log(`wrote ${out}`);
