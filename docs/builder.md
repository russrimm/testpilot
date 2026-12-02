# Copilot Studio agent builder (Build tab)

The **Build** tab creates, edits, deploys, publishes and tests Microsoft Copilot Studio agents from this app. It does not
talk to Copilot Studio itself: every cloud action is a command of Microsoft's
[`msagent` CLI](https://github.com/microsoft/AgentHosting.Cli) (package `Microsoft.Agents.Hosting.Cli`) run on your computer as
the account you signed in with. The app adds a guided workflow, input validation, confirmation steps and a local project list.

> **Preview.** The CLI is public-preview software. Commands, output and the generated files can change between versions, and
> agent execution, deployment, evaluation and testing use Copilot Studio cloud services that can consume Copilot Credits.
> Use a development or sandbox environment you are authorized to change. Built agents are not added to the gallery.

## What you need

- The **.NET 10 SDK** and the CLI: `dotnet tool install --global Microsoft.Agents.Hosting.Cli --prerelease` (update with
  `dotnet tool update --global Microsoft.Agents.Hosting.Cli --prerelease`). The app never installs anything for you. Not on
  `PATH` or in the default .NET tools folder? Set `MSAGENT_PATH` (see [Configuration](#configuration)).
- A work or school account with Copilot Studio access, and permission to create, publish and use agents in an environment you
  may modify.
- The app running locally (`npm start` or `npm run dev`), then open the **Build** tab. The CLI is not started until you do.

## The workflow

| Step in the tab | What happens | CLI command (arguments are passed without a shell) |
|---|---|---|
| 1. msagent CLI | Looks for the CLI and reads its version | `msagent --version` |
| 2. Account | Reads sign-in state. **Sign in** starts the CLI's own browser (or device-code) flow; the CLI stores the credential and this app never sees it | `msagent auth status --json --non-interactive`, `msagent auth create [--name=…] [--deviceCode]` |
| 3. Environment | Lists the environments your account can use and selects one | `msagent env list`, `msagent env select <id>` |
| New agent | Scaffolds a local project from a name, description and instructions. A local `develop` deployment record is created too. **Nothing is uploaded** | `msagent agent create --agent-type MCSAgent --mcs-agent-type CLI\|Classic --agent-name=… --description=… --initial-prompt=… --project <folder>`, `msagent deployment create --deployment-type dev --deployment-name develop` |
| Instructions | Edits the instruction text in the generated file (local only) | none (see [How instructions are edited](#how-instructions-are-edited)) |
| Deploy | After a confirmation, uploads the project as a **draft**. It is not available to users | `msagent agent deploy --project … --agent-id … --deployment-id …` |
| Deploy and publish | After a second, explicit confirmation, uploads and publishes | the same command with `--publish` |
| Test | Sends one message to the published agent and shows the reply. Conversations continue until you start a new one | `msagent test ask --query=… [--conversation-id=…]` |
| Remove this agent | You choose cloud deletion, local files, or both, and type the agent's name | `msagent agent delete --project … --agent-id … --deployment-id …` |

Two agent types can be created, matching the gallery tags: **Microsoft Copilot Harness Agent** (the GitHub Copilot harness,
`--mcs-agent-type CLI`, the CLI's default) and **Standard Harness Agent** (`Classic`). Choose **Start from** to begin with a
blank agent or with the instructions of one of this app's six specialists. A specialist template copies its instructions only:
the live-data tools are not attached, so the new agent relies on web search or knowledge sources. To give a Copilot Studio agent
this app's tools, host the [MCP server](mcp.md) and follow [studio-harness.md](studio-harness.md).

## Safety model

- **Nothing happens until you ask.** Opening the tab only reads CLI status. Creating a project is local. Uploading, publishing,
  testing and deleting are separate actions with their own confirmation, and the server refuses a publish that was not
  explicitly confirmed (`confirmPublish`), so a script cannot publish by accident either.
- **No overwriting.** Deploys never pass `--overwrite` or `--retarget`. If someone changed the agent in Copilot Studio since the
  last sync, the CLI stops and says so; pull or reconcile with the CLI (`msagent agent pull`) and deploy again.
- **Deleting is deliberate.** You must type the agent's exact name (the folder name, for an orphaned folder; see below). Cloud
  deletion needs an agent that was actually deployed, never uses `--all-resources` (so connectors, flows and connection
  references that other agents may share are left in place), and is refused for a project with several deployments, which you
  delete with the CLI so you choose the copy. The CLI also drops the project's local agent records when it deletes the agent. If
  you keep the files, the folder is listed as **No registered agent**: remove it here, or register it again with
  `msagent agent init`.
- **No shell, no injection.** Arguments are passed as a vector. Free text (name, description, instructions, test messages) uses
  the `--option=value` form so a value can never be read as another option, and identifiers are validated before they are used.
- **Local only.** Every `/api/builder` route answers only requests addressed to `localhost`/`127.0.0.1`. It refuses requests
  another page made (a browser `Sec-Fetch-Site` other than `same-origin` or `none`, or an `Origin` that is not a localhost
  address, including a different localhost port) and requires `Content-Type: application/json` on writes. A page on another
  origin cannot send JSON without a preflight request, which this server never answers, so it cannot trigger an action. Keep the
  app on loopback; do not expose it through a tunnel or proxy. The app is a trusted single-user tool.
- **Secrets stay out.** The CLI is started without this app's `GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN` and
  `MCP_API_KEY`. Sign-in output, deploy progress and errors are scrubbed of bearer tokens, JWTs and `key=` style values before
  they are shown or stored.
- **Confined files.** Projects live in one folder. Folder names are generated, requests can only name a project by that ID, and
  the file viewer is read-only, limited to text definition files, and hides the CLI's generated state (`.mcs`, `.config`)
  however its name is spelled.
- **Telemetry.** The CLI sends command telemetry to Microsoft unless you turn it off (`msagent telemetry status`,
  `msagent telemetry disable`). The app does not change that setting.

## Where things are stored

- Projects: `data/builder/<name>/` (gitignored). Each is a normal `msagent` project (`.config/agent.config.json` plus the agent
  folder) that you can open in an editor, put under source control, or use with the CLI directly.
- App bookkeeping (agent type, last deploy result): `data/builder/.state/<name>.json`. Safe to delete.
- Credentials and the selected environment: owned by the CLI, not by this app.

## How instructions are edited

The generated definition keeps instructions in one place, which depends on the agent type:

| Agent type | File | Location |
|---|---|---|
| Microsoft Copilot Harness (`CLI`) | `settings.mcs.yml` | `configuration.agentSettings.instructions.segments`, one `StaticSegment` |
| Standard (`Classic`) | `agent.mcs.yml` | top-level `instructions` |

The editor changes only that value. It parses the file, sets the value, then parses the result again and compares it with the
original document; if anything else would differ, or the file has several segments or an unfamiliar shape, nothing is written and
the editor tells you to edit the file directly. Comments and formatting around the value are kept. Copilot Studio limits
instructions to 8,000 characters and reads `{` and `}` as Power Fx, so the editor rejects both problems before saving.

## Configuration

Both settings are optional; see `.env.example`.

| Variable | Purpose |
|---|---|
| `MSAGENT_PATH` | Full path to `msagent` (or its `.cmd` tool shim on Windows) when it is not on `PATH` or in `%USERPROFILE%\.dotnet\tools` |
| `MSAGENT_PROJECTS_DIR` | Where projects are stored. Default: `data/builder` under `TESTPILOT_DATA_DIR` |

## HTTP API

Used by the Build tab; JSON unless noted. All routes are under `/api/builder` and guarded as described above.

| Route | Purpose |
|---|---|
| `GET /status[?refresh=1]` | CLI, account and environment state, plus any sign-in in progress (cached for 15 seconds) |
| `POST /signin` `{deviceCode?, profileName?}`, `POST /signin/cancel` | Start or cancel the CLI's interactive sign-in |
| `GET /environments`, `POST /environments/select` `{environmentId}` | List and choose the active environment |
| `GET /templates` | Starting points and field limits |
| `GET /projects`, `POST /projects` | List projects; create one (`name`, `description`, `instructions`, `flavor`, `template?`) |
| `GET /projects/:id`, `GET /projects/:id/file?path=` | Project detail with files and instructions; read one definition file |
| `PUT /projects/:id/instructions` | Save instructions (local file only) |
| `POST /projects/:id/deploy` `{publish?, confirmPublish?, deployment?}` | Upload a draft or publish. Streams progress as server-sent events (`log`, then `done` or `error`). Closing the page does not cancel it |
| `POST /projects/:id/test` `{query, conversationId?}` | Send one message to the published agent |
| `POST /projects/:id/delete` `{confirmName, cloud?, files?}` | Remove the cloud agent, the local files, or both |

Errors are `{error, remediation?, errorKind?, code?}`. Status 401 (`code: "sign-in-required"`) means the CLI needs you to sign in,
424 (`code: "cli-missing"`) means it was not found, 409 means the agent is busy with another action, and 415 means a write was
not sent as JSON.

## Limits

- Cloud behavior comes from the preview CLI. The builder's tests exercise every flow against a stand-in that follows the CLI's
  documented commands, JSON fields and file layout, and the real CLI is checked for its signed-out behavior; they do not sign in
  to a tenant or change a real environment. Expect to adjust if a newer CLI changes its output.
- One deployment per agent in the tab (`develop`, a `dev` deployment in the home environment). Promoting to test or production
  environments, connections and connector tools, knowledge sources, evaluations, `pull`, cloning and sharing are not in the tab;
  use the CLI or the [coding-assistant plugin](../README.md#coding-assistant-plugin-and-in-app-chat) for those.
- Test requests have a two and a half minute limit. Files, Adaptive Cards and images are not rendered or attached.

## Troubleshooting

| You see | What to do |
|---|---|
| "The msagent CLI was not found" | Install it (command above), or set `MSAGENT_PATH`, then **Check again** |
| Account says signed out or expired | **Sign in**. No window? Use **device code**. Check `msagent auth list` if you use several profiles |
| "No active AgentHost account is signed in" (exit 3) | The same: sign in, then retry |
| Create is disabled | Sign in and select an environment first |
| Deploy stops with a message about cloud changes | Someone edited the agent in Copilot Studio. Run `msagent agent pull` in the project folder, reconcile, and deploy again |
| Test says the agent is not published | Use **Deploy and publish…**; testing talks to the published version |
| An agent shows "Cannot read" | The CLI could not read the project's records; check the folder, or delete it |
| An agent shows "No registered agent" | Its records were removed (usually after deleting the agent in Copilot Studio) but the files are still there. Remove the folder here (type its folder name), or register it again with `msagent agent init` |

## Tests

`npm test` includes `scripts/builder-test.ts` (CLI wrapper, instruction editor, guards, project lifecycle and HTTP API; no network).
`npm run test:builder:browser` drives the Build tab in Microsoft Edge against the real routes and the same stand-in CLI.
