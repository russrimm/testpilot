import { harnessAgents, studioGhAgents } from "./harness.js";
import { studioSchemaName } from "./studioNames.js";
import type { AgentDefinition } from "./types.js";

/** The four ways an agent can be reached. Each has one user-facing tag. */
export type RuntimeKind = "sdk" | "studio" | "studio-gh" | "foundry";

export const RUNTIME_LABEL: Record<RuntimeKind, string> = {
  sdk: "Copilot SDK Agent",
  studio: "Standard Harness Agent",
  "studio-gh": "Microsoft Copilot Harness Agent",
  foundry: "Microsoft Foundry Agent",
};

export interface Deployment {
  runtime: RuntimeKind;
  /** The tag shown in the UI. */
  label: string;
  /** Schema name (Copilot Studio), Foundry agent name, or null for the in-process SDK session. */
  ref: string | null;
}

/** Every deployment that exists for an agent, derived from the same tables the deploy scripts use. */
export function deploymentsFor(agent: AgentDefinition): Deployment[] {
  const out: Deployment[] = [{ runtime: "sdk", label: RUNTIME_LABEL.sdk, ref: null }];
  if (agent.studio !== false) out.push({ runtime: "studio", label: RUNTIME_LABEL.studio, ref: studioSchemaName(agent.name) });
  const gh = studioGhAgents.find((g) => g.sourceId === agent.id);
  if (gh) out.push({ runtime: "studio-gh", label: RUNTIME_LABEL["studio-gh"], ref: gh.schema });
  const foundry = harnessAgents.find((h) => h.sourceId === agent.id);
  if (foundry) out.push({ runtime: "foundry", label: RUNTIME_LABEL.foundry, ref: foundry.name });
  return out;
}
