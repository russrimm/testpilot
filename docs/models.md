# Models: which AI model each agent uses, and how to change it

Every agent card, the agent header and the Compare tab show the model, labeled by how it is known. Cloud agents can be changed
from the app.

## What each platform reports

| Platform | Where the model lives | What the app shows | Can it be confirmed at run time? |
|---|---|---|---|
| Copilot SDK Agent | Chosen per chat with the **Model** selector (top right) before the first message; "Copilot default" if left alone | The selection | The session was started with it |
| Standard Harness Agent | `aISettings.model.modelNameHint` (and `provider`) in the agent's GPT component | The stored value, read live from Dataverse | **No.** Copilot Studio does not report the model in its responses |
| Microsoft Copilot Harness Agent | `series` in the agent's settings | The stored value, read live from Dataverse | **No.** Same |
| Microsoft Foundry Agent | `model` in the agent definition, naming a deployment in the project | The deployment, read live from the Foundry API | **Yes.** Each response names the model that served it, and the Compare tab shows it as "Served by" |

An agent's own answer to "which model are you?" is not evidence: the Standard agent configured as GPT-5 Chat answered "GPT-4",
and the others declined. That is why the app labels Studio models **configured**, not confirmed.

## Flags the app raises

- **⚠ Retirement.** GPT-5 Chat, which every Standard agent uses, **retires on 2026-11-12** (replacement: GPT-6 Luna, per
  Microsoft's [model availability](https://learn.microsoft.com/microsoft-copilot-studio/agents-experience/authoring-agent-model-availability)
  page). After that date Copilot Studio falls back to its default model for agents that still reference it.
- **≠ Differs.** An agent whose model differs from the others on its platform. When this was added, Seismicity on the GitHub
  harness was on Claude Sonnet 5.5 (chosen in the Studio picker) and the other five on Claude Sonnet 4.6, so its benchmark
  results are not like for like with its siblings.

## Changing a model from the app

Pick an agent card, open **Change model**, choose a model, **Review change**, then **Apply to the live agent**. The app shows
progress, then reads the agent back and only reports success if the stored value matches.

| Platform | What happens | Time |
|---|---|---|
| Standard | Clones the agent, edits the model hint, pushes, publishes | about 1 to 2 minutes |
| Microsoft Copilot Harness | Pulls the workspace, edits `series`, pushes, publishes | about 1 to 2 minutes |
| Foundry | Creates the model deployment if needed (Global Standard, 300K tokens per minute, billed per use), then creates a new agent version with the new model | under a minute, longer if a deployment is created |

The change affects the live agent for everyone who uses it. One cloud change runs at a time.

Options offered:

- **Standard:** GPT-5 Chat and Claude Sonnet 4.6 (identifiers `GPT5Chat` and `Sonnet46`, documented by Microsoft or read from
  agents here).
- **Microsoft Copilot Harness:** Claude Sonnet 4.6 and Claude Sonnet 5.5 (`Sonnet46`, `claude-sonnet-5-5`, both read from agents here).
- **Foundry:** the deployments in the project, plus GPT-5.4, GPT-5.4 nano and GPT-6 Luna, which are deployed on demand.
- **Other (Studio only):** type the identifier Studio stores. **Copilot Studio does not validate it**: an invalid value
  (`zz-not-a-model` was tested) is accepted and published without error, and may silently fall back to the default model. Use
  the exact value you see stored after picking the model in Studio's own selector. This is also how to move off GPT-5 Chat
  today: pick GPT-6 Luna on one agent in Studio, read the stored value, and enter it here for the rest.

## Cost follows the model

Foundry cost is calculated from the tokens in each response and the **serving** model's list price. Only gpt-5.4-mini has a
confirmed price in the app, so for any other Foundry model the dollar figure shows as **unknown** rather than a wrong number.
Studio costs are credit-based and do not depend on the model in this app's estimates, but the real charge can: see
[cost.md](cost.md).

## Keeping a Foundry choice

A model chosen in the app is saved to `config/models.json`, and `npm run harness:generate` writes it into
`foundry-harness/azure.yaml`, so a later `azd deploy` does not revert it. Studio agents are not regenerated from files: their
live settings are the source of truth and `npm run studio:gh` and `npm run studio:mcp` leave the model alone.

## API

- `GET /api/models/live` (add `?refresh=1` to skip the one-minute cache): every deployment's configured model, options and flags.
- `POST /api/models/set` with `{ agentId, runtime, model, provider? }`: streams `log`, then `done` or `error` events.
