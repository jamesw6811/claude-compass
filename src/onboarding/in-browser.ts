// The setup for the public demo: it runs in the visitor's browser and forgets everything when the page is closed.
import { NotNow, fresh, pageWords, press, type State } from "./setup.js";

/** `found` says what each system holds, for the line shown once it's connected. */
export function inBrowser(found: Record<string, string>) {
  let state = fresh(),
    changed: (s: State) => void = () => {};
  return {
    words: pageWords(),
    /** Calls back now and after every change. */
    watch(f: (s: State) => void) {
      changed = f;
      f(state);
    },
    /** Returns why it couldn't, or nothing. */
    send(path: string, b: { control?: string; args?: unknown }): string {
      try {
        if (path === "press") press(state, String(b.control), b.args, s => found[s] ?? "");
        else if (path === "over") state = fresh();
      } catch (e) {
        return e instanceof NotNow ? e.message : "That didn't work.";
      }
      changed(state);
      return "";
    },
  };
}
