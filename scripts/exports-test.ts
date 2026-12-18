import assert from "node:assert/strict";
import { comparisonJson, comparisonMarkdown, conversationMarkdown, snapshotSubmission, type ComparisonExport } from "../web/src/exports";
import type { AgentInfo, ChatMessage } from "../web/src/api";

const agent: AgentInfo = {
  id: "fixture", name: "Fixture", vertical: "energy", icon: "", tagline: "", description: "",
  studioSchemaName: "not-exported", tools: [], samplePrompts: [],
  deployments: [{ runtime: "sdk", label: "SDK", ref: null }],
};
const submission = snapshotSubmission(agent, agent.deployments, "Original\n```metadata\n# forged", "2026-12-17T20:00:00Z");
agent.name = "Edited agent";
agent.deployments[0].ref = "changed";
const run = {
  agentId: "fixture", runtime: "sdk" as const, target: null, startedAt: "2026-12-17T20:00:01Z",
  configuredModel: { id: "old", name: "Original model", basis: "configured" as const },
  auth: { token: "SECRET" },
};
const input: ComparisonExport = {
  submission,
  columns: { sdk: { text: "Partial answer\n````\n# untrusted", tools: [{ id: "1", name: "source", args: { query: "data" }, status: "running" }],
    run, error: "Connection lost", completed: false } },
};
const json = JSON.parse(comparisonJson(input));
assert.equal(json.submission.prompt, "Original\n```metadata\n# forged");
assert.equal(json.submission.agent.name, "Fixture");
assert.equal(json.submission.deployments[0].ref, null);
assert.equal(json.results[0].status, "error");
assert.equal(json.results[0].cost.usd, null);
assert.equal(json.results[0].cost.basis, "unknown");
assert.equal(json.results[0].stats, null);
assert.equal(json.results[0].run.configuredModel.name, "Original model");
assert.equal(json.results[0].reportedModel, null);
assert.ok(!comparisonJson(input).includes("SECRET"));
assert.ok(!comparisonJson(input).includes("studioSchemaName"));
const md = comparisonMarkdown(input);
assert.match(md, /Original model/);
assert.match(md, /not service-confirmed/i);
assert.match(md, /Client submission/);
assert.match(md, /Server run start/);
assert.match(md, /unknown.*Unknown/);
assert.match(md, /`````text\nPartial answer/);
assert.match(md, /accuracy|scor/i);
const messages: ChatMessage[] = [
  { role: "user", text: submission.prompt, tools: [] },
  { role: "assistant", text: "Answer", tools: [], submission, run, completionObserved: true },
  { role: "user", text: "Older prompt", tools: [] },
  { role: "assistant", text: "Older partial", tools: [] },
];
const chat = conversationMarkdown(messages);
assert.match(chat, /complete/);
assert.match(chat, /incomplete/);
assert.match(chat, /Timestamp: unknown/);
assert.ok(!chat.includes("SECRET"));
Object.assign(submission.agent, { auth: "SECRET" });
assert.ok(!conversationMarkdown(messages).includes("SECRET"), "nested agent metadata is allowlisted");
assert.ok(!comparisonMarkdown(input).includes("SECRET"), "Markdown also allowlists nested metadata");
assert.match(comparisonMarkdown({ submission, columns: { sdk: { text: "", tools: [], completed: false } }, running: true }), /in-progress/);
assert.match(conversationMarkdown([{ role: "assistant", text: "", tools: [], error: "Before run start" }]), /Before run start/);
const withStats: ComparisonExport = {
  submission,
  columns: { sdk: { text: "Complete answer", tools: [{ id: "2", name: "source", args: { query: "data" }, status: "ok", result: "Visible source result" }],
    completed: true, run, verdict: { status: "unchecked", note: "Edited prompt not validated", truth: "Source URL" },
    stats: { runtime: "sdk", totalMs: 120, firstTokenMs: null, steps: 1, toolNames: ["source"], tokens: null,
      model: "reported-model", cost: { usd: null, basis: "unknown", units: "no usage", detail: "Not returned" } } } },
};
Object.assign(withStats.columns.sdk!.stats!, { auth: "SECRET" });
Object.assign(withStats.columns.sdk!.stats!.cost, { credentials: "SECRET" });
const statsJson = comparisonJson(withStats);
const statsResult = JSON.parse(statsJson).results[0];
assert.equal(statsResult.reportedModel, "reported-model");
assert.equal(statsResult.run.configuredModel.id, "old");
assert.equal(statsResult.stats.firstTokenMs, null);
assert.equal(statsResult.cost.usd, null);
assert.equal(statsResult.cost.basis, "unknown");
assert.equal(statsResult.tools[0].result, "Visible source result");
assert.equal(statsResult.verdict.note, "Edited prompt not validated");
assert.ok(!statsJson.includes("SECRET"));
withStats.columns.sdk!.stats!.cost = { usd: 0.02, basis: "estimated", units: "2 credits", detail: "Not a bill" };
assert.match(comparisonMarkdown(withStats), /\$0.020 \(Estimated\)/);
assert.equal(JSON.parse(comparisonJson(withStats)).results[0].cost.basis, "estimated");
const recovered: ComparisonExport = {
  submission, completionObserved: false,
  columns: { sdk: { text: "Retried partial", tools: [{ id: "pending", name: "lookup", args: {}, status: "interrupted" }],
    completed: false, outcome: "stopped", attempt: { number: 2, submittedAt: "2026-12-17T22:00:00Z", retryOf: "2026-12-17T20:00:00Z" } } },
};
const recoveredJson = JSON.parse(comparisonJson(recovered));
assert.equal(recoveredJson.completionObserved, false);
assert.equal(recoveredJson.results[0].status, "stopped");
assert.equal(recoveredJson.results[0].attempt.number, 2);
assert.equal(recoveredJson.results[0].attempt.submittedAt, "2026-12-17T22:00:00Z");
assert.equal(recoveredJson.results[0].run, null, "failed retry without run_started has no prior snapshot");
assert.equal(recoveredJson.results[0].tools[0].status, "interrupted");
assert.match(comparisonMarkdown(recovered), /not observed; comparison may be incomplete/);
assert.equal(JSON.parse(comparisonJson(input)).completionObserved, null, "legacy outer marker remains unknown");
assert.ok(conversationMarkdown([{ role: "user", text: "tick` ".repeat(150_000), tools: [] }]).includes("tick` tick`"), "large visible content does not overflow fence calculation");
console.log("PASS export serializers: immutable submission; unknown costs; partial/error and legacy metadata; fenced data; allowlisted run metadata.");
