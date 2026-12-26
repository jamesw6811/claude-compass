// The setup, as the business owner sees it: one step at a time. Every button here sends the name of a control in setup.ts.
// `setup` (in-browser.ts) keeps the answers, `leave()` goes back to the explainer, and `begin()` opens the recorded first day.
function setupView({ setup, leave, begin }) {
  const root = document.createElement("div");
  root.className = "su";
  document.body.append(root);
  let W = null,
    S = null,
    err = "",
    over = false,
    drawn = "",
    typed = {},
    timers = {},
    newRule = "";
  const $ = q => root.querySelector(q),
    first = n => n.split(" ")[0];
  const send = (path, body = {}) => {
    err = setup.send(path, body);
    if (err) draw();
    return !err;
  };
  const press = (control, args) => send("press", { control, args });
  /** Whatever is half typed goes first, so nothing is lost when a button follows it. */
  const flush = () => {
    for (const k of Object.keys(timers)) {
      clearTimeout(timers[k]);
      delete timers[k];
      put(k);
    }
  };
  const BOX = {
    words: { control: "write_goals", value: () => S.words },
    announcement: { control: "write_announcement", value: () => S.announcement },
  };
  /** Send what's in a text box. A rule left empty is taken off the list. */
  const put = k => {
    const rule = k.startsWith("rule-") && k.slice(5),
      text = typed[k];
    return !rule
      ? press(BOX[k].control, { text })
      : S.rules.some(r => r.id === rule)
        ? press("change_rule", { rule, text })
        : null;
  };

  const btn = (control, label, o = {}) =>
    `<button class="b ${o.kind ?? ""}" data-k="${esc(control + JSON.stringify(o.args ?? {}))}" data-press="${control}" data-args="${esc(JSON.stringify(o.args ?? {}))}" ${o.off ? "disabled" : ""} ${o.name ? `aria-label="${esc(o.name)}"` : ""}>${label}</button>`;
  const on = id => S.systems[id] === "on",
    links = () => W.systems.filter(x => on(x.id));
  const tick = (control, args, label, checked, spot) =>
    `<label class="tick"><input type="checkbox" data-k="${esc(spot)}" data-check="${control}" data-args="${esc(JSON.stringify(args))}" ${checked ? "checked" : ""}><span>${label}</span></label>`;
  const box = (key, label, hint, rows) =>
    `<div class="field"><label for="su-${key}">${label}</label><textarea id="su-${key}" data-k="${key}" data-box="${key}" rows="${rows}" maxlength="1500" placeholder="${esc(hint)}">${esc(timers[key] ? typed[key] : BOX[key].value())}</textarea></div>`;
  const pickOne = (control, name, options, value, args, spot) =>
    `<fieldset class="pick"><legend>${esc(name)}</legend>${options.map(([v, l]) => `<label><input type="radio" name="${spot}" data-k="${spot}-${v}" data-check="${control}" data-args="${esc(JSON.stringify(args(v)))}" ${v === value ? "checked" : ""}><span>${l}</span></label>`).join("")}</fieldset>`;

  const STEP = {
    hello:
      () => `<h1>Hi ${esc(W.owner)}, I'm Compass.</h1><p class="big">I'll look through your systems, talk to your team, and suggest ways to save ${esc(W.company)} time and money.</p>
      <ol class="how"><li>First, connect your systems and tell your team about me.</li><li>Once a day, I show you my recommendations and what each one could save you.</li><li>If you approve a recommendation, I carry it out and report the result.</li></ol>
      <p>Setup takes about five minutes.</p>`,
    goals: () =>
      `<h1>What do you want help with?</h1><p>Pick as many as you like.</p><div class="ticks">${W.goals.map(g => tick("choose_goal", { goal: g.id }, esc(g.name), S.goals.includes(g.id), `goal-${g.id}`)).join("")}</div>${box("words", "In your own words", "What keeps going wrong? What have you already tried?", 4)}`,
    systems: () => {
      const left = W.systems.filter(x => !on(x.id)).length;
      const row = x =>
        `<li class="sys"><div><b>${esc(x.name)}</b> <span class="soft">${esc(x.kind)}</span>${on(x.id) && S.found[x.id] ? `<p class="found">${esc(S.found[x.id])}.</p>` : ""}</div>${on(x.id) ? `<div class="done"><span class="ok">Connected</span>${btn("disconnect", "Disconnect", { kind: "link", args: { system: x.id }, name: `Disconnect ${x.name}` })}</div>` : btn("connect", "Connect", { args: { system: x.id }, name: `Connect ${x.name}` })}</li>`;
      return `<h1>Connect your systems</h1><p>I won't change anything in them without your approval.</p>
      <div class="bar"><span>${links().length} of ${W.systems.length} connected</span>${left ? btn("connect_all", left === W.systems.length ? "Connect all" : "Connect the rest") : ""}</div>
      <h2>Start with these</h2><ul>${W.systems
        .filter(x => x.first)
        .map(row)
        .join("")}</ul><h2>The rest</h2><ul>${W.systems
        .filter(x => !x.first)
        .map(row)
        .join("")}</ul>`;
    },
    team: () => `<h1>Tell your team</h1><p>I'll ask your employees questions. Tell them about me before I start.</p>
      ${tick("post_announcement", {}, `Post this message in Huddle when I start${on("chat") ? "" : ` <span class="soft">Connect Huddle first</span>`}`, S.announce, "announce")}${S.announce ? box("announcement", "Message to your team", "What should your team know?", 7) : ""}
      <h2>Who can I message?</h2><div class="ticks two">${W.team.map(p => tick("include_person", { person: p.id }, `${esc(p.name)} <span class="soft">${esc(p.role)}</span>`, S.people[p.id], `person-${p.id}`)).join("")}</div>`,
    rules: () => {
      const more = W.rules.filter(r => !S.rules.some(x => x.id === r.id || x.text === r.text));
      return `<h1>Ground rules</h1><p>I won't change how you work, contact customers or spend money without your approval. Add anything else I should know.</p>
      <ul class="rules">${S.rules.map(r => `<li><textarea rows="1" data-k="rule-${esc(r.id)}" data-box="rule-${esc(r.id)}" maxlength="300" aria-label="Rule">${esc(timers[`rule-${r.id}`] ? typed[`rule-${r.id}`] : r.text)}</textarea>${btn("remove_rule", "Remove", { kind: "link", args: { rule: r.id }, name: `Remove rule: ${r.text}` })}</li>`).join("")}
        <li><input id="su-new-rule" data-k="new-rule" maxlength="300" aria-label="Add your own rule" placeholder="Add your own" value="${esc(newRule)}"><button class="b link" data-add-rule data-k="add-rule">Add</button></li></ul>
      ${more.length ? `<h2>Suggestions</h2><div class="offers">${more.map(r => btn("add_rule", `<span aria-hidden="true">+</span> ${esc(r.text)}`, { args: { text: r.text }, name: `Add rule: ${r.text}` })).join("")}</div>` : ""}
      <h2>When should I bring you recommendations?</h2>${pickOne(
        "set_time",
        "Time of day",
        W.times.map(t => [t.id, t.name]),
        S.time,
        v => ({ time: v }),
        "time",
      )}`;
    },
    start: () => {
      const rules = S.rules.filter(r => r.text.trim()),
        yes = W.team.filter(p => S.people[p.id]),
        time = W.times.find(t => t.id === S.time).name,
        and = l => (l.length > 1 ? `${l.slice(0, -1).join(", ")}${l.length > 2 ? "," : ""} and ${l.at(-1)}` : l[0]);
      if (S.started)
        return `<h1>I've started, ${esc(W.owner)}.</h1><ol class="how"><li><b>Now</b> I'm reading ${esc(and(links().map(x => x.name)))}.</li><li><b>Today</b> ${on("chat") ? (S.announce ? (yes.length ? "I'll post your message, then start asking your team questions." : "I'll post your message.") : yes.length ? "I'll ask your team a few questions." : "I'll work from your systems without messaging anyone.") : "I'll work from your systems without messaging anyone."}</li><li><b>At ${time}</b> I'll show you what I have so far.</li></ol><p class="note">This is a mockup. The first day you can watch next is a recording and doesn't use your answers.</p>`;
      const row = (step, name, text, warn) =>
          `<li><div><b>${name}</b><p class="${warn ? "warn" : ""}">${esc(text)}</p></div><button class="b link" data-k="change-${step}" data-press="go_to_step" data-args="${esc(JSON.stringify({ step }))}" aria-label="Change ${name.toLowerCase()}">Change</button></li>`,
        goals = W.goals.filter(g => S.goals.includes(g.id)).map(g => g.name);
      return `<h1>${links().length ? "Ready to start" : "Connect a system to start"}</h1><ul class="sum">
        ${row("goals", "Your goals", [...goals, ...(S.words.trim() ? [`“${S.words.trim()}”`] : [])].join(". ") || "None picked.")}
        ${row("systems", "Your systems", links().length ? `I can read ${and(links().map(x => x.name))}.` : "None connected. I need at least one to start.", !links().length)}
        ${row("team", "Your team", `${yes.length === W.team.length ? "I can message everyone" : yes.length ? `I can message ${and(yes.map(p => first(p.name)))}` : "I won't message anyone"}. ${!S.announce ? "Your team won't get a message when I start." : on("chat") ? "I'll post your message in Huddle when I start." : "To post your message, connect Huddle."}`, S.announce && !on("chat") && links().length)}
        ${row("rules", "Ground rules", `${rules.length ? `${rules.length} rule${rules.length > 1 ? "s" : ""}` : "None"}. I'll have recommendations for you at ${time} each day.`)}</ul>`;
    },
  };
  function sheet() {
    const w = W.systems.filter(x => S.systems[x.id] === "signing"),
      x = w[0];
    if (!x) return "";
    return `<div class="veil"><section class="signin" role="dialog" aria-labelledby="su-sign"><header>${esc(x.name)}<span>${w.length > 1 ? `${w.length} to go` : ""}</span></header><h2 id="su-sign">Connect Compass to ${esc(x.name)}?</h2><p>Compass can read:</p><ul>${x.sees.map(t => `<li>${esc(t)}</li>`).join("")}</ul>${x.withYes ? `<p>If you approve a change, Compass can also:</p><ul>${x.withYes.map(t => `<li>${esc(t)}</li>`).join("")}</ul>` : `<p>${esc(x.anytime ?? "Compass can't change anything here.")}</p>`}<div class="btns">${btn("approve_sign_in", "Allow", { kind: "main", args: { system: x.id } })}${btn("close_sign_in", w.length > 1 ? "Cancel all" : "Cancel")}</div><p class="soft">In the real product, this is ${esc(x.name)}'s own sign-in page.</p></section></div>`;
  }
  function draw() {
    const at = W.steps.findIndex(x => x.id === S.step),
      a = document.activeElement,
      key = root.contains(a) ? a.dataset.k : null,
      sel = key && a.selectionStart != null ? [a.selectionStart, a.selectionEnd] : null,
      moved = drawn !== S.step + S.started,
      open = W.systems.some(x => S.systems[x.id] === "signing"),
      wasOpen = !!$(".signin"),
      scroll = $(".step")?.scrollTop ?? 0;
    if (!$(".step"))
      root.innerHTML = `<header class="top"><button class="b" data-close data-k="close"><span aria-hidden="true">←</span> Back to Explainer</button><b>Compass</b><nav aria-label="Setup steps"></nav><button class="b link" data-over data-k="over"></button><p class="mock"><b>This is a mockup.</b> You are Frank, who owns the simulated company. Your answers aren't saved or sent anywhere, and they don't change the simulation.</p></header>
      <main><div class="step" tabindex="-1"></div><div class="foot"></div><div class="over"></div></main>`;
    $("nav").innerHTML =
      W.steps
        .map(
          (x, i) =>
            `<button data-k="nav-${x.id}" data-press="go_to_step" data-args="${esc(JSON.stringify({ step: x.id }))}" class="${S.seen.includes(x.id) && i !== at ? "seen" : ""}" ${i === at ? 'aria-current="step"' : ""}>${esc(x.name)}</button>`,
        )
        .join("") + `<span class="count">Step ${at + 1} of ${W.steps.length}: ${esc(W.steps[at].name)}</span>`;
    $("[data-over]").textContent = over ? "Erase my answers?" : "Start over";
    $(".step").innerHTML = STEP[S.step]();
    $(".step").inert = $(".foot").inert = open;
    const next = W.steps[at + 1],
      none = !links().length;
    $(".foot").innerHTML =
      `${err ? `<p class="err" role="alert">${esc(err)}</p>` : ""}${at && !S.started ? btn("back", "Back") : ""}${S.started ? `<button class="b main" data-watch data-k="watch">Watch the first day</button>` : next ? btn("next", at === 0 ? "Start setup" : S.step === "systems" && none ? "Skip for now" : "Next", { kind: "main" }) : btn("start", "Start Compass", { kind: "main", off: none })}`;
    $(".over").innerHTML = sheet();
    if (open && !wasOpen) $(".signin .main").focus({ preventScroll: true });
    else if (moved && drawn) {
      $(".step").focus({ preventScroll: true });
    } else if (key && document.activeElement?.dataset?.k !== key) {
      const n = root.querySelector(`[data-k="${CSS.escape(key)}"]`) ?? (open ? $(".signin .main") : $(".step"));
      n.focus({ preventScroll: true });
      if (sel && n.setSelectionRange) n.setSelectionRange(...sel);
    }
    $(".step").scrollTop = moved ? 0 : scroll;
    drawn = S.step + S.started;
  }
  root.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset;
    if (d.over === undefined && over) {
      over = false;
      draw();
    }
    if (d.press) {
      flush();
      press(d.press, JSON.parse(d.args));
    } else if (d.addRule !== undefined) addRule();
    else if (d.over !== undefined) {
      if (!over) {
        over = true;
        draw();
      } else {
        over = false;
        newRule = "";
        for (const k in timers) {
          clearTimeout(timers[k]);
          delete timers[k];
        }
        send("over");
      }
    } else if (d.watch !== undefined) {
      begin();
    } else if (d.close !== undefined) {
      flush();
      leave();
    }
  });
  root.addEventListener("change", e => {
    const d = e.target.dataset;
    if (!d.check) return;
    const a = JSON.parse(d.args);
    if (e.target.type === "checkbox")
      a[{ choose_goal: "chosen", include_person: "include", post_announcement: "post" }[d.check]] = e.target.checked;
    press(d.check, a);
  });
  root.addEventListener("focusout", e => {
    const k = e.target.dataset?.box;
    if (!k?.startsWith("rule-") || e.target.value.trim() || !root.contains(e.target)) return;
    clearTimeout(timers[k]);
    delete timers[k];
    if (S.rules.some(r => r.id === k.slice(5))) press("remove_rule", { rule: k.slice(5) });
  });
  root.addEventListener("input", e => {
    if (e.target.id === "su-new-rule") newRule = e.target.value;
    const k = e.target.dataset.box;
    if (!k) return;
    typed[k] = e.target.value;
    clearTimeout(timers[k]);
    timers[k] = setTimeout(() => {
      delete timers[k];
      put(k);
    }, 500);
  });
  const addRule = () => {
    const text = newRule.trim();
    if (!text) return $("#su-new-rule").focus();
    flush();
    if (press("add_rule", { text })) {
      newRule = "";
      draw();
      $("#su-new-rule").focus();
    }
  };
  root.addEventListener("keydown", e => {
    if (e.key === "Enter" && e.target.id === "su-new-rule") {
      e.preventDefault();
      addRule();
    } else if (e.key === "Enter" && e.target.dataset.box?.startsWith("rule-")) {
      e.preventDefault();
      e.target.blur();
    } else if (e.key === "Escape" && $(".signin")) press("close_sign_in");
  });

  W = setup.words;
  setup.watch(s => {
    S = s;
    err = "";
    draw();
  });
}
