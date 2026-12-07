# Microsoft Foundry managed Copilot harness agents

Six of the specialists also exist as **Prompt agents on the Foundry-managed Copilot harness** (`kind: prompt`,
`harness.type: microsoft_copilot_preview`, "Microsoft Copilot Brain+Hand"). They are a third deployment next to the
Copilot SDK app and Copilot Studio, and they are the first one that has a real tool-using runtime inside Microsoft's
cloud: the harness gives the model a **web** tool and a **shell** in a managed sandbox, so the agent calls the live public
APIs itself instead of guessing from web search (Copilot Studio) or using this app's typed tools (SDK).

| Foundry agent | Derived from | Built-ins enabled | Live sources it calls |
|---|---|---|---|
| `zero-day-triage-harness` | Zero-Day Triage | web, shell | CISA KEV JSON, MSRC CVRF, FIRST.org EPSS, NVD |
| `field-weather-advisor-harness` | Field Operations Weather Advisor | web | Open-Meteo geocoding, NWS points, hourly forecast and alerts |
| `seismicity-monitor-harness` | Induced Seismicity Monitor | web, shell | USGS event and count APIs, Open-Meteo geocoding |
| `github-triage-harness` | GitHub Issue Triage | web, shell | GitHub REST issues, issue comments and issue search |
| `grid-market-analyst-harness` | Grid & Market Analyst | web, shell | NYISO real-time zonal LBMP and load CSV files |
| `renewable-forecaster-harness` | Renewable Output Forecaster | web, shell | Open-Meteo geocoding and hourly forecast (capacity factors computed with the same formulas as the typed tool) |

Filesystem read/write and sub-agents are disabled. No connections, MCP servers or Toolboxes are attached.

## Where they are

The agents deploy to your own Foundry project; nothing here is shared. The examples below use these defaults:

- Foundry project **`bropilot-harness`** in resource group **`rg-bropilot-harness`**, in your own subscription and tenant.
  Region and names are set when you provision (see the deployment steps below).
- Project endpoint: `https://<your-account>.services.ai.azure.com/api/projects/<your-project>` (set it as
  `FOUNDRY_PROJECT_ENDPOINT` in `.env`).
- Open them at https://ai.azure.com, select your project, then **Agents**. Example model deployment:
  `gpt-5.4-mini` (GlobalStandard, 1,000K tokens per minute).

![Agents tab filtered to Microsoft Foundry and Oil and Gas, listing two Foundry harness agents and showing Induced Seismicity Monitor with its configured model.](app/agents-foundry.png)

*The same agents inside TestPilot: the **Microsoft Foundry** filter lists the harness agents by their Foundry names (for example
`seismicity-monitor-harness`), and the header shows the model stored on the selected agent (the Oil and Gas filter is also on).
Model names depend on the deployments in your project.*

## Prompt hierarchy

Same layering as the other runtimes, generated from the code so it cannot drift:

```text
L0  Platform prompt (Foundry managed Copilot harness)
 └─ L1  Parent prompt: LIVE_DATA_RULES (server/agents.ts, shared with every TestPilot agent)
     └─ L2  Original prompt: the specialist's own prompt (server/agents.ts)
         └─ L4  Harness layer: runtime note, the exact endpoints to call, method (server/harness.ts)
             └─ L5  User prompt
```

`npm run harness:generate` writes `foundry-harness/azure.yaml` from `server/agents.ts` and `server/harness.ts`. The original
prompts still name the SDK's typed tools (`get_*`, `prioritize_patches`); the harness layer ends by telling the agent to use
the listed endpoints instead.

The generated default model deployment is `gpt-5.6-sol`. Saved per-agent model choices in `config/models.json` take
precedence. Ensure that deployment exists before deploying; changing the generated default does not update live agents
until they are redeployed. The live proof below used the earlier `gpt-5.4-mini` deployment.

The app's model picker reads the version selected by the agent endpoint, not an unselected newer draft. Changing a
model copies that serving version's instructions and tools, creates a new version, and selects it for new conversations.
Chat and Compare both use that same agent endpoint; each Compare run starts a fresh conversation. The response's
reported model remains the source for the "Served by" label and token pricing.

