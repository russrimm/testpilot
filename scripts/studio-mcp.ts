// Updates the STANDARD Copilot Studio agents with the TestPilot MCP server as a tool. An agent that lacks the tool gets it
// attached (the connection of the seismicity agent, created once in the Studio UI, is reused). For every agent it clones
// the live agent, writes the tool-first instructions, sets the MCP tool to maker credentials (authMode Invoker asks every
// caller to "Connect your account", which API callers cannot do), pushes and publishes.
//   npx tsx --env-file=.env scripts/studio-mcp.ts --only seismicity-monitor
//   npx tsx --env-file=.env scripts/studio-mcp.ts --only seismicity-monitor --no-publish
import { pacSync as pac } from "../server/pac.js";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agents } from "../server/agents.js";
import { studioSchemaName } from "../server/studioNames.js";
import { studioInstructionsFor } from "../server/prompts.js";
import { expectedTools, scopeStandardMcp, setCodeInterpreter } from "../server/studioTools.js";
import { ensureRef, templateRef, type ConnectionRef } from "./studio-dataverse.js";

/** An agent that already has the MCP tool attached and bound (created in the Studio UI); the others copy its connection. */
const TEMPLATE_SCHEMA = "new_BropilotInducedSeismicityMonitor";
let template: ConnectionRef | undefined;

const MAX_INSTRUCTIONS = 8000;
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : null;
if (!only) throw new Error("Pass --only <agent ids> (comma separated): only agents that have the MCP tool attached may use these instructions.");


const last = (out: string, n = 1) => out.trim().split("\n").slice(-n).join("\n");

for (const id of only) {
  const agent = agents.find((a) => a.id === id);
  if (!agent || agent.studio === false) throw new Error(`${id} is not a Studio agent`);
  const schema = studioSchemaName(agent.name);
  const text = studioInstructionsFor(agent, true);
  if (text.length > MAX_INSTRUCTIONS) throw new Error(`${id}: instructions are ${text.length} chars (limit ${MAX_INSTRUCTIONS})`);
  if (/[{}]/.test(text)) throw new Error(`${id}: instructions contain braces, which Copilot Studio parses as Power Fx`);

  const work = mkdtempSync(join(tmpdir(), "bro-std-"));
  try {
    console.log(`\nclone ${schema}`);
    console.log(last(pac("copilot", "clone", "--bot", schema, "--output-dir", work)));
    const dir = join(work, readdirSync(work)[0]);

    const agentPath = join(dir, "agent.mcs.yml");
    const lines = readFileSync(agentPath, "utf8").split(/\r?\n/);
    const start = lines.findIndex((l) => l.startsWith("instructions:"));
    if (start < 0) throw new Error(`${id}: no instructions in agent.mcs.yml`);
    let end = start + 1;
    while (end < lines.length && (lines[end] === "" || /^\s/.test(lines[end]))) end++;
    lines.splice(start, end - start, "instructions: |", ...text.split("\n").map((l) => (l ? `  ${l}` : "")), "");
    // Same tools as the other platforms: code execution where the Foundry agent has a shell, and the MCP tool limited to this agent's own tools.
    const expected = expectedTools(id);
    writeFileSync(agentPath, setCodeInterpreter(lines.join("\n"), expected.code));

    const toolsDir = join(dir, "agents");
    mkdirSync(toolsDir, { recursive: true });
    const hasMcp = () => readdirSync(toolsDir).some((n) => n.endsWith(".mcs.yml") && /ModelContextProtocolMetadata/.test(readFileSync(join(toolsDir, n), "utf8")));
    if (!hasMcp()) {
      // Created by copying the connection of an agent that already has the tool (made once in the Studio UI).
      template ??= await templateRef(TEMPLATE_SCHEMA);
      const reference = await ensureRef(schema, template, TEMPLATE_SCHEMA);
      const description = "Live data tools: GitHub issues, NWS weather, USGS earthquakes, grid, renewables, MSRC, CISA KEV, EPSS, NVD.";
      writeFileSync(
        join(toolsDir, "topic.Bropilotdatatools.mcs.yml"),
        [
          "mcs.metadata:",
          "  componentName: Bropilot data tools",
          `  description: ${JSON.stringify(description)}`,
          "kind: TaskDialog",
          "modelDisplayName: Bropilot data tools",
          `modelDescription: ${JSON.stringify(description)}`,
          "action:",
          "  kind: InvokeExternalAgentTaskAction",
          `  connectionReference: ${reference}`,
          "  connectionProperties:",
          "    mode: Maker",
          "",
          "  operationDetails:",
          "    kind: ModelContextProtocolMetadata",
          "    operationId: InvokeServer",
          "",
        ].join("\n"),
      );
      console.log(`attached the MCP tool to ${id}`);
    }
    let tools = 0;
    for (const f of readdirSync(toolsDir).filter((n) => n.endsWith(".mcs.yml"))) {
      const p = join(toolsDir, f);
      const src = readFileSync(p, "utf8");
      if (!/ModelContextProtocolMetadata/.test(src)) continue;
      writeFileSync(p, scopeStandardMcp(src.replace(/^(\s*mode:\s*).*$/m, "$1Maker"), expected.typed));
      tools++;
    }
    if (!tools) throw new Error(`${id}: no MCP tool could be attached.`);

    console.log(`push ${schema} (${text.length} chars of instructions, ${tools} MCP tool set to maker credentials and limited to ${expected.typed.join(", ")}; code interpreter ${expected.code ? "on" : "off"})`);
    console.log(last(pac("copilot", "push", "--project-dir", dir), 2));
    if (!args.includes("--no-publish")) console.log(last(pac("copilot", "publish", "--bot", schema)));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
