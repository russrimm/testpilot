import type { RuntimeKind } from "./deployments.js";
import type { ModelInfo } from "./models.js";

export interface RunMetadata {
  agentId: string;
  runtime: RuntimeKind;
  target: string | null;
  startedAt: string;
  configuredModel: {
    id: string | null;
    name: string;
    /** Configuration captured before invocation, never a service-confirmed answering model. */
    basis: "configured" | "platform-default" | "unknown";
  };
}

export function snapshotRun(agentId: string, runtime: RuntimeKind, target: string | null, info?: ModelInfo, sdkModel?: string): RunMetadata {
  const id = runtime === "sdk" ? sdkModel || null : info && !info.error ? info.current : null;
  const known = runtime === "sdk" || !!info && !info.error;
  const name = id
    ? info?.current === id ? info.currentName : id
    : known ? runtime === "sdk" ? "Copilot default" : info?.currentName ?? "Unknown" : "Unknown";
  return {
    agentId, runtime, target, startedAt: new Date().toISOString(),
    configuredModel: {
      id,
      name,
      basis: !known ? "unknown" : id ? "configured" : "platform-default",
    },
  };
}