## Proof (live, 2026-11-09)

Each agent was invoked with `azd ai agent invoke` and checked against the source:

| Agent | Answer | Independent check |
|---|---|---|
| Seismicity | Permian M2+, 30 days: **162** events, largest **M4.0, 56 km S of Whites City, NM, 2026-10-11** | USGS count endpoint for the same box and window: **162**; largest event by magnitude: M4, same place and time |
| Zero-Day Triage | Patch first **CVE-2026-96951** on Windows Server 2022 (P0, KEV, Microsoft `Exploited:Yes`, CISA due 2026-10-16), fix **KB5126655**; Exchange 2019 next (**CVE-2026-70279**, CVSS 9.3, EPSS 1.29%) | The SDK agent's `prioritize_patches` returned the same P0 and the same Exchange 2019 item and EPSS earlier the same day (see [proof.md](proof.md)) |
| Weather | No active alerts for Midland, TX; winds 0 to 5 mph; fog late tonight | NWS `alerts/active?point=` returned **0** alerts at the same time |

The agent also said the CISA deadline had passed and quoted the NWS update timestamps, as its prompt requires.

## Deploy and run it yourself

Requirements: Azure Developer CLI **1.37 or later** with the `azure.ai.agents` extension, and the preview switch below.
Older azd (1.30) marks the Foundry extensions "Incompatible" and rejects `--kind prompt`.

```bash
npm run harness:generate
cd foundry-harness
export AZD_ALPHA_ENABLE_AGENTS_MANAGED_HARNESS=true   # PowerShell: $env:AZD_ALPHA_ENABLE_AGENTS_MANAGED_HARNESS="true"
azd env new bropilot-harness
azd env set AZURE_SUBSCRIPTION_ID <subscription id>
azd env set AZURE_LOCATION eastus
azd provision        # creates the Foundry account, project and RG (about 2 minutes)
# create the gpt-5.6-sol deployment named in azure.yaml using the account's live model catalog
# for its supported model version, format, SKU and capacity, or choose an existing deployment per agent
azd deploy
azd ai agent invoke seismicity-monitor-harness "Summarize the last 30 days of M2+ earthquakes in the Permian Basin."
```

Set `AZURE_DEV_USER_AGENT=microsoft_foundry_skill` inline for azd commands if you follow the Foundry skill's rules.
`azd` and `az` must be signed in to the same tenant, or provisioning fails with "failed to resolve user ... access to
subscription".

## Gotchas

- **Preview.** The harness is a preview feature (`microsoft_copilot_preview`), only available in 22 regions (East US,
  West US 3, Sweden Central, West Europe and others; **not East US 2**). Behavior and the discriminator may change.
- **Rate limits are the first failure you will see.** The Zero-Day agent downloads and filters 30 MB MSRC documents. Its
  first version printed too much into the model's context and failed with "Model deployment rate limit exceeded" even at
  1,000K tokens per minute. The fix was in the prompt: write files to disk, filter with a short script, print at most 40
  lines per command. A prompt-level fix is worth trying before buying more capacity.
- **Less deterministic than typed tools.** The SDK and MCP versions run fixed code. A harness agent writes its own queries
  each time, so two runs can differ in wording, in which MSRC release it picks and in how it handles an edge case. The
  seismicity agent's weekly buckets used slightly different boundaries from the SDK agent's.
- **Cost.** Billing follows the selected model deployment (default `gpt-5.6-sol`), plus nothing for
  the project or agent definitions. Harness agents make many model calls per question (each tool step is a call), so a
  turn costs more than a single completion. **Not measured here**: check Cost Management for resource group
  `rg-bropilot-harness` after a few days. Capacity (the TPM figure) is a ceiling, not a charge. Delete the deployment or
  resource group when finished.
- **Outbound network.** The harness shell reached public APIs in these tests. Whether it can in a network-isolated project
  depends on that project's network mode.
- **Not in Copilot Studio.** These agents live only in Foundry. The six Copilot Studio agents are unchanged.

## Clean up

```bash
azd down        # in foundry-harness: removes the project, account and resource group
```
