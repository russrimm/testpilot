// Every specialist must be deployed on all four platforms, with one distinct tag per deployment, and the Foundry and
// GitHub-harness definitions must reference only real specialists and endpoints.
import assert from "node:assert/strict";
import { specialists } from "../server/agents.js";
import { deploymentsFor } from "../server/deployments.js";
import { harnessAgents, harnessInstructionsFor, studioGhAgents, studioGhInstructionsFor } from "../server/harness.js";

const ALL = ["sdk", "studio", "studio-gh", "foundry"];

const tests: [string, () => void][] = [
  ["every specialist has all four platforms", () => {
    for (const a of specialists) assert.deepEqual(deploymentsFor(a).map((d) => d.runtime), ALL, a.id);
  }],
  ["each deployment has its own label and a ref (except the in-process SDK)", () => {
    for (const a of specialists) {
      const d = deploymentsFor(a);
      assert.equal(new Set(d.map((x) => x.label)).size, 4, a.id);
      for (const x of d) assert.equal(x.ref === null, x.runtime === "sdk", `${a.id}/${x.runtime}`);
    }
  }],
  ["Foundry and GitHub harness cover the same specialists", () => {
    assert.deepEqual(harnessAgents.map((h) => h.sourceId).sort(), studioGhAgents.map((g) => g.sourceId).sort());
  }],
  ["Studio display names fit the 30 character limit and schema names are unique", () => {
    for (const g of studioGhAgents) assert.ok(g.displayName.length <= 30, g.displayName);
    assert.equal(new Set(studioGhAgents.map((g) => g.schema)).size, studioGhAgents.length);
  }],
  ["Foundry instructions name endpoints; GH MCP instructions name the agent's own tools", () => {
    for (const h of harnessAgents) assert.match(harnessInstructionsFor(h), /https?:\/\//, h.sourceId);
    for (const g of studioGhAgents) {
      const text = studioGhInstructionsFor(g.sourceId, true);
      const source = specialists.find((s) => s.id === g.sourceId)!;
      for (const t of source.tools) assert.ok(text.includes(t.name), `${g.sourceId} missing ${t.name}`);
      assert.ok(!/[{}]/.test(text), `${g.sourceId} has braces`);
      assert.ok(text.length <= 8000, `${g.sourceId} too long`);
    }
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
