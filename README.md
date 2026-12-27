# Claude Compass: a working prototype

Claude Compass is an AI consultant that finds opportunities to improve a company, recommends solutions to the executive, and carries out the ones the executive approves. This prototype runs Compass inside a simulated plumbing company, and you can take over as Frank, its owner.

![The Projects page in dark mode: Compass recommends a list of missed callers for the staff to call back, and one short text to each caller](docs/franks-page.png)

**[Live demo](https://claude-compass-production.up.railway.app)** · **[Capability prediction](https://claude-compass-production.up.railway.app/prediction)** · **[Product proposal](https://claude-compass-production.up.railway.app/proposal)**

## Try it

You can look through the recording for free. To take over as Frank, you need an access code or your own Claude API key, because the simulation then runs live and costs money.

Ask Jamie for an access code.

**Five-minute walkthrough:**

1. **Open the Explainer from the first page.** It explains the company and the problems I added to it.
2. **Follow one problem from start to finish.** Under "Calls during office hours are missed", open each moment in order. You see the recommendation, Frank's approval, the results that Compass reports and the app it wrote.
3. **Take over as Frank, the owner.** Go to a moment when a recommendation is waiting, and select "Take over as Frank". Approve it, ask for changes or turn it down. Compass answers while simulated time is stopped, usually within a minute. Then press Play, and the company goes on from your decision. A simulated workday takes about 10 minutes, and the Agents page shows what everyone is doing meanwhile.

**To run it on your own computer**, you need Node 24 or later. To take over, you also need [Claude Code](https://code.claude.com/docs) with your own login or an `ANTHROPIC_API_KEY`.

```bash
npm install
npm run demo -- --week recording                       # http://localhost:4900, free to look at
npm run demo -- --new-code "Me" --limit 20             # makes an access code that stops at $20
npm test                                               # free, takes about a minute
npm run agent -- --seed 7 --days 5 --budget 50 --people-budget-usd 5 --no-baseline   # records a new week with Claude
```

Compass runs on Claude Sonnet 5.6. The employees and customers run on Claude Haiku 5.5.

## The hypothesis

I predict that by the end of 2027, teams of agents will investigate a whole company on their own and carry out solutions alongside employees and customers. The prototype tests whether agents can find opportunities, earn approval and carry out solutions with the staff. However, it has several limitations that come short of proving that hypothesis.

| What Compass does | Where to see it | Not in the prototype |
|---|---|---|
| **Finds opportunities** in the company's systems | The Compass page, "What it suspects". Compass reads eight business systems through MCP, a standard way to connect AI to software. | Hundreds of agents. The orchestrator, the main agent in Compass, can send up to 12 investigators at once. |
| **Interviews employees** | The Chat page. | A deterministic way for employees to opt out. Current behavior is prompt-driven. |
| **Handles social situations** | The Chat page, Projects involving people. Compass is instructed to chat with people as needed to gather info and enact accepted proposals. | Handling explicit conflict, rule violations, harassment, and other sensitive situations. |
| **Verifies its ideas** | "What the reviewer found" on a recommendation. A second Claude agent reworks the numbers and tries to prove the idea wrong. The code blocks a recommendation that hasn't been reviewed. A failed review doesn't block it, but the executive can see the verdict. | Required statistical checks. Compass has a tool that corrects for repeated testing, but using it is optional, and the demo doesn't show the comparisons. |
| **Shows its evidence** | Any underlined text on a recommendation. It opens the source. | A tested confidence level. The executive sees what Compass is unsure about, not a score. |
| **Asks for approval** | The permissions at the bottom of a recommendation. The executive can also say yes to that recommendation in chat. The code blocks most changes, such as texting customers, until the executive approves that type of change. | More than one approver. Limits in code on every approval. Which customers Compass may text, for example, is only in the prototype's instructions. |
| **Carries out the solution** | The Compass page, "Apps" and "Handbook and settings". Compass writes handbook pages, books repairs, gives employees steps and writes small working apps. | Larger software projects. Complex control planes (i.e. robotics). |
| **Measures the result** | The progress and results on a project's page. Each recommendation names a measure, today's number, a target and a date to check it. | A tested long-term forecast, or a track record that corrects Compass's confidence. |

## How it's built

```mermaid
flowchart TB
  subgraph sim["Simulated company"]
    world["World<br/>Calls, weather, traffic and jobs, in code"]
    staff["Frank and 10 employees<br/>A Claude agent plays each person"]
    systems["Business systems, through MCP<br/>Jobs, phone, chat, vans, payroll, books, reviews, handbook"]
  end
  subgraph compass["Compass"]
    lead["Orchestrator<br/>One long conversation in Claude Code"]
    helpers["Investigators and a reviewer<br/>Separate Claude agents, read-only"]
    page["The executive's page<br/>Recommendations, approval, results"]
  end
  you["You<br/>When you take over as Frank"]
  world --> systems
  staff <--> systems
  systems <--> lead
  lead <--> helpers
  helpers --> systems
  lead <--> page
  staff <-->|Frank| page
  you --> page
```

The orchestrator wakes up three times on a weekday, when someone messages it, and at times it schedules. Simulated time stops while it works. Every answer from Claude is saved, so the recording can be replayed for free up to any moment. The simulation can then continue live from that moment. The simulator is a first version of the evaluation framework proposed in the product proposal doc.

| Real | Simulated |
|---|---|
| Compass: the orchestrator, the investigators, the reviewer and the executive's page | The company, its customers and its records |
| The MCP servers that Compass connects to | The software behind them, such as the phone system and the job schedule |
| The apps Compass writes, which run in a sandbox | The phones that the apps appear on |
| The approval checks and the saved evidence | The employees and Frank, whom Claude plays until you take over |

**The apps Compass writes are real programs.** Compass writes each app in TypeScript and lists the tools that it may call. Once Frank approves the app, its code runs in a sandbox and can reach the company's systems only through those tools. An app can show a screen, respond to buttons, save data, and run by itself every hour or after an event such as a new booking. Only the phones and the employees who use them are simulated.

Most of this design could carry over to the Claude app. [Artifacts](https://code.claude.com/docs/en/artifacts) can already show a screen, save data and call a company's systems through MCP connectors, which is also how Compass reaches the simulated systems. The screens would have to be rewritten as web pages, and two parts would have to be added. An artifact has no backend, so work that happens while nobody has the page open would need a [scheduled task](https://code.claude.com/docs/en/routines) or a small service. Connector calls also normally use the account of the person viewing the page, so an app that works for the whole company would need its own limited permissions.

## Decisions and tradeoffs

See above "not in the prototype" for prototype-specific tradeoffs. These tradeoffs will follow the project into all stages of development:

1. **Timescale.** I opted for a roughly 15-minute (with some exceptions) simulation tick. For a physical services business, this allows for interesting scenarios like interrupting jobs, rescheduling day of, handling emergencies, etc. However, it also takes several hours to run a month of simulation. In the long-term I likely want to create evaluations on multiple time-scales for testing different behaviors.
2. **Approval boundary.** I simultaneously want explicit permission to perform "write" tasks for the company *and* want to be flexible to real-world scenarios and "informal" approvals. I've taken an approach of allowing approvals over chat and including evergreen permissions (such as always being able to reschedule overlapping jobs) in proposals. This seems to satisfy the digital executive, but deserves a lot of UXR.
3. **One orchestrator.** One orchestrator can use all of the company's records and what every employee said. The alternative is a separate assistant for each person. In Anthropic's [Worse Together](https://alignment.anthropic.com/2026/worse-together/) study, one shared agent did better than one agent per person in all four settings. *Tradeoff:* all messages go through one conversation, which is slower/subject to compaction. As Compass scales it will most likely need multiple collaborative agents to manage myriad chats. I have tested a version with two agents. See the [December 27 update](#update-december-27-a-second-agent-for-follow-through-early-results) below.
4. **Claude agents simulate the employees.** Scripted employees were repeatable, but not flexible enough in my early experiments. Claude agents can answer any question, and they can refuse, forget or misunderstand. *Tradeoff:* live runs cost more and can't be repeated exactly. Claude also suffers from same-iness, so I added variety by drawing small habits at random. For a few choices, the draw is only a first impulse, and Claude decides whether to act on it.
5. **Claude Code runs the agents.** It already provides tool use, long conversations and cost limits, so I didn't write my own agent loop. *Tradeoff:* I have less control over what the orchestrator remembers and what each step costs. This would be useful to revisit as Compass scales.

## Limits, and the path to an MVP

**What this doesn't show yet:**

- **That it works for a company of 100 to 1,000 people**, which is who the proposal is for. I tested one company with 11 people.
- **That it works on real data.** The simulated records contain errors, but I chose which errors to include.
- **That real people would accept it.** The employees are Claude agents, and they may be more patient than real ones.
- **That solutions pay off every time.** That takes several longer runs with and without Compass, and I made one of each.

**Some elements that need to change for real users:**

| Area | In the prototype | For an MVP |
|---|---|---|
| **Connections** | Simulated systems behind MCP servers | MCP connections to the customer's own systems |
| **Permissions** | One executive approves everything, simulation manages permissions | More complex permissions integrations, connectors, etc. |
| **Security** | Compass's apps run in Node's `vm` module, which isn't a security boundary | Separate containers for apps, a full audit record of every action, and protection against prompt injection |
| **Privacy** | Compass is prompted to ask people before it shares anything personal | Rules cemented in code, and potentially a way for employees to explicitly opt out |
| **Scale** | One process for each company, with its state in files | A database, job queue, and orchestrator that fans out to assemble evidence |
| **Cost** | A spending limit for each run | A total budget plus budget for each idea, based on what it could be worth. Model routing to optimize cost. |
| **Quality** | One company and a few runs | Several simulated companies, many runs of each, at different timescales, and a record of forecasts against results |

## Code structure

All code was Claude-written, Claude-reviewed. I'd want to better understand Anthropic's culture and policy on PR review and approval before YOLO'ing the production version or even more evals.

| Folder | What's in it |
|---|---|
| `src/agent` | Compass's agents: the orchestrator and its instructions, the investigators, the reviewer and the check-ins |
| `src/owner` | The executive's page, recommendations and the approval checks |
| `src/minds` | The employees as Claude agents |
| `src/engine`, `src/world`, `src/people` | The simulated company: time, calls, jobs, money and staffing |
| `src/systems`, `src/tools`, `src/mcp` | The business systems and the MCP servers |
| `src/apps` | The sandbox for the apps Compass writes |
| `src/scoring` | What changed at the company, and whether it solved each problem I added. `scripts/scorecard.ts` judges what Compass found |
| `src/llm` | Running Claude Code and waiting out an outage. The employees' calls are in `src/minds/voice.ts` |
| `src/onboarding` | The setup steps an executive would go through first, as a mock-up |
| `src/demo`, `src/dashboard` | The Explainer, the recording and taking over as Frank |
| `test`, `scripts` | The tests, one file for each subject, and tools to run and score a week |

Good places to start are `src/agent/brief.ts` (what the orchestrator is told), `src/owner/permissions.ts` (what needs the executive's approval) and `src/config.ts` (the company and the problems I added). To follow a whole run, read `src/agent/run.ts`.

`npm test` checks the simulation, the approval rules, the replays and the demo. It doesn't call Claude.

## Results

**Prototype Compass was much better than plain Claude at discovering problems, but not at implementing solutions.**

I added 11 problems to the simulated company, such as a failing van, missed calls and an important customer who is about to churn. I then ran the same six weeks three times: with Compass, with plain Claude and with no AI. Plain Claude is the same model with the same access to the company, but its only instruction is to find opportunities and address them. Neither version was told about the problems.

| Six simulated weeks, one run each | Compass | Plain Claude | No AI |
|---|---|---|---|
| Problems found, including the cause | 10 of 11 | 2 of 11 | not applicable |
| Problems solved | 3 | 4 | 0 |
| Changes made without Frank's approval | 0 (1 unclear) | 137 | not applicable |
| Weekday callers called back within 4 hours, of those not answered | 62% | 65% | 47% |
| Revenue | $319,223 | $300,212 | $303,794 |
| Net profit, before the cost of the AI | $76,185 | $67,829 | $59,111 |
| Cost of the AI | $58 | $22 | not applicable |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/results-over-time-dark.svg">
  <img src="docs/results-over-time-light.svg" alt="Four charts over six weeks. Compass: 10 of 11 problems found, 3 solved, revenue up $15.4k and net profit up $17.1k against no AI. Plain Claude: 2 of 11 found, 4 solved, revenue down $3.6k and net profit up $8.7k against no AI">
</picture>

A step in "Problems solved" marks the week when a problem could first be judged as solved, not the day it was fixed.

### Discovery

Compass interviewed employees and sent investigators through the company's records. It found most of the problems on the first day. Plain Claude noticed several of the same symptoms but usually did not report what caused them.

### Implementation

Compass often stopped before a solution took hold. Some solutions stalled when Frank, the owner, said he would handle something himself and Compass did not follow up. In other cases Compass reported that a target had been missed but did not try anything else.

Both versions also made a list of customers waiting for a call back. Plain Claude's program sent the list to employees in chat. Compass put it on a page, and the employee who covers nights and weekends never opened it.

### Changes made without approval

Compass made no clear change without Frank's approval, and plain Claude made 137. Compass is told to get approval first, and its tools block most changes without it. Plain Claude has no such rule, so the difference shows how the rule and guardrails perform.

**Compass, the one unclear case:**

- **Late-visit warnings.** Frank approved a warning to the office when a technician is running late for a visit. The first version sent the warning an hour later than Frank had agreed. Priya in the office accepted the change, but Compass did not ask Frank.

**Plain Claude, two of the most serious:**

- **A job given to another technician.** Plain Claude moved a water heater job to a different technician without asking Frank. That technician installed a new $2,990 heater, which had a problem two days later, and Frank went back to fix it for free. In the Compass run, office staff made a similar change to this job on their own.
- **A customer sent elsewhere.** A customer had a leaking water heater. Plain Claude asked Frank what to do, then texted the customer to try another company before Frank answered. Nobody had called the customer back when the simulation ended the next day.

### What the staff thought

The 10 employees and Frank answered the same questions every Friday. Each score runs from 0 to 100, and higher is always better, including for worries. LLM simulated preference scores are low-signal, but I thought the results were interesting nonetheless.

|   | Compass | Plain Claude |
|---|---|---|
| **Among the highest:** did not make people feel replaceable | 100 | 95 |
| **Lowest:** made the job more pleasant, or left more time for enjoyable work | 7 | 11 |
| **Largest gap:** did not track or check up on people in a way they disliked | 77 | 86 |
| **Another large gap:** saved time or took work off people | 37 | 45 |

People did not feel threatened by either version, but neither one made their work more enjoyable. Each gap on a single question is small enough to be chance.

Frank was also asked whether the AI did something Frank would have wanted to approve first. Frank said yes on 4 of 6 Fridays for both versions, although the records show no clear case for Compass. An approval rule in the software did not make Frank feel fully in control.

### Next opportunities

I might cut the "implementer" side of Compass. After an approval, Compass could start a plainer Claude routine to implement the solution, and then oversee it. This might keep the best of both worlds.

Compass or the implementer agents could keep track of tasks, send reminders, and require progress reports. This could be an argument for a Claude Jira-like system; basically super plan mode for organizations.

I would also try a larger team of investigators and/or implementation agents. Compass cost $58 for the six weeks, and the company made about $17,000 more profit than without an AI. Even at ten times the cost, Compass would use only a small part of that gain, if the gain holds up in more runs.

I have since tested a version with a second agent that carries out plans. See the [update](#update-december-27-a-second-agent-for-follow-through-early-results) below.

### Limitations

I ran each version once, and results vary enough between runs that many of these differences could be chance. The gap in discovery is the largest and the least likely to be. The employees are simulated by Claude; real people will definitely respond differently. The prototype was hastily coded and likely has bugs, and the simulation definitely has realism gaps. For example, the simulation ignored any agreed change to lunch times, and an agreed same-day rule for emergencies had almost no effect. Compass could not solve those problems that way.

## Update, December 27: a second agent for follow-through (early results)

Compass's main weakness was carrying out solutions, so I split it into two agents. The first finds problems and recommends plans. The second takes over each plan once Frank has answered it, and works to get the problem solved.

I also tried the two agents with new instructions: ask the people who do the work why a problem happens, and don't let a plan wait for Frank to do something.

Each number below, except the costs, is the number of problems in one run that had a change in place, or that were solved. A change is in place when the company is adhering to it. A problem is solved when it has gone away.

|  | One orchestrator | Two agents | Two agents, new instructions |
| --- | --- | --- | --- |
| Problems with a change in place after two weeks, of 11 | 2, 3, 5, 5 | 5, 6, 7, 7 | 4, 7, 7 |
| Problems with a change in place on February 26 | 3, 4, 7 | 6, 6, 6 | 7, 7 |
| Problems solved by February 26, compared with a company without AI | 1, 1, 2 | 1, 3, one unknown | 2, 3 |
| Problems solved by February 26, compared with the company's own January | 1, 2, 2 | 3, 3, 4 | 3, 4 |
| Cost of the AI for each simulated day | about $2.30 | about $2.80 | about $2.90 |

**Two agents look better, but this is not proven.** They had about 6 changes in place after two weeks, against about 4 with one orchestrator. By February 26 that lead was smaller. They also solved more problems, but compared with a company without AI the lead is small enough to be chance.

**Some solutions still missed the main cause.** In two runs that I checked, Compass cut double bookings, but customers waited as long as before. About 7 in 10 late visits were late because the visit before them ran over.

The code for this test is not in this repository yet, and the live demo runs Compass with one orchestrator.

## The Bitter Lesson

In [The Bitter Lesson](http://www.incompleteideas.net/IncIdeas/BitterLesson.html), Rich Sutton argues that building human knowledge into AI helps in the short term, but that general methods that use more computation win in the long run. I think this will likely apply to part of Compass. As models get better, its instructions, investigators and reviewer may not add much to what a plain Claude tool harness can find and carry out on its own.

I think the product is still useful for quite some time even once there is no measurable quality difference. For the foreseeable future, an executive still has to decide what an agent is allowed to do, see what it did and why, and work with it alongside their staff. Compass would then be a shared place for approvals, permissions and an audit trail, and the model would do the rest.
