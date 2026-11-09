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

/** Complete instructions deployed to Copilot Studio: agent prompt, shared parent prompt, then the Studio runtime layer. */
export const studioInstructionsFor = (agent: Pick<AgentDefinition, "prompt" | "studioSources">) =>
  [systemMessageFor(agent), "", studioRuntimeLayer(agent)].join("\n");

export { LIVE_DATA_RULES };
