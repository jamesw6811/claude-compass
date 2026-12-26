// What every page uses. The pages have this text put into them (see pages.ts), so these are plain globals.
const esc = x => String(x ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
/** Draw only what changed, so that scrolling, focus and open lists stay as they are. */
const put = (el, html) => {
  if (!el || el.dataset.h === html) return;
  el.dataset.h = html;
  el.innerHTML = html;
};
const usd = n => (n < 0 ? "−$" : "$") + Math.abs(Math.round(n)).toLocaleString("en-US");
const dateText = (iso, form) =>
  new Date(`${iso.slice(0, 10)}T12:00Z`).toLocaleDateString("en-US", { ...form, timeZone: "UTC" });
const shortDate = iso => dateText(iso, { month: "short", day: "numeric" });
const longDate = iso => dateText(iso, { weekday: "long", month: "long", day: "numeric" });
/** "2027-01-20T16:30" -> "4:30 pm" */
const timeOf = iso => {
  const h = +iso.slice(11, 13);
  return `${h % 12 || 12}:${iso.slice(14, 16)} ${h < 12 ? "am" : "pm"}`;
};
