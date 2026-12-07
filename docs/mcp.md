# MCP server: the live-data tools for any agent

TestPilot's 16 live-data tools are available as a [Model Context Protocol](https://modelcontextprotocol.io) server. Any MCP
client can call them: VS Code, a Copilot SDK agent, Copilot Studio, or your own code. The MCP tool list is generated from
the same definitions the built-in agents use (`dataTools` in `server/agents.ts`), so it cannot drift from what the agents
call.

This is the fix for the biggest accuracy gap in this project. Copilot Studio agents only have web search, so they
answered 38 earthquakes where USGS counted 158 (see [proof.md](proof.md#scope-and-limits)). With these tools behind an MCP
endpoint, a Studio agent can call the exact same typed functions.

## Three ways to run it

| Mode | Command | Use for |
|---|---|---|
| Inside the app | `npm start`, then `POST http://127.0.0.1:3001/mcp` | Local clients next to the app. Calls show on the **Monitoring** tab and in `/metrics`. |
| stdio | `npm run mcp` | Editors and desktop MCP clients that launch a subprocess. |
| MCP-only HTTP | `npm run mcp:http` (port 3002) or the [Dockerfile](../Dockerfile) | Hosting. Serves only `/mcp` and `/healthz`: no chat API, no UI, no Copilot sign-in. |

The HTTP endpoint is Streamable HTTP and stateless (a fresh server per request), so it scales horizontally and survives
restarts.

### VS Code (stdio)

```json
{ "servers": { "testpilot": { "command": "npx", "args": ["tsx", "server/mcp-stdio.ts"] } } }
```

### A Copilot SDK agent

```ts
const session = await client.createSession({
  mcpServers: { testpilot: { type: "http", url: "http://127.0.0.1:3001/mcp", tools: ["*"] } },
  onPermissionRequest,
});
```

`npm run mcp:test` does exactly this with a real session: it asks for the newest CISA KEV additions, the agent calls
`testpilot-get_cisa_kev` over MCP, and the answer contains the live newest entry.

## Tools

All tools are read-only (`readOnlyHint`) and call public APIs; none needs a key.

| Tool | Source |
|---|---|
| `geocode_location` | Open-Meteo geocoding |
| `get_active_alerts`, `get_hourly_forecast` | NOAA National Weather Service |
| `get_recent_earthquakes` | USGS earthquake catalog |
| `get_latest_prices`, `get_price_history`, `get_zonal_load` | NYISO |
| `get_renewable_forecast` | Open-Meteo |
| `list_issues`, `get_issue`, `search_issues` | GitHub |
| `get_msrc_release`, `get_cisa_kev`, `get_epss`, `lookup_cve`, `prioritize_patches` | Microsoft MSRC, CISA, FIRST.org, NVD |

A tool that hits an upstream error returns `isError: true` with a JSON error message, so a client can tell failure from an
empty result.

## Security

- **Without `MCP_API_KEY`** the endpoint accepts only loopback `Host` and `Origin` values (HTTP 403 otherwise). That also
  blocks DNS-rebinding attacks from web pages.
- **With `MCP_API_KEY`** every request needs `Authorization: Bearer <key>` The key is also accepted in an `x-api-key`, `api-key` or `ocp-apim-subscription-key` header (what Copilot Studio API-key connections
  send), and the `Bearer` prefix is optional. The comparison is constant-time and HTTP 401 is returned otherwise. A rejected request
  logs only the header names it carried, never their values.
  Always set it before the endpoint is reachable from another machine.
- **Agent-scoped keys.** Besides the master key (all tools), the server accepts one derived key per specialist
  (`agentKey(MCP_API_KEY, agentId)`, an HMAC), which lists and serves only that agent's tools; any other tool call is refused as
  unknown. Nothing extra is stored, and rotating the master key rotates them all. `npm run studio:connections` puts each
  GitHub-harness agent's key in its own Copilot Studio connection. Every request is logged with its scope (`master` or the agent
  id), never the key.
- `npm run mcp:http` **refuses to start** on any non-loopback `HOST` without a key.
- Generate a key with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and keep it out of git
  (`.env` is ignored).
- The tools are read-only calls to public APIs, but a public endpoint still lets callers consume your outbound rate limits
  (GitHub allows 60 unauthenticated requests per hour, NVD 5 per 30 seconds). Keep the key private.

## Monitoring

Every tool call over HTTP is recorded in the in-app server: the **Monitoring** tab has an **MCP server** panel (calls per
tool, errors, p95), and `/metrics` exports `testpilot_mcp_calls_total{tool,transport,status}`. The stdio and MCP-only
servers are separate processes and do not write to the dashboard.

![MCP panel on the Monitoring tab](monitoring/dashboard-mcp.png)

*The **MCP server** panel lists each tool served over HTTP with its call count, error count and p95 latency. Above it, the
per-tool and per-model tables come from the same dashboard.*

(The two flagged errors in the screenshot are deliberate: `mcp:test` sends an invalid CVE to `get_epss` to prove errors are
reported.)

## Verify it

```bash
npm start            # terminal 1
npm run mcp:test     # terminal 2: 16 checks against live data
```

It checks the tool list against the agents, a live call against the tool called directly, a USGS count against USGS's own
count, auth (401/403, key accepted, refusing to bind 0.0.0.0 without a key), stdio, a real Copilot SDK agent that only
has MCP tools, and the monitoring counters.

## Permanent hosting on Azure Container Apps

You host your own copy: deploying creates a Container App in resource group `rg-testpilot-mcp` with an address like
`https://<container-app-host>/mcp`. All the Studio connectors use that address, and clients authenticate with the
`MCP_API_KEY` you generate (see `.env.example`). The connector definitions under `copilot-studio-harness/` ship with the
placeholder host `your-mcp-host.example.com`; `npm run studio:mcp:endpoint` replaces it with your address.

The Studio agents share one MCP service; they do not need a separate deployment
per agent. The SDK and Foundry agents call their data sources directly and do
not depend on this service.

`infra/main.bicep` provisions a dedicated resource group, Basic private container
registry, consumption Container Apps environment, and an MCP-only Container App.
The app uses managed identity with registry-scoped `AcrPull`, HTTPS-only ingress,
health probes, and a secret-backed `MCP_API_KEY`. It scales from zero to two
replicas. Scale-to-zero can add cold-start latency; the registry still has a
standing charge, and compute, requests, builds, and networking can incur charges.

To redeploy, sign in with Azure CLI and select the intended subscription.
Reuse the existing master key so existing Studio connections and derived
agent-scoped keys keep working. In PowerShell, with the key already in `.env`:

```powershell
$env:MCP_API_KEY = node --env-file=.env -p 'process.env.MCP_API_KEY'
.\scripts\deploy-mcp.ps1 -Subscription <subscription-id>
Remove-Item Env:\MCP_API_KEY
```

The script builds remotely in ACR (Docker is not required locally), deploys the
real image only after building it, checks the registry role assignment, and
verifies `/healthz`. Local configuration, sign-in caches, and Foundry deployment
state are excluded from the build context.

Check the emitted endpoint, including missing/invalid-key rejection, all agent
tool restrictions, and a live CISA data call:

```powershell
npm run mcp:check -- https://<container-app-host>/mcp
```

To migrate the three existing TestPilot/Bropilot custom connectors and republish
all twelve Studio agents:

```powershell
npm run studio:mcp:endpoint -- https://<container-app-host>/mcp
```

This preserves existing connections, API keys, tool schemas, agent instructions,
and models. It also refreshes each GitHub-harness agent's `allowedTools` catalog
from the same tool definitions used by its SDK agent, so a cached full catalog
does not advertise tools outside that specialist's scope.
Original connector definitions are backed up under the ignored
`.azure/mcp-connector-backups/` directory, and the checked-in GitHub-harness
connector snapshots are updated to prevent a later push from restoring a tunnel
address. No local MCP server or dev tunnel is needed after migration.

## Connecting Copilot Studio to a new MCP connector

Copilot Studio can only call a **public HTTPS** MCP endpoint, so the server has to be hosted first. Deployment is explicit
because it creates a billable, internet-facing resource. All twelve Studio agents (six Standard,
six GitHub harness) were connected this way and answered 36 of 36 benchmark questions correctly (see
[platform-comparison.md](platform-comparison.md#giving-the-studio-agents-real-tools-mcp)). The steps:

1. **Host it.** Either of these:
   - *Azure Container Apps* (scale to zero reduces idle compute costs; registry and other charges still apply; check current
     [pricing](https://azure.microsoft.com/pricing/details/container-apps/)):
     ```bash
     # Use the deployment script above with MCP_API_KEY loaded in the environment.
     pwsh -File scripts\deploy-mcp.ps1 -Subscription <subscription-id>
     ```
     The deployment script uses a Container Apps secret, not a plaintext environment value.
   - *A dev tunnel for a quick, temporary demo:* `npm run mcp:http`, then `devtunnel host -p 3002 --allow-anonymous`.
     Stop it afterward; the tunnel is public while it runs.
2. **Add it to a Studio agent.** Agent, then **Tools**, **Add a tool**, **New tool**, **Model Context Protocol**. Enter
   `https://<host>/mcp`, choose **API key** authentication, header name `Authorization`, value `Bearer <key>`. (Menu names
   change between Studio releases.) Do this once, for one Standard agent and one GitHub harness agent. Then switch the tool to
   **maker credentials**: with the default (end-user credentials) an API caller only gets a "Connect your account" card.
   The other agents do not need the UI: `npm run studio:mcp -- --only <ids>` (Standard) and `npm run studio:gh` (GitHub
   harness) create the connection reference through the Dataverse API (bound to the existing connection, so `az` must be
   signed in to the same tenant), attach the tool component, set maker credentials and push. The scripts copy the
   connection of `new_BropilotInducedSeismicityMonitor` (Standard) and `new_BropilotGHSeismicity` (GitHub harness).
3. **Tell the agent to use the tools.** In its instructions, name the tools and say to call them first, otherwise the
   GitHub harness agent keeps web searching. The same two scripts write tool-first instructions.

Cost note: Studio bills each tool call an agent makes as an agent action. See [cost.md](cost.md) for the published rates
and the gotchas; hosting adds the Container Apps charge (or nothing for a tunnel).
