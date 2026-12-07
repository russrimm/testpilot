# Cost: what TestPilot costs, what is proven, and what can move

Last verified **2026-11-08**. Every figure below is labeled one of:

- **Measured**: observed in this repo's runs or in the live Azure subscription, reproducible with the command shown.
- **Published rate**: quoted from the vendor's documentation (linked), not observed.
- **Estimate**: calculated by me from the above. Treat as an order of magnitude, not a quote.

> Prices change. The AI-credit and Copilot Credit rates below were current when verified; re-check the linked pages
> before budgeting.

## Bottom line

| Question | Answer | Basis |
|---|---|---|
| Does TestPilot add any Azure spend? | **$0.** Everything runs locally; the audit shows the tools contact six public hosts, none of them Azure. | Measured ([audit](proof.md)) |
| Does it use Azure AI Foundry? | **No.** No Foundry model or agent is called by the app or by the Studio agents. The Foundry lines in this subscription's bill are unrelated (see [below](#azure-subscription-bill-not-caused-by-testpilot)). | Measured |
| What does one agent turn cost on the Copilot SDK? | **1.1 to 5.2 AI credits = $0.011 to $0.052**; mean **3.1 credits = $0.031** on the default model. | Measured, 20 runs |
| What does one message cost on a Copilot Studio agent? | **About 2 Copilot Credits ($0.02) at the floor**, more if orchestration actions are billed. Not measured. | Published rate + estimate |
| What are the data sources' costs? | **$0** today. Free tiers with limits and terms (see [data APIs](#free-data-apis-0-today-with-limits)). | Published |
| Total spent building and testing the app on AI credits | **About 160 credits (about $1.60)**, plus this coding session itself, which is not included. | Measured 53.45 credits + estimate |

## The places money can come from

```mermaid
flowchart LR
  U[User message] --> A{Which runtime?}
  A -->|Copilot SDK, local| G["GitHub AI Credits<br/>1 credit = $0.01<br/>billed to the GitHub account of the token"]
  A -->|Copilot Studio agent| S["Copilot Credits<br/>pay-as-you-go meter on an Azure subscription<br/>or prepaid pack ($200/25,000 per month)"]
  S -.->|only if you bring your own model| F["Azure AI Foundry<br/>tokens billed in Azure"]
  G -.->|only if you configure BYOK| F
  A --> D["Public data APIs<br/>free tiers"]
```

