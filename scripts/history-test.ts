import assert from "node:assert/strict";
import { existsSync } from "node:fs";

assert.ok(existsSync("web/src/history.ts"), "browser history implementation is missing");
const { ChatHistory, HISTORY_KEY, CONSENT_KEY } = await import("../web/src/history");
class MemoryStorage {
  data = new Map<string, string>();
  fail = false;
  getItem(key: string) { if (this.fail) throw new Error("Storage denied"); return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { if (this.fail) throw new Error("Quota exceeded"); this.data.set(key, value); }
  removeItem(key: string) { if (this.fail) throw new Error("Storage denied"); this.data.delete(key); }
}
const storage = new MemoryStorage();
const history = new ChatHistory(() => storage);
const a = history.create("a", "Agent A", "sdk");
const b = history.create("a", "Agent A", "sdk");
assert.notEqual(a.conversationId, b.conversationId);
history.update(a.id, (c) => ({ ...c, draft: "private draft", busy: true, messages: [
  { role: "user", text: "original", tools: [] },
  { role: "assistant", text: "partial", tools: [{ id: "tool", name: "lookup", args: { query: "x" }, status: "running" }] },
] }));
assert.equal(history.chats.get(b.id)?.draft, "");
history.flush();
assert.equal(storage.data.size, 0, "disabled history writes nothing");
history.enable();
assert.equal(history.enabled, true);
const raw = storage.getItem(HISTORY_KEY)!;
assert.ok(!raw.includes("conversationId"), "remote handles must never be persisted");
const restored = new ChatHistory(() => storage);
assert.equal(restored.chats.get(a.id)?.readOnly, true);
assert.equal(restored.chats.get(a.id)?.busy, false);
assert.equal(restored.chats.get(a.id)?.interrupted, true);
assert.equal(restored.chats.get(a.id)?.conversationId, undefined);
assert.equal(restored.chats.get(a.id)?.messages[1].completionObserved, false);
assert.equal(restored.chats.get(a.id)?.messages[1].outcome, "interrupted");
const retained = new ChatHistory(() => storage);
retained.disable(false);
const off = new ChatHistory(() => storage);
assert.equal(off.enabled, false);
assert.equal(off.chats.get(a.id)?.readOnly, true, "kept transcripts remain available while saving is off");
off.flush();
assert.equal(storage.getItem(HISTORY_KEY), raw, "disabled flush cannot rewrite retained history");
history.enable();
restored.rename(a.id, "Renamed");
assert.equal(new ChatHistory(() => storage).chats.get(a.id)?.name, "Renamed");
history.delete(a.id);
history.update(a.id, (c) => ({ ...c, draft: "late event" }));
history.flush();
assert.equal(new ChatHistory(() => storage).chats.has(a.id), false);
const replacement = history.create("a", "Agent A", "sdk");
assert.notEqual(replacement.name, b.name, "generated chat names stay distinct after deleting an older chat");
history.delete(replacement.id);
history.clear();
history.update(b.id, (c) => ({ ...c, draft: "stale save" }));
history.flush();
assert.equal(new ChatHistory(() => storage).chats.size, 0, "clear cannot be undone by an active stream");
storage.fail = true;
history.create("b", "Agent B", "foundry");
history.flush();
assert.match(history.error, /not saved.*Quota exceeded/i);
assert.equal(history.chats.size, 2, "failed storage retains live work");
history.disable(true);
assert.equal(history.enabled, false);
assert.match(history.error, /Storage denied/);
storage.fail = false;
history.flush();
assert.equal(storage.getItem(CONSENT_KEY), null);
assert.equal(storage.getItem(HISTORY_KEY), null);
for (const invalid of ["", "{", '{"version":2,"chats":[]}', '{"version":1,"chats":[{"id":"bad"}]}']) {
  storage.setItem(CONSENT_KEY, "yes");
  storage.setItem(HISTORY_KEY, invalid);
  const bad = new ChatHistory(() => storage);
  assert.equal(bad.enabled, false);
  assert.match(bad.error, /invalid|corrupt|version/i);
  bad.flush();
  assert.match(bad.error, /invalid|corrupt|version/i, "disabled effects must not hide corruption errors");
  assert.equal(storage.getItem(HISTORY_KEY), invalid, "corrupt records must not be silently overwritten");
  bad.enable();
  assert.equal(bad.enabled, false, "enabling cannot silently overwrite corrupt data; clear it explicitly first");
  assert.equal(storage.getItem(HISTORY_KEY), invalid);
}
storage.fail = true;
const denied = new ChatHistory(() => storage);
assert.match(denied.error, /Storage denied/);
assert.equal(denied.enabled, false);
storage.fail = false;
storage.data.clear();
const bounded = new ChatHistory(() => storage);
for (let i = 0; i < 51; i++) bounded.create("a", "Agent", "sdk");
bounded.enable();
assert.equal(bounded.saved, false);
assert.match(bounded.error, /50|limit|Too big/);
assert.equal(bounded.chats.size, 51, "limits do not silently evict live work");
bounded.clear();
const safe = bounded.create("a", "Agent", "sdk");
bounded.update(safe.id, (c) => ({ ...c, auth: "secret-auth", environment: "secret-environment", config: "secret-config", messages: [
  { role: "assistant", text: "Answer", tools: [], completionObserved: true, run: {
    agentId: "a", runtime: "sdk", target: null, startedAt: "2026-12-17T20:00:00Z",
    configuredModel: { id: "old-model", name: "Old model", basis: "configured" },
  } },
] }));
bounded.flush();
assert.equal(bounded.saved, true);
assert.ok(!storage.getItem(HISTORY_KEY)!.includes("secret-"), "only allowlisted transcript metadata is persisted");
const completed = new ChatHistory(() => storage).chats.get(safe.id)!;
assert.equal(completed.messages[0].run?.configuredModel.id, "old-model");
assert.equal(completed.messages[0].completionObserved, true);
assert.equal(completed.interrupted, false);
const lastGood = storage.getItem(HISTORY_KEY);
bounded.update(safe.id, (c) => ({ ...c, messages: Array.from({ length: 3 }, () => ({ role: "user", text: "x".repeat(900_000), tools: [] })) }));
bounded.flush();
assert.equal(bounded.saved, false, "the 5 MB UTF-16 storage budget is enforced before browser quota failure");
assert.match(bounded.error, /5 MB/);
assert.equal(storage.getItem(HISTORY_KEY), lastGood, "oversized snapshots retain the last good data without truncation");
const validRecord = JSON.parse(storage.getItem(HISTORY_KEY)!).chats[0];
for (const changes of [
  { runtime: "unknown" }, { busy: "true" }, { messages: [{ role: "other", text: "", tools: [] }] },
  { messages: [{ role: "assistant", text: "", tools: [{ id: "t", name: "tool", args: {}, status: "success" }] }] },
  { messages: [{ role: "assistant", text: "", tools: [], completionObserved: "yes" }] },
]) {
  storage.setItem(HISTORY_KEY, JSON.stringify({ version: 1, chats: [{ ...validRecord, ...changes }] }));
  const invalid = new ChatHistory(() => storage);
  assert.equal(invalid.chats.size, 0);
  assert.match(invalid.error, /invalid/);
}
storage.setItem(HISTORY_KEY, JSON.stringify({ version: 1, chats: [validRecord, validRecord] }));
assert.match(new ChatHistory(() => storage).error, /duplicate/);
console.log("PASS history: consent, validation, read-only restore, isolation, deletion, denied/quota failures.");
