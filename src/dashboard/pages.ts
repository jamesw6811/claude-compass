// Puts the pages together from their own files: the dashboard, Frank's page, and the demo around them.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const PARTS: Record<string, string> = {
  BASE_CSS: "./base.css",
  SHARED_JS: "./shared.js",
  CLIENT_VIEW_CSS: "../owner/client-view.css",
  CLIENT_VIEW_JS: "../owner/client-view.js",
  AGENTS_VIEW_CSS: "./agents-view.css",
  AGENTS_VIEW_JS: "./agents-view.js",
  CODE_JS: "./code.js",
  SETUP_CSS: "../onboarding/view.css",
  SETUP_JS: "../onboarding/view.js",
  BAR_CSS: "../demo/bar.css",
  TAKE_OVER: "../demo/take-over.html",
};
const page = (path: string, html = read(path)) =>
  html.replace(/\/\*([A-Z_]+)\*\/(?! ?null)/g, (all, name: string) => (PARTS[name] ? read(PARTS[name]) : all));
const embed = (html: string, name: string, data: string) =>
  html.replace(new RegExp(`/\\*${name}\\*/ ?null`), () => data.replace(/</g, "\\u003c"));

/** With data, the page is self-contained and needs no server. */
export const dashboardPage = (data?: string) => embed(page("./index.html"), "EMBEDDED", data ?? "null");
/** The dashboard inside Frank's page: the company's records up to now. Frank's own view and the agents have tabs of their own there. */
export const companyPage = () =>
  dashboardPage().replace(
    "</head>",
    () =>
      `<style>.brand, #runs, #theme, nav [data-p="client"], nav [data-p="agents"], footer { display: none !important; }</style></head>`,
  );
export const frankPage = () => page("../owner/frank.html");

/** The setup as a mockup that runs in the browser. `found` is what each system holds. */
export function onboardingPage(found: Record<string, string>) {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL("../onboarding/in-browser.ts", import.meta.url))],
    bundle: true,
    write: false,
    minify: true,
    format: "iife",
    globalName: "onboarding",
    platform: "browser",
  });
  return embed(page("../onboarding/mockup.html"), "DATA", JSON.stringify(found)).replace("/*IN_BROWSER*/", () =>
    outputFiles[0].text.replace(/<\/script/gi, "<\\/script"),
  );
}
/** What someone sees who opens a session that has ended. */
export const overPage = (why: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>This session has ended</title><style>${page("./base.css")}${page("../demo/bar.css")}</style></head><body style="display: block"><div class="bar"><a class="button" href="/"><span aria-hidden="true">←</span>&nbsp;Back to Explainer</a><div class="say"><b>This session has ended</b><p>${why.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p></div></div></body></html>`;
export const landingPage = (data: unknown) => embed(page("../demo/landing.html"), "DATA", JSON.stringify(data));

/** The recorded week, with the demo's bar over it. */
export const recordedPage = (data: unknown) =>
  dashboardPage()
    .replace(
      "</head>",
      () =>
        `<style>${page("../demo/bar.css")} body { grid-template-rows: auto auto 1fr auto; } #runs { display: none !important; }</style></head>`,
    )
    .replace("<header>", () => `${embed(page("../demo/recorded-bar.html"), "DATA", JSON.stringify(data))}<header>`);