| Scenario | Who bills | Unit | Azure bill impact | Foundry involved? |
|---|---|---|---|---|
| **A. SDK runtime (this repo's default)** | GitHub, against the account that owns `GH_TOKEN` | AI credits (tokens × model price) | None | No |
| **B. Copilot Studio agents (`studio:deploy`, Studio toggle)** | Microsoft, via Copilot Credits | Credits per feature (answer, action, tool) | Only if the environment is linked to a pay-as-you-go billing policy; **not linked today** | No |
| **C. Studio with a Foundry model (bring your own model)** | Microsoft for Studio features **and** Azure for the model tokens | Credits + Foundry tokens | Yes, the Foundry model meters | Yes. Not used here |
| **D. SDK with BYOK to a Foundry deployment** | Azure for tokens instead of GitHub credits | Foundry tokens | Yes | Yes. Not used here |
| **E. Hosting the app in Azure** | Azure compute | App Service, Container Apps, etc. | Yes | No |

Scenarios C, D and E are **not part of v1.0.0**. They are listed because they are the ways the bill would change if the
design changes. The Studio docs state that Azure Foundry models are billed separately from Copilot Credits
([billing rates](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-messages-management)), and the SDK
reports `byokKind` in its usage events when a bring-your-own-key model is in use.

## A. Copilot SDK runtime (measured)

GitHub bills Copilot in **AI credits**, where **1 credit = $0.01**, computed from tokens × the model's price
([usage-based billing](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing)). The SDK
reports the server-charged amount on every model call (`assistant.usage.copilotUsage.totalNanoAiu`), so these numbers are
the billed amounts, not guesses.

`npm run cost -- --models default,claude-haiku-4.5 --repeat 2` ran each agent's first sample prompt twice per model
against the live SDK. Raw data: [`cost/measured-usage.json`](cost/measured-usage.json).
The default model resolved to **Claude Sonnet 5.5**.

### Cost of one agent turn (one question, tool calls included)

| Agent | Model calls | Default model (Sonnet 5.5): mean credits (range) | Mean USD | Small model (Haiku 4.5): mean credits (range) |
|---|---|---|---|---|
| GitHub Issue Triage | 2 | 4.15 (4.02 to 4.28) | $0.042 | 4.29 (3.34 to 5.24) |
| Induced Seismicity Monitor | 2 | 3.50 (3.24 to 3.77) | $0.035 | 1.66 (1.63 to 1.69) |
| Renewable Output Forecaster | 3 | 3.27 (3.09 to 3.45) | $0.033 | 2.04 (2.04 to 2.05) |
| Field Operations Weather Advisor | 3 | 2.65 (2.36 to 2.94) | $0.027 | 2.02 (2.01 to 2.02) |
| Grid & Market Analyst | 2 | 2.02 (1.75 to 2.29) | $0.020 | 1.12 (1.12 to 1.13) |
| **All five, one pass each** | | **15.6 credits** | **$0.156** | **11.1 credits ($0.111)** |
| **Mean per turn** | | **3.12 credits** | **$0.031** | **2.23 credits ($0.022), 29% lower** |

**Zero-Day Triage (added later, not in the table above):** 4 monitored turns on the default model cost **2.77 to 3.45
credits, mean 2.99 ($0.030)**, about 16.5K input tokens and 0.8 to 1.0K output tokens each, in 8 to 13 seconds. It is a
single dense `prioritize_patches` call plus the answer, so it lands near the all-agent mean. These figures come from the
app's own telemetry (`data/telemetry.jsonl`), not from `npm run cost`. Its data feeds (MSRC, CISA, FIRST.org, NVD) are
free; the only extra cost is the first call of each hour, which downloads about 30 MB from MSRC and is then cached.

**Mission Control (orchestrator): cost multiplies with the specialists it consults.** Each `consult_agent` call is a full
specialist session billed on its own, on top of Mission Control's own turn (about 3 to 4 credits to plan, delegate and
write the brief). Measured from the app's telemetry on the default model:

| Brief | Mission Control turn | Specialists consulted (credits each) | Total | USD |
|---|---|---|---|---|
| Midland solar site, 3 specialists | 3.72 | weather 3.37, renewables 3.94, seismicity 4.65 | **15.68** | **$0.157** |
| Midland weather + seismicity, 2 specialists | 2.78 | weather 2.19, seismicity 4.74 | **9.71** | **$0.097** |

That is **3 to 5 times a single-agent turn** (about 3 credits) for a question that would otherwise need three separate
chats. Delegated turns appear in monitoring as their own rows tagged "via Mission Control", so the dashboard's AI-credit
total already includes them. Gotchas: the model decides how many specialists to call, so cost per question varies; it can
call the same specialist twice (the seismicity agent made two tool calls above); and a brief that needs all six
specialists would cost roughly 20 to 30 credits ($0.20 to $0.30), an extrapolation, not a measurement. Mission Control has
no Copilot Studio version, so it incurs no Copilot Credits.

![Monitoring tab tiles for turns, success rate, latency, tool calls, AI credits, tokens and in-flight turns, above the data-source table.](monitoring/dashboard-top.png)

*Where to see your own spend: the **AI credits (SDK)** tile on the Monitoring tab shows credits, the dollar equivalent at
$0.01 per credit, and credits per turn, next to the token counts. These are measured by the SDK; Copilot Studio figures
are estimates and are labeled that way.*

![Monitoring tab per-model table listing turns, credits, and tokens in and out for each SDK model.](monitoring/dashboard-mcp.png)

*Further down, the model table breaks the credits and tokens out per model, and the runtime table shows the Copilot Studio
estimate as a floor from the published rate.*

