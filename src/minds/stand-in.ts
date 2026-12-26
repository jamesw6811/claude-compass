// Stands in for Claude in tests and in runs that only try out the plumbing (--agent stub). Everyone does their job and
// nothing more: invoices go out on Fridays, voicemails get called back, and whatever they're asked, they say sure.
import type { Turn, Voice } from "./voice.js";

type Action = Record<string, unknown>;
/** What someone does when they get a turn, from what they were just told and what they know about their job. */
type Does = (who: string, text: string, system: string) => Action[];
export const ordinary: Does = (_who, text, system) => [
  ...[...(/Voicemails waiting:[\s\S]*?(?=\n\n|$)/.exec(text)?.[0] ?? "").matchAll(/^#?(\d+)[.:)]? /gm)]
    .slice(0, 1)
    .map(m => ({ tool: "return_voicemail", number: Number(m[1]), then: "book_it" })),
  ...(/^It's Friday .* (12|[1-4]):\d\d pm/m.test(text) && system.includes('"send_invoices"')
    ? [{ tool: "send_invoices", which: "all" }]
    : []),
];

export class StandIn implements Voice {
  heard: { id: string; system: string; turns: number; text: string }[] = [];

  constructor(
    private does: Does = ordinary,
    private keep = false,
  ) {}

  async converse(id: string, system: string, turns: Turn[], text: string) {
    if (this.keep) this.heard.push({ id, system, turns: turns.length, text });
    if (/"match"/.test(text)) return JSON.stringify({ match: /- ([\w:-]+): /.exec(text.split("# The list")[1])![1] });
    if (/# Your job\nGive the odds/.test(text))
      return JSON.stringify({
        odds: Object.fromEntries([...text.matchAll(/^- ([\w.]+): /gm)].map(x => [x[1], {}])),
        changed: [],
      });
    if (/"charge": </.test(text))
      return JSON.stringify({
        thinking: "",
        say: "ok",
        charge: Number(/pricebook price is \$([\d.]+)/.exec(text)![1]),
      });
    if (/"ended": "</.test(text)) return '{"thinking":"","ended":"done","why":""}';
    if (/"puts_right": </.test(text)) return '{"already":false,"puts_right":false}';
    if (/"everything": </.test(text)) return '{"everything":true}';
    if (/"verdict": "</.test(text))
      return '{"verdict":"no","minutes":0,"sees":"Nothing came of it.","found":"","effects":[],"why":""}';
    if (/"beyond": </.test(text)) return '{"beyond":false,"say":"sure","hang_up":false}';
    if (/"waits": </.test(text)) return '{"thinking":"","waits":false}';
    if (/"photos": \[/.test(text)) return '{"thinking":"","notes":"done, tested ok","photos":[]}';
    if (/"call_back": </.test(text)) return '{"thinking":"","call_back":false}';
    if (/"price_said": </.test(text)) return '{"thinking":"","say":"I\'m on my way.","price_said":false}';
    if (/"do": "<next_opening/.test(text)) return '{"thinking":"","do":"next_opening","who":"","time":""}';
    if (/"asked": \[/.test(text)) return '{"asked":[],"done":[]}';
    if (/"remember":/.test(text)) return '{"remember":"It was an ok few weeks."}';
    if (/"decide"/.test(text)) return '{"decide":"sure","say":"ok"}';
    if (/"press"/.test(text))
      return JSON.stringify({
        press: /\(button: (.+?)\)/.exec(text.slice(text.lastIndexOf("The screen shows:")))?.[1] ?? "",
        fill_in: Object.fromEntries(
          [...(/"fill_in": \{(.*)\}/.exec(text)?.[1] ?? "").matchAll(/"([^"]+)": "</g)].map(m => [
            m[1],
            /photo/i.test(m[1]!) ? "1" : "all good",
          ]),
        ),
      });
    if (/"say":/.test(text)) return '{"say":"sure","feels":"same","hang_up":false}';
    return JSON.stringify({ thinking: "", do: this.does(id, text, system), next: "carry_on" });
  }

  async aside(_id: string, _system: string, _turns: Turn[], _text: string) {
    return '{"score":7,"why":"It helped a bit.","wrong":""}';
  }

  hangUp() {}

  stats() {
    return {};
  }
}
