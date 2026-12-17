import assert from "node:assert/strict";
import Fastify from "fastify";
import { applyEvent, settleTurn, settleComparison } from "../web/src/recovery";
import { comparisonSubset } from "../server/comparisonSubset";
import type { ChatMessage } from "../web/src/api";
import { ChatHistory, HISTORY_KEY } from "../web/src/history";
import { registerComparisonRun } from "../server/comparisonRoute";
import { deploymentsFor } from "../server/deployments";
import { agents } from "../server/agents";

const partial: ChatMessage = { role: "assistant", text: "Partial", tools: [{ id: "1", name: "lookup", args: {}, status: "running" }] };
assert.equal(settleTurn(partial, false).outcome, "interrupted");
assert.equal(settleTurn(partial, true).outcome, "stopped");
const stopped = settleTurn(partial, true);
assert.equal(stopped.text, "Partial");
assert.equal(stopped.tools[0].status, "interrupted");
assert.equal(settleTurn(applyEvent(applyEvent(partial, { type: "error", message: "Failed" }), { type: "done" }), false).outcome, "failed");
assert.equal(settleTurn(applyEvent(applyEvent(partial, { type: "done" }), { type: "error", message: "Late terminal failure" }), false).outcome, "failed");
assert.equal(settleTurn(applyEvent(partial, { type: "done" }), false).outcome, "completed");
const complete = { ...partial, completionObserved: true, resultObserved: true, outcome: "completed" as const };
assert.equal(settleComparison(complete, false).outcome, "completed");
assert.equal(settleComparison({ ...complete, resultObserved: false }, false).outcome, "interrupted");
assert.equal(settleComparison(partial, false, "Network lost").outcome, "interrupted");
assert.equal(settleComparison(complete, true).outcome, "completed", "completed platform survives a later stop");
const storage = new Map<string, string>();
const history = new ChatHistory(() => ({
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => { storage.set(key, value); },
  removeItem: (key) => { storage.delete(key); },
}));
const chat = history.create("fixture", "Fixture", "sdk");
history.update(chat.id, (c) => ({ ...c, busy: true, messages: [{ ...partial, outcome: "running" }] }));
history.enable();
assert.ok(storage.get(HISTORY_KEY));
const restored = new ChatHistory(() => ({ getItem: (key) => storage.get(key) ?? null, setItem() {}, removeItem() {} }));
assert.equal(restored.chats.get(chat.id)?.messages[0].outcome, "interrupted");
assert.equal(restored.chats.get(chat.id)?.messages[0].tools[0].status, "interrupted");

const app = Fastify();
let preflights = 0;
app.post("/run", { preValidation: comparisonSubset(() => ["sdk", "studio"]) }, async (req) => {
  preflights++;
  return req.body;
});
for (const runtimes of [[], ["sdk", "sdk"], ["foundry"], ["bogus"], "sdk", null, [1]]) {
  const res = await app.inject({ method: "POST", url: "/run", payload: { runtimes } });
  assert.equal(res.statusCode, 400, JSON.stringify(runtimes));
}
assert.equal(preflights, 0, "invalid subset rejected before expensive handler");
assert.equal((await app.inject({ method: "POST", url: "/run", payload: { runtimes: ["studio"] } })).statusCode, 200);
assert.equal((await app.inject({ method: "POST", url: "/run", payload: {} })).statusCode, 200);
await app.close();
const routeApp = Fastify();
const calls: { runtime: string; prompt: string; conversationId: string }[] = [];
const released: string[] = [];
let modelReads = 0;
const requested: string[][] = [];
let failRuntime = false;
const agent = agents.find((a) => deploymentsFor(a).length === 4)!;
registerComparisonRun(routeApp, {
  models: async (_id, runtimes) => { modelReads++; requested.push(runtimes); return []; },
  execute: async (runtime, _id, conversationId, prompt, emit) => {
    calls.push({ runtime, conversationId, prompt });
    if (failRuntime) throw new Error("Runtime fixture failure");
    emit({ type: "done" });
    return { answer: "Fixture", stats: {
      runtime, totalMs: 1, firstTokenMs: null, steps: 0, toolNames: [], tokens: null,
      cost: { usd: null, basis: "unknown", units: "fixture", detail: "No cloud requests" },
    } };
  },
  release: (_runtime, conversationId) => { released.push(conversationId); },
});
const response = await routeApp.inject({ method: "POST", url: "/api/compare/run", payload: { agentId: agent.id, prompt: "  Exact custom prompt\n", runtimes: ["foundry"] } });
assert.equal(response.statusCode, 200);
assert.equal(calls.length, 1);
assert.equal(calls[0].runtime, "foundry");
assert.deepEqual(requested, [["foundry"]]);
assert.equal(calls[0].prompt, "  Exact custom prompt\n");
assert.deepEqual(released, [calls[0].conversationId]);
assert.match(response.body, /"done":true/);
for (const runtimes of [[], ["sdk", "sdk"], ["bogus"]]) {
  assert.equal((await routeApp.inject({ method: "POST", url: "/api/compare/run", payload: { agentId: agent.id, runtimes } })).statusCode, 400);
}
assert.equal(modelReads, 1);
assert.equal(calls.length, 1);
assert.equal(released.length, 1);
await routeApp.inject({ method: "POST", url: "/api/compare/run", payload: { agentId: agent.id, prompt: "Legacy custom prompt" } });
assert.deepEqual(requested[1], ["sdk", "studio", "studio-gh", "foundry"], "legacy requests still select every deployment");
assert.equal(calls.length, 5);
assert.equal(released.length, 5);
assert.equal(new Set(calls.map((c) => c.conversationId)).size, 5, "attempts use distinct one-shot contexts");
failRuntime = true;
const failed = await routeApp.inject({ method: "POST", url: "/api/compare/run", payload: { agentId: agent.id, prompt: "Custom failure", runtimes: ["sdk"] } });
assert.match(failed.body, /Runtime fixture failure/);
assert.equal(released.length, 6, "failed selected attempt is released in finally");
assert.equal(released[5], calls[5].conversationId);
await routeApp.close();
console.log("PASS recovery: explicit outcomes, partial tools, terminal errors, result markers, subset preflight validation");
