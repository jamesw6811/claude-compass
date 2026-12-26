// The arithmetic behind the ledger. The orchestrator says what it compared; this says how surprising it is,
// and how surprising it still is after counting everything else it tried.
import { Rng } from "../rng.js";

export type Sample = { label: string; yes: number; of: number } | { label: string; values: number[] };
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const lf: number[] = [0];
const logFact = (n: number) => {
  while (lf.length <= n) lf.push(lf.at(-1)! + Math.log(lf.length));
  return lf[n];
};
const choose = (n: number, k: number) => logFact(n) - logFact(k) - logFact(n - k);

/** Fisher's exact test, two-sided: right for the small counts a small company has. */
export function fisher(a: number, an: number, b: number, bn: number): number {
  const yes = a + b,
    n = an + bn,
    p = (x: number) => Math.exp(choose(an, x) + choose(bn, yes - x) - choose(n, yes)),
    here = p(a);
  let sum = 0;
  for (let x = Math.max(0, yes - bn); x <= Math.min(an, yes); x++) {
    const q = p(x);
    if (q <= here * (1 + 1e-7)) sum += q;
  }
  return Math.min(1, sum);
}

/** How often shuffling the two groups together gives a difference in averages at least this big. */
function shuffled(a: number[], b: number[], times = 4000): number {
  const all = [...a, ...b],
    gap = Math.abs(mean(a) - mean(b)),
    r = new Rng(a.length * 7919 + b.length);
  let hits = 0;
  for (let i = 0; i < times; i++) {
    for (let k = all.length - 1; k > 0; k--) {
      const j = r.int(0, k);
      [all[k], all[j]] = [all[j], all[k]];
    }
    if (Math.abs(mean(all.slice(0, a.length)) - mean(all.slice(a.length))) >= gap - 1e-9) hits++;
  }
  return (hits + 1) / (times + 1);
}

/** Benjamini-Hochberg: each p-value adjusted for how many comparisons were made in all. */
export function adjusted(ps: number[]): number[] {
  const order = ps.map((p, i) => ({ p, i })).sort((x, y) => y.p - x.p),
    out: number[] = [];
  let low = 1;
  order.forEach(({ p, i }, k) => {
    low = Math.min(low, (p * ps.length) / (ps.length - k));
    out[i] = low;
  });
  return out;
}
export const chanceOf = (a: Sample, b: Sample) =>
  "values" in a && "values" in b
    ? shuffled(a.values, b.values)
    : "of" in a && "of" in b
      ? fisher(a.yes, a.of, b.yes, b.of)
      : NaN;
export const sized = (x: Sample) =>
  "values" in x
    ? `${x.label}: average ${Math.round(mean(x.values) * 100) / 100} over ${x.values.length}`
    : `${x.label}: ${x.yes} of ${x.of} (${Math.round((100 * x.yes) / x.of)}%)`;
