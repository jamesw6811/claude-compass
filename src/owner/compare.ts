// What has gone differently since a person took over as Frank, next to the recorded run up to the same moment. Read from
// the two recordings, so it asks Claude nothing.
interface Entry {
  at: string;
  by: string;
  kind: string;
  text: string;
}
interface Desk {
  id: string;
  title?: string;
  stage: string;
  log: Entry[];
  asks?: { answer?: string; closed?: string }[];
  result?: { at: string; text: string };
  update?: { at: string; text: string };
}
interface Replay {
  now: number;
  start: string;
  desk?: { t: number; id: string; state: unknown }[];
  phone: { t: number; dir: string; intent?: string; disposition: string }[];
  jobs: { done?: number }[];
  invoices: { t: number; total: number }[];
}

interface Side {
  answers: string[];
  stage: string;
  news?: string;
}
export interface SideBySide {
  from: string;
  to: string;
  /** the recording stops before the moment they have reached */ recordedTo?: string;
  changed: { id: string; title: string; mine: Side; recorded: Side }[];
  same: number;
  onlyMine: { title: string; stage: string }[];
  onlyRecorded: { title: string; stage: string }[];
  numbers: { what: string; unit?: "dollars"; mine: number; recorded: number }[];
}

const TICK = 15,
  clean = (t: string) => t.replace(/\[([^[\]]+)\]\(\d+\)/g, "$1").trim(),
  titleOf = (i: Desk) => i.title ?? i.id;
const at = (d: Replay, t: number) =>
  new Map((d.desk ?? []).filter(x => x.t < t + TICK).map(x => [x.id, x.state as Desk]));
const asking = (i: Desk) => (i.asks ?? []).some(q => !q.answer && !q.closed);
const stage = (i: Desk) =>
  ({
    proposed: "Waiting for a decision",
    changes_requested: "Being revised",
    active: asking(i) ? "Under way, with a question waiting" : "Under way",
    paused: "Paused",
    done: "Finished",
    declined: "Turned down",
    withdrawn: "Withdrawn by Compass",
    stopped: "Stopped",
  })[i.stage] ?? i.stage;

/** What Frank said about it since the two parted, and the last that came of it. */
function side(i: Desk, before: Desk): Side {
  const since = i.log.slice(before.log.length),
    result = i.result?.text !== before.result?.text ? i.result?.text : undefined,
    news = result ?? since.filter(e => e.by !== "owner").at(-1)?.text;
  return {
    answers: since.filter(e => e.by === "owner").map(e => clean(e.text)),
    stage: stage(i),
    ...(news ? { news: clean(news) } : {}),
  };
}

/** `from` is when they took over, in minutes since the first simulated midnight, like every time in a recording. */
export function compare(mine: Replay, recorded: Replay, from: number): SideBySide {
  const to = mine.now,
    end = Math.min(to, recorded.now),
    iso = (t: number) => new Date(Date.parse(`${mine.start}T00:00Z`) + t * 60_000).toISOString().slice(0, 16);
  const then = at(recorded, from),
    a = at(mine, to),
    b = at(recorded, end),
    both = [...then].flatMap(([id, was]) => {
      const x = a.get(id),
        y = b.get(id);
      return x && y ? [{ id, title: titleOf(was), mine: side(x, was), recorded: side(y, was) }] : [];
    });
  // An answer given in both, or a new recommendation that came up in both, isn't a difference.
  const changed = both
    .filter(r => JSON.stringify(r.mine) !== JSON.stringify(r.recorded))
    .map(r => ({
      ...r,
      mine: { ...r.mine, answers: r.mine.answers.filter(t => !r.recorded.answers.includes(t)) },
      recorded: { ...r.recorded, answers: r.recorded.answers.filter(t => !r.mine.answers.includes(t)) },
    }));
  const only = (m: Map<string, Desk>, other: Map<string, Desk>) =>
    [...m]
      .filter(([id, i]) => !then.has(id) && ![...other].some(([k, o]) => !then.has(k) && titleOf(o) === titleOf(i)))
      .map(([, i]) => ({ title: titleOf(i), stage: stage(i) }));
  const during = (t?: number) => t !== undefined && t > from && t <= end,
    count = (f: (d: Replay) => number) => ({ mine: f(mine), recorded: f(recorded) }),
    missed = (d: Replay) =>
      d.phone.filter(c => during(c.t) && c.dir === "inbound" && c.intent !== "spam" && c.disposition !== "answered")
        .length;
  return {
    from: iso(from),
    to: iso(to),
    ...(end < to ? { recordedTo: iso(end) } : {}),
    changed: changed.sort((x, y) => y.mine.answers.length - x.mine.answers.length),
    same: both.length - changed.length,
    onlyMine: only(a, b),
    onlyRecorded: only(b, a),
    numbers: [
      { what: "Jobs finished", ...count(d => d.jobs.filter(j => during(j.done)).length) },
      { what: "Calls missed", ...count(missed) },
      {
        what: "Amount billed",
        unit: "dollars",
        ...count(d => Math.round(d.invoices.filter(i => during(i.t)).reduce((n, i) => n + i.total, 0))),
      },
    ],
  };
}
