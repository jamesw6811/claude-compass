// The contents page and the two documents around the prototype. scripts/documents.ts makes the documents' files.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
interface Doc {
  id: string;
  name: string;
  /** where it is written; a link to it there becomes a link to its page here */ source: string;
  next: [path: string, name: string];
  /** words that link to another page of the site */ links?: Record<string, string>;
  /** it has to fit on one page of the PDF */ onePage?: boolean;
}
export const DOCUMENTS: Doc[] = [
  {
    id: "prediction",
    name: "Capability prediction",
    source: "https://claude.ai/artifact/GyuS11Z373pfMotNnRS7xg",
    next: ["/proposal", "Product proposal"],
    onePage: true,
  },
  {
    id: "proposal",
    name: "Product proposal",
    source: "https://claude.ai/artifact/C583ptfPmKzhtc4JGLYWPx",
    next: ["/explainer", "Prototype"],
    links: { "simulated companies": "/explainer" },
  },
  {
    id: "alternatives",
    name: "Alternatives considered",
    source: "https://claude.ai/artifact/3hyVEvqU5qoXyA8o8XNpFu",
    next: ["/", "Contents"],
  },
];
const styled = (html: string) =>
  html
    .replace("/*BASE_CSS*/", () => read("../dashboard/base.css"))
    .replace("/*BAR_CSS*/", () => read("../demo/bar.css"));

export function documentPage(id: string) {
  const d = DOCUMENTS.find(d => d.id === id)!,
    text = read(`./${id}.html`),
    title = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(text)![1];
  return styled(read("./document.html"))
    .replace("/*ONE_PAGE_CSS*/", () => (d.onePage ? read("./one-page.css") : ""))
    .replace("<!--TITLE-->", () => title)
    .replaceAll("<!--ID-->", id)
    .replace("<!--NAME-->", () => d.name)
    .replace("<!--TEXT-->", () => text)
    .replace("<!--NEXT-->", () => `<a href="${d.next[0]}">${d.next[1]}</a>`);
}

/** `code` is where the repository is. */
export const contentsPage = (code?: string) =>
  styled(read("./contents.html")).replace("<!--CODE-->", () =>
    code ? `<a href="${code}">Code and README</a>` : "Code and README <small>Not online yet</small>",
  );
