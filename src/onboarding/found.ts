// What the setup says about each system once it is connected.
interface Records {
  start: string;
  joined?: number;
  now: number;
  people: unknown[];
  [list: string]: unknown;
}

/** What a system holds on the day Compass joins, counted from a run's records. */
export function whatsThere(d: Records, system: string): string {
  const end = d.joined ?? d.now,
    list = (k: string) => ((d[k] ?? []) as { t: number; [k: string]: unknown }[]).filter(x => x.t < end),
    n = (x: number, one: string) => `${x.toLocaleString("en-US")} ${one}${x === 1 ? "" : "s"}`;
  const since = `since ${new Date(`${d.start}T12:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })}`;
  switch (system) {
    case "fsm":
      return `${n(list("jobs").length, "job")}, ${n(list("invoices").length, "invoice")} and ${n(list("quotes").length, "quote")} ${since}`;
    case "chat":
      return `${n(list("chat").filter(m => String(m.channel).startsWith("#") && m.t >= 0).length, "message")} in shared channels ${since}`;
    case "phone":
      return `${n(list("phone").length, "call")} ${since}. Calls aren't recorded, so I can't tell what was said`;
    case "accounting":
      return `${n(list("books").length, "entry").replace("entrys", "entries")} ${since}`;
    case "fleet":
      return `${n(list("trips").length, "trip")} ${since}`;
    case "hr":
      return `${n(d.people.length, "person").replace("persons", "people")}, ${n(list("timesheets").length, "timesheet")} ${since}`;
    case "reviews": {
      const r = list("reviews");
      return r.length
        ? `${n(r.length, "review")}, ${(r.reduce((a, x) => a + Number(x.rating), 0) / r.length).toFixed(1)} stars on average`
        : "No reviews yet";
    }
    default:
      return "";
  }
}
