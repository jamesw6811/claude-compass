/** What is waiting for the owner's answer today: questions, recommendations that came back to them, and the next three in line. The same as inFront in initiatives.ts. */
function waitingFor(list, now) {
  const day = now.slice(0, 10),
    asked = list.filter(i => ["active", "paused"].includes(i.stage) && i.asks.some(q => !q.answer && !q.closed)),
    open = list.filter(i => i.stage === "proposed");
  const rest = open.filter(i => i.readOn !== day).sort((a, b) => a.place - b.place);
  return [
    ...asked,
    ...open.filter(i => i.readOn === day),
    ...rest.slice(0, Math.max(0, 3 - list.filter(i => i.readOn === day).length)),
  ];
}

// The client view: what the business owner sees. Drawn into the dashboard's page area.
// api: { act(action), next(what), undo(), openRecords(place), touched() }. show(state) redraws when something changed.
function clientView(root, api) {
  let S = null,
    view = "projects",
    cur = null,
    chosen = false,
    open = null,
    err = "",
    last = "",
    working = false,
    source = null,
    at = null, // which part of the page the chat was opened on
    placed = false,
    missed = false; // Compass wrote in the open chat while they were reading further up
  const drafts = {},
    held = {},
    unfolded = {};
  const $ = id => root.querySelector(`#${id}`);
  const num = (n, unit) =>
    unit === "dollars" ? usd(n) : unit === "percent" ? `${Math.round(n)}%` : Number(n).toLocaleString("en-US");
  const clock = iso => `${shortDate(iso)}, ${timeOf(iso)}`;
  const who = w => (w === "claude" ? "Compass" : w === S.owner ? "You" : (S.people[w] ?? w));
  const range = v =>
      v.low <= 0 ? `Up to ${usd(v.high)}` : v.low === v.high ? usd(v.low) : `${usd(v.low)} to ${usd(v.high)}`,
    cap = t => t && t[0].toUpperCase() + t.slice(1),
    end = t => (/[.?!]["”]?$/.test(t) ? t : `${t}.`);
  const VERDICT = {
    worked: "It worked",
    partly: "It partly worked",
    did_not_work: "It didn't work",
    too_early: "Too early to tell",
  };
  const RECORDS = {
    phone: "See the calls",
    quotes: "See the quotes",
    invoices: "See the invoices",
    books: "See the books",
    jobs: "See the jobs",
    vans: "See the vans",
    reviews: "See the reviews",
    timesheets: "See the timesheets",
  };
  const undecided = i => i.stage === "proposed" || i.stage === "changes_requested",
    running = i => i.stage === "active" || i.stage === "paused";
  const asks = i => (running(i) ? i.asks.filter(q => !q.answer && !q.closed) : []),
    needsYou = i => S.front.has(i.id),
    stepsDone = i => i.steps.filter(s => s.status === "done" || s.status === "skipped").length;
  const stage = i =>
    ({
      proposed: i.version > 1 ? "Revised" : "Needs your decision",
      changes_requested: "Compass is revising this",
      active: asks(i).length ? "Compass has a question" : "Under way",
      paused: "Paused",
      done: i.outcome ? VERDICT[i.outcome.verdict] : "Finished",
      declined: "Turned down",
      withdrawn: "Withdrawn by Compass",
      stopped: "Stopped",
    })[i.stage];
  const plainly = i => (i.stage === "proposed" && i.version === 1) || (i.stage === "active" && !asks(i).length); // the group it's in already says this
  const GROUPS = [
    ["Needs your answer", needsYou, (a, b) => S.front.get(a.id) - S.front.get(b.id)],
    ["Up next", i => i.stage === "proposed" && !needsYou(i), (a, b) => (a.place ?? 0) - (b.place ?? 0)],
    ["Under way", i => running(i) && !needsYou(i)],
    ["Being revised", i => i.stage === "changes_requested"],
    ["Closed", i => ["declined", "withdrawn", "stopped"].includes(i.stage)],
    ["Finished", i => i.stage === "done"],
  ];

  const group = (list, [, f, by]) => (by ? list.filter(f).sort(by) : list.filter(f)),
    waiting = () => group(S.initiatives, GROUPS[0]);

  const chg = (i, ...keys) =>
    undecided(i) && keys.some(k => i.changed.includes(k)) ? `<span class="chg">Changed</span>` : "";
  const box = (key, label, button, hint) =>
    `<div class="box"><label for="t-${key}">${label}</label><textarea id="t-${key}" data-draft="${key}" placeholder="${esc(hint)}">${esc(drafts[cur + key])}</textarea><div class="btns"><button class="b main" data-send="${key}">${button}</button><button class="b" data-open="">Cancel</button></div></div>`;
  /** Detail that waits until it's wanted. The line beside the title says enough to decide whether to open it. */
  const fold = (i, key, title, hint, body, start = false) =>
    `<details class="fold" data-k="${key}" ${(unfolded[i.id + key] ?? start) ? "open" : ""}><summary><b>${title}</b><span>${hint}</span></summary><div class="in-fold">${body}</div></details>`;
  /**
   * The conversation as the owner reads it. When Compass revises a recommendation and also answers, the answer is the
   * message, and what it noted about the revision goes under it. Without an answer, that note is the message.
   */
  const conversation = i => {
    const l = i.log.map((e, n) => ({ ...e, n, changes: [] }));
    let from = 0;
    l.forEach((e, n) => {
      if (e.by === "owner") from = n + 1;
      if (e.kind !== "change") return;
      const next = l.findIndex((x, m) => m >= from && x.by === "owner"),
        turn = l
          .slice(from, next < 0 ? undefined : next)
          .filter(x => x.kind === "comment" && x.by === "claude" && x.at === e.at),
        answer = turn.find(x => x.n > n) ?? turn.at(-1);
      if (answer) answer.changes.push(e);
      else e.soon = S.talking && next < 0 && l[from - 1]?.kind === "comment" && e.at === S.now; // the answer is still to come
      e.under = !!answer;
    });
    return l.filter(e => !e.under);
  };
  const updated = (i, e) =>
    e.kind === "change"
      ? `<p class="upd">Recommendation updated</p>`
      : e.changes
          .map(
            c =>
              `<details class="upd" data-k="change ${c.n}" ${unfolded[`${i.id}change ${c.n}`] ? "open" : ""}><summary>Recommendation updated</summary>${esc(bare(c.text.trim()))}</details>`,
          )
          .join("");
  const talk = i =>
    `<ul class="talk">${conversation(i)
      .filter(e => !e.soon)
      .map(
        e =>
          `<li><small>${e.by === "owner" ? "You" : e.who ? esc(e.who) : "Compass"}, ${clock(e.at)}</small>${e.about ? `<q>${esc(bare(e.about.label))}</q>` : ""}${esc(e.text.trim())}${updated(i, e)}${e.by === "claude" && e.kind !== "work" ? replies(i, `said ${e.n}`) : ""}</li>`,
      )
      .reverse()
      .join("")}</ul>`;
  const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`,
    firstName = w => (w === S.owner ? "you" : who(w).split(" ")[0]);
  const LINK = /\[([^[\]]+)\]\((\d+)\)/g,
    bare = t => (t ?? "").replace(LINK, "$1");
  /** What opens under a paragraph when one of its links is pressed. */
  const opened = body => `<div class="source" role="region" aria-label="Evidence">${body}</div>`,
    link = (key, words) =>
      `<a class="ref" role="button" href="#" data-source="${esc(key)}" aria-expanded="${source === key}">${words}</a>`;
  const evidence = e =>
    `<p>${esc(end(e.point))}</p>${e.quote ? `<blockquote>“${esc(e.quote.replace(/^["“]|["”]$/g, ""))}”</blockquote>` : ""}<p class="src">${esc(end(e.source))}${RECORDS[e.records] ? ` <button class="link in" data-records="${esc(e.records)}">${RECORDS[e.records]}</button>` : ""}</p>`;
  /** Text with its evidence behind the words it supports. `at` says where on the page it is, so the same evidence can open in two places. */
  const prose = (i, at, text) =>
    (text ?? "")
      .trim()
      .split(/\n\s*\n/)
      .map((p, k) => {
        let show = "";
        const html = esc(p).replace(LINK, (_, words, n) => {
          const e = i.evidence[n - 1],
            key = `${at} ${k} ${n}`;
          if (!e) return words;
          if (source === key) show = opened(evidence(e));
          return link(key, words);
        });
        return `<p>${html}</p>${show}`;
      })
      .join("");
  const section = (title, body, chip = "") => `<section><h2>${title}${chip}</h2>${body}</section>`;
  const worth = i => {
    const v = i.value,
      sum = v.high > 0 ? `${range(v)}${v.per === "month" ? " a month" : ""}` : "";
    return `${sum ? `<p>${v.how ? link("worth", sum) : sum}</p>${source === "worth" ? opened(prose(i, "how", v.how)) : ""}` : ""}${v.also ? prose(i, "also", cap(v.also)) : sum ? "" : "<p>Compass gave no estimate.</p>"}`;
  };
  const facts = i =>
    `<dl class="facts"><dt>Worth${chg(i, "value")}</dt><dd>${worth(i)}</dd><dt>Cost${chg(i, "cost")}</dt><dd>${prose(i, "cost", i.cost)}</dd></dl>`;
  const doubts = i =>
    fold(
      i,
      "doubts",
      `What Compass is unsure about${chg(i, "doubts")}`,
      "",
      `<section>${prose(i, "doubts", i.doubts)}</section>${i.reviewed?.length ? `<section><h2>What the reviewer found</h2><ul class="ev">${i.reviewed.map(x => `<li>${esc(end(x.claim))}<p class="src">${esc(end(cap(x.verdict)))}</p></li>`).join("")}</ul></section>` : ""}`,
    );
  /** How Compass talked with someone, and whether that covered this change. Compass often says the second part in its own words too, so it's cut there. */
  const talked = x => {
    const asked = /^asked\b/i.test(x.talked ?? ""),
      t = x.talked && (x.weighedIn === false ? x.talked.replace(/, (but not )?about [^,]*$/, "") : x.talked);
    return [
      t && end(asked ? cap(t) : `Talked ${t}`),
      x.weighedIn === false && !asked && "Not asked about this change yet.",
    ]
      .filter(Boolean)
      .join(" ");
  };
  const person = (i, x, n) =>
    `<li><b>${esc(x.who)}</b>${talked(x) ? `<p class="src">${esc(talked(x))}</p>` : ""}${x.learned ? prose(i, `learned${n}`, x.learned) : ""}${x.weighedIn ? prose(i, `view${n}`, x.view || "Gave no opinion.").replace("<p>", "<p><b>About this change:</b> ") : ""}</li>`;
  const people = i =>
    !i.people?.length
      ? ""
      : fold(
          i,
          "people",
          `People${chg(i, "people")}`,
          i.people.map(x => esc(x.who.replace(/ \(.*/, ""))).join(", "),
          `<ul class="ev">${i.people.map((x, n) => person(i, x, n)).join("")}</ul>`,
        );
  const talkable = i => undecided(i) || running(i);
  /** A short name for what the owner is replying to. The same names as partOf in initiatives.ts. */
  const labelOf = (i, part) => {
    const [kind, n] = part.split(" ");
    return {
      all: i.title,
      why: "the problem",
      solution: "the proposed solution",
      update: "the latest update",
      result: "the results so far",
      ask: i.asks.find(q => q.id === n)?.question,
      other: i.alternatives?.[n]?.option,
      said: i.log[n]?.text,
    }[kind];
  };
  /** What was said about one part of the page: the owner's messages there, and what Compass said after each. */
  const thread = (i, part) => {
    let here = part === "all";
    return conversation(i).filter(e => {
      if (e.by === "owner" && part !== "all") here = e.about?.part === part && e.about.label === labelOf(i, part);
      return here && e.by !== "staff" && (e.kind !== "work" || part !== "all");
    });
  };
  const message = (i, e, part) =>
    `<li class="${e.by === "owner" ? "mine" : ""}"><small>${e.by === "owner" ? "You" : "Compass"}, ${clock(e.at)}</small>${e.about && e.about.part !== part ? `<q>${esc(bare(e.about.label))}</q>` : ""}${esc(bare(e.text.trim()))}${updated(i, e)}</li>`;
  const chat = (i, part) => {
    const all = thread(i, part),
      l = all.filter(e => !e.soon),
      queued = (S.queued ?? []).filter(q => !q.act && q.id === i.id && (part === "all" || q.part === part)),
      key = `chat ${part}`,
      mine = S.talking && l.at(-1)?.by === "owner" && l.at(-1).kind === "comment" && l.at(-1).at === S.now, // Compass is on their last message here, and not on something else
      status = mine
        ? "Compass is answering."
        : S.talking && queued.length
          ? "Compass is finishing other work first."
          : "";
    return `<div class="discuss" role="region" aria-label="Chat with Compass"><p class="re">Replying to: <b>${esc(bare(labelOf(i, part)))}</b></p>
      ${l.length || queued.length ? `<ol class="talk" tabindex="0" aria-label="Messages" aria-live="polite">${l.map(e => message(i, e, part)).join("")}${queued.map(q => `<li class="mine"><small>You. Compass reads this next.</small>${esc(q.text)}</li>`).join("")}</ol>` : ""}
      ${all.length > l.length ? `<p class="upd">Recommendation updated</p>` : ""}
      ${status ? `<p class="doing" role="status"><i class="spin"></i>${status} <span>${esc(S.doing ?? "")}</span></p>` : ""}
      ${S.chatTrouble && !S.busy ? `<p class="err">${esc(S.chatTrouble)}</p>` : ""}
      <textarea id="t-chat" data-draft="${esc(key)}" aria-label="Your message to Compass" placeholder="Write to Compass">${esc(drafts[cur + key])}</textarea>
      <div class="btns"><button class="b main" data-say="${esc(part)}">Send</button><button class="b" data-open="">Close</button></div><p class="err" role="alert">${esc(err)}</p></div>`;
  };
  /** The chat, if it was opened here. */
  const chatAt = (i, part) => {
    if (open !== "chat" || at !== part) return "";
    placed = true;
    return chat(i, part);
  };
  /** At the bottom of the page: opened there, or moved there because what it was about has gone. */
  const chatBelow = i => {
    if (open === "chat" && !placed) at = "all";
    return chatAt(i, "all");
  };
  const replyTo = (i, part, plain = true) =>
    `<button class="${plain ? "link reply" : "b"}" data-chat="${esc(part)}" aria-expanded="${open === "chat" && at === part}">Reply</button>`;
  const replies = (i, part) => (talkable(i) ? `${replyTo(i, part)}${chatAt(i, part)}` : "");
  function openChat(part, text) {
    const key = `${cur}chat ${part}`;
    open = "chat";
    at = part;
    if (text && !drafts[key]?.trim()) drafts[key] = text;
    err = last = "";
    draw();
    const t = $("t-chat");
    t.focus({ preventScroll: true });
    t.setSelectionRange(t.value.length, t.value.length);
    showEnd();
  }
  /** Whether they are at the end of the open chat, and not reading somewhere else. */
  const atEnd = () => {
    const c = root.querySelector(".discuss")?.getBoundingClientRect(),
      page = root.closest("main")?.getBoundingClientRect();
    return !!c && !!page && c.bottom < page.bottom + 60 && c.bottom > page.top + 60;
  };
  /** Brings the whole chat into view, or its end if it's taller than the window. */
  function showEnd() {
    const c = root.querySelector(".discuss"),
      m = root.closest("main");
    missed = false;
    root.querySelector("[data-news]")?.remove();
    if (!c || !m) return;
    const at = c.getBoundingClientRect(),
      page = m.getBoundingClientRect(),
      GAP = 12;
    if (at.bottom + GAP > page.bottom || at.height + 2 * GAP > page.height)
      m.scrollTop += at.bottom + GAP - page.bottom;
    else if (at.top - GAP < page.top) m.scrollTop += at.top - GAP - page.top;
  }
  async function send(part) {
    const key = `${cur}chat ${part}`,
      text = (drafts[key] ?? "").trim();
    if (working) return;
    err = text ? "" : "Write a message first.";
    if (!text) return draw();
    working = true;
    drafts[key] = "";
    const box = $("t-chat");
    if (box) box.value = "";
    showEnd();
    try {
      await (api.say
        ? api.say({ id: cur, part, text })
        : api.act({
            do: "comment",
            id: cur,
            part,
            label: labelOf(
              S.initiatives.find(i => i.id === cur),
              part,
            ),
            text,
          }));
    } catch (e) {
      drafts[key] = [text, drafts[key]].filter(Boolean).join("\n");
      err = e.message;
    }
    working = false;
    last = "";
    draw();
    if (open !== "chat" || at !== part) return;
    $("t-chat").focus({ preventScroll: true });
    showEnd();
  }
  const option = (i, a, n) =>
    undecided(i)
      ? `<li class="opt"><button data-pick="${n}" aria-pressed="${open === "chat" && at === `other ${n}`}">${esc(a.option)}</button>${prose(i, `other${n}`, a.whyNot)}${chatAt(i, `other ${n}`)}</li>`
      : `<li><b>${esc(a.option)}</b>${prose(i, `other${n}`, a.whyNot)}</li>`;
  const others = i =>
    i.alternatives?.length
      ? fold(
          i,
          "others",
          `Other options${chg(i, "alternatives")}`,
          i.alternatives.map(a => esc(a.option)).join("; "),
          `${undecided(i) ? `<p class="src">Pick one to ask Compass for it. You can edit the message before you send it.</p>` : ""}<ul class="ev">${i.alternatives.map((a, n) => option(i, a, n)).join("")}</ul>`,
        )
      : "";
  const history = i => {
    const e = i.log.at(-1);
    return e
      ? fold(
          i,
          "talk",
          "Conversation",
          `last message from ${e.by === "owner" ? "you" : e.who ? esc(e.who) : "Compass"}, ${clock(e.at)}`,
          talk(i),
          e.by === "claude" && e.kind === "comment",
        )
      : "";
  };

  const ACTIONS = {
    "handbook.write": "Write a handbook page",
    "apps.deploy": "Run an app",
    "apps.remove": "Remove an app",
    "phone.recording_set": "Record calls",
    "phone.send_sms": "Text customers",
    "hr.shift_set": "Change someone's hours",
    "fsm.accounting_send_invoice": "Send invoices",
    "reviews.reply": "Reply to reviews",
    "fsm.dispatch": "Assign, move and book jobs",
    "fleet.service_book": "Book a van into the shop",
    "fsm.crm_merge_customers": "Merge duplicate customers",
  };
  const STANDING = [
      "phone.recording_set",
      "phone.send_sms",
      "fsm.accounting_send_invoice",
      "reviews.reply",
      "fsm.dispatch",
      "fsm.crm_merge_customers",
    ],
    stands = p => STANDING.includes(p.action); // the same as ONGOING in permissions.ts
  const hm = t => {
    const h = +t.slice(0, 2);
    return `${h % 12 || 12}:${t.slice(3)}`;
  };
  /** What a permission covers, exactly, in names the owner uses. */
  const covers = p => {
    const shift = p.action === "hr.shift_set" && /^(\S+) (\d\d:\d\d)-(\d\d:\d\d)(.*)$/.exec(p.target);
    return `${ACTIONS[p.action] ?? p.action}${stands(p) ? ". This stays allowed after the project ends, until you turn it off." : `: ${shift ? `${who(shift[1])}, ${hm(shift[2])} to ${hm(shift[3])}${shift[4] ? `, ${shift[4].trim().split(" ").join(", ")}` : ""}` : p.action === "fleet.service_book" ? (S.vans?.[p.target] ?? p.target) : p.target}`}`;
  };
  const permission = (i, p, box = "") =>
    `<li>${box || `<p>${esc(end(p.plainly))}</p>`}<details data-k="may ${esc(permKey(p))}" ${unfolded[`${i.id}may ${permKey(p)}`] ? "open" : ""}><summary>Details</summary><p class="src">${esc(covers(p))}</p></details></li>`;

  /** What Compass picked to show how it's going, or nothing. */
  const progress = i => {
    const p = i.progress;
    if (!p) return "";
    const older = i.update && p.at.slice(0, 10) < i.update.at.slice(0, 10),
      basis = [p.basis && end(p.basis), older && `As of ${shortDate(p.at)}.`].filter(Boolean).join(" ");
    return `<section class="progress"><h2>${esc(p.title)}</h2>${{ bar: scale, trend, list: checks }[p.show](p)}${basis ? `<p class="src">${esc(basis)}</p>` : ""}</section>`;
  };
  /** A bar from 0 to the goal. The ticks say what it is while it's still empty; past 30 only the ends have one. */
  const scale = ({ done, of, title }) => {
    const at = n => `${((100 * n) / of).toFixed(2)}%`,
      ticks = of <= 30 ? Array.from({ length: of + 1 }, (_, n) => n) : [0, of],
      room = done > 0.1 * of && done < 0.75 * of;
    return `<div class="scale" role="progressbar" aria-valuemin="0" aria-valuemax="${of}" aria-valuenow="${done}" aria-label="${esc(title)}"><div class="gauge"><i style="width:${at(done)}"></i></div><div class="ticks" aria-hidden="true">${ticks.map(n => `<u class="${n % of ? "" : "end"}" style="left:${at(n)}"></u>`).join("")}<span>0</span>${room ? `<b style="left:${at(done)}">${num(done)}</b>` : ""}<span>Goal: ${num(of)}</span></div></div>`;
  };
  const trend = ({ points, unit }) => {
    const top = Math.max(...points.map(x => x.value)) || 1;
    return `<div class="bars">${points.map(x => `<div class="row"><span>${esc(x.label)}</span><span class="len"><i style="width:${((76 * x.value) / top).toFixed(1)}%"></i>${num(x.value, unit)}</span></div>`).join("")}</div>`;
  };
  const checks = ({ items, more }) =>
    `<ul class="checks">${items.map(x => `<li class="${x.done ? "yes" : ""}">${x.done === undefined ? "" : `<span class="mark" role="img" aria-label="${x.done ? "Done" : "Not done"}">${x.done ? "✓" : ""}</span>`}<span>${esc(x.what)}</span>${x.when ? `<span class="by">${esc(x.when)}</span>` : ""}</li>`).join("")}</ul>${more ? `<p class="src">And ${num(more)} more</p>` : ""}`;
  /** What a project is about, from the first sentence of the problem and of the solution. Cut the same way as in initiatives.ts. */
  const opening = t =>
    end(
      t
        .replace(LINK, "$1")
        .trim()
        .split(/(?<=[.!?]["”]?)(?<!\b(?:[A-Z]|St|Mrs?|Ms|Dr)\.)\s+(?=[A-Z"“])/)[0],
    );
  const about = i =>
    `<div class="about"><p><b>Problem:</b> ${esc(opening(i.why))}</p><p><b>Solution:</b> ${esc(opening(i.solution))}</p></div>`;
  /** Where you are among the things waiting for you. */
  const place = i => {
    const w = waiting(),
      n = w.indexOf(i);
    return n < 0 || w.length < 2
      ? ""
      : `<span class="turn">${n + 1} of ${w.length} waiting<button class="b" data-go="-1" aria-label="Previous one waiting" ${n ? "" : "disabled"}>‹</button><button class="b" data-go="1" aria-label="Next one waiting" ${n < w.length - 1 ? "" : "disabled"}>›</button></span>`;
  };
  const title = i =>
    `<div class="top"><div class="name"><h1>${esc(i.title)}${chg(i, "title")}</h1>${place(i)}</div>${plainly(i) || needsYou(i) || i.outcome ? "" : `<p class="state">${stage(i)}</p>`}</div>`; // when it needs an answer, the page below says so
  /** What the owner unticked, kept with the version they were reading. */
  const heldOn = i => (held[`${S.run} ${i.id} ${i.version}`] ??= new Set()),
    permKey = p => `${p.action} ${p.target}`;
  /** Compass has been given this and hasn't come back about it. */
  const starting = i => {
    const waits = (S.queued ?? []).some(q => q.act && q.id === i.id),
      e = i.log.at(-1);
    return waits
      ? `<p class="doing" role="status">Compass gets your answer when it has finished its current work.</p>`
      : S.talking && e?.by === "owner" && e.kind === "decision"
        ? `<p class="doing" role="status"><i class="spin"></i>Compass is starting on this. <span>${esc(S.doing ?? "")}</span></p>`
        : "";
  };
  const wrong = () => (open === "chat" ? "" : `<p class="err" role="alert">${esc(err)}</p>`);
  function brief(i) {
    const h = heldOn(i),
      revised = i.log.filter(e => e.kind === "change").at(-1),
      may = i.permissions.filter(p => !h.has(permKey(p)));
    const actions =
      open === "decline"
        ? box("decline", "Why are you turning this down?", "Turn down", "")
        : `<div class="btns"><button class="b main" data-send="delegate">Delegate to Compass</button><button class="b" data-chat="all">Ask for changes</button><button class="b" data-open="decline">Turn down</button></div>`;
    const tick = p =>
      `<label><input type="checkbox" data-perm="${esc(permKey(p))}" ${h.has(permKey(p)) ? "" : "checked"} ${undecided(i) ? "" : "disabled"}><span>${esc(end(p.plainly))}</span></label>`;
    return `<div class="sheet">${title(i)}${revised && i.stage === "proposed" ? `<p><b>What changed:</b> ${esc(revised.text)}</p>` : ""}
      <section>${chg(i, "why") ? `<p>${chg(i, "why")}</p>` : ""}${prose(i, "why", i.why)}${undecided(i) ? replies(i, "why") : ""}</section>${section("Proposed solution", `${prose(i, "solution", i.solution)}${undecided(i) ? replies(i, "solution") : ""}`, chg(i, "solution"))}${facts(i)}
      <div class="folds">${undecided(i) ? doubts(i) : ""}${people(i)}${steps(i)}${others(i)}${history(i)}</div>
      ${section("Permissions", i.permissions.length ? `${undecided(i) ? `<p class="src">If you clear a box, Compass has to ask you before it does that.</p>` : ""}<ul class="perms">${i.permissions.map(p => permission(i, p, tick(p))).join("")}</ul>` : "<p>Compass won't change anything itself.</p>", chg(i, "permissions"))}
      ${undecided(i) ? `<div class="act">${starting(i) || actions}${chatBelow(i)}${wrong()}</div>` : ""}</div>`;
  }
  /** The plan as it was proposed. */
  const steps = i => {
    const yours = i.plan.filter(p => p.who === S.owner).length;
    return fold(
      i,
      "plan",
      `Steps${chg(i, "plan")}`,
      `${count(i.plan.length, "step")}${yours ? `, ${yours} of them yours` : ""}`,
      `<ol class="steps">${i.plan.map(p => `<li><span>${esc(p.step)}<em>${esc(who(p.who))}</em></span><span class="by">${due(p)}</span></li>`).join("")}</ol>`,
    );
  };
  const DAY = 864e5,
    dayOf = d => Date.parse(`${d.slice(0, 10)}T00:00:00Z`),
    dated = d => /^\d{4}-/.test(d ?? "");
  /** When a step is due, next to today. */
  const due = (p, going) => {
    if (!dated(p.due)) return p.due === "ongoing" ? "Ongoing" : "";
    const d = Math.round((dayOf(p.due) - dayOf(S.now)) / DAY);
    return going && d < 0
      ? `<b class="bad">Was due ${shortDate(p.due)}</b>`
      : going && d === 0
        ? "Due today"
        : going && d === 1
          ? "Due tomorrow"
          : `By ${shortDate(p.due)}`;
  };
  const closed = s => ["done", "skipped"].includes(s.status);
  const stepRow = (i, s) =>
    `<li><span>${esc(s.step)}<em>${esc(who(s.who))}${s.status === "doing" ? ", in progress" : ""}${s.note ? `. ${esc(end(s.note))}` : ""}</em>${s.who === S.owner && !closed(s) && running(i) ? `<button class="link" data-step="${i.steps.indexOf(s) + 1}">Mark as done</button>` : ""}</span><span class="by">${s.status === "done" ? (s.doneAt ? shortDate(s.doneAt) : "Done") : s.status === "skipped" ? "Skipped" : s.status === "blocked" ? `<b class="bad">Blocked</b>` : due(s, running(i))}</span></li>`;
  const stepList = (i, l) => `<ol class="steps">${l.map(s => stepRow(i, s)).join("")}</ol>`;
  /** Everything the owner said yes to, for when they want to look back. */
  const details = i =>
    fold(
      i,
      "case",
      "Project details",
      i.outcome
        ? "the problem, the approved plan, people and permissions"
        : "the problem, the plan, people and permissions",
      `${section("The problem", prose(i, "why", i.why))}${section("Proposed solution", prose(i, "solution", i.solution))}${facts(i)}${i.outcome ? "" : section("How we'll know it worked", `<p>${esc(i.measure.what)}: from ${num(i.measure.baseline, i.measure.unit)} to ${num(i.measure.target, i.measure.unit)} by ${shortDate(i.measure.checkOn)}.</p>`)}${i.limits ? section("Your instructions", `<p>${esc(i.limits)}</p>`) : ""}<div class="folds">${people(i)}${i.outcome ? steps(i) : ""}${others(i)}${fold(i, "perms", "Permissions", i.granted.length ? "" : "none", i.granted.length ? `<ul class="perms">${i.granted.map(p => permission(i, p)).join("")}</ul>` : "<p>Compass has to ask you before it changes anything.</p>")}</div>`,
    );
  const question = (i, q) =>
    `<div class="ask"><h2>${esc(q.question)}</h2>${prose(i, q.id, q.why)}${q.show?.length ? `<ul class="show">${q.show.map(x => `<li><b>${esc(x.title)}</b><blockquote>${esc(x.text)}</blockquote></li>`).join("")}</ul>` : ""}${q.grants ? `<p>If you choose "${esc(q.recommended)}", Compass may also do this: ${esc(end(q.grants.plainly))}</p>` : ""}<div class="btns">${[
      ...q.options,
    ]
      .sort((a, b) => (b === q.recommended) - (a === q.recommended))
      .map(
        o =>
          `<button class="b ${o === q.recommended ? "main" : ""}" data-answer="${esc(q.id)}" data-choice="${esc(o)}">${esc(o)}</button>`,
      )
      .join("")}${replyTo(i, `ask ${q.id}`, false)}</div></div>${chatAt(i, `ask ${q.id}`)}`;
  function project(i) {
    const left = i.steps.filter(s => !closed(s)),
      did = i.steps.filter(closed);
    const actions =
      open === "stop"
        ? `<p>The changes Compass has already made will stay. If you want them undone, send Compass a message.</p><div class="btns"><button class="b main" data-do="stop">Stop project</button><button class="b" data-open="">Keep going</button></div>`
        : `<div class="btns"><button class="b" data-chat="all">Message Compass</button><button class="b" data-do="${i.stage === "paused" ? "resume" : "pause"}">${i.stage === "paused" ? "Resume" : "Pause"}</button><button class="b" data-open="stop">Stop</button></div>`;
    return `<div class="sheet">${title(i)}${starting(i)}${about(i)}${progress(i)}${i.result ? section("Results so far", `${prose(i, "result", i.result.text)}${replies(i, "result")}`) : ""}${i.update ? `<section>${prose(i, "update", i.update.text)}<p class="src">${shortDate(i.update.at)}</p>${replies(i, "update")}</section>` : ""}${asks(
      i,
    )
      .map(q => question(i, q))
      .join("")}
      ${left.length ? section("Steps", stepList(i, left)) : ""}<div class="folds">${did.length ? fold(i, "did", "Done", count(did.length, "step"), stepList(i, did)) : ""}${history(i)}${details(i)}</div>${running(i) ? `<div class="act">${actions}${chatBelow(i)}${wrong()}</div>` : ""}</div>`;
  }
  function finished(i) {
    const o = i.outcome,
      m = i.measure,
      r = i.readings.at(-1),
      still = i.granted.map((p, n) => [p, n]).filter(([p]) => stands(p) && !p.off),
      figure = (label, n) => `<div><dt>${label}</dt><dd>${n}</dd></div>`;
    return `<div class="sheet">${title(i)}${about(i)}<p class="outcome"><b>${VERDICT[o.verdict]}.</b>${i.result ? ` Closed ${shortDate(i.result.at)}.` : ""}</p>
      <section><h2>${esc(m.what)}</h2><dl class="figures">${figure("Before", num(m.baseline, m.unit))}${figure("After", r ? num(r.value, m.unit) : "Not measured")}${figure("Goal", num(m.target, m.unit))}</dl></section>
      ${section("Results", prose(i, "outcome", o.result))}${section("Lessons", prose(i, "learned", o.learned))}${still.length ? section("Still allowed", `<ul class="perms">${still.map(([p, n]) => `<li class="off"><p>${esc(end(p.plainly))}</p><button class="b" data-off="${n}">Turn off</button></li>`).join("")}</ul><p class="err" role="alert">${esc(err)}</p>`) : ""}
      <div class="folds">${fold(i, "did", "Steps", count(i.steps.length, "step"), stepList(i, i.steps))}${history(i)}${details(i)}</div></div>`;
  }
  /** What has come of the projects so far, newest first. */
  function results(list) {
    const l = list.filter(i => i.result && running(i)).sort((a, b) => b.result.at.localeCompare(a.result.at));
    if (!l.length) return "";
    const row = i =>
      `<li><button class="link in" data-id="${esc(i.id)}">${esc(i.title)}</button><p>${esc(i.result.text.replace(LINK, "$1"))}</p><small>${shortDate(i.result.at)}</small></li>`;
    return `<section class="results" aria-label="Results so far"><h2>Results so far</h2><ul>${l.slice(0, 3).map(row).join("")}</ul>${l.length > 3 ? `<details data-k="results" ${unfolded.results ? "open" : ""}><summary>${l.length - 3} more</summary><ul>${l.slice(3).map(row).join("")}</ul></details>` : ""}</section>`;
  }
  /** Every proposed and current project against the calendar, from the dates already in its plan. */
  function timeline(list) {
    const day = dayOf,
      iso = ms => new Date(ms).toISOString().slice(0, 10),
      today = day(S.now);
    const isOpen = s => !closed(s),
      name = w => esc(firstName(w)),
      soon = d =>
        d === today ? "today" : d === today + DAY ? "tomorrow" : d === today - DAY ? "yesterday" : shortDate(iso(d));
    const rows = list
      .filter(i => undecided(i) || running(i))
      .map(i => {
        const steps = i.delegatedAt ? i.steps : i.plan.map(p => ({ ...p, status: "todo" })),
          days = new Map();
        for (const s of steps) {
          const done = s.status === "done" && dated(s.doneAt);
          if (s.status === "skipped" || (!done && (s.status === "done" || !dated(s.due)))) continue;
          const at = day(done ? s.doneAt : s.due),
            kind = done ? "done" : i.delegatedAt && at < today ? "late" : "due",
            was = days.get(at) ?? { at, kind, steps: [] };
          was.steps.push(s.step);
          if (kind === "late" || (kind === "due" && was.kind === "done")) was.kind = kind;
          days.set(at, was);
        }
        const from = i.delegatedAt ? day(i.delegatedAt) : today,
          marks = [...days.values()].sort((a, b) => a.at - b.at),
          to = Math.max(from, day(i.measure.checkOn), ...marks.map(m => m.at));
        const next = steps.filter(s => isOpen(s) && dated(s.due)).sort((a, b) => a.due.localeCompare(b.due))[0],
          late = !!i.delegatedAt && !!next && day(next.due) < today,
          stuck = i.delegatedAt && steps.find(s => s.status === "blocked");
        const note = asks(i).length
          ? "Compass has a question for you"
          : i.stage === "paused"
            ? "Paused"
            : i.stage === "changes_requested"
              ? "Compass is revising this"
              : late
                ? `Was due ${soon(day(next.due))}. ${name(next.who)}: ${esc(next.step)}`
                : stuck
                  ? `Blocked. ${esc(stuck.note || stuck.step)}`
                  : next
                    ? `${cap(soon(day(next.due)))}, ${name(next.who)}: ${esc(next.step)}`
                    : `Result due ${soon(day(i.measure.checkOn))}`;
        return { i, from, to, marks, note, bad: !asks(i).length && i.stage === "active" && (late || !!stuck) };
      });
    if (!rows.length)
      return `<div class="paper"><p class="none">${S.joined ? "No proposed or current projects." : "Compass hasn't started work yet."}</p></div>`;
    const monday = d => d - ((new Date(d).getUTCDay() + 6) % 7) * DAY,
      start = monday(Math.min(today, ...rows.map(r => r.from))),
      end = monday(Math.max(today, ...rows.map(r => r.to))) + 7 * DAY,
      weeks = (end - start) / (7 * DAY),
      each = Math.ceil(weeks / 6),
      x = d => `${((100 * (d - start)) / (end - start)).toFixed(2)}%`,
      mid = d => x(d + DAY / 2);
    const lines = Array.from({ length: Math.ceil(weeks / each) }, (_, n) => start + n * each * 7 * DAY),
      grid =
        lines.map(d => `<i class="wk" style="left:${x(d)}"></i>`).join("") +
        `<i class="now-line" style="left:${mid(today)}"></i>`,
      SAY = { done: "done", due: "due", late: "late" };
    const row = ({ i, from, to, marks, note, bad }) =>
      `<li><div class="t-name"><button class="link in" data-id="${esc(i.id)}">${esc(i.title)}</button><p class="${bad ? "bad" : ""}">${note}</p></div><div class="t-line">${grid}<span class="t-bar ${undecided(i) ? "open" : ""}" style="left:${mid(from)};width:calc(${mid(to)} - ${mid(from)})"></span>${marks.map(m => `<span class="t-dot ${m.kind}" role="img" style="left:${mid(m.at)}" title="${esc(`${shortDate(iso(m.at))}, ${SAY[m.kind]}: ${m.steps.join("; ")}`)}" aria-label="${esc(`${shortDate(iso(m.at))}, ${SAY[m.kind]}: ${m.steps.join("; ")}`)}"></span>`).join("")}<span class="t-end" style="left:${mid(to)}">${shortDate(iso(to))}</span></div></li>`;
    const part = (label, l) => (l.length ? `<h2>${label}</h2><ul>${l.map(row).join("")}</ul>` : ""),
      wait = rows.filter(r => undecided(r.i)),
      on = rows.filter(r => !undecided(r.i)),
      first = on
        .map(r => day(r.i.measure.checkOn))
        .filter(d => d >= today)
        .sort((a, b) => a - b)[0];
    const said = [
      on.length && `${count(on.length, "project is", "projects are")} under way`,
      wait.length &&
        `${count(wait.length, "is", "are")} waiting for ${wait.every(r => r.i.stage === "changes_requested") ? "Compass's changes" : "a decision"}`,
    ]
      .filter(Boolean)
      .join(" and ");
    return `<div class="paper times"><h1>Timeline</h1><p class="why">${said}.${first ? ` The next result is due ${soon(first)}.` : ""}</p>
      <p class="key"><span><i class="t-dot done"></i>Step done</span><span><i class="t-dot due"></i>Step due</span><span><i class="t-dot late"></i>Step late</span><span><i class="t-bar"></i>Project under way, until its result is due</span><span><i class="t-bar open"></i>Waiting for a decision</span></p>
      <div class="t-head" aria-hidden="true"><span></span><div class="t-line">${lines.map(d => `<span style="left:${x(d)}">${shortDate(iso(d))}</span>`).join("")}<b style="left:${mid(today)}">Today</b></div></div>${part(wait.every(r => r.i.stage === "changes_requested") ? "Being revised" : "Waiting for a decision", wait)}${part("Under way", on)}</div>`;
  }
  const tabs = () =>
    `<div class="tabs" role="group" aria-label="View">${[
      ["projects", "List"],
      ["timeline", "Timeline"],
    ]
      .map(([k, label]) => `<button class="b" data-view="${k}" aria-pressed="${view === k}">${label}</button>`)
      .join("")}</div>`;
  function strip() {
    const undo = S.undo ? `<button class="b" data-undo>Undo</button>` : "";
    if (S.mode === "live")
      return S.busy || !S.said
        ? ""
        : `<div class="strip go" role="status"><p>${S.undo ? `${esc(S.undo)} ` : ""}Compass gets this when you press Play. It answers you before time moves on.</p>${undo}${S.unanswered ? `<button class="b" data-next="ask">Get an answer now</button>` : ""}</div>`;
    return S.tried
      ? `<div class="strip go" role="status"><p>${S.undo ? `${esc(S.undo)} ` : ""}You can try these buttons, but this is a recording, so Compass won't respond. Your changes disappear when you move to another moment.</p>${undo}<button class="b" data-next="reset">Back to the recording</button></div>`
      : `<div class="strip"><p>Frank owns the company. This is what he sees at this moment in the recording.</p></div>`;
  }
  const hiring = () =>
    S.hiring?.length
      ? `<section class="hiring" aria-label="Hiring"><h2>Hiring needs your answer</h2>${S.hiring.map(h => `<div class="ask"><b>${esc(h.role)}</b><p>${esc(h.why)}</p><p class="src">Hiring usually takes about ${h.takes} days and costs about ${usd(h.costs)}. Training takes more time after that.</p>${S.busy ? "" : `<div class="btns"><button class="b main" data-hire="${esc(h.id)}" data-yes="1">Start looking</button><button class="b" data-hire="${esc(h.id)}">Don't hire</button></div>`}</div>`).join("")}</section>`
      : "";
  function draw() {
    if (!S || !root.isConnected) return;
    const list = S.initiatives;
    S.front = new Map(waitingFor(list, S.now).map((i, n) => [i.id, n]));
    const key = JSON.stringify([{ ...S, doing: undefined }, view, cur, open, at, err, chosen, source]);
    if (key === last && root.querySelector(".cv")) {
      for (const x of root.querySelectorAll(".doing span")) x.textContent = S.doing ?? "";
      return;
    }
    placed = false;
    last = key;
    if (!list.some(i => i.id === cur)) {
      cur = null;
      chosen = false;
    }
    if (!cur) cur = GROUPS.flatMap(g => group(list, g))[0]?.id ?? null;
    const i = list.find(i => i.id === cur),
      was = root.contains(document.activeElement) ? document.activeElement : null,
      focus =
        was &&
        (was.id
          ? `#${CSS.escape(was.id)}`
          : was.tagName +
            Object.entries(was.dataset)
              .map(([k, v]) => `[data-${k}="${CSS.escape(v)}"]`)
              .join("")),
      rail = root.querySelector(".rail")?.scrollTop,
      caret = was?.selectionStart,
      chatting = !!root.querySelector(".discuss"),
      follow = atEnd(),
      heard = root.querySelectorAll(".discuss .talk li:not(.mine)").length;
    root.innerHTML = `<div class="cv">${strip()}${tabs()}${
      view === "timeline"
        ? timeline(list)
        : `${hiring()}${results(list)}${
            !i
              ? `<div class="paper"><p class="none">${S.joined ? "No recommendations yet." : "Compass hasn't started work yet."}</p>${S.later ? `<p class="none" style="padding-top:0"><button class="b main" data-next="first">Go to the first recommendations</button></p>` : ""}</div>`
              : `<div class="split ${chosen ? "opened" : ""}">
      <aside class="rail" aria-label="Recommendations and projects">${GROUPS.map(G => {
        const [name] = G,
          g = group(list, G);
        return g.length
          ? `<h2>${name} <span>${g.length}</span></h2>${g.map(i => `<button class="item ${needsYou(i) ? "you" : ""}" data-id="${esc(i.id)}" aria-current="${i.id === cur}"><b>${esc(i.title)}</b>${plainly(i) || i.stage === "changes_requested" ? "" : `<span class="flag">${stage(i)}</span>`}</button>`).join("")}`
          : "";
      }).join("")}</aside>
      <div class="paper-col"><button class="link back" data-back>All recommendations and projects</button><article class="paper">${i.outcome ? finished(i) : i.delegatedAt ? project(i) : brief(i)}</article></div></div>`
          }`
    }</div>`;
    const r = root.querySelector(".rail");
    if (r && rail) r.scrollTop = rail;
    if (chatting && root.querySelector(".discuss")) {
      if (follow) showEnd();
      else if (root.querySelectorAll(".discuss .talk li:not(.mine)").length > heard) missed = true;
    } else missed = false;
    if (missed)
      root.firstElementChild.insertAdjacentHTML(
        "beforeend",
        `<button class="b main news" data-news>New message</button>`,
      );
    const back = focus && /[#[]/.test(focus) && root.querySelector(focus);
    if (back) {
      back.focus({ preventScroll: true });
      try {
        back.setSelectionRange(caret, caret);
      } catch {}
    }
  }
  const step = by => {
    const w = waiting(),
      n = w.findIndex(i => i.id === cur),
      to = w[n + by];
    if (to) {
      cur = to.id;
      chosen = true;
      open = source = null;
      err = "";
      draw();
      top();
    }
  };
  document.addEventListener("keydown", e => {
    if (
      root.isConnected &&
      S &&
      !e.metaKey &&
      !e.ctrlKey &&
      !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) &&
      view === "projects" &&
      /^[jk]$/.test(e.key)
    )
      step(e.key === "j" ? 1 : -1);
  });
  const top = () => root.closest("main").scrollTo({ top: 0 });
  async function act(a, draft) {
    if (working) return;
    working = true;
    err = "";
    try {
      await api.act(a);
      if (draft) delete drafts[draft];
      const moved = a.do === "decline";
      open = null;
      chosen = true;
      if (moved) {
        cur = waiting()[0]?.id ?? a.id;
      }
      draw();
      if (moved) top();
    } catch (e) {
      err = e.message;
      draw();
    }
    working = false;
  }
  root.addEventListener(
    "toggle",
    e => {
      const k = e.target.dataset?.k;
      if (k && e.target.isConnected) unfolded[k === "results" ? k : cur + k] = e.target.open;
    },
    true,
  );
  root.addEventListener("input", e => {
    const d = e.target.dataset;
    if (d.draft) drafts[cur + d.draft] = e.target.value;
  });
  // capture, because scrolling doesn't bubble
  document.addEventListener(
    "scroll",
    () => {
      if (missed && root.isConnected && atEnd()) {
        missed = false;
        root.querySelector("[data-news]")?.remove();
      }
    },
    true,
  );
  root.addEventListener("keydown", e => {
    const box = e.target.dataset?.draft;
    if (!box || e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (e.target.id === "t-chat") send(at);
    else root.querySelector(`[data-send="${CSS.escape(box)}"]`)?.click();
  });
  root.addEventListener("change", e => {
    const d = e.target.dataset;
    if (d.perm) {
      heldOn(S.initiatives.find(i => i.id === cur))[e.target.checked ? "delete" : "add"](d.perm);
      last = "";
      draw();
    }
  });
  root.addEventListener("click", async e => {
    const b = e.target.closest("button, a.ref");
    if (!b || !b.closest(".cv")) return;
    if (b.tagName === "A") e.preventDefault();
    const d = b.dataset,
      id = cur;
    api.touched();
    if (d.view) {
      view = d.view;
      open = null;
      err = "";
      draw();
      top();
    } else if (d.id) {
      view = "projects";
      cur = d.id;
      chosen = true;
      open = source = null;
      err = "";
      draw();
      top();
    } else if (d.go) step(+d.go);
    else if ("back" in d) {
      chosen = false;
      open = null;
      draw();
      top();
    } else if (d.source) {
      source = source === d.source ? null : d.source;
      draw();
    } else if (d.off) act({ do: "turn_off", id, permission: +d.off });
    else if (d.records) api.openRecords(d.records);
    else if ("news" in d) showEnd();
    else if (d.pick)
      openChat(
        `other ${d.pick}`,
        `Please change the plan to this option: ${end(S.initiatives.find(i => i.id === cur).alternatives[d.pick].option)}`,
      );
    else if (d.chat) {
      if (open === "chat" && at === d.chat) {
        open = null;
        draw();
      } else openChat(d.chat);
    } else if (d.say) send(d.say);
    else if ("open" in d) {
      open = d.open || null;
      err = "";
      draw();
      if (open && open !== "stop") $(`t-${open}`)?.focus();
    } else if (d.hire) act({ do: "hiring", id: d.hire, yes: !!d.yes });
    else if (d.answer) act({ do: "answer", id, ask: d.answer, choice: d.choice });
    else if (d.step) act({ do: "step_done", id, number: +d.step });
    else if (d.do) act({ do: d.do, id });
    else if ("undo" in d || d.next) {
      b.disabled = true;
      try {
        await ("undo" in d ? api.undo() : api.next(d.next));
      } catch (x) {
        err = x.message;
      }
      last = "";
      draw();
    } else if (d.send) {
      const text = (drafts[id + d.send] ?? "").trim(),
        kind = d.send;
      if (!text && kind !== "delegate") {
        err = "Write a message first.";
        return draw();
      }
      act(
        {
          decline: { do: "decline", id, text },
          delegate: {
            do: "delegate",
            id,
            version: S.initiatives.find(i => i.id === id).version,
            withhold: S.initiatives
              .find(i => i.id === id)
              .permissions.flatMap((p, n) => (heldOn(S.initiatives.find(i => i.id === id)).has(permKey(p)) ? [n] : [])),
            ...(text ? { text } : {}),
          },
        }[kind],
        id + d.send,
      );
    }
  });
  return {
    show(state) {
      S = state;
      draw();
    },
    /** The recommendation or project on screen. */ get at() {
      return view === "projects" ? cur : null;
    },
    /** Turns to one recommendation or project, with one of its folds open. */ open(id, fold) {
      view = "projects";
      cur = id;
      chosen = true;
      open = source = null;
      err = "";
      if (fold) unfolded[id + fold] = true;
    },
  };
}

/** The owner's side applied to a copy, for trying things out in a recording. Mirrors ownerDoes in initiatives.ts. */
function tryOut(S, a) {
  const i = S.initiatives.find(i => i.id === a.id),
    log = (kind, text) => i.log.push({ at: S.now, by: "owner", kind, text });
  if (a.do === "comment") {
    log("comment", a.text);
    i.log.at(-1).about = { part: a.part, label: a.label };
  }
  if (a.do === "decline") {
    i.stage = "declined";
    i.readOn = S.now.slice(0, 10);
    log("decision", `Turned down: ${a.text}`);
  }
  if (a.do === "delegate") {
    i.granted = i.permissions.filter((_, n) => !a.withhold.includes(n));
    const kept = i.permissions.filter((_, n) => a.withhold.includes(n)).map(p => p.plainly);
    i.stage = "active";
    i.readOn = S.now.slice(0, 10);
    i.delegatedAt = S.now;
    i.limits = a.text;
    i.steps = i.plan.map(p => ({ ...p, status: "todo" }));
    log(
      "decision",
      ["Delegated to Compass.", a.text, kept.length && `Ask me first before you: ${kept.join("; ")}`]
        .filter(Boolean)
        .join(" "),
    );
  }
  if (a.do === "answer") {
    const q = i.asks.find(q => q.id === a.ask);
    q.answer = a.choice;
    if (q.grants && a.choice === q.recommended) i.granted.push(q.grants);
    log("decision", `${q.question} ${a.choice}.`);
  }
  if (a.do === "step_done") {
    Object.assign(i.steps[a.number - 1], { status: "done", doneAt: S.now });
    log("work", `Done: ${i.steps[a.number - 1].step}`);
  }
  if (a.do === "turn_off") {
    const p = i.granted[a.permission];
    p.off = true;
    log("decision", `No longer allowed: ${p.plainly}`);
  }
  if (a.do === "pause") {
    i.stage = "paused";
    log("decision", "Paused.");
  }
  if (a.do === "resume") {
    i.stage = "active";
    log("decision", "Resumed.");
  }
  if (a.do === "stop") {
    i.stage = "stopped";
    log("decision", "Stopped.");
  }
}
const DID = {
  comment: "Comment sent.",
  request_changes: "Changes requested.",
  decline: "Turned down.",
  delegate: "Delegated to Compass.",
  answer: "Answer sent.",
  step_done: "Marked done.",
  turn_off: "Turned off.",
  pause: "Paused.",
  resume: "Resumed.",
  stop: "Stopped.",
};
