# Platform comparison: the same agent on four platforms

All six specialists (GitHub Issue Triage, Zero-Day Triage, Field Operations Weather Advisor, Induced Seismicity Monitor,
Grid & Market Analyst, Renewable Output Forecaster) are deployed four ways. Each deployment is a separate agent of exactly one
type. The app's **Compare** tab asks all of an agent's deployments the same question at the same moment and shows, per
platform: the answer, a check of the answer against the public source (for the three agents that have one), time, tool
steps, and cost labeled by how it was obtained.

Compare displays the original question and two follow-ups in individually editable fields. **Ask question 1**, **2**, or
**3** sends only that field's text to every deployed platform; **Ask all 3 questions** sends all fields together as one
combined prompt, not separate requests. Individual questions run independently, so edit references to earlier questions
when context is needed. The unchanged original question can be accuracy-checked alone or within the unchanged default
prompt; follow-ups and edited prompts are not independently validated. **Use the default prompt** restores all fields.

| Tag | Platform | Agents here |
|---|---|---|
| Copilot SDK Agent | GitHub Copilot SDK session in this app, typed tools | 7 (six specialists and Mission Control) |
| Standard Harness Agent | Copilot Studio, standard harness | 6 |
| Microsoft Copilot Harness Agent | Copilot Studio, GitHub Copilot harness (`CliCopilot`) | 6 |
| Microsoft Foundry Agent | Foundry Prompt agent on the managed Copilot harness | 6 |

## Same APIs on every platform

Every deployment of an agent reaches the same public APIs, by a different route:

| Agent | Public APIs | SDK agent | Standard and GitHub harness (Studio) | Foundry agent |
|---|---|---|---|---|
| GitHub Issue Triage | GitHub REST (issues, comments, issue search) | typed tools `list_issues`, `get_issue`, `search_issues` | the same typed tools through the **Bropilot data tools** MCP server | calls the REST URLs itself (web, shell) |
| Zero-Day Triage | MSRC CVRF, CISA KEV, FIRST.org EPSS, NVD | `prioritize_patches`, `get_msrc_release`, `get_cisa_kev`, `get_epss`, `lookup_cve` | same, through MCP | calls the four APIs itself |
| Field Weather Advisor | NWS alerts and forecast, Open-Meteo geocoding | `get_active_alerts`, `get_hourly_forecast`, `geocode_location` | same, through MCP | calls the NWS and geocoding URLs itself |
| Induced Seismicity Monitor | USGS event and count API, Open-Meteo geocoding | `get_recent_earthquakes`, `geocode_location` | same, through MCP | calls the USGS URLs itself |
| Grid & Market Analyst | NYISO real-time price and load CSV files | `get_latest_prices`, `get_price_history`, `get_zonal_load` | same, through MCP | downloads the CSV files itself |
| Renewable Output Forecaster | Open-Meteo forecast and geocoding | `geocode_location`, `get_renewable_forecast` | same, through MCP | calls Open-Meteo and applies the same capacity-factor formulas in Python |

The SDK and both Studio platforms therefore run **the same tool code** (`server/sources/*`); only the Foundry agents
re-implement the calls from the endpoint lists in `server/harness.ts`. All twelve Studio agents have the MCP tool attached;
this is checked by the live runs below, not just by configuration.

### Tool parity across the four platforms

What each deployment can call, checked by `npm run studio:tools` (it asks every Studio agent to list its tools; Copilot Studio
has no tool-inventory API):

