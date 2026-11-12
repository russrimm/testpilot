// Creates and updates the modern Copilot Studio agents (GitHub Copilot harness, authoring model CliCopilot).
//   npx tsx scripts/studio-harness.ts            -> create missing agents (pac copilot init), write instructions and knowledge
//   npx tsx scripts/studio-harness.ts --push     -> also push the workspaces to the environment, then pull
//   npx tsx scripts/studio-harness.ts --publish  -> also publish each agent
//   --only seismicity-monitor                    -> limit every step to the named source agents (comma separated)
//   --no-mcp                                     -> legacy setup without the TestPilot MCP tool (knowledge search only). By default every
//                                                   agent gets the MCP tool (copying the connection of new_BropilotGHSeismicity, which was
//                                                   created once in the Studio UI), maker credentials and tool-first instructions.
// Workspaces live in copilot-studio-harness/<agent>/ (the .mcs/ folder is git-ignored by pac and must never be printed).
import { pacSync as pac } from "../server/pac.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgent } from "../server/agents.js";
import { studioGhAgents, studioGhInstructionsFor } from "../server/harness.js";
import { ensureRef, templateRef, type ConnectionRef } from "./studio-dataverse.js";
import { expectedTools, scopeHarnessMcp } from "../server/studioTools.js";

/** An agent that already has the MCP tool attached and bound (created in the Studio UI); the others copy its connection. */
const TEMPLATE_SCHEMA = "new_BropilotGHSeismicity";
let template: ConnectionRef | undefined;

const ROOT = join(import.meta.dirname, "..", "copilot-studio-harness");
const ENVIRONMENT = process.env.STUDIO_ENVIRONMENT_ID;
const PREFIX = "new";
const MAX_INSTRUCTIONS = 8000;
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : null;
const selected = studioGhAgents.filter((a) => !only || only.includes(a.sourceId));
const mcp = !args.includes("--no-mcp");
if (!ENVIRONMENT) throw new Error("Set STUDIO_ENVIRONMENT_ID (run with tsx --env-file=.env).");


const q = (s: string) => JSON.stringify(s);

/** Public-website knowledge allows at most two path segments after the host. */
const siteOk = (url: string) => new URL(url).pathname.split("/").filter(Boolean).length <= 2;

function scopeTools(dir: string, sourceId: string) {
  const toolsDir = join(dir, "capabilities", "tools");
  for (const f of existsSync(toolsDir) ? readdirSync(toolsDir).filter((n) => n.endsWith(".mcs.yml")) : []) {
    const path = join(toolsDir, f);
    const src = readFileSync(path, "utf8");
    if (/^kind:\s*McpTool/m.test(src)) writeFileSync(path, scopeHarnessMcp(src.replace(/^authMode:.*$/m, "authMode: Maker"), expectedTools(sourceId).typed));
  }
}

