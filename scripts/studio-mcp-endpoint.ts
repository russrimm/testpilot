import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { specialists } from "../server/agents.js";
import { dv } from "../server/dataverse.js";
import { studioGhAgents } from "../server/harness.js";
import { pacAsync } from "../server/pac.js";
import { studioSchemaName } from "../server/studioNames.js";
import { expectedTools, scopeHarnessMcp } from "../server/studioTools.js";

const endpoint = process.argv[2];
if (!endpoint) throw new Error("Usage: tsx --env-file=.env scripts/studio-mcp-endpoint.ts https://<host>/mcp");
const url = new URL(endpoint);
const PLACEHOLDER_HOST = "your-mcp-host.example.com";
if (url.protocol !== "https:" || url.pathname !== "/mcp" || url.search || url.hash || url.username || url.password) {
  throw new Error("Supply an HTTPS MCP endpoint without credentials, query, or fragment.");
}
const health = await fetch(new URL("/healthz", url), { signal: AbortSignal.timeout(120_000) });
assert.equal(health.status, 200, "The new MCP service must be healthy before migrating connectors");
assert.equal((await health.json() as { ok?: boolean }).ok, true);

interface Connector { ConnectorId: string; Name: string }
interface Definition {
  host: string;
  schemes: string[];
  basePath: string;
  paths: Record<string, unknown>;
  securityDefinitions: unknown;
}
const readDefinition = (path: string) => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as Definition;
const root = join(import.meta.dirname, "..");
const backup = join(root, ".azure", "mcp-connector-backups", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(backup, { recursive: true });

const connectors = (JSON.parse(await pacAsync(["connector", "list", "--json"])) as Connector[])
  .filter((c) => /^new_5Fbropilot-20data-20tools\d*$/.test(c.Name));
if (!connectors.length) throw new Error("No TestPilot MCP connectors found in the active Power Platform environment.");
const definitions: { connector: Connector; path: string; definition: Definition }[] = [];
for (const connector of connectors) {
  const dir = join(backup, connector.ConnectorId);
  await pacAsync(["connector", "download", "--connector-id", connector.ConnectorId, "--outputDirectory", dir]);
  const path = join(dir, "apiDefinition.json");
  const definition = readDefinition(path);
  if (!definition.paths["/mcp"] || definition.basePath !== "/") throw new Error(`${connector.Name}: unexpected MCP definition`);
  if (!definition.host.endsWith(".devtunnels.ms") && definition.host !== url.host) {
    throw new Error(`${connector.Name}: refusing to replace unexpected host ${definition.host}`);
  }
  definitions.push({ connector, path, definition });
}

for (const { connector, path, definition } of definitions) {
  const updated = { ...definition, host: url.host, schemes: ["https"] };
  const updatedPath = path.replace(/\.json$/, ".permanent.json");
  writeFileSync(updatedPath, `${JSON.stringify(updated, null, 2)}\n`);
  await pacAsync(["connector", "update", "--connector-id", connector.ConnectorId, "--api-definition-file", updatedPath]);
  const checkDir = join(backup, connector.ConnectorId, "verified");
  await pacAsync(["connector", "download", "--connector-id", connector.ConnectorId, "--outputDirectory", checkDir]);
  const saved = readDefinition(join(checkDir, "apiDefinition.json"));
  assert.equal(saved.host, url.host);
  assert.deepEqual(saved.securityDefinitions, definition.securityDefinitions);
  assert.deepEqual(saved.paths, definition.paths);
  console.log(`Updated and verified ${connector.Name}: ${url.host}`);
}

for (const agent of studioGhAgents) {
  const clone = join(backup, "agents", agent.sourceId);
  await pacAsync(["copilot", "clone", "--bot", agent.schema, "--output-dir", clone]);
  const projects = readdirSync(clone, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.equal(projects.length, 1, `${agent.schema}: expected one cloned project`);
  const project = join(clone, projects[0].name);
  const toolsDir = join(project, "capabilities", "tools");
  let scoped = 0;
  for (const file of readdirSync(toolsDir).filter((name) => name.endsWith(".mcs.yml"))) {
    const path = join(toolsDir, file);
    const text = readFileSync(path, "utf8");
    if (!/^kind:\s*McpTool/m.test(text)) continue;
    const updated = scopeHarnessMcp(text, expectedTools(agent.sourceId).typed);
    writeFileSync(path, updated);
    writeFileSync(join(root, "copilot-studio-harness", agent.dir, "capabilities", "tools", file), updated);
    scoped++;
  }
  assert.ok(scoped, `${agent.schema}: no MCP tool found`);
  await pacAsync(["copilot", "push", "--project-dir", project]);
  console.log(`Refreshed scoped MCP catalog for ${agent.schema}`);
}

const expected = new Set([...specialists.map((a) => studioSchemaName(a.name)), ...studioGhAgents.map((a) => a.schema)]);
const bots = await dv<{ value: { schemaname: string }[] }>(
  "bots?$select=schemaname&$filter=startswith(schemaname,'new_Bropilot') and statecode eq 0",
);
const schemas = bots.value.map((b) => b.schemaname).filter((s) => expected.has(s));
assert.equal(schemas.length, expected.size, "All expected Studio agents must exist");
for (let i = 0; i < schemas.length; i += 3) {
  await Promise.all(schemas.slice(i, i + 3).map(async (schema) => {
    await pacAsync(["copilot", "publish", "--bot", schema]);
    console.log(`Published ${schema}`);
  }));
}

for (const agent of studioGhAgents) {
  const dir = join(root, "copilot-studio-harness", agent.dir, "connectors");
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name, "openapidefinition.json");
    const definition = readDefinition(path);
    if (definition.paths["/mcp"] && (definition.host.endsWith(".devtunnels.ms") || definition.host === PLACEHOLDER_HOST || definition.host === url.host)) {
      writeFileSync(path, `${JSON.stringify({ ...definition, host: url.host, schemes: ["https"] }, null, 2)}\n`);
    }
  }
}
console.log(`Migrated ${connectors.length} connectors and published ${schemas.length} agents. Backups: ${backup}`);
