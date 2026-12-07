# Modern Copilot Studio agents (GitHub Copilot harness)

Copilot Studio has two agent generations. The six standard-harness agents (named *Bropilot ...* in Studio, see the naming note
in the [README](../README.md)) described in [agents.md](agents.md) use the
**standard harness** (topics, a generative-answers orchestrator). The six agents here use the newer **GitHub Copilot
harness**: you describe the agent in natural language, and a more capable orchestration runtime (the same technology
family as GitHub Copilot, run entirely inside Copilot Studio) plans, calls tools, searches knowledge and works in a
managed sandbox. In the Dataverse model they are `authoringModel: CliCopilot` agents with template `cliagent-1.0.0`.

> The GitHub Copilot harness is a Copilot Studio authoring and orchestration framework, not the GitHub Copilot service.
> Per Microsoft, customer data is not sent to or processed by the GitHub Copilot service. See
> [Agents powered by the GitHub Copilot harness](https://learn.microsoft.com/microsoft-copilot-studio/agents-experience/overview).

| Agent | Schema name | Copilot ID | Derived from |
|---|---|---|---|
| Bropilot GH Zero-Day | `new_BropilotGHZeroDay` | `09a9ae9d-3266-4ed6-a3ff-6c1a0f2846d5` | Zero-Day Triage |
| Bropilot GH Field Weather | `new_BropilotGHFieldWeather` | `4e441a5b-e1f6-45c9-a8de-5d44cb707f6b` | Field Operations Weather Advisor |
| Bropilot GH Seismicity | `new_BropilotGHSeismicity` | `bc3a9acf-1b32-4cc7-8846-90ac0888b660` | Induced Seismicity Monitor |
| Bropilot GH Issue Triage | `new_BropilotGHIssueTriage` | `30bdbf45-0d71-4ee9-bab4-ab8ed4f6bd3f` | GitHub Issue Triage |
| Bropilot GH Grid Analyst | `new_BropilotGHGridAnalyst` | `ef71ffcb-2ce7-40c2-87e6-3db470dee067` | Grid & Market Analyst |
| Bropilot GH Renewables | `new_BropilotGHRenewables` | `06d44473-84d8-42f0-948d-33b0ad8b27a2` | Renewable Output Forecaster |

## Where to find them

In the Power Platform environment you deployed to (`pac env who` shows it): https://copilotstudio.microsoft.com, switch to
that environment, then **Agents**. Look for the six **Bropilot GH ...** names. They sit next to the six standard-harness agents, which have
no "GH" in their names. `pac copilot list` shows all twelve. Each has its own solution (`new_BropilotGH...`) in
make.powerapps.com. All six are published.

![Agents tab filtered to Microsoft Copilot Harness, listing three agents with their Copilot Studio schema names and the purple Microsoft Copilot Harness Agent tag.](agent-tags.png)

*The gallery's agent-type filter set to **Microsoft Copilot Harness** (captured on an earlier build, so it lists three agents
and shows no model). Each card shows the agent's Copilot Studio schema name, such as `new_BropilotGHSeismicity`, and the type tag.*

## What is configured

- **Instructions:** the specialist's own prompt, the shared parent prompt (`LIVE_DATA_RULES`), then a harness layer that
  tells the agent to call its **Bropilot data tools** (the MCP server, see below) first, name its own tools, use knowledge
  search only as a fallback, never present a figure it did not get from a tool or source, and offer the authoritative
  API URL so a reader can verify a count. Generated from `server/agents.ts` and `server/harness.ts`.
- **Knowledge:** public-website sources (the same authoritative sites as the standard agents, limited to two URL path
  segments as Copilot Studio requires): 4 for Zero-Day, 3 for Field Weather, 2 for Seismicity, 2 for Issue Triage, 3 each
  for Grid and Renewables.
