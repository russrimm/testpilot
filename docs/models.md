# Models: which AI model each agent uses, and how to change it

Every agent card, the agent header and the Compare tab show the model, labeled by how it is known. Open **Change model** on
any agent to select independently from that harness's live catalog, review the impact and save the change.

## What each platform reports

| Platform | Where the model lives | What the app shows | Can it be confirmed at run time? |
|---|---|---|---|
| Copilot SDK Agent | Saved per agent in `config/models.json`; "Copilot default" if unset | The saved default, or the model locked to an open chat | The session was started with it |
| Standard Harness Agent | `aISettings.model.modelNameHint`, its model-kind discriminator, and `provider` when applicable | The stored value, read live from Dataverse | **No.** Copilot Studio does not report the model in its responses |
| Microsoft Copilot Harness Agent | `series` in the agent's settings | The stored value, read live from Dataverse | **No.** Same |
| Microsoft Foundry Agent | `model` in the agent definition, naming a deployment in the project | The deployment, read live from the Foundry API | **Yes.** Each response names the model that served it, and the Compare tab shows it as "Served by" |

An agent's own answer to "which model are you?" is not evidence: the Standard agent configured as GPT-5 Chat answered "GPT-4",
and the others declined. That is why the app labels Studio models **configured**, not confirmed.

## Flags the app raises

- **⚠ Retirement.** A stored GPT-5 Chat reference warns about its 2026-11-12 retirement. Retired models are not offered for
  new selections; choose a current model from the live catalog rather than guessing a replacement identifier.
- **⚠ Discovery failure.** Catalog and authentication failures are shown explicitly. Use **Refresh models** after fixing
  sign-in or configuration. The app does not replace a failed catalog with a short preset list.
- **≠ Differs.** An agent whose model differs from the others on its platform. When this was added, Seismicity on the GitHub
  harness was on Claude Sonnet 5.5 (chosen in the Studio picker) and the other five on Claude Sonnet 4.6, so its benchmark
  results are not like for like with its siblings.

## Changing a model from the app

Pick an agent card, open **Change model**, choose a model, then **Review change**. Use **Save agent model** for SDK defaults
or **Apply to the live agent** for a cloud deployment. The app shows progress, then reads cloud settings back and only
reports success if the stored value matches.

![Agents tab with the Change model panel open for Induced Seismicity Monitor, showing the current model, a New model list, and a Review change button.](app/change-model.png)

*The panel shows the agent's current model, a **New model** list drawn from that platform's catalog, and **Review change**.
Nothing is saved until you review and confirm. **Refresh models** reloads the catalog after you fix sign-in.*

![Agents tab filtered to Microsoft Foundry, showing Induced Seismicity Monitor with its configured model and the Change model button.](app/agents-foundry.png)

*A Foundry agent works the same way. The model row reads **configured** here, meaning the value stored on the agent; the
Compare tab shows the model Foundry reports for each response.*

