import { LIVE_DATA_RULES, systemMessageFor } from "./agents.js";
import type { AgentDefinition } from "./types.js";

/** Header of the Copilot Studio-only prompt layer appended to every agent's instructions. */
export const STUDIO_RUNTIME_RULES = [
  "COPILOT STUDIO RUNTIME",
  "- You do not have the typed API tools mentioned above. Wherever the guidance names a tool, perform the equivalent lookup with your web search capability instead.",
  "- Search these authoritative sources first:",
];

export const STUDIO_RUNTIME_FOOTER =
  "- Report only figures you actually found, with the source URL and the time of the data. If you cannot find current data, say so plainly. Never invent values.";

/** The runtime layer for one agent: Studio-specific rules plus its authoritative source list. */
export const studioRuntimeLayer = (agent: Pick<AgentDefinition, "studioSources">) =>
  [...STUDIO_RUNTIME_RULES, ...agent.studioSources.map((s) => `  - ${s}`), STUDIO_RUNTIME_FOOTER].join("\n");

/** Runtime layer when the Bropilot MCP server is attached as a tool: prefer the typed tools, search only as a fallback. */
export const studioMcpRuntimeLayer = (agent: Pick<AgentDefinition, "studioSources">) =>
  [
    "COPILOT STUDIO RUNTIME WITH THE BROPILOT DATA TOOLS",
    "- The Bropilot data tools (an attached MCP server) provide the typed tools named above, such as get_recent_earthquakes, get_active_alerts, get_cisa_kev, get_epss and lookup_cve. Call them FIRST for every question they can answer, and answer from their results. Do not use web search for a figure a tool can return.",
    "- Use web search only as a fallback when no tool covers the question or a tool fails, and say so. Authoritative sources for that fallback:",
    ...agent.studioSources.map((s) => `  - ${s}`),
    STUDIO_RUNTIME_FOOTER,
  ].join("\n");

/** Complete instructions deployed to Copilot Studio: agent prompt, shared parent prompt, then the Studio runtime layer. */
export const studioInstructionsFor = (agent: Pick<AgentDefinition, "prompt" | "studioSources">, withMcp = false) =>
  [systemMessageFor(agent), "", withMcp ? studioMcpRuntimeLayer(agent) : studioRuntimeLayer(agent)].join("\n");

export { LIVE_DATA_RULES };
