// ---------- every agent in the run, and how each got where it is ----------
const agents = (() => {
  let root,
    run,
    timer,
    S,
    trace,
    shown,
    who = new URLSearchParams(location.hash.slice(1)).get("who") || "orchestrator",
    q = "",
    all = false;
  const open = new Set(),
    LATEST = 250;
  const clock = t =>
    t ? new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "";
  const span = (a, b = Date.now()) => {
    const s = Math.max(0, Math.round((b - a) / 1000));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  };
  const status = a =>
    a.state === "working"
      ? a.group === "orchestrator"
        ? "working"
        : `${a.group === "person" ? "deciding" : "working"} ${a.since ? span(a.since) : ""}`
      : a.group === "helper"
        ? `${a.state === "failed" ? "didn't finish" : "done"}${a.since && a.until ? ` in ${span(a.since, a.until)}` : ""}${a.costUsd ? `, $${a.costUsd.toFixed(2)}` : ""}`
        : "";
  const pretty = t => {
    try {
      const j = JSON.parse(t);
      return Object.keys(j).length === 1 && typeof j.source === "string" ? j.source : JSON.stringify(j, null, 2);
    } catch {
      return t;
    }
  };
  const args = t => {
    try {
      const j = JSON.parse(t);
      return Object.entries(j)
        .map(([k, v]) => `${k === "source" ? "" : `${k}: `}${typeof v === "string" ? v : JSON.stringify(v)}`)
        .join(", ");
    } catch {
      return t;
    }
  };
  const line = (t, n = 220) => {
    t = t.replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n) + "…" : t;
  };
  function step(s, i) {
    const k = `${who}/${i}`,
      box = (head, body) =>
        `<details data-k="${k}" ${open.has(k) ? "open" : ""}><summary>${head}</summary>${body}</details>`;
    const body =
      s.kind === "does"
        ? box(
            `<b>${esc(s.what)}</b> <span>${esc(line(args(s.text)))}</span>`,
            `${s.text === "{}" ? "" : `<pre>${esc(pretty(s.text))}</pre>`}${s.result === undefined ? "" : `<h4>${s.failed ? "It failed" : "Result"}</h4><pre>${esc(pretty(s.result))}</pre>`}`,
          )
        : s.kind === "told" && s.text.length > 160
          ? box(`<b>${esc(s.what ?? "Told")}</b> <span>${esc(line(s.text))}</span>`, `<pre>${esc(s.text)}</pre>`)
          : `<p>${s.kind === "told" ? `<b>${esc(s.what ?? "Told")}</b> ` : ""}${esc(s.text)}</p>`;
    return `<div class="step ${s.kind}${s.failed ? " bad" : ""}"><time>${clock(s.at)}</time><div>${body}</div></div>`;
  }
  function draw() {
    if (!root || !S) return;
    const g = k => S.agents.filter(a => a.group === k),
      helpers = g("helper"),
      rank = { working: 0, failed: 1, done: 1 },
      busy = l => l.filter(a => a.state === "working").length;
    const row = a =>
      `<button data-who="${esc(a.id)}" aria-pressed="${a.id === who}"><span class="row"><b>${esc(a.name)}</b><i class="${a.state}">${status(a)}</i></span><small>${esc(a.line || (a.group === "person" ? a.role : ""))}</small></button>`;
    put(
      root.querySelector(".sum"),
      `${S.done ? "Finished" : S.playing ? "Running now" : "Not running"}. ${S.now ? `Simulated time ${esc(S.now.replace("T", " "))}. ` : ""}${S.plain ? "Plain Claude" : "The orchestrator"} has checked in ${S.checkins} time${S.checkins === 1 ? "" : "s"}.${S.spent ? ` It and its helpers have cost $${S.spent.toFixed(2)} so far.` : ""}`,
    );
    put(
      root.querySelector(".list"),
      `<h2>${S.plain ? "AI helper" : "Compass"}</h2>${g("orchestrator").map(row).join("")}${
        helpers.length
          ? `<h2>${S.plain ? "Other agents" : "Compass's investigators and reviewers"}${busy(helpers) ? `, ${busy(helpers)} working` : ""}</h2>${helpers
              .map((a, i) => [a, i])
              .sort((x, y) => rank[x[0].state] - rank[y[0].state] || y[1] - x[1])
              .map(x => row(x[0]))
              .join("")}`
          : ""
      }<h2>Employees${busy(g("person")) ? `, ${busy(g("person"))} deciding` : ""}</h2>${g("person").map(row).join("")}`,
    );
    const a = S.agents.find(x => x.id === who);
    if (!a) return;
    put(root.querySelector(".title"), `<h2>${esc(a.name)}</h2>`);
    put(
      root.querySelector(".state"),
      `<span class="st ${a.state}">${esc(a.role)}${status(a) ? `, ${status(a)}` : ""}</span>`,
    );
    put(root.querySelector(".about"), esc(a.group === "helper" ? a.line : ""));
    const box = root.querySelector(".steps");
    if (trace?.id !== who) return put(box, `<p class="empty">Loading…</p>`);
    const hits = trace.steps
        .map((s, i) => [s, i])
        .filter(([s]) => !q || `${s.what ?? ""} ${s.text} ${s.result ?? ""}`.toLowerCase().includes(q)),
      some = all ? hits : hits.slice(-LATEST),
      fresh = shown !== who,
      end = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    put(
      box,
      `${hits.length > some.length ? `<p><button class="btn" data-all>Show the ${hits.length - some.length} earlier steps</button></p>` : ""}${some.map(x => step(...x)).join("") || `<p class="empty">${q ? "Nothing in this agent's work matches that search." : a.group === "orchestrator" ? "Compass hasn't started work yet. Its steps appear here when it does." : a.group === "person" ? `${esc(a.name)} hasn't had anything to decide yet. Their steps appear here when they do.` : "This agent has just started. Its steps appear here as it works."}</p>`}`,
    );
    if (fresh || end) box.scrollTop = fresh && a.group === "helper" && a.state !== "working" ? 0 : box.scrollHeight;
    shown = who; // follows along, unless you've scrolled up
  }
  const get = async p => {
    const r = await fetch(`agents/${encodeURIComponent(run)}${p}`);
    if (r.ok) return r.json();
    const { error } = await r.json().catch(() => ({}));
    throw Object.assign(new Error(error), { code: r.status });
  };
  async function tick() {
    const mine = run;
    clearTimeout(timer);
    try {
      const s = await get("");
      if (mine !== run || !root) return;
      S = s;
      root.querySelector(".agents").hidden = false;
      if (!S.agents.some(a => a.id === who)) who = "orchestrator";
      const a = S.agents.find(x => x.id === who),
        k = `${a.steps}/${a.state}`;
      draw();
      if (trace?.id !== who || trace.k !== k) {
        const w = who,
          t = await get(`/${encodeURIComponent(w)}`);
        if (mine !== run || !root) return;
        if (w === who) {
          trace = { ...t, k };
          draw();
        }
      }
    } catch (e) {
      if (root) {
        root.querySelector(".sum").textContent =
          e.code === 404
            ? "The agents' work for this run can't be found, so there is nothing to show here."
            : e.code && e.message
              ? e.message
              : "The simulation isn't answering. This page keeps trying.";
        root.querySelector(".sum").dataset.h = "";
        root.querySelector(".agents").hidden = !S;
      }
    }
    clearTimeout(timer);
    if (root && mine === run) timer = setTimeout(tick, 2000);
  }
  return {
    get who() {
      return who;
    },
    show(el, id) {
      if (run !== id) {
        S = trace = shown = undefined;
        open.clear();
      }
      run = id;
      shown = undefined;
      el.innerHTML = `<div class="page-head"><h1>Agents</h1><p class="sum">Loading…</p></div><div class="agents fill" hidden><div class="list" role="navigation" aria-label="Agents"></div><section class="trace"><div class="top"><div class="title"></div><div class="state"></div><input type="search" placeholder="Search" aria-label="Search this agent's work" value="${esc(q)}"><p class="about"></p></div><div class="steps" tabindex="0"></div></section></div>`;
      root = el;
      el.querySelector(".list").onclick = e => {
        const b = e.target.closest("[data-who]");
        if (!b) return;
        who = b.dataset.who;
        all = false;
        saveHash();
        draw();
        tick();
        if (innerWidth <= 820) el.querySelector(".trace").scrollIntoView();
      };
      el.querySelector(".top input").oninput = e => {
        q = e.target.value.toLowerCase();
        draw();
      };
      const steps = el.querySelector(".steps");
      steps.onclick = e => {
        if (e.target.closest("[data-all]")) {
          all = true;
          draw();
        }
      };
      steps.addEventListener(
        "toggle",
        e => {
          const k = e.target.dataset?.k;
          if (k) e.target.open ? open.add(k) : open.delete(k);
        },
        true,
      );
      tick();
    },
    hide() {
      root = undefined;
      clearTimeout(timer);
    },
  };
})();
