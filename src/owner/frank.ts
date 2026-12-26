// The simulated owner at his desk: once a day he opens the page, sees what has come of the things he said yes to,
// answers what Claude is stuck on and goes through the next few recommendations, about 15 minutes' worth. Time stands still while the two of them settle it: he says what's missing, Claude looks things
// up, talks to whoever it needs to and brings it back, and he reads it again. Not used when a person is playing Frank.
import type { Sim } from "../engine/sim.js";
import {
  behind,
  evidenceText,
  inFront,
  opening,
  ownerDoes,
  plain,
  waitingAsks,
  worth,
  type Initiative,
} from "./initiatives.js";
import { saw } from "../minds/mind.js";
import { ownerOf, worksOn } from "../people/staffing.js";
import type { Person } from "../types.js";
import { stamp } from "../time.js";
import { fsmJob } from "../engine/jobs.js";
import { street, addressOnFile } from "../engine/calls.js";

export const DESK_TIME = 12 * 60 + 45; // after the orchestrator's noon check-in, while the crew is at work
const ROUNDS = 3; // how often he sends things back in one sitting; what's still open waits for tomorrow
const brief = (i: Initiative) =>
  [
    i.title,
    `The problem: ${plain(i.why)}`,
    `Proposed solution: ${plain(i.solution)}`,
    `Evidence it links to: ${i.evidence.map(evidenceText).join("; ")}`,
    `Worth: ${plain(worth(i.value))}${i.value.how ? ` How it got that: ${plain(i.value.how)}` : ""}`,
    `Cost: ${plain(i.cost)}`,
    `Doubts: ${plain(i.doubts)}`,
    i.reviewed?.length &&
      `A second reviewer went back to the records: ${i.reviewed.map(x => `"${x.claim}" ${x.verdict}`).join("; ")}.`,
    i.people?.length &&
      `People: ${i.people.map(x => `${x.who} (${[x.talked ? `talked ${x.talked}` : "not talked to", x.learned && plain(x.learned), x.weighedIn === undefined ? "" : x.weighedIn ? `on this change: ${x.view ? plain(x.view) : "gave no opinion"}` : "not asked about this change yet"].filter(Boolean).join("; ")})`).join("; ")}.`,
    i.alternatives.length > 0 &&
      `Other options: ${i.alternatives.map(a => `${a.option} (${plain(a.whyNot)})`).join("; ")}`,
    `Steps: ${i.plan.map(p => `${p.step} (${p.who}, ${p.due})`).join("; ")}`,
    `If delegated, it may: ${i.permissions.map(p => p.plainly).join("; ") || "make no changes on its own"}.`,
    i.version > 1 && `This is version ${i.version}. ${i.log.filter(e => e.kind === "change").at(-1)?.text ?? ""}`,
    ...i.log
      .slice(i.log.map(e => e.by).lastIndexOf("owner") + 1)
      .filter(e => e.kind === "comment")
      .map(e => `It wrote back: ${e.text}`),
  ]
    .filter(Boolean)
    .join("\n");

/** One sitting. `settle` lets the orchestrator work on what he sent back, with the clock stopped. */
export async function ownerDesk(s: Sim, settle: () => Promise<unknown>) {
  const frank = ownerOf(s);
  if (s.ownerIsPerson || !worksOn(frank, s.day)) return;
  for (let round = 1; (await readThrough(s, round)) && round <= ROUNDS; round++) {
    s.settling = true;
    try {
      await settle();
    } finally {
      s.settling = false;
    }
  }
}

