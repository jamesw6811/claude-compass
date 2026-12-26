// Let people who are deciding at the same simulated moment think at the same time. Each piece
// of work runs until it needs a decision, then waits; all waiting decisions are asked together,
// and the work resumes in a fixed order. Nothing depends on which answer comes back first, so a
// run is still reproducible.
import { AsyncLocalStorage } from "node:async_hooks";

interface Lane {
  ask?: () => Promise<unknown>;
  resume?: (r: PromiseSettledResult<unknown>) => void;
  parked: () => void;
  error?: unknown;
}
const current = new AsyncLocalStorage<Lane>();

export function askTogether<T>(ask: () => Promise<T>): Promise<T> {
  const lane = current.getStore();
  if (!lane) return ask();
  return new Promise((ok, no) => {
    lane.ask = ask;
    lane.resume = r => (r.status === "fulfilled" ? ok(r.value as T) : no(r.reason));
    lane.parked();
  });
}

export async function together(work: (() => Promise<unknown>)[]) {
  if (work.length < 2 || current.getStore()) {
    for (const w of work) await w();
    return;
  }
  const lanes: Lane[] = [];
  for (const w of work) {
    const lane: Lane = { parked: () => {} };
    lanes.push(lane);
    await new Promise<void>(parked => {
      lane.parked = parked;
      void current
        .run(lane, w)
        .catch(e => {
          lane.error = e;
        })
        .then(() => lane.parked());
    });
  }
  for (let waiting = lanes.filter(l => l.ask); waiting.length; waiting = lanes.filter(l => l.ask)) {
    const answers = await Promise.allSettled(waiting.map(l => l.ask!()));
    for (const [i, lane] of waiting.entries())
      await new Promise<void>(parked => {
        lane.parked = parked;
        lane.ask = undefined;
        lane.resume!(answers[i]);
      });
  }
  const failed = lanes.find(l => l.error);
  if (failed) throw failed.error;
}
