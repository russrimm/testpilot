import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CopilotClient, type CopilotSession, type PermissionHandler } from "@github/copilot-sdk";
import { getAgent, specialists, systemMessageFor } from "./agents.js";
import { MISSION_CONTROL_ID, setConsultRunner, type ConsultResult } from "./orchestrator.js";
import type { TurnStats } from "./cost.js";
import type { Telemetry, TurnRecorder } from "./telemetry.js";
import { readConfig } from "./models.js";
import type { RunMetadata } from "./runMetadata.js";

export type StreamEvent =
  | { type: "run_started"; run: RunMetadata }
  | { type: "delta"; text: string }
  | { type: "tool_start"; id: string; name: string; args: unknown }
  | { type: "tool_end"; id: string; success: boolean; result: string }
  | { type: "stats"; stats: TurnStats }
  | { type: "done" }
  | { type: "error"; message: string };

interface Conversation {
  session: Pick<CopilotSession, "on" | "abort" | "sendAndWait" | "disconnect">;
  agentId: string;
  model?: string;
  busy: boolean;
}

type SessionClient = Omit<Pick<CopilotClient, "start" | "stop" | "listModels" | "getAuthStatus" | "createSession">, "createSession">
  & { createSession: (...args: Parameters<CopilotClient["createSession"]>) => Promise<Conversation["session"]> };

// Agents may only call their own custom tools; shell/file/URL access is rejected.
const permissionHandler: PermissionHandler = (request) =>
  request.kind === "custom-tool" ? { kind: "approve-once" } : { kind: "reject" };

const sandboxDir = join(tmpdir(), "testpilot-sandbox");
mkdirSync(sandboxDir, { recursive: true });

export class ConversationManager {
  private started?: Promise<void>;
  private conversations = new Map<string, Conversation>();
  /** Set by the server so delegated turns are recorded like any other turn. */
  telemetry?: Telemetry;
  private consultSlots = 3;
  private consultWaiters: (() => void)[] = [];

  constructor(private client: SessionClient = new CopilotClient(), private defaultModel = (agentId: string) => readConfig().sdk?.[agentId] || undefined) {
    setConsultRunner((agentId, question) => this.consult(agentId, question, MISSION_CONTROL_ID));
  }

  private async acquireConsultSlot() {
    if (this.consultSlots > 0) {
      this.consultSlots--;
      return;
    }
    await new Promise<void>((resolve) => this.consultWaiters.push(resolve));
  }

  private releaseConsultSlot() {
    const next = this.consultWaiters.shift();
    if (next) next();
    else this.consultSlots++;
  }

  /**
   * Runs one specialist as its own session (own prompt, own tools) for an orchestrating agent and returns a compact
   * result. Specialists cannot delegate further, at most three run at once, and each is cut off after two minutes.
   */
  async consult(agentId: string, question: string, by: string): Promise<ConsultResult | { error: string }> {
    const agent = getAgent(agentId);
    if (!agent || agent.orchestrator) {
      return { error: `Unknown specialist '${agentId}'. Valid ids: ${specialists.map((s) => s.id).join(", ")}.` };
    }
    if (!question?.trim()) return { error: "question is required." };
    const conversationId = `consult-${crypto.randomUUID()}`;
    const model = this.modelFor(conversationId, agentId);
    await this.acquireConsultSlot();
    const rec = this.telemetry?.begin({ agentId, runtime: "sdk", conversationId, model, delegatedBy: by });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 120_000);
    const t0 = Date.now();
    let answer = "";
    const names = new Map<string, string>();
    const toolsUsed: string[] = [];
    const toolErrors: string[] = [];
    let thrown: string | undefined;
    try {
      await this.chat(conversationId, agentId, question, model, (e) => {
        rec?.observe(e);
        if (e.type === "delta") answer += e.text;
        else if (e.type === "tool_start") {
          names.set(e.id, e.name);
          toolsUsed.push(e.name);
        } else if (e.type === "tool_end" && (!e.success || /^\{"error"/.test(e.result))) toolErrors.push(`${names.get(e.id) ?? "tool"}: ${e.result.slice(0, 160)}`);
        else if (e.type === "error") thrown = e.message;
      }, ac.signal, rec);
    } catch (e) {
      thrown = (e as Error).message;
    } finally {
      clearTimeout(timer);
      rec?.finish(ac.signal.aborted, thrown);
      await this.reset(conversationId);
      this.releaseConsultSlot();
    }
    if (thrown) return { error: `${agent.name} failed: ${thrown}` };
    return { agent: agent.name, answer, toolsUsed, toolErrors, aiCredits: Math.round((rec?.aiCredits ?? 0) * 100) / 100, seconds: Math.round((Date.now() - t0) / 100) / 10 };
  }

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
    return models.filter((m) => !m.policy || m.policy.state === "enabled").map((m) => ({ id: m.id, name: m.name }));
  }

  async authStatus() {
    await this.ensureStarted();
    return this.client.getAuthStatus();
  }

  private async open(agentId: string, model?: string): Promise<Conversation["session"]> {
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

  /** Defaults apply only when opening a session; changing one must not reset an existing conversation. */
  modelFor(conversationId: string, agentId: string, requested?: string): string | undefined {
    if (requested !== undefined) return requested;
    const existing = this.conversations.get(conversationId);
    return existing?.agentId === agentId ? existing.model : this.defaultModel(agentId);
  }

  /** Sends a message and streams events through `emit`. Resolves when the turn is finished. */
  async chat(conversationId: string, agentId: string, message: string, model: string | undefined, emit: (e: StreamEvent) => void, signal: AbortSignal, rec?: TurnRecorder) {
    model = this.modelFor(conversationId, agentId, model);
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
