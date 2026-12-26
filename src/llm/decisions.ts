// Choices in the simulation. The world decides how things turn out; people decide what to do.
// Everyone who works at the company decides through their own agent (src/minds). Customers have no
// agent: what they do is drawn from fixed odds, worked out where it happens (Sim.customerDecides).
interface DecisionOption {
  id: string;
  label: string;
}
interface DecisionField {
  name: string;
  hint: string;
}
export interface DecisionRequest {
  kind: string; // e.g. "tech.closeout"
  actor: string; // person id
  situation: string; // what they see right now (prose)
  options: DecisionOption[];
  fields?: DecisionField[]; // free text the person writes (notes, chat replies)
  unclear?: string; // what it comes to if nobody can tell which option they meant
  replyTo?: string; // the only one who gets what they say, when that is someone in particular
  amount?: number; // the dollars it is about, if it is about money
  moment?: string; // which everyday version of it this is, for people whose habits decide
  pressing?: boolean; // nobody does this one on autopilot, whatever they usually do
  about?: string; // the call, job or quote it concerns, so the dice belong to the event and not to the clock
}
export interface DecisionResult {
  choice: string;
  fields: Record<string, string>;
  reason?: string;
  source: "llm" | "habit";
}
