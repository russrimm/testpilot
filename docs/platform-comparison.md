# Platform comparison: the same agent on four platforms

Three specialists (Zero-Day Triage, Field Operations Weather Advisor, Induced Seismicity Monitor) are deployed four ways.
Each deployment is a separate agent of exactly one type. The app's **Compare** tab asks all of an agent's deployments the
same question at the same moment and shows, per platform: the answer, a check of the answer against the public source,
time, tool steps, and cost labeled by how it was obtained.

| Tag | Platform | Agents here |
|---|---|---|
| Copilot SDK Agent | GitHub Copilot SDK session in this app, typed tools | 7 |
| Standard Harness Agent | Copilot Studio, standard harness | 6 |
| Microsoft Copilot Harness Agent | Copilot Studio, GitHub Copilot harness (`CliCopilot`) | 3 |
| Microsoft Foundry Agent | Foundry Prompt agent on the managed Copilot harness | 3 |

## Results (3 runs per agent, 2026-11-10)

Reproduce with `npm run compare -- --runs 3` (writes [compare-results.md](compare-results.md) and
[compare-results.json](compare-results.json) with every run's verdict and note). Questions are fixed in `server/compare.ts`.

| Agent | Platform | Accuracy | Median time | Median cost per turn (basis) |
|---|---|---|---|---|
| Seismicity | Copilot SDK | 3 of 3 correct | 7.4 s | $0.028 (measured) |
| | Standard Harness | **0 of 3 correct** (stated 69, 47, none; USGS 157) | 4.1 s | $0.020 (estimated) |
| | Microsoft Copilot Harness | 3 of 3 declined to guess | 48.2 s | unknown |
| | Microsoft Foundry | 3 of 3 correct | 15.8 s | $0.013 (calculated) |
| Zero-Day | Copilot SDK | 3 of 3 correct | 6.4 s | $0.024 (measured) |
| | Standard Harness | 1 of 3 correct (2 listed no CVE IDs) | 6.9 s | $0.020 (estimated) |
| | Microsoft Copilot Harness | 3 of 3 correct | 31.9 s | unknown |
| | Microsoft Foundry | 3 of 3 correct | 8.6 s | $0.0045 (calculated) |
| Weather | Copilot SDK | 3 of 3 correct | 6.6 s | $0.014 (measured) |
| | Standard Harness | 3 of 3 correct | 3.5 s | $0.020 (estimated) |
| | Microsoft Copilot Harness | 2 of 3 correct; 1 quoted an expired fog advisory as active | 40.0 s | unknown |
| | Microsoft Foundry | 3 of 3 correct | 11.6 s | $0.013 (calculated) |

What the pattern says (9 questions per platform; a small sample, and the checks are heuristic):

- **Platforms that can call the source directly were right every time** (SDK typed tools, Foundry web-fetch and shell).
- **Platforms that search the web were right only when the answer happened to be on a page they could find.** The Standard
  harness got the weather question right three times and the earthquake count wrong three times.
- **The Copilot harness agents did not invent numbers** (they declined) but could repeat a stale page as current, and were
  the slowest (32 to 48 s median).
- **Speed:** SDK 6 to 7 s, Standard 3.5 to 7 s, Foundry 9 to 16 s, Copilot harness 32 to 48 s.

### Giving the Studio agents real tools (MCP)

The two Studio platforms lost on Seismicity because they had no way to call the USGS API. Attaching this app's MCP server
(`docs/mcp.md`) to the Seismicity agent on **both** Studio platforms, behind a temporary public dev tunnel with an API key,
and telling the agents to prefer the tools, changed the result (3 runs, same question, same day):

| Seismicity agent | Before (web search or knowledge) | With the MCP tools attached |
|---|---|---|
| Standard Harness | 0 of 3 correct, median 4.1 s | **3 of 3 correct**, median 8.6 s |
| Microsoft Copilot Harness | 3 of 3 declined, median 48.2 s | **3 of 3 correct**, median 12.3 s |

Zero-Day and Weather were not changed (the tool is attached only to Seismicity), so they remain the control group.

Things that went wrong on the way, so you do not repeat them:

- **Connection credentials.** A tool added through the Studio UI defaults to the end user's credentials (`authMode: Invoker`
  on the GitHub harness, `mode: Invoker` on Standard). An API caller then gets a card, "Connect your account", instead of an
  answer. Switch the tool to maker credentials (`Maker`), which `npm run studio:gh -- --maker` and
  `npx tsx --env-file=.env scripts/studio-mcp.ts --only seismicity-monitor` do for you. The app now shows this case as a
  message instead of a blank answer.