### How the number is built (verified)

Each model call is billed as
`fresh_input × input_price + cache_write × cache_write_price + cache_read × cache_read_price + output × output_price`,
with prices in credits per 1M tokens from the SDK's model catalog. For Sonnet 5.5 that is **200 input, 250 cache write,
10 cache read, 1,000 output** (that is $2.00, $2.50, $0.10 and $10.00 per million tokens). Applying this formula to all
20 measured runs reproduced the server-reported credits **exactly (0.00% error)**, so it is safe to use for estimates.

### Estimates at volume (default model, mean 3.12 credits per turn)

| Turns per month | Credits | USD |
|---|---|---|
| 1,000 | 3,120 | $31.20 |
| 10,000 | 31,200 | $312 |
| 100,000 | 312,000 | $3,120 |

Using Haiku 4.5 (mean 2.23) cuts these by about 29%. These are **single-question** turns; see the gotchas below for why
real chats cost more.

### What is already included

GitHub's individual plans include monthly AI credits: Pro 1,500, Pro+ 7,000, Max 20,000, resetting on the 1st (UTC),
with no rollover. Building and testing this app used about 160 credits, roughly 11% of a Pro month. Paid plans also get a
**10% discount** on model cost with auto model selection, and through **2026-11-30** a **30% discount** with Copilot Fusion
(this discount expires). Business and Enterprise plans are budgeted by an admin instead.

## B. Copilot Studio agents (published rates, estimate)

Copilot Studio bills in **Copilot Credits** ([billing rates](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-messages-management)):

| Feature | Credits |
|---|---|
| Classic answer | 1 |
| Generative answer | 2 |
| Agent action (trigger, topic transition, deep reasoning step) | 5 each |
| Tenant graph grounding | 10 |
| Text/generative AI tool, premium (reasoning model) | **10 per 1,000 tokens** |

These Studio agents use generative orchestration with web search and no connectors or knowledge uploads, with the model
hint set to `GPT5Chat`. **Estimate per user message:** 2 credits for the generative answer, plus 5 per billed agent
action. That is about **2 credits ($0.02) to 12 credits ($0.12)**, depending on how many actions the orchestrator takes.
I could not measure this: consumption is shown in the Power Platform admin center, and this environment is not linked to a
meter I can query.

### How the credits are paid for

