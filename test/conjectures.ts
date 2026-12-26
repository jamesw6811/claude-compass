// Claude's guesses: evidence, comparisons and review. Also live conversations and van bookings.
// Run: npm test, or this file on its own (nothing here calls Claude)
import { checkReviewed } from "../src/agent/conjectures.js";
import { helperTools, renderConjecture } from "../src/agent/helpers.js";
import { adjusted, fisher } from "../src/agent/stats.js";
import "../src/tools/defs.js";
import { check, company, finish, McpHarness } from "./harness.js";

// ---- conjectures, critic, live conversations, shop bookings ----
{
  const s = company({ seed: 7, days: 5 });
  const h = await McpHarness.connect(s);
  const fails = async (f: Promise<unknown>) => {
    try {
      await f;
      return false;
    } catch {
      return true;
    }
  };
  await s.runUntil(x => x.now >= "2027-01-04T07:00");
  const id = (
    await h.call("conjectures", "propose", {
      statement: "Quotes go cold because nobody calls back",
      confidence: 0.4,
      unknowns: ["who owns it"],
      evidence: [{ direction: "for", what: "9 open quotes, no follow-up", source: "fsm.estimates_list" }],
    })
  ).id;
  check(
    "conjectures: a critique without a reviewer fails cleanly",
    await fails(h.call("conjectures", "critique", { id })),
  );
  let seen = "";
  s.critic = async c => {
    seen = renderConjecture(c);
    return "Sample is thin.";
  };
  await h.call("conjectures", "critique", { id });
  {
    const near = (x: number, y: number) => Math.abs(x - y) < 1e-3;
    check(
      "ledger: the arithmetic matches known answers",
      near(fisher(3, 4, 1, 4), 0.4857) &&
        near(fisher(8, 10, 1, 10), 0.0055) &&
        JSON.stringify(adjusted([0.01, 0.04, 0.03, 0.5]).map(x => Math.round(x * 1e4) / 1e4)) ===
          "[0.04,0.0533,0.0533,0.5]",
    );
    const cmp = (yes: number) =>
      h.call("conjectures", "compare", {
        question: "more recalls than the others?",
        a: { label: "one", yes, of: 20 },
        b: { label: "rest", yes: 4, of: 40 },
      });
    const alone = await cmp(7);
    for (let i = 0; i < 12; i++) await cmp(2);
    const all = await h.call("conjectures", "comparisons", {});
    check(
      "ledger: a difference counts for less the more comparisons there are",
      /stands out/.test(alone.reading) && /not once you count/.test(all[0].reading) && all.length === 13,
      JSON.stringify([alone, all[0]]),
    );
    const ok = (ids?: string[]) => {
      try {
        return checkReviewed(s, ids).length > 0;
      } catch {
        return false;
      }
    };
    const fresh = (await h.call("conjectures", "propose", { statement: "Vans carry too few parts", confidence: 0.4 }))
      .id;
    s.critic = async () => "I couldn't open the records.";
    await h.call("conjectures", "critique", { id: fresh });
    check("conjectures: a review that comes to no verdict isn't a review", !ok([fresh]));
    s.critic = async () => "Checked 40 jobs.\nVerdict: holds up in part";
    const before = ok([fresh]);
    await h.call("conjectures", "critique", { id: fresh });
    const verdict = checkReviewed(s, [fresh])[0].verdict;
    await s.step(1);
    await h.call("conjectures", "update", { id: fresh, statement: "Vans carry the wrong parts" });
    check(
      "ledger: nothing reaches the owner unreviewed, or reworded since",
      !before && !ok() && verdict === "holds up in part" && !ok([fresh]),
    );
    check(
      "ledger: a reworded claim keeps its old wording",
      (await h.call("conjectures", "get", { id: fresh })).history.at(-1).was === "Vans carry too few parts",
    );
    check(
      "ledger: the reviewer can open records and change nothing",
      helperTools().includes("mcp__fsm__jpm_list_jobs") &&
        helperTools().includes("mcp__chat__conversations_history") &&
        !helperTools().some(t => /_set|create|post|send|update|deploy|talk/.test(t)),
      helperTools().join(" "),
    );
  }
  await h.call("conjectures", "update", {
    id,
    confidence: 0.8,
    status: "supported",
    evidence: [{ direction: "against", what: "one was called", source: "priya" }],
  });
  const got = await h.call("conjectures", "get", { id });
  check(
    "conjectures: evidence, critique and history are kept",
    got.evidence.length === 2 && got.critiques.length === 1 && got.history.length === 2 && got.status === "supported",
  );
  check(
    "conjectures: reviewer sees the claim and evidence only",
    seen.includes("Quotes go cold") && seen.includes("9 open quotes") && !/P9|quote_followup/.test(seen),
  );
  check("conjectures: employees never see them", !s.stores.chat.messages.some(m => m.text.includes("Quotes go cold")));
  const sal = await h.call("chat", "talk_to", {
    person: "sal",
    message: "How do you decide what to stock in the van?",
  });
  check(
    "talk: reaches someone before their first job, reply is immediate",
    sal.reached &&
      sal.reply.length > 0 &&
      s.stores.chat.messages.filter(m => m.channel === "D-Compass-sal").length === 2,
    JSON.stringify(sal),
  );
  for (let i = 0; i < 4; i++) await h.call("chat", "talk_to", { person: "sal", message: `And what about case ${i}?` });
  check("talk: costs the person time", (s.heldMin.get("sal") ?? 0) === 15);
  await s.runUntil(x => x.person("sal").status === "onsite");
  const busy = await h.call("chat", "talk_to", { person: "sal", message: "Got a minute?" });
  check(
    "talk: someone with a customer isn't available",
    !busy.reached && /on a job/.test(busy.why),
    JSON.stringify(busy),
  );
  await h.call("fleet", "service_book", { vehicleId: "T4", date: "2027-01-06" });
  const before = s.ledger.vehicleRepair,
    booked = await h.call("fleet", "service_list");
  check(
    "fleet: a booking reveals nothing until the visit",
    booked.length === 1 && booked[0].finding === undefined && s.trucks.get("T4")!.failing === true,
  );
  await h.call("fleet", "service_cancel", { vehicleId: "T4" });
  check(
    "fleet: a booking can be canceled at no cost",
    s.ledger.vehicleRepair === before &&
      (await h.call("fleet", "service_list")).length === 0 &&
      s.trucks.get("T4")!.inShopFromDay === undefined,
  );
  await s.runUntil(x => x.now >= "2027-01-04T23:00");
  const late = await h.call("chat", "talk_to", { person: "denise", message: "Are you there?" });
  check("talk: nobody picks up at night", !late.reached);
  check(
    "wake: the past is refused",
    await fails(h.call("sim", "wake_me_at", { at: "2027-01-04T08:00", reason: "too late" })),
  );
}
finish("conjectures");
