// Checks on the onboarding mockup: what its buttons do, and that each visitor has their own answers.
// Run: npm test
import { whatsThere } from "../src/onboarding/found.js";
import { inBrowser } from "../src/onboarding/in-browser.js";
import { NotNow, RULES, fresh, press } from "../src/onboarding/setup.js";
import { check, finish } from "./harness.js";

const refused = (f: () => unknown) => {
  try {
    f();
    return "";
  } catch (e) {
    return e instanceof NotNow ? e.message : `crashed: ${String(e)}`;
  }
};
const none = () => "";

{
  const s = fresh();
  check("starting needs a connected system", /Connect at least one/.test(refused(() => press(s, "start", {}, none))));
  press(s, "connect", { system: "fsm" }, none);
  check("connecting opens the system's sign-in first", s.systems.fsm === "signing" && !s.found.fsm);
  press(s, "approve_sign_in", { system: "fsm" }, () => "3 jobs");
  check("once approved it says what's there", s.systems.fsm === "on" && s.found.fsm === "3 jobs");
  check(
    "nothing connects without its sign-in",
    /isn't open/.test(refused(() => press(s, "approve_sign_in", { system: "phone" }, none))),
  );
  check(
    "made-up buttons and answers are refused",
    !!refused(() => press(s, "constructor", {}, none)) &&
      !!refused(() => press(s, "change_rule", { rule: "nope", text: "x" }, none)) &&
      !!refused(() => press(s, "add_rule", { text: " " }, none)),
  );
  press(s, "start", {}, none);
  {
    const t = fresh(),
      n = t.rules.length,
      offer = RULES.find(r => !r.usual)!;
    press(t, "add_rule", { text: offer.text }, none);
    press(t, "add_rule", { text: "Leave the big accounts to me." }, none);
    press(t, "change_rule", { rule: "own-1", text: "Leave Halsey to me." }, none);
    press(t, "remove_rule", { rule: t.rules[0].id }, none);
    check(
      "ground rules can be picked, written, reworded and removed",
      t.rules.length === n + 1 &&
        t.rules.some(r => r.id === offer.id) &&
        t.rules.at(-1)!.text === "Leave Halsey to me." &&
        !!refused(() => press(t, "add_rule", { text: offer.text.toUpperCase() }, none)),
    );
  }
  check(
    "nothing changes after the start",
    s.started && !!refused(() => press(s, "remove_rule", { rule: s.rules[0].id }, none)) && s.rules.length > 0,
  );
}
check(
  "counts stop at the day Claude joins",
  whatsThere(
    {
      start: "2027-01-04",
      joined: 100,
      now: 200,
      people: [],
      jobs: [{ t: 50 }, { t: 150 }],
      invoices: [],
      quotes: [{ t: 1 }],
    },
    "fsm",
  ) === "1 job, 0 invoices and 1 quote since January 4",
);

{
  const page = inBrowser({ fsm: "3 jobs" }),
    other = inBrowser({});
  let seen = fresh(),
    others = fresh();
  page.watch(s => (seen = s));
  other.watch(s => (others = s));
  const early = page.send("press", { control: "start" });
  page.send("press", { control: "connect", args: { system: "fsm" } });
  page.send("press", { control: "approve_sign_in", args: { system: "fsm" } });
  page.send("press", { control: "start" });
  check(
    "in the browser the same buttons work without a server, each visitor on their own",
    /Connect at least one/.test(early) && seen.started && seen.found.fsm === "3 jobs" && !others.started,
  );
  page.send("over", {});
  check("and starting over forgets the answers", !seen.started && seen.systems.fsm === "off");
}

finish("setup");
