import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CopilotClient, type CopilotSession, type PermissionHandler } from "@github/copilot-sdk";
import { getAgent, systemMessageFor } from "./agents.js";
import type { TurnRecorder } from "./telemetry.js";

export type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "tool_start"; id: string; name: string; args: unknown }
  | { type: "tool_end"; id: string; success: boolean; result: string }
  | { type: "done" }
  | { type: "error"; message: string };

interface Conversation {
  session: CopilotSession;
  agentId: string;
  model?: string;
  busy: boolean;
}

// Agents may only call their own custom tools; shell/file/URL access is rejected.
const permissionHandler: PermissionHandler = (request) =>
  request.kind === "custom-tool" ? { kind: "approve-once" } : { kind: "reject" };

const sandboxDir = join(tmpdir(), "bropilot-sandbox");
mkdirSync(sandboxDir, { recursive: true });

export class ConversationManager {
  private client = new CopilotClient();
  private started?: Promise<void>;
  private conversations = new Map<string, Conversation>();

  private ensureStarted() {
    this.started ??= this.client.start().catch((e) => {
      this.started = undefined;
      throw e;
    });
    return this.started;
  }

  async listModels() {
    await this.ensureStarted();
    const models = await this.client.listModels();
    return models.map((m) => ({ id: m.id, name: m.name }));
  }

  async authStatus() {
    await this.ensureStarted();
    return this.client.getAuthStatus();
  }

  private async open(agentId: string, model?: string): Promise<CopilotSession> {
    await this.ensureStarted();
    const agent = getAgent(agentId);
    if (!agent) throw new Error(`Unknown agent: ${agentId}`);
    return this.client.createSession({
      model,
      streaming: true,
      tools: agent.tools,
      availableTools: ["custom:*"],
      systemMessage: { mode: "append", content: systemMessageFor(agent) },
      workingDirectory: sandboxDir,
      onPermissionRequest: permissionHandler,
    });
  }

  /** Sends a message and streams events through `emit`. Resolves when the turn is finished. */
  async chat(conversationId: string, agentId: string, message: string, model: string | undefined, emit: (e: StreamEvent) => void, signal: AbortSignal, rec?: TurnRecorder) {
    let convo = this.conversations.get(conversationId);
    if (convo && (convo.agentId !== agentId || convo.model !== model)) {
      await this.reset(conversationId);
      convo = undefined;
    }
    if (convo?.busy) throw new Error("This conversation is still processing a previous message.");
    if (!convo) {
      convo = { session: await this.open(agentId, model), agentId, model, busy: false };
      this.conversations.set(conversationId, convo);
    }
    convo.busy = true;
    const names = new Map<string, string>();
    const off = convo.session.on((ev) => {
      switch (ev.type) {
        case "assistant.message_delta":
          emit({ type: "delta", text: ev.data.deltaContent });
          break;
        case "tool.execution_start":
          names.set(ev.data.toolCallId, ev.data.toolName);
          emit({ type: "tool_start", id: ev.data.toolCallId, name: ev.data.toolName, args: ev.data.arguments ?? {} });
          break;
        case "tool.execution_complete":
          emit({ type: "tool_end", id: ev.data.toolCallId, success: ev.data.success, result: ev.data.result?.content ?? ev.data.error?.message ?? "" });
          break;
        case "assistant.usage":
          rec?.usage(ev.data);
          break;
        case "session.error":
          emit({ type: "error", message: ev.data.message });
          break;
      }
    });
    const onAbort = () => void convo!.session.abort().catch(() => {});
    signal.addEventListener("abort", onAbort);
    try {
      await convo.session.sendAndWait(message, 180_000);
      emit({ type: "done" });
    } finally {
      off();
      signal.removeEventListener("abort", onAbort);
      convo.busy = false;
    }
  }

  async reset(conversationId: string) {
    const convo = this.conversations.get(conversationId);
    this.conversations.delete(conversationId);
    await convo?.session.disconnect().catch(() => {});
  }

  async shutdown() {
    await Promise.all([...this.conversations.keys()].map((id) => this.reset(id)));
    await this.client.stop();
  }
}