mkdirSync(ROOT, { recursive: true });
for (const a of selected) {
  const source = getAgent(a.sourceId)!;
  const dir = join(ROOT, a.dir);
  if (!existsSync(join(dir, "settings.mcs.yml"))) {
    console.log(`init ${a.displayName}`);
    pac("copilot", "init", "--name", a.displayName, "--environment", ENVIRONMENT, "--project-dir", dir, "--publisher-prefix", PREFIX, "--authoring-mode", "cli-copilot", "--instructions", `You are the ${source.name} agent.`);
  }
  const text = studioGhInstructionsFor(a.sourceId, mcp);
  if (text.length > MAX_INSTRUCTIONS) throw new Error(`${a.dir}: instructions are ${text.length} chars (limit ${MAX_INSTRUCTIONS})`);
  if (/[{}]/.test(text)) throw new Error(`${a.dir}: instructions contain braces, which Copilot Studio parses as Power Fx`);

  const settingsPath = join(dir, "settings.mcs.yml");
  const lines = readFileSync(settingsPath, "utf8").split(/\r?\n/);
  const seg = lines.findIndex((l) => /^\s*- kind: StaticSegment\s*$/.test(l));
  if (seg < 0 || !/^\s+value:/.test(lines[seg + 1] ?? "")) throw new Error(`${a.dir}: could not find the instructions segment in settings.mcs.yml`);
  // The service rewrites the value as a block scalar after the first pull, so replace the value and any continuation lines.
  let end = seg + 2;
  while (end < lines.length && (lines[end] === "" || /^\s{12,}\S/.test(lines[end]) || /^\s*$/.test(lines[end]))) end++;
  while (end > seg + 2 && lines[end - 1] === "") end--;
  const indent = lines[seg + 1].match(/^\s*/)![0];
  const block = text.split("\n").map((l) => (l ? `${indent}  ${l}` : ""));
  lines.splice(seg + 1, end - seg - 1, `${indent}value: |-`, ...block);
  writeFileSync(settingsPath, lines.join("\n"));
  const updated = lines.join("\n");

  const schema = /schemaName:\s*"?([A-Za-z0-9_.]+)"?/.exec(updated)?.[1];
  if (!schema) throw new Error(`${a.dir}: no schemaName in settings.mcs.yml`);
  const knowledgeDir = join(dir, "capabilities", "knowledge");
  rmSync(knowledgeDir, { recursive: true, force: true });
  mkdirSync(knowledgeDir, { recursive: true });
  const sites = source.studioSources.filter(siteOk);
  sites.forEach((url, i) => {
    const slug = url.replace(/[^A-Za-z0-9_]/g, "");
    const id = `${a.dir.replace(/[^a-z]/g, "").slice(0, 8).padEnd(8, "x")}${String(i).padStart(4, "0")}`;
    const budget = 100 - schema.length - id.length - 2;
    const file = join(knowledgeDir, `${schema}.${slug.slice(0, Math.max(1, budget))}_${id}.mcs.yml`);
    writeFileSync(
      file,
      [
        "mcs.metadata:",
        `  componentName: ${q(url)}`,
        `  description: ${q(`Authoritative public source for the ${source.name} agent: ${source.tagline}. Searches information found on ${url}`)}`,
        "kind: KnowledgeSourceConfiguration",
        "source:",
        "  kind: WebsiteKnowledgeSource",
        `  siteUrl: ${q(url)}`,
        "",
      ].join("\n"),
    );
  });
  if (mcp) {
    const toolsDir = join(dir, "capabilities", "tools");
    const attached = existsSync(toolsDir) && readdirSync(toolsDir).some((f) => /^kind:\s*McpTool/m.test(readFileSync(join(toolsDir, f), "utf8")));
    if (!attached) {
      template ??= await templateRef(TEMPLATE_SCHEMA);
      const reference = await ensureRef(schema, template, TEMPLATE_SCHEMA);
      mkdirSync(toolsDir, { recursive: true });
      writeFileSync(
        join(toolsDir, "Bropilotdatatools_mcp.mcs.yml"),
        ["mcs.metadata:", "  componentName: Bropilot data tools", "kind: McpTool", "authMode: Maker", `connectionReference: ${reference}`, `connectorId: ${template.connectorid}`, "operationId: InvokeServer", ""].join("\n"),
      );
      console.log(`attached the MCP tool to ${a.dir}`);
    }
  }
  if (mcp) {
    scopeTools(dir, a.sourceId);
  }
  console.log(`prepared ${a.dir}: ${text.length} chars of instructions, ${sites.length} knowledge sites`);
}

if (args.includes("--push") || args.includes("--publish")) {
  for (const a of selected) {
    const dir = join(ROOT, a.dir);
    console.log(`\npush ${a.displayName}`);
    console.log(pac("copilot", "pull", "--project-dir", dir).trim().split("\n").slice(-2).join("\n"));
    if (mcp) scopeTools(dir, a.sourceId);
    console.log(pac("copilot", "push", "--project-dir", dir).trim().split("\n").slice(-3).join("\n"));
    console.log(pac("copilot", "pull", "--project-dir", dir).trim().split("\n").slice(-1)[0]);
    if (args.includes("--publish")) {
      const schema = /schemaName:\s*"?([A-Za-z0-9_.]+)"?/.exec(readFileSync(join(dir, "settings.mcs.yml"), "utf8"))![1];
      console.log(pac("copilot", "publish", "--bot", schema).trim().split("\n").slice(-1)[0]);
    }
  }
}
