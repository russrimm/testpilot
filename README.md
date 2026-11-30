# TestPilot — live-data agents on the Copilot SDK and Copilot Studio

> **Naming.** This project was called *Bropilot* until 2026-11-10. The code, app, docs and metrics are now TestPilot. The
> already-deployed cloud agents keep their original names because Copilot Studio schema names (`new_Bropilot...`), Foundry
> and Azure resource names (`bropilot-harness`, `rg-bropilot-harness`) and the MCP tool's name ("Bropilot data tools") cannot
> be renamed in place. Those names still appear in the docs where they identify a real resource.

A web app with 6 live-data specialist agents plus a **Mission Control** orchestrator that work on **real, live data** (no mock data, no API keys). Each is a
`@github/copilot-sdk` session with its own system prompt and typed tools that call public APIs, and each specialist is also
published as a Microsoft Copilot Studio agent. Streaming chat plus a **tool-call trace** show exactly what each agent
fetched.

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
| **Microsoft Copilot Harness Agent** | Copilot Studio agent on the GitHub Copilot harness (`CliCopilot`) | 3 | [docs/studio-harness.md](docs/studio-harness.md) |
| **Microsoft Foundry Agent** | Foundry Prompt agent on the managed Copilot harness, reached through its Responses endpoint | 3 | [docs/harness.md](docs/harness.md) |

Selecting a card chats with that exact agent. Each agent keeps its own conversation while you browse other cards (a reply keeps streaming in the background); use **New chat** to clear it, and note the model is fixed per chat. Tags come from `server/deployments.ts`, which reads the same tables the deploy
scripts use, so a card only exists when that agent is deployed. Foundry chat calls the agent's Responses endpoint with your Azure CLI sign-in (project endpoint from the azd environment in `foundry-harness/`, or `FOUNDRY_PROJECT_ENDPOINT`); replies arrive whole and include the tool steps and token usage.

**Compare tab and cost.** Every reply in the chat shows its time, tool steps and cost, and each cost carries a label: **Measured** (service-reported), **Calculated** (reported tokens x a published price), **Estimated** (rate card; not a bill) or **Unknown**. The **Compare** tab asks all of an agent's platforms the same complete prompt at once: the original question plus two agent-specific questions. Only the original source check (USGS count, CISA CVE IDs or NWS alert names) is scored; the added questions are not independently validated. Prompts remain editable; edited prompts are not accuracy-checked. A scorecard and capability matrix accompany the answers. Results of a 3-run benchmark, the cost basis per platform and the cautions are in [docs/platform-comparison.md](docs/platform-comparison.md); rerun with `npm run compare`.

Switching tabs keeps the Compare prompt, running comparison, and results intact until you run another comparison, select another agent, or reload the page. Comparisons continue streaming while another tab is open.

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
confirmed), with warnings for a retiring model (GPT-5 Chat on the Standard agents retires 2026-11-12) and for agents whose
model differs from their siblings. Open **Change model** on any agent to select from its harness's live catalog after a review
step. SDK choices are saved independently per agent for new chats, Compare and delegated specialist sessions; existing chats
keep their model. Studio uses environment catalogs, and Foundry discovers eligible account models and deployments rather than
a fixed list. See [docs/models.md](docs/models.md).

## Run

Prerequisites: Node `^20.19` or `>=22.12`, and an authenticated GitHub Copilot environment
(e.g. `gh auth login`, or `GH_TOKEN` set). The SDK bundles its runtime. No data-source keys are needed.

```bash
npm install
npm run build      # builds the web UI
npm start          # http://127.0.0.1:3001
```

Development with hot reload (UI on http://localhost:5173, API on 3001): `npm run dev`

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

Compare navigation regression: `npm run test:compare:browser` (dev server running on port 5173 and Microsoft Edge installed; override the URL with `BASE_URL`). This browser check uses a controlled stream and makes no billable agent requests.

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
| Copilot Studio CLI (`msagent`, **preview**) | Build and edit local agent definitions with GitHub Copilot or another coding assistant, deploy a draft, evaluate, then publish | Manual workflow below; not integrated into this project's deployment scripts or gallery |

`msagent` is another authoring and deployment option, not a separate agent runtime or gallery type.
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

The [Copilot Studio CLI](https://learn.microsoft.com/microsoft-365/copilot-managed-runtime/developer/agents/cli/?view=o365-worldwide)
(`Microsoft.Agents.Hosting.Cli`) supports local files, source control, draft deployment, evaluations, and publishing.
It is **preview software, not intended for production use**. Editing is local, but agent execution and evaluations use
Copilot Studio cloud services; this is not an offline runtime.

Prerequisites: .NET 10 SDK (includes the required .NET and ASP.NET Core runtimes), a work or school account with Copilot
Studio access, and permission to create, publish, and use agents in an approved nonproduction Power Platform environment.
Confirm licensing, available Copilot Credits, and cost controls before running agents or evaluations.

The following is a standalone example, not a conversion of this repo's `pac` workspaces. Replace
`<development-environment-id>` with your approved environment ID and choose a new project directory:

```powershell
dotnet tool install --global Microsoft.Agents.Hosting.Cli --prerelease
msagent --version
msagent auth login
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

### Chatting with the Studio agents from this app

The header has a **Copilot SDK / Copilot Studio** toggle. In Studio mode the server talks to the published agent through
`@microsoft/agents-copilotstudio-client`, signing in as you (delegated auth, no secrets stored).

One-time setup (values live in the gitignored `.env`, see `.env.example`):
1. Entra app registration: single-tenant, public client, redirect URI `http://localhost`, delegated permission
   **Power Platform API → `CopilotStudio.Copilots.Invoke`**, with admin consent.
2. Set `STUDIO_ENVIRONMENT_ID` (`pac env who`), `STUDIO_TENANT_ID` and `STUDIO_CLIENT_ID`.
3. Start the app, switch to *Copilot Studio*, click **Sign in to Copilot Studio** and complete the browser prompt.
   The refresh token is cached in `.msal-cache.json` (gitignored), so this is needed once.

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