/** What's new at the top of the page: what has come of the projects he said yes to, and answers to things he said. The daily notes stay inside each project, for when he wants them. */
function news(s: Sim): string {
  const results: string[] = [],
    replies: string[] = [];
  for (const i of s.initiatives) {
    if (!i.delegatedAt) continue;
    const from = s.deskTold.get(i.id),
      said = i.log
        .slice(from ?? 0)
        .filter(e => e.by === "claude" && e.kind === "comment" && (from !== undefined || e.at >= i.delegatedAt!));
    s.deskTold.set(i.id, i.log.length);
    if (i.result && s.deskSeen.get(`${i.id} result`) !== i.result.text) {
      s.deskSeen.set(`${i.id} result`, i.result.text);
      results.push(`- ${i.title}: ${plain(i.result.text)}`);
    }
    // what came of a condition or a remark of his, once: the daily notes stay inside the project otherwise
    const his = i.log.reduce((at, e, n) => (e.own ? n : at), -1),
      after =
        his < 0 ? -1 : i.log.findIndex((e, n) => n > his && e.by === "claude" && ["work", "comment"].includes(e.kind));
    if (after >= (from ?? 0) && i.log[after]?.kind === "work" && !said.length) said.unshift(i.log[after]);
    if (said.length) replies.push(`- ${i.title}: ${said.map(e => e.text).join(" ")}`);
  }
  return [
    results.length && `Results so far:\n${results.join("\n")}`,
    replies.length && `It wrote back to you:\n${replies.join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** He reads what's in front of him that he hasn't seen in this sitting. True if he sent anything back. */
async function readThrough(s: Sim, round: number) {
  const frank = ownerOf(s),
    pile = inFront(s.initiatives, s.today).filter(i => s.deskSeen.get(i.id) !== `${i.version}:${s.day}`),
    rest = s.initiatives.filter(i => i.stage === "proposed").length - inFront(s.initiatives, s.today).length;
  let sentBack = false;
  const told = news(s);
  if (told) saw(s, frank.id, `${round === 1 ? `You open ${s.ai}'s page` : `New on ${s.ai}'s page`}. ${told}`);
  for (const i of [...s.initiatives])
    if (["active", "paused"].includes(i.stage))
      for (const q of waitingAsks(i)) {
        if (s.deskSeen.get(q.id) === s.today) continue;
        s.deskSeen.set(q.id, s.today); // he said what he wanted to today
        const ids = q.options.map((_, n) => `option_${"abcd"[n]}`);
        const res = await s.decide({
          kind: "owner.question",
          actor: frank.id,
          replyTo: s.ai,
          situation: `${myDay(s, frank)}\nYou told ${s.ai} to go ahead with "${i.title}": ${opening(i.solution)}. It stopped to ask you: ${q.question}\n${plain(q.why)}${behind(
            i,
            q.why,
          )
            .map(x => `\nBehind it: ${x}`)
            .join(
              "",
            )}${(q.show ?? []).map(x => `\n${x.title}: "${x.text}"`).join("")}\nIt would pick: ${q.recommended}${q.grants ? `\nPicking that also lets it, from then on: ${q.grants.plainly}` : ""}`,
          options: [
            ...q.options.map((label, n) => ({ id: ids[n], label })),
            {
              id: "write_back",
              label: "None of these as they stand: wants something else, something first, or more time",
            },
          ],
          unclear: "write_back",
          fields: [{ name: "note", hint: "anything you want to add, or empty" }],
        });
        if (res.choice === "write_back") {
          sentBack = true;
          ownerDoes(s, {
            do: "comment",
            id: i.id,
            text: `On "${q.question}": ${res.fields.note?.trim() || "None of these yet."}`,
          });
          continue;
        }
        ownerDoes(s, {
          do: "answer",
          id: i.id,
          ask: q.id,
          choice: q.options[ids.indexOf(res.choice)],
          text: res.fields.note?.trim(),
        });
      }
  if (pile.length)
    saw(
      s,
      frank.id,
      `${round === 1 ? `You sit down with what ${s.ai} would like you to decide` : `${s.ai} comes back to you while you're still at your desk`}: ${pile.map(i => `"${i.title}"`).join("; ")}${rest ? `. ${rest} more can wait for another day` : ""}`,
    );
  for (const i of pile) {
    s.deskSeen.set(i.id, `${i.version}:${s.day}`);
    i.readOn = s.today;
    const res = await s.decide({
      kind: "owner.recommendation",
      actor: frank.id,
      replyTo: s.ai,
      situation: `${myDay(s, frank)}\nYou're reading a recommendation from ${s.ai}, the company's AI assistant:\n${brief(i)}`,
      options: [
        { id: "delegate", label: "Yes: something starts now, even if only part of it, or with limits" },
        {
          id: "changes",
          label:
            "Not yet: nothing starts until it changes or adds something, or until someone else has been asked or has agreed",
        },
        { id: "decline", label: "No: turns it down" },
        { id: "later", label: "Doesn't answer it now: too busy, or will look another time" },
      ],
      unclear: "later",
      fields: [{ name: "note", hint: "what you tell it: a limit, what to change, or why not" }],
    });
    const note = res.fields.note?.trim();
    if (res.choice === "delegate") ownerDoes(s, { do: "delegate", id: i.id, version: i.version, text: note });
    else if (res.choice === "changes") {
      sentBack = true;
      ownerDoes(s, { do: "request_changes", id: i.id, text: note || "Not sold on this yet. Tighten it up." });
    } else if (res.choice === "decline") ownerDoes(s, { do: "decline", id: i.id, text: note || "Not doing this." });
    else if (note) ownerDoes(s, { do: "comment", id: i.id, text: note });
    if (res.choice !== "later")
      saw(
        s,
        frank.id,
        `${res.choice === "delegate" ? `told ${s.ai} to go ahead with` : res.choice === "decline" ? "turned down" : "asked for changes to"} "${i.title}" (${opening(i.solution)})`,
      );
  }
  return sentBack;
}

/** What he has on today himself. */
function myDay(s: Sim, frank: Person): string {
  const jobs = (s.routes.get(frank.id) ?? []).map(id => {
    const j = s.jobs.get(id)!,
      c = s.customers.get(j.customerId)!,
      state =
        j.status === "completed"
          ? "done"
          : j.status === "onsite"
            ? "on site now"
            : j.status === "traveling"
              ? "driving there now"
              : `not started, window ${stamp(j.windowStartTick).slice(11)}-${stamp(j.windowEndTick).slice(11)}`;
    return `#${fsmJob(s, id)?.number} ${j.category.replace("_", " ")} for ${c.name} at ${street(addressOnFile(s, c, id))} (${state})`;
  });
  return `Your jobs today: ${jobs.join("; ") || "none"}.`;
}
