// Makes the pages and PDFs of the capability prediction, the product proposal and the alternatives from the documents they were written in.
//   npm run documents -- exports --author "Name" --site https://example.com
// `exports` holds prediction.html, proposal.html and alternatives.html, as the documents export them, and the code of a document's chart
// next to it (prediction.chart.jsx). The words aren't changed. The links in the PDFs go to --site.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { arg } from "../src/args.js";
import { DOCUMENTS, documentPage } from "../src/documents/pages.js";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  from = process.argv[2],
  author = arg("author"),
  site = arg("site")?.replace(/\/$/, "");
if (!from || from.startsWith("--") || !author || !site)
  throw new Error('say where the exports are, --author "Name" and --site https://address');

const wordsOf = (html: string) =>
  html
    .replace(/<figure[\s\S]*?<figcaption>/g, "")
    .replace(/<\/?(strong|em|span|a)\b[^>]*>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A chart is a small React component that draws an SVG from its rows. This draws it once, as text. */
function draw(code: string): string {
  type Props = Record<string, unknown> | null;
  const text = (x: unknown): string =>
      Array.isArray(x)
        ? x.map(text).join("")
        : x && typeof x === "object" && "svg" in x
          ? String(x.svg)
          : x === null || x === undefined || typeof x === "boolean"
            ? ""
            : escape(String(x)),
    escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    element = (type: unknown, props: Props, ...children: unknown[]) => {
      if (typeof type === "function") return type(props, children[0]);
      const attributes = Object.entries(props ?? {})
        .filter(([k]) => k !== "key" && !k.startsWith("data-"))
        .map(
          ([k, v]) =>
            ` ${/^(stroke|font|text|fill)[A-Z]/.test(k) ? k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`) : k}="${escape(String(v))}"`,
        );
      return { svg: `<${type}${attributes.join("")}>${text(children)}</${type}>` };
    },
    Visualize = (p: { sources: Record<string, { data: unknown }> }, child: (x: object) => unknown) =>
      child({ ...Object.fromEntries(Object.entries(p.sources).map(([k, s]) => [k, s.data])), datum: () => ({}) }),
    module = { exports: {} as { default?: () => unknown } };
  runInNewContext(transformSync(code, { loader: "jsx", jsxFactory: "drawn.element", format: "cjs" }).code, {
    module,
    drawn: { element },
    claude: { Visualize },
  });
  return text(module.exports.default!());
}

for (const d of DOCUMENTS) {
  const source = readFileSync(join(from, `${d.id}.html`), "utf8"),
    chart = join(from, `${d.id}.chart.jsx`);
  let html = source
    .replace(
      /<time [^>]*datetime="([\d-]+)">[^<]*<\/time>/g,
      (_, day: string) =>
        `<time datetime="${day}">${new Date(`${day}T12:00Z`).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })}</time>`,
    )
    .replace(/<span data-atom="mention"[^>]*>[^<]*<\/span>/g, author)
    .replace(/<span style="[^"]*">([\s\S]*?)<\/span>/g, "$1")
    .replace(/<\/strong><strong>/g, "")
    .replace(/<figure data-embed="[^"]*">/g, () => {
      if (!existsSync(chart)) throw new Error(`${d.id} has a chart, so its code has to be in ${chart}`);
      return `<figure><div class="chart">${draw(readFileSync(chart, "utf8"))}</div>`;
    });
  for (const x of DOCUMENTS) html = html.replaceAll(`href="${x.source}"`, `href="/${x.id}"`);
  for (const [words, to] of Object.entries(d.links ?? {})) {
    if (html.split(words).length !== 2) throw new Error(`${d.id} should say "${words}" once, for the link to ${to}`);
    html = html.replace(words, `<a href="${to}">${words}</a>`);
  }
  // a link within the document leads to the heading that its words name
  html = html.replace(/<a href="#[\w.]+">([^<]*)<\/a>/g, (_, words: string) => {
    if (!html.includes(` id="${words}">`)) throw new Error(`${d.id} has no heading "${words}" for its link`);
    return `<a href="#${words}">${words}</a>`;
  });
  // nobody else can open the documents that aren't on the site
  html = html.replace(/<a href="https:\/\/claude\.ai\/[^"]*">([\s\S]*?)<\/a>/g, (_, words: string) => {
    console.log(`${d.id}: "${words}" links to a document that isn't on the site, so it's shown without the link`);
    return words;
  });
  const byline = /<p><time[\s\S]*?<\/p>/;
  if (wordsOf(html.replace(byline, "")) !== wordsOf(source.replace(byline, "")))
    throw new Error(`the words of ${d.id} changed`);
  const odd = /[\w.+-]+@[\w-]+\.\w+|<(script|style|iframe|ins|del|img)\b|data-atom|\son\w+=/.exec(html);
  if (odd) throw new Error(`${d.id} holds something that doesn't belong on a public page: ${odd[0]}`);
  writeFileSync(new URL(`../src/documents/${d.id}.html`, import.meta.url), html);

  const work = mkdtempSync(join(tmpdir(), "documents-"));
  try {
    writeFileSync(join(work, "page.html"), documentPage(d.id).replace(/href="\/(?!\/)/g, `href="${site}/`));
    execFileSync(
      CHROME,
      [
        "--headless",
        "--disable-gpu",
        "--no-first-run",
        `--user-data-dir=${join(work, "chrome")}`,
        "--no-pdf-header-footer",
        `--print-to-pdf=${new URL(`../src/documents/${d.id}.pdf`, import.meta.url).pathname}`,
        pathToFileURL(join(work, "page.html")).href,
      ],
      { stdio: "ignore", timeout: 60_000 },
    );
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  const pages = readFileSync(new URL(`../src/documents/${d.id}.pdf`, import.meta.url), "latin1").match(
    /\/Type \/Page\b/g,
  )!.length;
  console.log(`${d.id}: page and PDF made, ${pages} pages`);
  if (d.onePage && pages > 1) throw new Error(`${d.id} doesn't fit on one page any more`);
}
