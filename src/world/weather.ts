// Daily weather for a Northeast US winter. Temperatures wander from day to day so cold snaps last several days; snow days slow driving; hard freezes drive
// frozen/burst pipe demand.
import { RngFactory } from "../rng.js";

export interface DayWeather {
  day: number;
  lowF: number;
  highF: number;
  snow: boolean;
  hardFreeze: boolean;
}

// No seasons: every month is the same average winter month, so a change over time is never just the calendar.
const MEAN_LOW = 24.7,
  MEAN_HIGH = 42;

export function generateWeather(rf: RngFactory, days: number): DayWeather[] {
  const rng = rf.stream("weather");
  const out: DayWeather[] = [];
  let anomaly = 0;
  for (let d = 0; d < days; d++) {
    anomaly = anomaly * 0.72 + rng.normal(0, 6.5);
    const low = Math.round(MEAN_LOW + anomaly + rng.normal(0, 2));
    const high = Math.round(MEAN_HIGH + anomaly * 0.8 + rng.normal(0, 3));
    const snowP = low < 30 ? 0.11 : 0.02;
    out.push({ day: d, lowF: low, highF: Math.max(high, low + 4), snow: rng.chance(snowP), hardFreeze: low <= 12 });
  }
  return out;
}
