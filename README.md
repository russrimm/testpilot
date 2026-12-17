# TestPilot — live-data agents across Copilot SDK, Copilot Studio, and Microsoft Foundry

> **Naming.** This project was called *Bropilot* until 2026-11-10. The code, app, docs and metrics are now TestPilot. The
> already-deployed cloud agents keep their original names because Copilot Studio schema names (`new_Bropilot...`), Foundry
> and Azure resource names (`bropilot-harness`, `rg-bropilot-harness`) and the MCP tool's name ("Bropilot data tools") cannot
> be renamed in place. Those names still appear in the docs where they identify a real resource.

A React/Fastify showcase with 6 live-data specialist agents plus a **Mission Control** orchestrator that work on **real, live data**, not simulated answers. Each is a
`@github/copilot-sdk` session with its own system prompt and typed tools that call public APIs, and each specialist is also
represented by Microsoft Copilot Studio and Microsoft Foundry definitions. Streaming SDK chat plus a **tool-call trace** show exactly what each agent
fetched.

**Start locally with the Copilot SDK; add cloud platforms only if you need them.** Public data sources do not require API
keys for the included examples, but agent execution requires your own authorized account and can consume paid credits.
The author's cloud deployments, credentials, and subscriptions are not included. Gallery entries describe configured
deployments, not a guarantee that those agents exist in your environment.

Open **Platform readiness** for an SDK-first setup checklist for all four runtimes, known account/target information,
and **Recheck**. Checks use nonbillable authentication status and existing model reads; they do not sign in, switch
environments, deploy, or send agent prompts. "Authenticated" means the SDK reports authentication, not proven chat
permissions. Studio's cached account and Foundry's configured endpoint remain unverified. Successful catalog reads
do not prove chat access, and failed model reads do not necessarily rule it out. Every gallery card stays inspectable.

**Keep a local result:** use **Copy answer** for an assistant reply, **Export conversation Markdown** for the current
chat, or Compare's **Export comparison Markdown / JSON**. Exports retain the exact submitted prompt even after fields
are edited, selected agent/deployments, known client submission and server run timestamps, configured model snapshots
separate from service-reported models, available statistics/tool trace, labeled cost bases, and source-check limitations.
Partial/error outputs are explicitly labeled; absent costs, timestamps, or model evidence remain unknown rather than
implying success, measured billing, or model confirmation. Legacy messages may lack snapshots.
Downloads are local files, not public links or server storage, and include prompts, answers, errors, and available tool
arguments/results that may contain sensitive data. Review before sharing. Copy uses the current answer text, including
partial text. Clipboard/download initiation failures appear beside the controls; check browser downloads to confirm
saving.

**Multiple chats and opt-in history:** **New chat** starts fresh without deleting older chats or stopping background
replies. The **Conversation** selector keeps each live chat's distinct session context, fixed model, and draft.
**Browser history** is off by default. Enabling it stores prompts, answers, drafts, tool arguments/results, and
allowlisted visible metadata in THIS browser profile; no cloud/server history or public sharing is created.
This content may be sensitive and readable by anyone with access to the profile. Storage is bounded to 50 chats / a
5 MB UTF-16 storage budget (browser quotas may be lower),
with no silent eviction. Writes are debounced with submission, final-output, and lifecycle flushes where feasible;
a crash can still lose recent work. Storage denial, quota, corruption, and unsupported versions are reported explicitly;
failed persistence retains live work without claiming it was saved. No auth, environment/configuration objects, or live
conversation handles are stored.

Reload restores **read-only transcripts**, never remote context or automatic prompt replay. In-flight snapshots are
labeled interrupted. **Start new chat from transcript** starts fresh; **Reuse last prompt in new chat** only fills an
editable draft without sending. Rename/delete controls apply to the selected chat. **Clear saved history** deletes
saved records while retaining live memory, and excludes existing chats from future saves so stale streams cannot
resurrect cleared records. New chats remain eligible when saving is enabled. Disable controls explicitly offer
deletion or keeping existing readable transcripts; no more chat content is saved while disabled. Failed deletion
requires retry before assuming browser data is gone. Deleting an active chat stops it locally, not guaranteed remote
work or billing cancellation.

