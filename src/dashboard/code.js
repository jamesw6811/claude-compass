// The source of the apps Compass wrote, to read. It is shown as text and never run.
const codeWords = new Set(
  "as async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof interface let new null of return static super switch this throw true try type typeof undefined var void while yield".split(
    " ",
  ),
);
/** JavaScript or TypeScript as lines of HTML, with each kind of word in a class of its own. */
function codeLines(source) {
  const token =
    /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?)|(\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*)|(\b\d[\w.]*)|([A-Za-z_$][\w$]*)|(\s+)|([\s\S])/g;
  let out = "",
    before = ""; // the last thing that wasn't a space, which tells a pattern from a division
  const add = (kind, text) => {
    out += kind
      ? text
          .split("\n")
          .map(t => t && `<i class="${kind}">${esc(t)}</i>`)
          .join("\n")
      : esc(text);
  };
  for (let m; (m = token.exec(source));) {
    let [text, comment, string, pattern, number, word, space] = m;
    if (pattern && /[\w$)\]]$/.test(before) && !/^(return|typeof|case|in|of)$/.test(before)) {
      text = "/";
      pattern = undefined;
      token.lastIndex = m.index + 1;
    }
    const called = word && /^\s*\(/.test(source.slice(token.lastIndex, token.lastIndex + 20));
    add(
      comment
        ? "c-note"
        : string || pattern
          ? "c-text"
          : number
            ? "c-num"
            : word && codeWords.has(word)
              ? "c-word"
              : called
                ? "c-call"
                : "",
      text,
    );
    if (!space && !comment) before = text;
  }
  return out.split("\n");
}

/** `versions` are those of one app that had been turned on by the time on screen, oldest first. */
function codeViewer(dialog) {
  let l = [],
    n = 0;
  const draw = () => {
    const v = l[n];
    dialog.innerHTML = `<div class="c-head"><h2 id="c-name">${esc(v.name)}</h2>${
      l.length > 1
        ? `<label>Version <select data-version>${l.map((x, k) => `<option value="${k}" ${k === n ? "selected" : ""}>${x.version}, from ${esc(x.when)}</option>`).join("")}</select></label>`
        : `<span class="muted">Version ${v.version}, from ${esc(v.when)}</span>`
    }<button class="btn" data-shut>Close</button></div>${v.description ? `<p>${esc(v.description)}</p>` : ""}${
      v.source === undefined
        ? `<p class="empty">${esc(v.trouble ?? "This recording doesn't hold the code of this version.")}</p>`
        : `<pre tabindex="0" aria-label="Source code"><code>${codeLines(v.source.replace(/\n$/, ""))
            .map(x => `<span>${x}\n</span>`)
            .join("")}</code></pre>`
    }`;
  };
  dialog.addEventListener("change", e => {
    if (!e.target.matches("[data-version]")) return;
    n = +e.target.value;
    draw();
    dialog.querySelector("[data-version]").focus();
  });
  dialog.addEventListener("click", e => {
    if (e.target === dialog || e.target.closest("[data-shut]")) dialog.close();
  });
  return versions => {
    l = versions;
    n = l.length - 1;
    draw();
    if (!dialog.open) dialog.showModal();
  };
}
