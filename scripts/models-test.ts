// Unit tests for the model feature's pure parts: reading and editing stored model settings, retirement warnings and naming.
import assert from "node:assert/strict";
import { friendlyName, readHint, setHint, setSeries, warningFor } from "../server/models.js";

const tests: [string, () => void][] = [
  ["GitHub harness: series is replaced in place and nothing else changes", () => {
    const before = "agentSettings:\n    model:\n      series: Sonnet46\n\n    instructions:\n      segments:\n";
    assert.equal(setSeries(before, "claude-sonnet-5-5"), before.replace("Sonnet46", "claude-sonnet-5-5"));
    assert.throws(() => setSeries("agentSettings: {}\n", "x"), /no model series/);
  }],
  ["Standard: reads the hint and provider from a GPT component", () => {
    const yaml = "kind: GptComponentMetadata\naISettings:\n  model:\n    modelNameHint: Sonnet46\n    provider: Anthropic\n";
    assert.deepEqual(readHint(yaml), { hint: "Sonnet46", provider: "Anthropic" });
    assert.deepEqual(readHint("kind: GptComponentMetadata\ninstructions: |\n  hi\n"), { hint: null, provider: undefined });
  }],
  ["Standard: replaces an existing hint, keeps other model keys, adds provider only when given", () => {
    const yaml = "instructions: |\n  hi\naISettings:\n  model:\n    modelNameHint: GPT5Chat\n    apiType: Chat\ngptCapabilities:\n  webBrowsing: true\n";
    const out = setHint(yaml, "Sonnet46", "Anthropic");
    assert.deepEqual(readHint(out), { hint: "Sonnet46", provider: "Anthropic" });
    assert.match(out, /apiType: Chat/);
    assert.match(out, /gptCapabilities:\n {2}webBrowsing: true/);
    assert.doesNotMatch(out, /GPT5Chat/);
    assert.deepEqual(readHint(setHint(out, "GPT5Chat")), { hint: "GPT5Chat", provider: undefined });
  }],
  ["Standard: creates the model block when aISettings exists without one, and the whole block when absent", () => {
    const noModel = setHint("aISettings:\n  somethingElse: true\n", "GPT5Chat");
    assert.deepEqual(readHint(noModel), { hint: "GPT5Chat", provider: undefined });
    assert.match(noModel, /somethingElse: true/);
    const none = setHint("instructions: |\n  hi\n", "GPT5Chat");
    assert.deepEqual(readHint(none), { hint: "GPT5Chat", provider: undefined });
    assert.doesNotMatch(none, /kind:/);
  }],
  ["Standard: preserves CRLF line endings", () => {
    const out = setHint("aISettings:\r\n  model:\r\n    modelNameHint: GPT5Chat\r\n", "Sonnet46", "Anthropic");
    assert.ok(!/[^\r]\n/.test(out));
  }],
  ["GPT-5 Chat warns before and after its 2026-11-12 retirement, others do not", () => {
    assert.match(warningFor("studio", "GPT5Chat", new Date("2026-11-11T12:00:00Z"))!, /retires on 2026-11-12/);
    assert.match(warningFor("studio", "GPT5Chat", new Date("2026-11-13T12:00:00Z"))!, /retired on 2026-11-12.*falls back/);
    assert.equal(warningFor("studio", "Sonnet46", new Date("2026-11-11")), undefined);
    assert.equal(warningFor("studio-gh", "GPT5Chat", new Date("2026-11-11")), undefined);
  }],
  ["names: known ids are friendly, unknown ids are shown as stored, empty means the Studio default", () => {
    assert.equal(friendlyName("studio", "GPT5Chat"), "GPT-5 Chat");
    assert.equal(friendlyName("studio-gh", "claude-sonnet-5-5"), "Claude Sonnet 5.5");
    assert.equal(friendlyName("studio-gh", "mystery-1"), "mystery-1");
    assert.equal(friendlyName("studio", null), "Not set (Copilot Studio default)");
    assert.equal(friendlyName("foundry", "gpt-5.4-mini"), "gpt-5.4-mini");
  }],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${(e as Error).message}`);
  }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
