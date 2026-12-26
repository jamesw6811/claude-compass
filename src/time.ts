// Simulated time. One tick = 15 minutes. Tick 0 = Monday 2027-01-04 00:00 local.
export const TICK_MIN = 15;
/** When the orchestrator is woken: on weekdays, and once on a Saturday or Sunday. */
const CHECKINS = { weekday: [7, 12, 15], weekend: [10] };
export const checkinsOn = (day: number) => CHECKINS[dowOfDay(day) < 5 ? "weekday" : "weekend"].map(h => tickAt(day, h));
export const TICKS_PER_DAY = (24 * 60) / TICK_MIN; // 96
export const START_DATE = new Date(Date.UTC(2027, 0, 4)); // a Monday; treated as local wall time
export const DAY_MS = 86_400_000;
export const QUARTER_DAYS = 91; // Jan 4 .. Apr 4 2027 (13 weeks)

export const dayOf = (t: number) => Math.floor(t / TICKS_PER_DAY);
export const minuteOfDay = (t: number) => (t % TICKS_PER_DAY) * TICK_MIN;

/** The office line is open 7:30 to 17:00 on weekdays. */
export const outsideHours = (t: number) => {
  const m = minuteOfDay(t);
  return m < 7 * 60 + 30 || m >= 17 * 60 || dowOfDay(dayOf(t)) >= 5;
};

/** 0 = Monday ... 6 = Sunday */
export const dowOfDay = (day: number) => ((day % 7) + 7) % 7;
export const tickAt = (day: number, hour: number, minute = 0) =>
  day * TICKS_PER_DAY + Math.floor((hour * 60 + minute) / TICK_MIN);
export const minToTicks = (m: number) => Math.max(1, Math.ceil(m / TICK_MIN));

export function dateOfDay(day: number): string {
  return new Date(START_DATE.getTime() + day * DAY_MS).toISOString().slice(0, 10);
}
export const dayOfDate = (iso: string) => Math.round((Date.parse(iso.slice(0, 10)) - START_DATE.getTime()) / DAY_MS);
/** Minutes after midnight, as "HH:MM", and back. */
export const hhmm = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const minutesOf = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
/** The moment a tick begins, "2027-01-04T07:15". */
export const stamp = (t: number) => `${dateOfDay(dayOf(t))}T${hhmm(minuteOfDay(t))}`;
/** A day and a time the way people read one, weekday included. */
export const dayAndTime = (t: number) => `${DOW_NAMES[dowOfDay(dayOf(t))]} ${stamp(t).slice(5, 16).replace("T", " ")}`;
/** "Sat", from a date as the systems write it. */
export const weekday = (date: string) => DOW_NAMES[(new Date(`${date.slice(0, 10)}T12:00Z`).getUTCDay() + 6) % 7];
export function monthOfDay(day: number): number {
  return new Date(START_DATE.getTime() + day * DAY_MS).getUTCMonth(); // 0=Jan
}
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const DOW_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