| Platform | What happens | Time |
|---|---|---|
| SDK | Saves this agent's default for new chats, Compare runs and delegated specialist sessions | immediate |
| Standard | Clones the agent, edits the model hint, kind and applicable provider, pushes, publishes | about 1 to 2 minutes |
| Microsoft Copilot Harness | Clones the agent, edits `series`, pushes, publishes | about 1 to 2 minutes |
| Foundry | Creates the model deployment if needed (using the live catalog's version, format, pay-as-you-go SKU and default capacity), then creates a new agent version while preserving instructions and tools | under a minute, longer if a deployment is created |

Cloud changes affect the live agent for everyone who uses it. Changes are serialized. SDK defaults are independent per
agent, persist across server restarts, and do not reset existing sessions. Drafting a message does not lock a model:
the saved default is selected on the first send. Use **New chat** to pick up a changed default.

Options offered:

- **SDK:** the current Copilot SDK model catalog, excluding disabled or unconfigured policy entries, plus the Copilot default.
- **Standard:** the environment's `modelSettings/v2?supportedBy=Default` catalog, joined with model-family metadata for the
  correct YAML discriminator. Disabled and retired models are excluded.
- **Microsoft Copilot Harness:** the separate `supportedBy=CLI` catalog. The exact `modelSeries` is used, not an SDK-style
  identifier inferred from the display name. Preview labels and provider data-retention notices appear before applying.
- **Foundry:** existing successful deployments of Responses/Agent Service-capable models, plus deployable default versions
  discovered in the account's model catalog. Non-agent, retired, expired and non-pay-as-you-go choices are excluded. The
  review shows the SKU, capacity and cost caveat before any deployment is created.

The Studio regional endpoint is resolved through the environment's Business Application Platform metadata, using Azure CLI
authentication. Set `STUDIO_ENVIRONMENT_ID` and `STUDIO_TENANT_ID` and sign in to the appropriate directory with Azure CLI.
Foundry discovery uses the account in `foundry-harness/.azure`.

Studio's configured-model reads resolve the Dataverse organization in this order: explicit `DATAVERSE_URL`, then
`STUDIO_ENVIRONMENT_ID` using its Business Application Platform metadata's linked Dataverse URL, then the PAC profile's
active environment only if neither setting is present. A configured ID uses Azure CLI authentication, so reads do not
depend on PAC having an active environment or access through its current profile. The optional
`DATAVERSE_URL=https://<your-org>.crm.dynamics.com` bypasses that metadata lookup; it must point to the same environment as
`STUDIO_ENVIRONMENT_ID`, which the model catalog still requires.

Sign in to PAC with an account authorized for the intended environment when changing a cloud model.
Azure CLI also needs access to that environment's Dataverse and catalog APIs. Clone and publish commands explicitly target
the resolved organization; push uses the temporary clone's sync metadata. The app does not run `pac env select` or change
the active auth profile. Missing or invalid settings and authentication/access failures remain explicit errors, not a
reason to try an unrelated environment. After correcting `.env`, restart the server and use **Refresh models**.

The server refreshes the relevant catalog before every change and rejects unknown identifiers before saving or publishing.
There is no arbitrary-identifier input: Studio can accept invalid IDs and silently fall back, so accepting any typed string
is unsafe. External providers can still require administrator consent or provider terms; the catalog is not proof of consent.
Foundry also validates harness/tool compatibility, and deployment can fail because of quota or policy. These errors are
shown rather than reported as success. A deployment created before a later agent-version failure remains in the account.

## Cost follows the model

Foundry cost is calculated from the tokens in each response and the **serving** model's list price. Only gpt-5.4-mini has a
confirmed price in the app, so for any other Foundry model the dollar figure shows as **unknown** rather than a wrong number.
Studio costs are credit-based and do not depend on the model in this app's estimates, but the real charge can: see
[cost.md](cost.md).

## Keeping model choices

A model chosen in the app is saved to `config/models.json` under `sdk` or `foundry`, keyed by agent ID. SDK sessions read the
saved default when they start; changing Mission Control's model does not override its specialists' defaults.
For Foundry, `npm run harness:generate` writes the saved choice into
`foundry-harness/azure.yaml`, defaulting to `gpt-5.6-sol` when no per-agent choice is saved, so a later `azd deploy` does not
revert it. Changing this default does not update already-deployed agents; apply a live model change or redeploy.
Studio agents are not regenerated from files: their
live settings are the source of truth and `npm run studio:gh` and `npm run studio:mcp` leave the model alone.

## API

- `GET /api/models/live` (add `?refresh=1` to skip the one-minute cache): every deployment's configured model, options and flags.
- `POST /api/models/set` with `{ agentId, runtime, model }`: streams `log`, then `done` or `error` events. Use `runtime: "sdk"`
  and `model: ""` to restore the Copilot default for that agent. Cloud providers and model types come from the catalog,
  not caller-supplied values.
