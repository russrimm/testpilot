import { defineTool, type Tool } from "@github/copilot-sdk";

export type Vertical = "cross-industry" | "oil-gas" | "energy";

export interface AgentDefinition {
  id: string;
  vertical: Vertical;
  name: string;
  icon: string;
  tagline: string;
  description: string;
  /** The agent's own (original) prompt. The shared parent prompt is composed after it; see systemMessageFor(). */
  prompt: string;
  tools: Tool<any>[];
  samplePrompts: string[];
  /** Authoritative sites a Copilot Studio agent should search, since Studio agents can't call this app's API tools. */
  studioSources: string[];
  /** False for agents that have no Copilot Studio deployment (default true). */
  studio?: boolean;
  /** True for agents that delegate to other agents instead of calling data tools themselves. */
  orchestrator?: boolean;
}

type PropSpec = { type: "string" | "number" | "boolean"; description: string; enum?: string[] };

/** Small helper that builds a JSON-schema backed tool with a typed handler. */
export function tool<T extends Record<string, unknown> = Record<string, never>>(
  name: string,
  description: string,
  props: Record<string, PropSpec>,
  required: string[],
  handler: (args: T) => unknown | Promise<unknown>,
): Tool<any> {
  return defineTool(name, {
    description,
    parameters: { type: "object", properties: props, required },
    handler: async (args: T) => handler(args),
    skipPermission: true,
    defer: "never",
  });
}

