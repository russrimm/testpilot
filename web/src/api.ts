import type { TurnStats } from "../../server/cost";
export type Vertical = "cross-industry" | "oil-gas" | "energy";

export type Runtime = "sdk" | "studio" | "studio-gh" | "foundry";

/** The tag shown for each way an agent can be deployed. Keep in sync with server/deployments.ts. */
export const RUNTIME_LABEL: Record<Runtime, string> = {
  sdk: "Copilot SDK Agent",
  studio: "Standard Harness Agent",
  "studio-gh": "Microsoft Copilot Harness Agent",
  foundry: "Microsoft Foundry Agent",
};

export interface Deployment {
  runtime: Runtime;
  label: string;
  ref: string | null;
}

export interface StudioStatus {
  configured: boolean;
  signedIn: boolean;
  signingIn?: boolean;
  error?: string;
  user?: string;
}

export interface AgentInfo {
  id: string;
  vertical: Vertical;
  name: string;
  icon: string;
  tagline: string;
  description: string;
  studioSchemaName: string;
  /** False when the agent has no Copilot Studio deployment (the Mission Control orchestrator). */
  studio?: boolean;
  /** Every deployment that exists for this agent. */
  deployments: Deployment[];
  samplePrompts: string[];
  tools: { name: string; description?: string }[];
}

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
  status: "running" | "ok" | "error";
  result?: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  tools: ToolCall[];
  error?: string;
  /** Time, steps and labeled cost for this reply. */
  stats?: TurnStats;
  submission?: import("./exports").SubmissionSnapshot;
  run?: import("../../server/runMetadata").RunMetadata;
  /** True only after a terminal done marker; absent on legacy or partial messages. */
  completionObserved?: boolean;
}

export type StreamEvent =
  | { type: "run_started"; run: import("../../server/runMetadata").RunMetadata }
  | { type: "delta"; text: string }
  | { type: "tool_start"; id: string; name: string; args: unknown }
  | { type: "tool_end"; id: string; success: boolean; result: string }
  | { type: "stats"; stats: TurnStats }
  | { type: "done" }
  | { type: "error"; message: string };

export type { Cost, CostBasis, TurnStats } from "../../server/cost";

export type VerdictStatus = "correct" | "partial" | "wrong" | "declined" | "unchecked";
export interface Verdict {
  status: VerdictStatus;
  note: string;
  truth: string;
}

/** One line of the compare stream: events from one runtime, that runtime's final result, or the end marker. */
export type CompareMessage =
  | { runtime: Runtime; event: StreamEvent }
  | { runtime: Runtime; result: { stats: TurnStats; verdict: Verdict; answer: string; error?: string } }
  | { done: true };

export const VERTICALS: { id: Vertical | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "cross-industry", label: "Cross-industry" },
  { id: "oil-gas", label: "Oil & Gas" },
  { id: "energy", label: "Energy & Utilities" },
];

/** POSTs JSON and yields each server-sent event's parsed data. */
export async function* sseJson<T>(url: string, body: object, signal: AbortSignal): AsyncGenerator<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) throw new Error(`Request failed (${res.status})`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (chunk.startsWith("data: ")) yield JSON.parse(chunk.slice(6)) as T;
    }
  }
}

/** POSTs a chat message and yields parsed server-sent events. */
export const streamChat = (body: object, signal: AbortSignal) => sseJson<StreamEvent>("/api/chat", body, signal);