| | Typed tools (this agent's own) | Web | Code execution |
|---|---|---|---|
| Copilot SDK | its own tools only (`availableTools: custom:*`, no built-ins) | none | none |
| Microsoft Foundry | none (calls the APIs itself) | `web` | `shell` on 5 of 6 agents (not Field Weather) |
| **Standard** (Studio) | **exactly its own**, the MCP tool limited to them (`UseSpecificTools`) | `UniversalSearchTool` | `CodeTool`, switched on only where Foundry has a shell |
| **GitHub harness** (Studio) | Seismicity: exactly its own (toggles set in the Studio UI); the other five: its own plus 11 to 14 others, until their toggles are set (see below). Calls outside its own tools are refused by the server | `web_search`, `browse` | `bash`, built in on every agent (cannot be turned off) |

Before this check every Studio agent saw all 16 typed tools, and the Standard agents had no code execution. The Standard agents
are now scoped to exactly their SDK tools, and the MCP server also enforces scope: each GitHub-harness agent's connection
carries an **agent-scoped key** (`agentKey` in `server/mcp.ts`, an HMAC of the agent id under the master key), which the server
accepts only for that agent's tools. `npm run studio:connections` creates the six connections through the Power Apps API and
publishes the agents. This is enforcement, not a tool list: it does **not** change which tools the GitHub-harness agent lists.

What decides the GitHub-harness tool list, found by experiment on 2026-11-11:

- The `tools: UseSpecificTools` key that works on Standard is stored on the GitHub-harness component but ignored.
- The connection key does not decide it. Seismicity listed only its 2 typed tools whether its connection carried the master key
  or its agent key; Zero-Day listed all 16 with an agent key.
- **The per-tool toggles in the Copilot Studio UI do decide it.** Turning off every tool but two on Seismicity (then
  republishing, which can take a few minutes to show) left only those two. Studio stores the toggles somewhere `pac` does not
  sync: the component YAML, the bot record, its connection reference and its other components were all unchanged.

So Seismicity on the GitHub harness is scoped exactly; the other five still list all 16 and need the toggles set by hand in
Copilot Studio (Build, Tools, the MCP tool, turn off the tools that are not the agent's own). Their instructions name each
agent's own tools, and an out-of-scope call is refused by the server.
Spot check on 2026-11-10, same question, same minute: the top three NYISO zones were LONGIL $55.95, NPX $34.44 and
N.Y.C. $29.14 per MWh (with the same congestion values) on the Foundry, GitHub harness and Standard agents.

Gotchas for parity:

- **Rate limits are per caller address.** The MCP server calls GitHub, NVD and the others from the machine hosting it, and the
  SDK agents use the same machine. Unauthenticated GitHub allows 60 requests per hour and NVD 5 per 30 seconds. The Foundry
  sandbox calls from its own addresses.
- **Studio tool calls do not show in the activity stream**, so the Compare tab shows 0 steps for them, and Studio bills
  each tool call as an agent action (see Cost).
- **Studio answers can leak citation markers** (for example `citeBropilot-data-tools-get_cisa_kev`) and use Unicode hyphens
  in IDs; the accuracy checks normalize the hyphens.

## Results (3 runs per agent, 2026-11-10, MCP attached to every Studio agent)

Reproduce with `npm run compare -- --runs 3` (writes [compare-results.md](compare-results.md) and
[compare-results.json](compare-results.json) with every run's verdict and note). Questions are fixed in `server/compare.ts`.

**Which models these results used** (read live; see [models.md](models.md)): Copilot SDK agents ran the Copilot default (not
pinned); Standard agents ran GPT-5 Chat (retiring 2026-11-12); Foundry agents ran gpt-5.4-mini (confirmed by the service in each
response); the Microsoft Copilot Harness agents ran Claude Sonnet 4.6, **except Seismicity, which ran Claude Sonnet 5.5**. So the
Seismicity GitHub-harness row is not like for like with its siblings, and the platform comparison is partly a model comparison.
Copilot Studio does not report the answering model, so the Studio rows are the configured model, not a confirmed one.

| Agent | Platform | Accuracy | Median time | Median cost per turn (basis) |
|---|---|---|---|---|
| Seismicity | Copilot SDK | 3 of 3 correct | 7.5 s | $0.027 (measured) |
| | Standard Harness | 3 of 3 correct | 8.1 s | $0.020 or more (estimated) |
| | Microsoft Copilot Harness | 3 of 3 correct | 11.8 s | unknown |
| | Microsoft Foundry | 3 of 3 correct | 17.5 s | $0.014 (calculated) |
| Zero-Day | Copilot SDK | 3 of 3 correct | 6.6 s | $0.027 (measured) |
| | Standard Harness | 3 of 3 correct | 5.7 s | $0.020 or more (estimated) |
| | Microsoft Copilot Harness | 3 of 3 correct | 14.8 s | unknown |
| | Microsoft Foundry | 3 of 3 correct | 10.6 s | $0.0044 (calculated) |
| Weather | Copilot SDK | 3 of 3 correct | 6.2 s | $0.014 (measured) |
| | Standard Harness | 3 of 3 correct | 7.5 s | $0.020 or more (estimated) |
| | Microsoft Copilot Harness | 3 of 3 correct | 11.4 s | unknown |
| | Microsoft Foundry | 3 of 3 correct | 13.7 s | $0.012 (calculated) |

That is 36 of 36 correct. Two earlier runs the same day, before the final rerun, had one Foundry Seismicity answer that
the check marked wrong (four follow-up calls all returned the right count) and one Foundry Weather answer marked partial,
so treat Foundry as right most of the time rather than every time. A third earlier run marked Standard Zero-Day 0 of 3
because it wrote CVE IDs with non-breaking hyphens; that was a bug in the check, fixed with a test.

What the pattern says (9 questions per platform; a small sample, and the checks are heuristic):

- **What decided accuracy was whether the agent could call the source, not which platform it ran on.** Before the MCP tools
  the Studio agents scored 0 of 3 and 1 of 3 on two questions; with the same tools as the SDK they match it.
- **Without tools, the Studio agents were right only when the answer happened to be on a page they could find**, and the
  GitHub harness agents declined rather than invent numbers, but could repeat a stale page as current.
- **Speed:** SDK 6 to 7.5 s, Standard 5.7 to 8.1 s, Copilot harness 11 to 15 s, Foundry 10 to 17.5 s. Adding the tools made
  the Standard agents slower (3.5 to 7 s before) and the Copilot harness agents much faster (32 to 48 s before).

### Giving the Studio agents real tools (MCP)

The two Studio platforms lost at first because they had no way to call the APIs. Attaching this app's MCP server
(`docs/mcp.md`), behind a temporary public dev tunnel with an API key, to the Studio agents and telling them to prefer the
tools changed the result. Seismicity, the first agent tried (3 runs, same question, same day):

| Seismicity agent | Before (web search or knowledge) | With the MCP tools attached |
|---|---|---|
| Standard Harness | 0 of 3 correct, median 4.1 s | **3 of 3 correct**, median 8.6 s |
| Microsoft Copilot Harness | 3 of 3 declined, median 48.2 s | **3 of 3 correct**, median 12.3 s |

It is now attached to **all 12 Studio agents** (6 Standard, 6 GitHub harness), which is why the results table above is 36
of 36.

Things that went wrong on the way, so you do not repeat them:

- **Connection credentials.** A tool added through the Studio UI defaults to the end user's credentials (`authMode: Invoker`
  on the GitHub harness, `mode: Invoker` on Standard). An API caller then gets a card, "Connect your account", instead of an
  answer. Switch the tool to maker credentials (`Maker`); the scripts below do it. The app now shows this case as a
  message instead of a blank answer.
- **Instructions must name the tools.** The GitHub harness agent ignored the attached tools and kept web searching until the
  instructions said to call them first.
- **One UI step, then scripts.** `pac` and the Studio plugin have no command to add an MCP tool, so the first agent of each
  kind got it in the Studio UI. The rest were done from the command line: a tool is a component plus a connection
  reference, so the scripts create the reference through the Dataverse API, bound to the existing connection, and push the
  component. `npm run studio:gh` (GitHub harness, default) and `npm run studio:mcp -- --only <ids>` (Standard) do this.
- **Permanent MCP hosting.** The original benchmark used a temporary dev tunnel. All twelve Studio agents now use the
  authenticated Azure Container Apps MCP service (see `docs/mcp.md`), so the local app and tunnel can be stopped.
  The hosted service remains a shared dependency; scale-to-zero can add cold-start latency.

## Cost: what is measured, calculated, estimated or unknown

Every cost figure in the app carries one of four labels.

| Platform | What the service reports per turn | Label | How the dollar figure is made |
|---|---|---|---|
| Copilot SDK | AI credits | **Measured** | credits x $0.01 |
| Foundry | Input, cached-input and output tokens | **Calculated** | tokens x the serving model's Global Standard list price in eastus (gpt-5.4-mini: $0.75 in, $0.075 cached in, $4.50 out per 1M tokens; Azure Retail Prices API, retrieved 2026-11-11, which also corrected an earlier $0.07 cached figure). Other models show **unknown** until a price is confirmed |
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

Each default Compare prompt retains its original question and appends exactly two distinct, agent-specific questions:
magnitude bands and weekly buckets for Seismicity; CISA remediation and EPSS for Zero-Day; hourly hazards and lift-window
screening for Weather; price history and zonal load for Grid; wind/solar overlap and plant-output estimates for Renewable;
and issue-detail inspection and duplicate search for GitHub. All deployments receive the same complete prompt, sourced
from `server/compare.ts` by both the UI and benchmark runner. Mission Control is SDK-only and is not offered on Compare.
Prompts remain editable, and **Use the default prompt** restores the complete prompt; edits disable the accuracy check.

The two added questions are **not independently validated**. The existing checks above still inspect the whole answer,
not separately parsed subanswers, and do not validate every part of the original question (such as the largest earthquake).
These are string heuristics with unit tests (`npm test`), not a judge model. Treat a verdict as a prompt to read the answer,
especially "wrong" on the weather check. Agents without a source check (GitHub, Grid, Renewable) still get time, steps and cost.

![Compare tab for Induced Seismicity Monitor with three editable questions, an Ask all button, and the table of what differs between the four platforms.](app/compare.png)

*Current Compare tab (captured 2026-12-06, before asking anything). The three fields hold the original question and two
follow-ups, **Ask all 3 questions** sends them together, and **What differs between the platforms** lists where each platform
runs, how it reaches live data, which steps you can inspect, what usage it reports, and its model.*

![Compare tab: four platforms answering the same question](compare-top.png)

*An earlier capture of one run (Induced Seismicity Monitor, Permian Basin). Each platform column shows its answer, a
Correct, Wrong or Declined verdict from the source check, and its tool steps. The scorecard below lists answer, total time,
steps and cost per turn with a label (Measured, Estimated). The agents in this capture were not all on the same model (see
[models.md](models.md)), so read it as a picture of the layout, not a ranking of the platforms.*

![Capability matrix](compare-matrix.png)

*The same tab with the capability table open, from the earlier build: one column per platform and one row per difference,
as listed in the table at the top of this page.*
