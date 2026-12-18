import type { ChatMessage, StreamEvent, ToolCall } from "./api";

export type Outcome = "running" | "completed" | "stopped" | "interrupted" | "failed";
export interface TurnState {
  text: string;
  tools: ToolCall[];
  completionObserved?: boolean;
  resultObserved?: boolean;
  outcome?: Outcome;
  error?: string;
}

export function applyEvent<T extends TurnState>(turn: T, event: StreamEvent): T {
  if (event.type === "run_started") return { ...turn, run: event.run };
  if (event.type === "done") return { ...turn, completionObserved: true };
  if (event.type === "delta") return { ...turn, text: turn.text + event.text };
  if (event.type === "error") return { ...turn, error: event.message, outcome: "failed" };
  if (event.type === "stats") return { ...turn, stats: event.stats };
  if (event.type === "tool_start") return { ...turn, tools: [...turn.tools, { id: event.id, name: event.name, args: event.args, status: "running" }] };
  if (event.type === "tool_end") return { ...turn, tools: turn.tools.map((t) => t.id === event.id ? { ...t, status: event.success ? "ok" : "error", result: event.result } : t) };
  return turn;
}
export function settleTurn<T extends TurnState>(turn: T, stopped: boolean, transportError?: string): T {
  const outcome: Outcome = turn.outcome === "failed" || turn.error ? "failed" : stopped ? "stopped" : turn.completionObserved && !transportError ? "completed" : "interrupted";
  return {
    ...turn, outcome, error: turn.error ?? transportError,
    tools: turn.tools.map((t) => t.status === "running" ? { ...t, status: "interrupted" } : t),
  };
}
export function settleComparison<T extends TurnState>(turn: T, stopped: boolean, transportError?: string): T {
  if (turn.resultObserved && turn.completionObserved) return settleTurn(turn, false);
  if (!turn.resultObserved) return settleTurn({ ...turn, completionObserved: false }, stopped, transportError);
  return settleTurn(turn, stopped, transportError);
}
export function restoreMessage(message: ChatMessage): ChatMessage {
  return message.role === "assistant" && message.outcome === "running" ? settleTurn({ ...message, completionObserved: false }, false) : message;
}
