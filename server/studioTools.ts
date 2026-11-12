import { getAgent } from "./agents.js";
import { harnessAgents } from "./harness.js";

/**
 * The tools every deployment of an agent should be able to use, so the platforms are comparable:
 * - typed: the SDK agent's own tools, which the Studio agents reach through the MCP server (scoped to just these);
 * - web: the Foundry agent's web tool (Standard has web search, GitHub harness has web_search and browse);
 * - code: the Foundry agent's shell (GitHub harness has bash; Standard needs the code interpreter turned on).
 */
export interface ExpectedTools {
  typed: string[];
  web: true;
  code: boolean;
}

export function expectedTools(sourceId: string): ExpectedTools {
  const agent = getAgent(sourceId);
  if (!agent) throw new Error(`Unknown agent ${sourceId}`);
  const foundry = harnessAgents.find((h) => h.sourceId === sourceId);
  return { typed: agent.tools.map((t) => t.name), web: true, code: !!foundry?.builtins.includes("shell") };
}

const eol = (yaml: string) => (yaml.includes("\r\n") ? "\r\n" : "\n");

/** Removes the block that starts at `lines[i]` (its key line plus every following line indented deeper than `indent`). */
const blockEnd = (lines: string[], i: number, indent: number) => {
  let j = i + 1;
  while (j < lines.length && (lines[j].trim() === "" || lines[j].length - lines[j].trimStart().length > indent)) j++;
  while (j > i + 1 && lines[j - 1].trim() === "") j--;
  return j;
};

const toolsBlock = (indent: string, names: string[]) => [`${indent}tools:`, `${indent}  kind: UseSpecificTools`, `${indent}  tools:`, ...names.map((n) => `${indent}    - ${n}`)];

/**
 * Standard agent: limits the MCP tool to `names` by setting `operationDetails.tools` (UseSpecificTools). Replaces any existing
 * tool selection and the cached tool list (`knownTools`), which Copilot Studio rebuilds.
 */
export function scopeStandardMcp(yaml: string, names: string[]): string {
  const lines = yaml.split(/\r?\n/);
  const op = lines.findIndex((l) => /^\s+operationDetails:\s*$/.test(l));
  if (op < 0 || !/ModelContextProtocolMetadata/.test(lines.slice(op, op + 4).join("\n"))) throw new Error("No MCP operationDetails found.");
  const opIndent = lines[op].length - lines[op].trimStart().length;
  const inner = " ".repeat(opIndent + 2);
  let end = blockEnd(lines, op, opIndent);
  for (const key of ["tools", "knownTools"]) {
    for (let i = op + 1; i < end; i++) {
      if (lines[i].startsWith(`${inner}${key}:`)) {
        const e = blockEnd(lines, i, opIndent + 2);
        lines.splice(i, e - i);
        end -= e - i;
        i--;
      }
    }
  }
  const opId = lines.findIndex((l, i) => i > op && i < end && l.startsWith(`${inner}operationId:`));
  lines.splice(opId < 0 ? op + 2 : opId + 1, 0, ...toolsBlock(inner, names));
  return lines.join(eol(yaml));
}

/** GitHub-harness agents cache the tool catalog; allowedTools also limits the tools advertised to the model. */
export function scopeHarnessMcp(yaml: string, names: string[]): string {
  if (!/^kind:\s*McpTool\s*$/m.test(yaml)) throw new Error("No McpTool found.");
  const lines = yaml.split(/\r?\n/);
  const at = lines.findIndex((l) => /^allowedTools:/.test(l));
  const block = ["allowedTools:", ...names.map((n) => `  - ${n}`)];
  if (at >= 0) lines.splice(at, blockEnd(lines, at, 0) - at, ...block);
  else {
    const op = lines.findIndex((l) => /^operationId:/.test(l));
    if (op < 0) throw new Error("No MCP operationId found.");
    lines.splice(op + 1, 0, ...block);
  }
  return lines.join(eol(yaml));
}

/** The MCP tool names a scoped component lists, or null when it uses every tool. */
export function scopedNames(yaml: string): string[] | null {
  const m = /kind:\s*UseSpecificTools\s*\r?\n\s*tools:\s*\r?\n((?:\s*-\s*\S+\s*\r?\n?)+)/.exec(yaml);
  return m ? [...m[1].matchAll(/-\s*(\S+)/g)].map((x) => x[1]) : null;
}

/** Sets gptCapabilities.codeInterpreter in a standard agent's agent.mcs.yml, creating the block when absent. */
export function setCodeInterpreter(yaml: string, on: boolean): string {
  const lines = yaml.split(/\r?\n/);
  const value = `  codeInterpreter: ${on}`;
  const g = lines.findIndex((l) => /^gptCapabilities:\s*$/.test(l));
  if (g < 0) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    return [...lines, "gptCapabilities:", value, ""].join(eol(yaml));
  }
  const end = blockEnd(lines, g, 0);
  const at = lines.findIndex((l, i) => i > g && i < end && /^\s+codeInterpreter:/.test(l));
  if (at >= 0) lines[at] = value;
  else lines.splice(g + 1, 0, value);
  return lines.join(eol(yaml));
}
