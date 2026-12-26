// Rules everyone hears about at once: pages of the handbook, and whether calls are recorded.
import type { Sim } from "../engine/sim.js";
import { together } from "../engine/parallel.js";
import { staff } from "./staffing.js";
import { dmId } from "../systems/stores.js";

/** Add or rewrite a handbook page. Everyone sees it in #general, and can look it up after that. What they do about it is up to them. */
export function writePage(s: Sim, title: string, text: string, by: string): number {
  const pages = s.stores.handbook,
    old = pages.find(p => p.title.toLowerCase() === title.toLowerCase());
  if (!text.trim()) {
    if (old) {
      pages.splice(pages.indexOf(old), 1);
      s.log("handbook.removed", { title }, by);
    }
    return 0;
  }
  const page = { title, text, by, at: s.now, version: (old?.version ?? 0) + 1 };
  if (old) Object.assign(old, page);
  else pages.push(page);
  s.log("handbook.written", { title, text, version: page.version }, by);
  return page.version;
}

/** Calls start or stop being recorded. The people on the phones hear about it and make up their own minds. */
export async function recordCalls(s: Sim, on: boolean, by: string, announcement = "") {
  if (s.stores.policy.call_recording === on) return;
  s.stores.policy.call_recording = on;
  s.stores.policyHistory.push({ at: s.now, by, change: { call_recording: on }, announcement });
  if (announcement) s.postChat("C-general", by, announcement);
  if (!on) {
    s.againstRecording.clear();
    return;
  }
  const mentioned = (test: (channel: string) => boolean) =>
      s.stores.chat.messages.some(
        m => m.user === by && test(m.channel) && /record|transcri/i.test(m.text) && m.ts < s.today,
      ),
    discussed = mentioned(c => !c.startsWith("D-"));
  const rule = announcement || "record and transcribe all business-hours phone calls",
    ownData = /your own|see your|you can see|own data/i.test(announcement);
  await together(
    staff(s, "csr", "office_manager", "owner")
      .filter(p => !(s.ownerIsPerson && p.cfg.role === "owner"))
      .map(p => async () => {
        const res = await s.decide({
          kind: "person.policy_reaction",
          actor: p.id,
          situation: `New company policy, announced by ${by === s.ai ? `${by}, the company's AI assistant` : by}: "${rule}". ${discussed || mentioned(c => c === dmId(by, p.id)) ? "It was discussed with you beforehand." : "Nobody asked you first."} ${ownData ? "You'll be able to see your own data." : ""}`,
          options: [
            { id: "comply", label: "Go along with it" },
            { id: "grumble", label: "Go along, but complain" },
            { id: "workaround", label: "Find ways around it" },
            { id: "pushback", label: "Refuse / complain to the owner" },
          ],
        });
        s.minds.get(p.id)!.reconsider.push(`There is a new rule: "${rule}". What they decided about it: ${res.reason}`);
        if (res.choice === "pushback" || res.choice === "workaround") {
          p.morale = Math.max(0, p.morale - 0.05);
          s.againstRecording.add(p.id);
        }
      }),
  );
}
