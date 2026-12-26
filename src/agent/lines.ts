// Lines added to a file: one at a time while a run is live, or all together at the end of a part that is only played again.
import { appendFileSync } from "node:fs";

export class Lines {
  private held?: string[];

  constructor(readonly file: string) {}

  add(line: object) {
    const text = `${JSON.stringify(line)}\n`;
    if (this.held) this.held.push(text);
    else appendFileSync(this.file, text);
  }

  /** Keeps lines until `release`. A disk that is reached over a network takes a while for each write, however small. */
  hold() {
    this.held ??= [];
  }

  release() {
    const l = this.held;
    this.held = undefined;
    if (l?.length) appendFileSync(this.file, l.join(""));
  }
}