- **Instructions must name the tools.** The GitHub harness agent ignored the attached tools and kept web searching until the
  instructions said to call them first. Use `--mcp` (GitHub harness) or `studio-mcp.ts` (Standard).
- **The tool is attached in the UI.** Neither `pac` nor the Studio plugin can add an MCP tool; after it is added, both scripts
  can edit it (the GitHub harness workspace and a cloned Standard agent contain it as a component).
- **The tunnel is the single point of failure.** If the dev tunnel or the MCP server stops, the Studio agents lose their tools.
  For anything beyond a demo, host the MCP server on Azure Container Apps (see `docs/mcp.md`).

## Cost: what is measured, calculated, estimated or unknown

Every cost figure in the app carries one of four labels.

| Platform | What the service reports per turn | Label | How the dollar figure is made |
|---|---|---|---|
| Copilot SDK | AI credits | **Measured** | credits x $0.01 |
| Foundry | Input, cached-input and output tokens | **Calculated** | tokens x gpt-5.4-mini Global Standard list price in eastus: $0.75 in, $0.07 cached in, $4.50 out per 1M tokens (Azure Retail Prices API, retrieved 2026-11-10) |
| Standard Harness | Nothing (checked: the activity stream has only typing, message and plan events) | **Estimated** | published rate card: 2 Copilot Credits per generative answer x $0.01 (pay-as-you-go) |
| Microsoft Copilot Harness | Nothing | **Unknown** | usage-based Copilot Credits, per-turn rate not verified; the Power Platform admin center is the only place the real charge appears |

Cautions that the numbers cannot show:

- **The currencies differ.** GitHub AI credits, Copilot Credits and Azure tokens are billed by three meters to three
  billing relationships. Converted to dollars they are comparable only as orders of magnitude.
- **Foundry is cheap per turn but depends on caching.** A first call pays full input price; the numbers above include a
  warm prompt cache (about 60 to 95 percent of input tokens were cached). The harness sandbox (shell, web fetch) may carry its own
  charges that the response does not report.
- **The Standard figure is a floor.** It counts one generative answer (2 credits). Copilot Studio bills each agent action,
  including an MCP tool call, at 5 credits more (published rate card, retrieved 2026-11-10), so a Standard turn that calls one
  tool is about 7 credits, roughly $0.07, and the activity stream does not report tool calls to count them.
- **Copilot harness cost is the biggest unknown** and the one to check first in the admin center before scaling.
- **Latency is cost too.** Waiting 30 to 50 s per answer is a user-experience cost the dollar figure hides.

## What else differs

The Compare tab also has a capability matrix (where each runs, how it gets live data, whether steps are inspectable, what
usage it reports, authoring model, model control, sign-in, and where users reach it). Highlights:

- **Inspectable steps:** SDK and Foundry show every tool call and result (Foundry includes the shell commands it ran). The
  two Studio platforms show none.
- **Who controls the model:** SDK lets you pick; Foundry uses your own deployment; both Studio platforms manage it.
- **Reach:** Studio agents publish to Teams, Microsoft 365 and web channels; the SDK agents live in this app; the Foundry
  agents are reached through their endpoint.

## How the accuracy check works

`server/compare.ts` fetches the source independently at the end of each run and scores the answer:

- **Seismicity:** the USGS count for the Permian box over 30 days. Correct if the answer states a count within 3 or 2 percent;
  declined if it refuses and states no count; otherwise wrong.
- **Zero-Day:** the 10 newest CISA KEV entries. Correct if the answer lists at least 3 CVE IDs and all are among them.
- **Weather:** the NWS active alerts for the Midland point. If there are none, an answer that asserts a live advisory,
  warning or watch is wrong.

These are string heuristics with unit tests (`npm test`), not a judge model. Treat a verdict as a prompt to read the answer,
especially "wrong" on the weather check. Agents without a source check (GitHub, Grid, Renewable) still get time, steps and cost.

![Compare tab: four platforms answering the same question](compare-top.png)

![Capability matrix](compare-matrix.png)
