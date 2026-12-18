import { z } from "zod";
import type { ChatMessage, Runtime } from "./api";
import { restoreMessage, settleTurn } from "./recovery";

export const HISTORY_KEY = "testpilot.history.v1";
export const CONSENT_KEY = "testpilot.history.consent";
const runtime = z.enum(["sdk", "studio", "studio-gh", "foundry"]);
const text = z.string().max(1_000_000);
const run = z.object({
  agentId: text, runtime, target: text.nullable(), startedAt: text,
  configuredModel: z.object({ id: text.nullable(), name: text, basis: z.enum(["configured", "platform-default", "unknown"]) }),
});
const stats = z.object({
  runtime, totalMs: z.number().nonnegative(), firstTokenMs: z.number().nonnegative().nullable(),
  steps: z.number().nonnegative(), toolNames: z.array(text).max(1000),
  tokens: z.object({ input: z.number().nonnegative(), cached: z.number().nonnegative(), output: z.number().nonnegative() }).nullable(),
  cost: z.object({ usd: z.number().nonnegative().nullable(), basis: z.enum(["measured", "calculated", "estimated", "unknown"]), units: text, detail: text }),
  model: text.optional(), run: run.optional(),
});
const message = z.object({
  role: z.enum(["user", "assistant"]), text, error: text.optional(), completionObserved: z.boolean().optional(),
  outcome: z.enum(["running", "completed", "stopped", "interrupted", "failed"]).optional(),
  attempt: z.object({ number: z.number().int().positive(), submittedAt: text, retryOf: text.optional() }).optional(),
  tools: z.array(z.object({ id: text, name: text, args: z.json(), status: z.enum(["running", "ok", "error", "interrupted"]), result: text.optional() })).max(1000),
  stats: stats.optional(), run: run.optional(),
  submission: z.object({
    prompt: text, submittedAt: text, agent: z.object({ id: text, name: text }),
    deployments: z.array(z.object({ runtime, label: text, ref: text.nullable() })).max(4),
  }).optional(),
});
const record = z.object({
  id: z.string().min(1).max(128), agentId: text, agentName: text, runtime,
  name: z.string().min(1).max(120), model: text, draft: text,
  messages: z.array(message).max(1000), busy: z.boolean(), interrupted: z.boolean(),
});
const collection = z.object({ version: z.literal(1), chats: z.array(record).max(50) });
function readCollection(raw: string) {
  if (raw.length * 2 > 5_000_000) throw new Error("history exceeds the 5 MB UTF-16 storage budget");
  const parsed = collection.parse(JSON.parse(raw));
  if (new Set(parsed.chats.map((c) => c.id)).size !== parsed.chats.length) throw new Error("duplicate chat IDs");
  return parsed;
}
type SavedChat = z.infer<typeof record>;
export interface HistoryChat extends Omit<SavedChat, "messages"> {
  messages: ChatMessage[];
  conversationId?: string;
  readOnly: boolean;
}
type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Live handles never enter the allowlisted persistence schema. Deleted IDs cannot be patched back into existence. */
export class ChatHistory {
  chats = new Map<string, HistoryChat>();
  enabled = false;
  error = "";
  saved = false;
  private excluded = new Set<string>();
  private cleanup: "keep" | "delete" | undefined;
  constructor(private storage: () => StorageAccess) {
    try {
      const consent = storage().getItem(CONSENT_KEY) === "yes";
      const raw = storage().getItem(HISTORY_KEY);
      if (raw !== null) {
        const parsed = readCollection(raw);
        for (const c of parsed.chats) this.chats.set(c.id, {
          ...c, busy: false, interrupted: c.interrupted || c.busy, readOnly: true,
          messages: c.messages.map((m, i) => c.busy && i === c.messages.length - 1 && m.role === "assistant"
            ? settleTurn({ ...m, completionObserved: false }, false) : restoreMessage(m)),
        });
      }
      this.enabled = consent;
      this.saved = consent;
    } catch (e) { this.error = `History unavailable or invalid/corrupt version: ${this.detail(e)}. Saving is off; existing data was not overwritten.`; }
  }
  private detail(e: unknown) { return e instanceof Error ? e.message : String(e); }
  create(agentId: string, agentName: string, runtime: Runtime, draft = "") {
    const names = new Set([...this.chats.values()].filter((c) => c.agentId === agentId && c.runtime === runtime).map((c) => c.name));
    let number = 1;
    while (names.has(`Chat ${number}`)) number++;
    const c: HistoryChat = {
      id: crypto.randomUUID(), conversationId: crypto.randomUUID(), agentId, agentName, runtime,
      name: `Chat ${number}`,
      model: "", messages: [], busy: false, interrupted: false, draft, readOnly: false,
    };
    this.chats.set(c.id, c);
    this.saved = false;
    return c;
  }
  update(id: string, fn: (c: HistoryChat) => HistoryChat) {
    const c = this.chats.get(id);
    if (!c || c.readOnly) return;
    this.chats.set(id, fn(c));
    this.saved = false;
  }
  rename(id: string, name: string) {
    const c = this.chats.get(id);
    if (!c || !name.trim()) return;
    this.chats.set(id, { ...c, name: name.trim().slice(0, 120) });
    this.flush();
  }
  delete(id: string) {
    this.chats.delete(id);
    this.excluded.add(id);
    this.flush();
  }
  clear() {
    for (const [id, c] of this.chats) {
      this.excluded.add(id);
      if (c.readOnly) this.chats.delete(id);
    }
    this.cleanup = "delete";
    this.flush();
  }
  enable() {
    try {
      const raw = this.storage().getItem(HISTORY_KEY);
      if (raw !== null) readCollection(raw);
      this.storage().setItem(CONSENT_KEY, "yes");
      this.enabled = true;
      this.cleanup = undefined;
      this.flush();
    } catch (e) { this.error = `History not saved: ${this.detail(e)}. Live work remains in memory. Invalid existing history must be explicitly cleared before enabling saving.`; this.saved = false; }
  }
  disable(remove: boolean) {
    this.enabled = false;
    this.cleanup = remove ? "delete" : "keep";
    this.flush();
  }
  flush() {
    try {
      const cleaning = !!this.cleanup;
      if (this.cleanup) {
        if (!this.enabled) this.storage().removeItem(CONSENT_KEY);
        if (this.cleanup === "delete") this.storage().removeItem(HISTORY_KEY);
        this.cleanup = undefined;
      }
      if (!this.enabled) { this.saved = false; if (cleaning) this.error = ""; return; }
      const chats = [...this.chats.values()].filter((c) => !this.excluded.has(c.id));
      const data = collection.parse({ version: 1, chats });
      const raw = JSON.stringify(data);
      if (raw.length * 2 > 5_000_000) throw new Error("History exceeds the 5 MB UTF-16 storage budget; delete chats or clear saved history");
      this.storage().setItem(HISTORY_KEY, raw);
      this.saved = true;
      this.error = "";
    } catch (e) { this.saved = false; this.error = `History not saved / deletion not confirmed: ${this.detail(e)}. Live work remains in memory. Retry after freeing space or allowing browser storage.`; }
  }
}