**Outcomes and deliberate recovery:** Each new assistant turn is labeled **completed**, **stopped**,
**interrupted**, or **failed**. A closed connection without a completion marker is not success, and a terminal
error remains failed even if a completion marker follows. Partial text and tool output are retained; unfinished
tools are labeled interrupted / remote outcome unknown, not falsely reported as remote failures.
**Edit / reuse prompt** fills an editable draft in a new chat without sending. **Retry in fresh context** first
asks for confirmation, then sends the exact original prompt as a new potentially paid request without earlier
conversation context. The original transcript remains. Chats with uncertain outcomes cannot be continued in the
same remote context. There is no automatic retry, reconnect, replay, resumability, or exactly-once guarantee.
Stop ends local waiting only: remote work and billing may continue, and retrying can duplicate both.

In Compare, select unsuccessful platforms and use **Retry selected platforms**, then confirm the paid attempt.
Retries use the original submitted agent and exact prompt, never later form edits. Successful columns keep their
answers, model snapshots, verdicts, and timestamps; retried columns clear earlier evidence and capture a new
attempt number, timestamp, and model snapshot when available. Mixed attempts are explicitly not a simultaneous
benchmark. Both per-platform completion/result markers and the outer comparison completion marker are tracked;
partial streams settle every unfinished column rather than leaving spinners. Exports retain outcomes and attempt
metadata, with unknown legacy metadata left unknown. The comparison API accepts optional `runtimes` (a nonempty,
unique subset of that agent's deployed runtime IDs); omitting it retains all-platform behavior. Invalid subsets
are rejected before model/auth/runtime work.

[Quick start](#run) · [Screenshots](#screenshots) · [Contributing](CONTRIBUTING.md) · [Live-data proof](docs/proof.md)

## Screenshots

The tab screenshots (Agents, Change model, Compare, Build, Help) were captured from the running app on 2026-12-06. The
tool-call proof and the Monitoring dashboard are real captures from earlier versions, before the Bropilot-to-TestPilot
rename, so they illustrate the layout, not today's data, prices, or deployment availability. No screenshots were
fabricated.

### Agents tab

![Agents tab with the Copilot SDK filter on, the six specialist agents in the gallery, and Induced Seismicity Monitor selected with its two tools, current model, and three suggested questions.](docs/app/agent-chat.png)

*Browse specialists by industry and agent type, select a card, and start with a suggested question or write your own.
The header shows the agent's tools and which model it uses.*

![Agents tab with the Change model panel open for Induced Seismicity Monitor, showing the current model, a New model list, and a Review change button.](docs/app/change-model.png)

*Change model lists the models available for that agent's platform. You review the change before it is applied. See
[docs/models.md](docs/models.md).*

### Compare tab

![Compare tab for Induced Seismicity Monitor with three editable questions, an Ask all button, and the table of what differs between the four platforms.](docs/app/compare.png)

*One agent, one question, four platforms at the same moment. The table below the questions lists what differs: where each
runs, how it reaches live data, which steps you can inspect, what usage it reports, and its model. See
[docs/platform-comparison.md](docs/platform-comparison.md).*

### Live-data proof

![Induced Seismicity Monitor showing an expanded USGS earthquake tool call, its query arguments, and a sourced answer with magnitude and weekly event tables.](docs/proof/02-seismicity-monitor-app-1-tool-calls.png)

*Inspect the actual tool arguments and returned source data alongside the answer. See the [proof gallery](docs/proof.md)
for the original captures and source comparisons.*

### Build tab

![Build tab with three readiness cards: the msagent command-line tool is not ready, the account is signed out, and no environment is selected.](docs/app/build.png)

*Build creates Copilot Studio agents with Microsoft's preview msagent command-line tool. The three cards show what is
ready: the tool, your sign-in, and the environment. Here none is set up yet. See [docs/builder.md](docs/builder.md).*

### Monitoring telemetry

![Monitoring dashboard showing turn latency p50 9.7 s and p95 20.0 s with p99 and first-token time, a 98.5% success-rate ring, and a data-source table with each source's probe latency and agent-call p95.](docs/monitoring/dashboard-top.png)

*Response time: turn latency percentiles (p50, p95, p99), time to first token, and per-source probe latency and p95.*

![Monitoring dashboard recent-turns table with one failed turn showing its recorded error message, next to successful turns with their durations.](docs/monitoring/dashboard-bottom.png)

*Errors: a failed turn is flagged with the error text the runtime returned. Tool, source and MCP error counts and rates
sit in the same dashboard. Full details are in [docs/monitoring.md](docs/monitoring.md).*

### Help & About tab

![Help and About tab with the Getting started card: numbered steps for Agents, Change model and switching cards, plus guidance for Compare, Monitoring and Build.](docs/app/help.png)

*Getting-started steps for each tab, with answers framed as informational, not operational or financial advice.*

## Agents and platforms

| Vertical | Agent | Live data source |
|---|---|---|
| Cross-industry | GitHub Issue Triage | GitHub REST/Search API (any public repo) |
| Cross-industry | Zero-Day Triage | Microsoft Security Response Center CVRF, CISA Known Exploited Vulnerabilities, FIRST.org EPSS, NVD: a risk-ranked patch list (P0-P3) for the software you run |
| Oil & Gas | Field Operations Weather Advisor | NOAA National Weather Service alerts + hourly forecast, Open-Meteo geocoding |
| Oil & Gas | Induced Seismicity Monitor | USGS Earthquake Catalog (Permian, Oklahoma, Eagle Ford, Bakken, or any point) |
| Energy | Grid & Market Analyst | NYISO real-time zonal prices (LBMP, congestion, losses) and load |
| Energy | Renewable Output Forecaster | Open-Meteo irradiance and 100 m wind, converted to indicative solar/wind capacity factors |
| Cross-industry | **Mission Control** (orchestrator) | No data tools of its own: delegates to the six specialists above (each its own session, in parallel) and merges their live answers into one brief with a per-specialist cost table. Copilot SDK only |

**Microsoft Foundry managed Copilot harness agents:** all six specialists are also deployed as Foundry Prompt agents on the
Copilot harness, which call the same live APIs themselves with the harness's web tool and shell. Their numbers matched
USGS and the SDK agent in live tests. See
[docs/harness.md](docs/harness.md) (source in `foundry-harness/`, regenerate with `npm run harness:generate`).

**Modern Copilot Studio agents (GitHub Copilot harness):** the same six specialists are also published as modern
Copilot Studio agents (`authoringModel: CliCopilot`) named *Bropilot GH ...*, alongside the six standard-harness
agents. Every Studio agent calls the same typed tools as the SDK agents through the MCP server. See
[docs/studio-harness.md](docs/studio-harness.md) (create with `npm run studio:gh`) and the
[API parity table](docs/platform-comparison.md#same-apis-on-every-platform).

Agents cite sources and data timestamps, and report tool errors instead of guessing. Outputs are informational, not
operational or financial advice; the weather and seismicity thresholds are general screening rules, not site procedures.

**Agent types.** Each deployed agent is exactly one type and has its own card and tag in the gallery (use the type filter to
narrow). The same specialist prompt (for example Zero-Day Triage) is deployed to several platforms, and each deployment is
a separate agent on that platform, not one agent with several harnesses:

| Tag | What it is | Count | Docs |
|---|---|---|---|
| **Copilot SDK Agent** | A GitHub Copilot SDK session in this app with typed live-data tools | 7 | this README |
| **Standard Harness Agent** | Copilot Studio agent on the standard harness (topics, generative answers) | 6 | [docs/agents.md](docs/agents.md) |
| **Microsoft Copilot Harness Agent** | Copilot Studio agent on the GitHub Copilot harness (`CliCopilot`) | 6 | [docs/studio-harness.md](docs/studio-harness.md) |
| **Microsoft Foundry Agent** | Foundry Prompt agent on the managed Copilot harness, reached through its Responses endpoint | 6 | [docs/harness.md](docs/harness.md) |

Selecting a card chats with that exact agent. Each agent/runtime keeps multiple conversations while you browse other cards (replies keep streaming in the background); use **New chat** to start another without deleting older chats, and note the model is fixed per live chat. Tags come from `server/deployments.ts`, which reads the same tables the deploy
scripts use; these are static definitions, not live deployment discovery. Foundry chat calls the agent's Responses endpoint with your Azure CLI sign-in (project endpoint from the azd environment in `foundry-harness/`, or `FOUNDRY_PROJECT_ENDPOINT`); replies arrive whole and include the tool steps and token usage.

**Compare tab and cost.** Every reply in the chat shows its time, tool steps and cost, and each cost carries a label: **Measured** (service-reported), **Calculated** (reported tokens x a published price), **Estimated** (rate card; not a bill) or **Unknown**. The **Compare** tab can ask an original question, either of two agent-specific questions, or all three across an agent's platforms. Only the unchanged original source-check question (USGS count, CISA CVE IDs or NWS alert names) is scored; the added questions are not independently validated. Prompts remain editable; edited prompts are not accuracy-checked. A scorecard and capability matrix accompany the answers. Results of a 3-run benchmark, the cost basis per platform and the cautions are in [docs/platform-comparison.md](docs/platform-comparison.md); rerun with `npm run compare`.

Switching tabs keeps the Compare prompt, running comparison, and results intact until you run another comparison, select another agent, or reload the page. Comparisons continue streaming while another tab is open.

Comparison model labels are server-side configuration snapshots captured before invocation, including the effective
saved SDK default. Later model refreshes do not relabel past results. Cloud configuration may come from the existing
one-minute model cache; it is not proof of the answering model. A service-reported answering model, when present,
is labeled separately. Both Studio harnesses support typed tools over MCP even though their activity adapter exposes
no tool trace; "none shown" does not mean no tools ran.

**Documentation:** [docs/agents.md](docs/agents.md) shows each agent's prompt hierarchy (platform → shared parent prompt →
original prompt → tools → deployment → user prompt) and both of its deployments, with the verbatim prompts. It is generated
from the code by `npm run docs`, so rerun it after changing a prompt or redeploying.

**Proof the data is live:** [docs/proof.md](docs/proof.md) has screenshots of each agent's tool calls and answer next to the
original public source (NYISO, USGS, NWS, Open-Meteo, GitHub, MSRC, CISA, FIRST.org) captured at the same moment. Regenerate with `npm run proof`
(server running; uses Microsoft Edge).

**Cost:** [docs/cost.md](docs/cost.md) documents measured and published costs for each scenario (Copilot SDK AI credits,
Copilot Studio Copilot Credits, Azure and Foundry billing), with estimates at volume and the gotchas that make the bill
fluctuate. Measure your own with `npm run cost` (real, billable requests).

**Monitoring:** the **Monitoring** tab shows live health, success rate, latency percentiles, tool errors, tokens, AI
credits, data-source health probes and recent turns for every agent on both runtimes, with alert rules and a Prometheus
`/metrics` endpoint. No extra services or cost. See [docs/monitoring.md](docs/monitoring.md).

**Help & About:** open the **Help & About** tab (or `#help`) for getting-started guidance, creator Russ Rimmerman's bio,
LinkedIn and GitHub profile, and links to the repository, documentation, and issue tracker.

**MCP server:** the 16 live-data tools are also an MCP server (`/mcp` over HTTP, `npm run mcp` over stdio, a hosting-ready
`npm run mcp:http` and Dockerfile), with bearer-key auth. Use them from VS Code, any Copilot SDK agent or Copilot Studio.
See [docs/mcp.md](docs/mcp.md); verify with `npm run mcp:test`.

**Models:** every card shows which AI model that agent uses (read live from each platform, labeled configured or
confirmed), with retirement warnings and warnings for agents whose
model differs from their siblings. Open **Change model** on any agent to select from its harness's live catalog after a review
step. SDK choices are saved independently per agent for new chats, Compare and delegated specialist sessions; existing chats
keep their model. Studio uses environment catalogs, and Foundry discovers eligible account models and deployments rather than
a fixed list. See [docs/models.md](docs/models.md).

**Build agents:** the **Build** tab creates, edits, deploys, publishes and tests Copilot Studio agents with Microsoft's
`msagent` CLI (preview), starting from a blank agent or one of the specialists' instructions, and can create an upgraded
copy of a Standard harness agent on the Microsoft Copilot harness with a report of what to rebuild. It runs the CLI on your
computer as your signed-in account, and uploading, publishing and deleting each ask first. Built agents are not added to
the gallery. See [docs/builder.md](docs/builder.md).

## Run

Prerequisites: Git, Node.js `^20.19` or `>=22.12` with npm, network access to the public data sources, and a GitHub account
with Copilot access authorized for the SDK runtime. Sign in with the [GitHub CLI](https://cli.github.com/) (`gh auth login`),
or supply a supported Copilot credential through `GH_TOKEN` in your shell. An arbitrary GitHub API token is not a
substitute for Copilot entitlement. The SDK bundles its runtime. Azure, Power Platform, and data-source API keys are not
required for SDK-only chat.

```powershell
git clone https://github.com/russrimm/testpilot.git
cd testpilot
npm ci
gh auth login      # if not already authenticated for your intended account
npm run build      # builds the web UI
npm start          # http://127.0.0.1:3001
```

Open http://127.0.0.1:3001, choose **Copilot SDK** in the type filter, select a specialist, and try a suggested question.
Chat sends real requests using your account. The local web app is a trusted single-user development tool, not a
multi-user hosted service: keep it on loopback and do not expose it through a tunnel or public reverse proxy.

Development with hot reload (UI on http://localhost:5173, API on 3001): `npm run dev`.

**Optional configuration:** SDK-only use needs no `.env`. To configure optional platforms, copy `.env.example` to `.env`
(`Copy-Item .env.example .env` in PowerShell) and uncomment only the settings you need. Use your own resource IDs and
credentials; never copy values from historical deployment docs. `GITHUB_TOKEN` only raises the GitHub data-source rate
limit; it is separate from the SDK's Copilot authentication.

| Runtime | Additional requirements |
|---|---|
| Copilot SDK | Authorized GitHub Copilot account; no cloud deployment needed |
| Copilot Studio (either harness) | Your own approved Power Platform environment, published agents matching the configured schema names, Entra public-client app and delegated consent; see [Studio setup](#chatting-with-the-studio-agents-from-this-app) |
| Microsoft Foundry | Your own project and matching deployed agent definitions, Azure CLI sign-in with project access, and `FOUNDRY_PROJECT_ENDPOINT` or local azd configuration; see [Foundry setup](docs/harness.md) |
| Build tab (Copilot Studio agents) | The .NET 10 SDK and the preview `msagent` CLI, plus a work or school account that can create agents in a nonproduction Power Platform environment; see [docs/builder.md](docs/builder.md) |

**Troubleshooting:** a disconnected Copilot status requires checking your account's sign-in and entitlement. Cloud-agent
errors on a fresh clone usually mean that platform has not been configured or deployed in your environment; use the SDK
filter first. Upstream API errors and rate limits are surfaced in tool results, not replaced with sample data.

**New worktrees:** `npm run dev` and `npm start` automatically run `npm run setup` first, using plain Node so it
works before dependencies are installed. Setup runs `npm ci` if a declared dependency is missing, then restores
missing `.env`, `.msal-cache.json` and the selected Foundry azd environment (`foundry-harness/.azure/config.json`
and its environment's `.env`) from the main Git checkout. Existing worktree files are never overwritten.
These files remain gitignored; no credentials are printed or committed, and no cloud resources are provisioned.
Configure the main checkout once using `.env.example` and [docs/harness.md](docs/harness.md). If no saved configuration
exists, setup reports it; SDK-only use can still start. Studio sign-in may need renewal when the cached session expires.
Run `npm run setup` explicitly before other commands, such as a first `npm run build` in a fresh worktree.

Checks: `npm run lint`, `npm run typecheck`, `npm run smoke` (server running; chats with all 7 agents and fails if a live
tool wasn't called or returned an error), and `npm run audit` (static mock-data scan plus every tool's real HTTP
requests and independent agreement checks, see [docs/proof.md](docs/proof.md)).

Compare navigation regression: `npm run test:compare:browser` (Microsoft Edge installed; starts its own temporary Vite
server). This browser check uses a controlled stream and makes no billable agent requests.

Build tab regression: `npm run test:builder:browser` (Microsoft Edge installed). It drives the Build tab against a stand-in
for the `msagent` CLI, so it needs no sign-in or Copilot Studio environment and makes no billable requests. The offline
`npm test` suite includes the builder's own tests.

Optional: set `GITHUB_TOKEN` in `.env` to raise the GitHub API rate limit from 60 to 5,000 requests per hour.
It is only used for public-repo reads against api.github.com.

## How it works

```
React UI (web/) --SSE--> Fastify (server/index.ts) --> ConversationManager (server/sessions.ts)
                                                         └─ CopilotClient → one CopilotSession per (conversation, agent)
```

- **An agent is one object** (`server/types.ts#AgentDefinition`): id, vertical, `prompt` (its original prompt), tools, sample prompts.
  The shared parent prompt (`LIVE_DATA_RULES`) is composed on top of every agent's prompt by `systemMessageFor()`.
  Agents live in `server/agents.ts`; each data source is a module in `server/sources/`.
- **Add an agent:** write tools with the `tool(...)` helper (wrap bodies in `safely(...)` so failures come back as data),
  then add the agent to `server/agents.ts`. The gallery picks it up automatically.
- **Guardrails:** sessions use `availableTools: ["custom:*"]` and a permission handler that rejects everything except
  custom tools, so agents cannot use the shell, files or arbitrary URLs. Sessions run in a temp working directory.
- **Events → UI:** `assistant.message_delta`, `tool.execution_start/complete`, `session.error` are forwarded as SSE.

## Copilot Studio agents

### Build and deploy options

| Option | Use it for | Project support |
|---|---|---|
| Power Platform CLI (`pac`), standard harness | Generate agent workspaces, pack and import solutions, then publish | `npm run studio:generate` and `npm run studio:deploy` (below) |
| Power Platform CLI (`pac`), GitHub Copilot harness | Create and update modern `CliCopilot` agents | `npm run studio:gh`; see [docs/studio-harness.md](docs/studio-harness.md) |
| Copilot Studio CLI (`msagent`, **preview**) | Build and edit local agent definitions with GitHub Copilot or another coding assistant, deploy a draft, evaluate, then publish | The **Build** tab ([docs/builder.md](docs/builder.md)), or the manual workflow below. Not part of this project's deployment scripts or gallery |

`msagent` is another authoring and deployment option, not a separate agent runtime or gallery type. The **Build** tab runs
it for you, with confirmation steps for anything that changes Copilot Studio.
The existing deployed TestPilot agents and npm deployment commands continue to use `pac`.

### Standard-harness agents with `pac`

The same 6 specialist agents are published as real Copilot Studio custom agents (solution prefix `new`, names
`Bropilot <Agent Name>`). `scripts/studio.ts` generates a workspace per agent in `copilot-studio/<agent>/`, then packs it,
imports the solution and publishes it.

Prerequisites: Power Platform CLI (`pac`) with an active auth profile (`pac auth list`) pointing at the target environment.

```bash
npm run studio:generate                                      # write workspaces only
npm run studio:deploy                                        # pack + import + publish all 6 (~1.5 min each)
npx tsx scripts/studio.ts --deploy --only github-triage      # one agent
npm run studio:delete                                        # remove the agents and their solutions
```

How the Studio versions get live data: Studio agents can't call this app's TypeScript tools directly, so they call them
through the MCP server ([docs/mcp.md](docs/mcp.md)), which must be hosted on a public HTTPS endpoint.
The permanent Container Apps deployment replaces the earlier temporary dev tunnel. All 12 Studio agents have it attached, and 36 of 36 benchmark answers were correct
([results](docs/platform-comparison.md#giving-the-studio-agents-real-tools-mcp)). Without it they only had Studio's
built-in web search over the sources in `studioSources` (`server/agents.ts`), which was less precise: a test question to
the Studio seismicity agent returned 38 events where USGS's count was 158.
`npm run studio:mcp -- --only <ids>` (Standard agents) and `npm run studio:gh` (GitHub harness agents) attach the tool,
switch it to maker credentials and write the tool-first instructions. If the hosted MCP service is down, the Studio
agents lose their tools; the local app and dev tunnels no longer need to stay running.

Notes:
- Copilot Studio parses `{...}` in instructions as Power Fx; the generator fails fast if any appear. Instructions are
  limited to 8,000 characters (enforced).
- A newly imported agent needs time to provision; publishing is retried automatically.

### Local development with `msagent` (preview)

The **Build** tab ([docs/builder.md](docs/builder.md)) runs the commands below for you, with a confirmation before anything
is uploaded, published, or deleted. This section is the same workflow done by hand.

The [Copilot Studio CLI](https://learn.microsoft.com/microsoft-365/copilot-managed-runtime/developer/agents/cli/?view=o365-worldwide)
(`Microsoft.Agents.Hosting.Cli`) supports local files, source control, draft deployment, evaluations, and publishing.
It is **preview software, not intended for production use**. Editing is local, but agent execution and evaluations use
Copilot Studio cloud services; this is not an offline runtime.

Prerequisites: .NET 10 SDK (includes the required .NET and ASP.NET Core runtimes), a work or school account with Copilot
Studio access, and permission to create, publish, and use agents in an approved nonproduction Power Platform environment.
Confirm licensing, available Copilot Credits, and cost controls before running agents or evaluations.

Obtain CLI preview access and installation instructions from the publisher first. Plugin installation does not supply
the CLI or grant package-feed access; the installation example below assumes your approved package source is configured.
The [plugin README](https://github.com/microsoft/AgentHosting.Cli/tree/main/.github/plugins/msagent-assistant) also shows
`dotnet tool install --global Microsoft.Agents.Hosting.Cli --prerelease --add-source "<approved-msagent-package-source>"`
for publishers that supply a separate feed. Do not substitute an unverified feed.

The following is a standalone example, not a conversion of this repo's `pac` workspaces. Replace
`<development-environment-id>` with your approved environment ID and choose a new project directory:

```powershell
dotnet tool install --global Microsoft.Agents.Hosting.Cli --prerelease
msagent --version
msagent auth create   # signs in; older builds used `auth login`, which current builds no longer have
msagent env list
msagent env select '<development-environment-id>'

msagent agent create --agent-type MCSAgent `
  --agent-name 'Incident Management Agent' `
  --description 'Helps users describe and triage issues.' `
  --initial-prompt 'Help users prepare an initial support ticket. Do not claim to submit tickets or access customer systems.' `
  --environment-id '<development-environment-id>' `
  --project 'C:\AgentProjects\IncidentManagement' --json
```

Edit and review the generated files manually or with GitHub Copilot. In the default scaffold, instructions are in
`settings.mcs.yml` under `configuration.agentSettings.instructions.segments`. Then register a named target and upload a draft:

```powershell
msagent deployment create --project 'C:\AgentProjects\IncidentManagement' `
  --agent-name 'Incident Management Agent' --deployment-name develop `
  --deployment-type dev --environment-id '<development-environment-id>'

msagent agent deploy --project 'C:\AgentProjects\IncidentManagement' `
  --agent-name 'Incident Management Agent' --deployment-name develop --json
```

Registering the target saves local configuration; deploying uploads the definition to Copilot Studio without publishing.
Review the draft and optionally evaluate it before making it available to users:

```powershell
msagent agent deploy --project 'C:\AgentProjects\IncidentManagement' `
  --agent-name 'Incident Management Agent' --deployment-name develop --publish --json
```

Verify publication and intended user access in Copilot Studio. Terminal queries and the local playground require a
published agent; live requests, evaluations, and connector actions can consume credits and change real data.
Adding TestPilot's live-data tools also requires configuring the [hosted MCP server](docs/mcp.md) and authorized
connections in the target environment; these commands do not attach those tools or register an app gallery card.
See Microsoft's [create-and-deploy quickstart](https://learn.microsoft.com/microsoft-365/copilot-managed-runtime/developer/agents/cli/quickstart?view=o365-worldwide)
and [connection guidance](https://learn.microsoft.com/microsoft-365/copilot-managed-runtime/developer/agents/cli/connections?view=o365-worldwide).

#### Coding-assistant plugin and in-app chat

These are **optional upstream tools, not TestPilot features or integrations**. The CLI performs cloud operations;
the [`msagent-assistant` plugin](https://github.com/microsoft/AgentHosting.Cli/tree/main/.github/plugins/msagent-assistant)
guides a coding assistant; its
[Copilot Studio chat canvas](https://github.com/microsoft/AgentHosting.Cli/blob/main/.github/plugins/msagent-assistant/extensions/copilot-studio-chat/README.md)
adds a separate conversation pane in the GitHub Copilot app.

| Layer | Important capabilities and boundaries |
|---|---|
| CLI (`msagent`) | Local agent definitions, draft deployment, evaluations, explicit publication, terminal queries, and a local playground connected to a published cloud agent. Draft upload is not publication. |
| Coding-assistant plugin | Create, edit, validate, clone, pull, deploy, publish, and delete agents through target-aware workflows; migrate agents to the GitHub Copilot harness. Migration uses a separate registered project and unpublished development draft, not in-place source replacement. |
| Plugin authoring skills | Add knowledge, author/import Agent Skills, and configure Microsoft Teams or Microsoft 365 Copilot channels for CLI-authored MCS agents on the GitHub Copilot harness. Channel/skill authoring remains local until separately authorized deployment/publication; channel configuration does not grant user access. |
| Copilot Studio chat canvas | Stream Markdown replies through `msagent test ask --json`, attach files, save returned files, and inspect raw activities, tool events, and CLI responses in searchable Debug views. Available only in Copilot app hosts with extension canvases; Copilot CLI does not display it. |

Install the plugin through a supported coding-assistant host, using its plugin commands (not a PowerShell command):

```text
/plugin marketplace add microsoft/AgentHosting.Cli
/plugin install msagent-assistant@copilot-studio-cli-plugin
```

The plugin declares **Node.js 22+**, separately installed compatible `msagent`, and its required .NET/ASP.NET Core
runtimes. Migration with connector-backed tools also needs the CLI's `deployment connection add`, `list`, and `update`
capabilities and approved target connections; it does not rebind the source agent's connections. Review generated YAML:
the plugin is work in progress, schemas can change, and generated output may contain unsupported patterns.

For the canvas, use a selected **public-cloud, production-ring CLI account** with environment and agent invocation
access, a published agent, publisher-approved live-testing access, and CLI support for `test ask --start-conversation`
and `test ask --file`. Production ring describes the CLI service target, not permission to use a production business
environment. The canvas README specifies sign-in with `msagent auth create`; the
[CLI live-testing guide](https://learn.microsoft.com/microsoft-365/copilot-managed-runtime/developer/agents/cli/live-testing?view=o365-worldwide)
uses `msagent auth login`. These sources describe different command contracts: check your approved build's help and
compatibility before proceeding rather than assuming the commands are interchangeable. Installing the plugin does not
enable missing capabilities or authorize sign-in, feature flags, deployment, or publication.

**Canvas limits and privacy:** messages are limited to 16,000 characters, retained chat to 100 messages and roughly
one million characters including metadata, and requests to two minutes. HTML and Adaptive Cards are not rendered;
Markdown images appear as alt text. Attach at most five files totaling 10 MiB per message; returned files are limited
to 10 MiB each and must be inline data or publicly accessible HTTPS links, not private-network or sign-in-required links.
Returned files save to the extension host's Downloads folder without being opened or overwriting existing files.
Older/reloaded file references can become unavailable.

The Copilot app can read the retained transcript, including messages typed in the panel. Debug retains up to 1 MB of
raw responses and can contain sensitive business data; conversation artifacts are saved under
`$COPILOT_HOME/extensions/copilot-studio-chat/artifacts/started/`. Closing the panel clears its displayed chat history,
not a promise to erase saved artifacts. Credentials stay in the CLI's secure cache; keep secrets out of messages.
Start a new chat after switching accounts or when delivery is uncertain; do not blindly retry potentially
side-effecting actions. Opening a conversation and sending messages are live operations that can consume credits.
See the linked upstream READMEs for current details and
[host compatibility evidence](https://github.com/microsoft/AgentHosting.Cli/blob/main/.github/plugins/msagent-assistant/COMPATIBILITY.md);
documented packaging does not establish full runtime parity across hosts.

### Chatting with the Studio agents from this app

Select a **Standard Harness** or **Microsoft Copilot Harness** gallery card to chat with a Studio agent. The server talks
to the published agent through `@microsoft/agents-copilotstudio-client`, signing in as you with delegated auth.

One-time setup (values live in the gitignored `.env`, see `.env.example`):
1. Entra app registration: single-tenant, public client, redirect URI `http://localhost`, delegated permission
   **Power Platform API → `CopilotStudio.Copilots.Invoke`**, with admin consent.
2. Set `STUDIO_ENVIRONMENT_ID` (`pac env who`), `STUDIO_TENANT_ID` and `STUDIO_CLIENT_ID`.
3. Start the app, select a Studio agent, click **Sign in to Copilot Studio** and complete the browser prompt.
   The refresh token is cached in `.msal-cache.json` (gitignored). Protect this file like a credential; sign-in may need
   renewal when the cached session expires.

The Azure CLI's own token is not accepted by these agents (HTTP 403), which is why the app registration is required.
Studio replies arrive as whole messages (no tool-call trace), unlike the SDK runtime.

## Multi-agent orchestration and Microsoft Agent Framework

**Mission Control** is a working multi-agent orchestrator built on the Copilot SDK (`server/orchestrator.ts`): its
`consult_agent` tool starts a specialist as its own SDK session (own prompt and tools, max 3 at once, 2 minute limit, no
nested delegation) and returns the answer, tools used and AI credits. Delegated turns are tagged in monitoring. See
[docs/agents.md](docs/agents.md#7--mission-control-orchestrator) for the hierarchy and [docs/cost.md](docs/cost.md) for what a
brief costs (about 10 to 16 credits, $0.10 to $0.16, for two or three specialists).

Microsoft Agent Framework supports Python and .NET (not TypeScript), so it isn't part of this TypeScript app. The pattern
maps directly: `consult_agent` is an agent-as-tool call, and a Python/.NET service could host the same specialists behind
the [MCP server](docs/mcp.md) as another backend.

The Copilot SDK is in technical preview and package names may change during the Microsoft transition.

## Contributing and release status

See [CONTRIBUTING.md](CONTRIBUTING.md) for local checks, generated files, safe issue reports, and the publication checklist.
The benchmark and deployment documents describe historical runs, not a service-level or accuracy guarantee.

## License

Released under the [MIT License](LICENSE). Third-party APIs, products, and dependencies retain their own terms.