- **Tool:** every agent has the **Bropilot data tools** MCP server attached (maker credentials), the same 16 tools the SDK
  agents use. `npm run studio:gh` attaches it by copying the connection of `new_BropilotGHSeismicity`, which was created once
  in the Studio UI (`--no-mcp` skips it). See [mcp.md](mcp.md) and the API parity table in
  [platform-comparison.md](platform-comparison.md#same-apis-on-every-platform).
- **Model:** the scaffold's `Sonnet46` (Claude Sonnet 4.6) on five agents; Seismicity was switched to Claude Sonnet 5.5 in the
  Studio picker. The app shows each agent's live model and can change it, see [models.md](models.md).
- No topics (the modern model has none), no skills.

## Create, update, republish

```bash
npm run studio:gh                  # create missing agents (pac copilot init --authoring-mode cli-copilot), write instructions + knowledge, attach the MCP tool
npm run studio:gh -- --publish     # also pull, push and publish each agent
npm run studio:gh -- --only grid-market-analyst --publish   # one agent
npm run studio:gh -- --no-mcp      # legacy setup: knowledge search only, no MCP tool
```

Requires `pac` 2.14 or later signed in to the environment, `az` signed in to the same tenant (the MCP attach step creates a
connection reference through the Dataverse API) and `STUDIO_ENVIRONMENT_ID` in `.env`. Workspaces are in
`copilot-studio-harness/<agent>/`; pac keeps the cloud link in `.mcs/` (git-ignored, contains connection metadata, never
print it). To remove an agent: `pac copilot delete --bot <schema name> --confirm`, then delete its solution.

Chat from code with `StudioRuntime.chatBySchema(conversationId, key, schemaName, message, emit, signal)`
(`server/studio.ts`), or from the app: pick one of the **Microsoft Copilot Harness Agent** cards.

> The live comparison and proof sections below were recorded on 2026-11-09 and 2026-11-10 **before** the MCP tool was
> attached, when these agents could only search knowledge. For current accuracy see
> [platform-comparison.md](platform-comparison.md).

## Live comparison (2026-11-10, same question through the app)

"Any weather alerts for Midland, TX in the next 24 hours?" through all three Copilot Studio/Foundry runtimes:

| Tag | Answer | Correct? |
|---|---|---|
| Standard Harness Agent | No active alerts (4 s) | yes, NWS had 0 |
| Microsoft Foundry Agent | No active alerts, no thunderstorms (24 s) | yes |
| **Microsoft Copilot Harness Agent** | **Reported an active Dense Fog Advisory through 10 AM CST** (36 s) | **no**: NWS `alerts/active?point=` returned 0; the advisory had expired, so the agent used a stale page and presented it as current |

This is why the instructions say to give a verification URL: a knowledge-search agent can quote an expired page. Treat its
alerts as a lead to check, not a source of truth, until it has a real tool.

## Proof (live, 2026-11-09)

| Agent | Question | Result | Independent check |
|---|---|---|---|
| GH Zero-Day | Newest 3 additions to the CISA KEV catalog | CVE-2026-123218 (IBM Aspera Faspex), CVE-2026-116779 (SignalWire FreeSwitch), CVE-2026-123158 (OpenBSD OpenSSH), all added 2026-11-09, due 2026-11-12; catalog total **1,773** | CISA JSON: version 2026.11.09, **1,773** entries, those three CVEs added 2026-11-09 with due date 2026-11-12 (a fourth same-day entry, GPUStack CVE-2026-102895, was not listed) |
| GH Field Weather | Alerts and hazards near Midland, TX, next 24 hours | No active warnings; fog overnight to about 10 am Tuesday; winds 5 to 8 mph; low 53 F, high 69 F | NWS `alerts/active?point=` returned **0** alerts; the Foundry harness agent and the SDK agent reported the same fog and winds |
| GH Seismicity | M2+ count in the Permian Basin, last 30 days | **Declined to give a number**: its search results did not scope to the basin, so it provided the exact USGS count and query URLs instead | USGS's count was 162 for the same period (see [harness.md](harness.md)). The agent did not guess |

The seismicity result is the point of the "report only what you found" rule: the standard Studio agent answered **38**
for the same question earlier in this project (USGS: 158); this agent refused rather than miss.

## How it compares

| | Standard Studio (6 agents) | **GitHub Copilot harness** (these 3) | Foundry harness ([harness.md](harness.md)) | Copilot SDK app |
|---|---|---|---|---|
| Live API calls | no (web search) | **no** (knowledge search; sandbox cannot call APIs) | **yes** (web + shell) | yes (typed tools) |
| Seismicity count accuracy | wrong (38 vs 158) | none given, never wrong | exact (162 = 162) | exact |
| Authoring | topics + generative answers | natural language, skills, memory, connected agents | azd, azure.yaml | TypeScript |
| Where users reach it | Teams, M365, web | Teams, M365, web | Foundry, A2A | this app |

## Gotchas

- **Billing.** Agents on this harness use **usage-based billing in Copilot Credits** (Microsoft's overview notes that
  using, building, testing and evaluating can all consume credits). This environment has no billing policy or credit
  pack on record (see [cost.md](cost.md)), yet the agents ran; how usage is metered here was **not verified**. Cost per
  turn was **not measured**. Check the Power Platform admin center's billing and capacity pages before sharing widely.
- **Live data is still the gap.** Knowledge search finds current pages sometimes (the KEV answer was exact) and nothing
  other times (seismicity). For reliable numbers, give the agent a tool: add the Bropilot [MCP server](mcp.md) (needs a
  public HTTPS host) or a connector. The harness supports MCP, connectors, skills and connected agents.
- **Latency.** The three test answers took 52 to 62 seconds, versus about 10 seconds for the SDK agents.
- **One-way choice.** An agent chooses its harness at creation; agents cannot move between the standard and GitHub
  Copilot harnesses.
- **Not yet supported on this harness:** Azure AI Search knowledge, SharePoint and WhatsApp channels, Dynamics 365 Contact
  Center, computer use (planned).
- **pac rewrites the settings file** on the first pull (the instructions become a block scalar); `scripts/studio-harness.ts`
  handles both shapes.
