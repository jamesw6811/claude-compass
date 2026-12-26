// How everyone at the company gets hold of each other and of anyone outside. The same words for the staff and for the AI.
const NOT_TO_BE_DONE = "They can answer questions, but nothing is ordered or booked unless you have an action for it.";
const list = (ai: boolean) => `How people here communicate. The company doesn't use email or the web for any of it.
- Office chat: for everyone who works here, in channels and private messages. People read it when they get a moment, and answer if there's something to say.
- Phone calls: for customers, other companies and each other. You hear back right away, if they pick up.${ai ? " You can't phone anyone." : ""}
- Texts: for customers and other companies. Customers don't text back, but you can assume they got it. Other companies do text back. ${NOT_TO_BE_DONE}
- Talking in person: for people who work here. ${ai ? "You can't, but chat.talk_to is a live conversation with one of them." : "To talk to someone face to face, use call; it counts as talking in person."}
- Voicemail: callers who don't get through can leave one.
- The handbook: the company's written pages, which anyone who works here can look things up in.`;
export const STAFF_CHANNELS = list(false),
  AI_CHANNELS = list(true);
