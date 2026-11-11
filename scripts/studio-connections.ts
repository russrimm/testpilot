// Gives each GitHub-harness Copilot Studio agent its own connection to the MCP tool, using an agent-scoped key (see agentKey in
// server/mcp.ts), so the MCP server returns only that agent's tools. The connection is created through the Power Apps API (the
// Studio UI cannot limit the GitHub harness's MCP tools), then the agent's connection reference is pointed at it.
// Idempotent: a connection has a fixed name per agent, so re-running updates the key instead of adding connections.
//   npx tsx --env-file=.env scripts/studio-connections.ts [--only seismicity-monitor,...]
// Needs MCP_API_KEY, STUDIO_ENVIRONMENT_ID, `az` and `pac` signed in to the environment's tenant. Never prints a key.
import { createHash } from "node:crypto";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { studioGhAgents } from "../server/harness.js";
import { agentKey } from "../server/mcp.js";
import { dv } from "../server/dataverse.js";
import { pacAsync } from "../server/pac.js";

const sh = promisify(exec);
const MASTER = process.env.MCP_API_KEY;
const ENV_ID = process.env.STUDIO_ENVIRONMENT_ID;
if (!MASTER || !ENV_ID) throw new Error("Set MCP_API_KEY and STUDIO_ENVIRONMENT_ID (run with tsx --env-file=.env).");
if (!/^[\w-]+$/.test(ENV_ID)) throw new Error("STUDIO_ENVIRONMENT_ID looks malformed.");

/** The connector the GitHub-harness agents' MCP tool uses (created once in the Studio UI). */
const CONNECTOR = "shared_new-5fbropilot-20data-20tools2-5f7cb77b831fc1a5ba";
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1].split(",") : null;

const { stdout } = await sh("az account get-access-token --resource https://service.powerapps.com/ --query accessToken -o tsv");
const token = stdout.trim();
const base = `https://api.powerapps.com/providers/Microsoft.PowerApps/apis/${CONNECTOR}/connections`;
const query = `api-version=2016-11-01&$filter=${encodeURIComponent(`environment eq '${ENV_ID}'`)}`;
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" };

interface Connection {
  name: string;
  properties?: { statuses?: { status: string; error?: { message?: string } }[] };
}

for (const g of studioGhAgents.filter((a) => !only || only.includes(a.sourceId))) {
  const name = createHash("md5").update(`testpilot-connection:${g.schema}`).digest("hex");
  const res = await fetch(`${base}/${name}?${query}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      properties: {
        displayName: `TestPilot data tools (${g.displayName})`,
        environment: { id: `/providers/Microsoft.PowerApps/environments/${ENV_ID}`, name: ENV_ID },
        connectionParameters: { api_key: agentKey(MASTER, g.sourceId) },
      },
    }),
  });
  if (!res.ok) throw new Error(`${g.displayName}: creating the connection failed: HTTP ${res.status} ${(await res.text()).replace(/"api_key"\s*:\s*"[^"]*"/g, '"api_key":"…"').slice(0, 300)}`);

  const refs = await dv<{ value: { connectionreferenceid: string; connectionreferencelogicalname: string }[] }>(
    `connectionreferences?$select=connectionreferenceid,connectionreferencelogicalname&$filter=startswith(connectionreferencelogicalname,'${g.schema}.cr.')`,
  );
  if (refs.value.length !== 1) throw new Error(`${g.displayName}: expected one connection reference, found ${refs.value.length}. Run npm run studio:gh first.`);
  await dv(`connectionreferences(${refs.value[0].connectionreferenceid})`, { method: "PATCH", body: JSON.stringify({ connectionid: name }) });

  const check = (await (await fetch(`${base}/${name}?${query}`, { headers })).json()) as Connection;
  const status = check.properties?.statuses?.map((s) => s.status).join(",") ?? "unknown";
  // The published agent keeps using its previous connection until it is republished.
  const published = (await pacAsync(["copilot", "publish", "--bot", g.schema])).trim().split("\n").slice(-1)[0];
  console.log(`${g.displayName}: connection ${name.slice(0, 8)}… ${status}, reference bound. ${published}`);
}