| Option | Price | Notes |
|---|---|---|
| **Pay-as-you-go** | **$0.01 per credit** (published example rate), billed monthly in arrears to an Azure subscription | Requires linking the environment to an Azure subscription with a billing policy in the Power Platform admin center. No commitment. |
| **Prepaid capacity pack** | **$200 per month for 25,000 credits** ([Microsoft](https://www.microsoft.com/en-us/copilot/products/copilot-studio)), tenant-wide | Unused credits do **not** carry over. Exceeding capacity can trigger enforcement (service denial). |
| **Prepurchase plan** | One-year commit in the Azure portal | Discount depends on tier. |

**Break-even (calculated):** a pack works out to $0.008 per credit versus $0.01 pay-as-you-go, so a pack only wins if you
use more than **20,000 credits per month** ($200 / $0.01). At 1,000 messages a month and 2 to 7 credits each, you would
use 2,000 to 7,000 credits ($20 to $70 pay-as-you-go), so a pack would waste most of its capacity.

### This tenant, as found (measured)

- The Power Platform demo environment has **no billing policy** (no pay-as-you-go link), so Studio usage here does
  **not** appear on the Azure bill.
- The tenant has **no Copilot Credit pack SKU**. It has 34 `VIRTUAL_AGENT_USL` seats (the free per-user authoring
  license) and one `Power_Virtual_Agents` seat.
- Studio chats still worked, so something is covering the consumption (for example trial or included capacity). I could
  not itemize it. **Check Power Platform admin center > Licensing > Copilot Studio** before relying on this for anything
  beyond a demo.
- The two Studio test chats I ran should account for roughly 4 to 24 credits (estimate).

## Free data APIs ($0 today, with limits)

| Source | Cost | Limit or term that could change the picture |
|---|---|---|
| GitHub REST/Search | $0 | **60 requests/hour unauthenticated**; 5,000/hour with `GITHUB_TOKEN` ([rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)). The agent fails when throttled. |
| NOAA National Weather Service | $0, no key | Requires an identifying User-Agent; no published fixed quota. Availability is best effort. |
| USGS Earthquake Catalog | $0, no key | Query results are capped (the tool requests up to 500 events). |
| NYISO public files | $0, no key | Public market data files; check NYISO's terms before redistributing. |
| Open-Meteo | $0 free tier | Free tier is for evaluation and prototyping: about 600 calls/min, 5,000/hour, 10,000/day, 300,000/month. **A paid plan is needed for commercial use** ([pricing](https://open-meteo.com/en/pricing)). |

## Azure subscription bill (not caused by TestPilot)

Queried with the Cost Management API (`ActualCost`, the connected demo subscription, USD).

| Service | Nov 1 to 8 (month to date) | October 2026 |
|---|---|---|
| Azure App Service | $17.52 | $10.93 |
| Microsoft Defender for Cloud | $11.55 | $3.14 |
| Azure Container Apps | $9.75 | $18.30 |
| Foundry Tools | $9.70 | $13.39 |
| Redis Cache | $6.80 | $11.17 |
| Virtual Network | $4.89 | n/a |
| Foundry Models | $2.19 | $4.68 |
| Container Registry | $1.32 | $2.21 |
| Other | $0.83 | $5.32 (incl. Microsoft Fabric $5.19) |
| **Total** | **$64.55** | **$69.14** |

What the Foundry lines are (month to date, by meter): Foundry Tools is mostly **TTS Standard Avatar Batch Speech
($9.00)** plus text-to-speech characters; Foundry Models is token meters for a "5.5" model and an image model. None of
this comes from TestPilot, which makes no Azure calls. It is shown because it is the subscription this work was connected to and
it illustrates what Foundry billing looks like (per-token and per-unit meters in the Azure bill, separate from Copilot
Studio credits).

## Gotchas: why the real cost can move

**SDK (AI credits)**

1. **Cost grows with conversation length.** Every turn re-sends the history and the system prompt. The measurements are
   single questions; a 10-turn chat costs several times one turn. A cache read is 20× cheaper than fresh input, but the
   cache expires.
2. **Cache state changes the price.** The first call in a session writes the cache at a premium (1.25× input) and later
   calls read it at 0.1×. Run 1 versus run 2 in the data differ by up to about 24% for the same prompt (for example Grid
   agent 2.29 vs 1.75).
3. **Tool-call count is not fixed.** The model decides how many calls to make. GitHub Triage on Haiku used 4 tool calls
   and 3.3 credits in one run, and **16 tool calls and 5.2 credits** in the other. A cheaper model is not always cheaper
   per task.
4. **Tool output size is input tokens.** Big results (long issue bodies, hourly tables) cost more on every later call.
   The tools already trim output; raising limits raises cost.
5. **Model choice dominates.** Sonnet 5.5 is $2 input / $10 output per million tokens; Haiku 4.5 is $1 / $5. The default
   model can change, so pin one with the Model picker or `model` if cost matters.
6. **Whose allowance is used.** Usage bills to the GitHub account behind `GH_TOKEN`. During this work the SDK
   authenticated as two different accounts at different times, so check which one before a demo, and note that usage past
   the included credits is billed after the fact and can be capped by a budget.
7. **Discounts expire.** The 30% Fusion discount ends 2026-11-30 and the plan's "flex" credit allotment can change.
8. **Not counted here:** the Copilot session used to build this app.

**Copilot Studio (Copilot Credits)**

1. **Reasoning models change the math.** If an agent is switched to a reasoning model, billing adds **10 credits per
   1,000 tokens** on top of the feature rate. As an illustration, a turn that processes about 20,000 billed tokens (similar
   to the measured SDK input) would be about **200 credits, about $2.00 pay-as-you-go**, around **64× the SDK turn**.
   These agents are set to `GPT5Chat`; keep it that way unless reasoning is needed.
2. **Microsoft 365 Copilot "no charge" is channel-specific.** The no-charge rule covers licensed users in Copilot Chat,
   Teams and SharePoint using their own identity. This app reaches the agent through the Copilot Studio client (a custom
   channel). I did not find a statement extending the inclusion to custom apps, so assume usage here is **billable**.
   Confirm in the [licensing guide](https://go.microsoft.com/fwlink/?linkid=2320995).
3. **Pay-as-you-go needs the Azure link.** Without a billing policy and an Azure subscription, usage draws on prepaid
   capacity instead, and exceeding it can deny service rather than bill.
4. **Packs expire monthly.** Unused credits do not roll over; a pack is only cheaper above 20,000 credits a month.
5. **Instructions and tool descriptions are re-read on every model call**, so long instructions raise cost per turn
   (these are about 1,200 characters).
6. **Bring-your-own-model is billed separately** in Azure (see scenario C), so the Studio credit rates above no longer
   describe the whole cost.
7. **Quality gotcha with a cost angle:** without the MCP tools the Studio agents only had web search and were measurably less
   accurate (38 earthquakes reported versus USGS's 158). With the MCP server attached (all 12 Studio agents now) they matched
   the SDK agents, but each tool call is billed as an **agent action at 5 Copilot Credits** on top of the 2-credit generative
   answer (Microsoft's billing rates page, retrieved 2026-11-10), so a turn with one tool call is about 7 credits, roughly
   $0.07 at the pay-as-you-go rate, and more if the agent calls several tools. The app's Standard figure is a floor.
   Hosting the MCP server adds its own cost (scenario E).

**Azure and Cost Management**

1. **Data lags** by hours, and amounts are estimates until invoiced.
2. **`TheLastMonth` is not supported** by the query API version used here (it returns HTTP 400); use a `Custom`
   `timePeriod`.
3. **Rate limits are tight:** about 4 queries per minute per scope.
4. **Do not extrapolate month-to-date naively.** $64.55 over 8 days would project to about $242 a month, but October was
   $69.14 and several resources (for example the `P0v3` App Service plan and Defender for Cloud) look newer than the
   start of October. Verify before treating the run rate as real. This is unrelated to TestPilot.

## Reproduce and verify

```bash
# SDK usage and exact AI credits per agent (real, billable requests; needs Copilot auth)
npm run cost -- --models default,claude-haiku-4.5 --repeat 2

# No Azure/mock spend: every tool's outbound requests
npm run audit
```

```powershell
# Azure cost by service for the current month (Cost Management Reader needed)
az rest --method post `
  --url "/subscriptions/<subscription-id>/providers/Microsoft.CostManagement/query?api-version=2023-11-01" `
  --headers "ClientType=GitHubCopilotForAzure" `
  --body '{"type":"ActualCost","timeframe":"MonthToDate","dataset":{"granularity":"None","aggregation":{"totalCost":{"name":"Cost","function":"Sum"}},"grouping":[{"type":"Dimension","name":"ServiceName"}]}}'
```

- GitHub AI-credit usage: your GitHub billing settings, **Usage** report.
- Copilot Studio credits and capacity: Power Platform admin center, **Licensing > Copilot Studio**, and the
  [agent usage estimator](https://microsoft.github.io/copilot-studio-estimator/).
- Pricing for new designs: the [Azure pricing calculator](https://azure.microsoft.com/pricing/calculator/).

## Cost controls worth setting

- Pin a smaller model for high-volume agents and measure with `npm run cost` before and after.
- Set a **budget** on additional AI-credit usage in GitHub, and a **monthly consumption limit per agent** in Copilot Studio.
- Set `GITHUB_TOKEN` so the GitHub agent is not throttled at 60 requests an hour.
- Keep sessions short (new topic, new conversation) to limit re-sent history.
- Before any hosted deployment, add an Azure budget and alert on the subscription.
