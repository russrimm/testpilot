// Unit tests for tool scoping: the expected tool set per agent and the YAML edits that apply it to Copilot Studio agents.
import assert from "node:assert/strict";
import { specialists } from "../server/agents.js";
import { expectedTools, scopeHarnessMcp, scopeStandardMcp, scopedNames, setCodeInterpreter } from "../server/studioTools.js";

const standard = [
  "mcs.metadata:",
  "  componentName: Bropilot data tools",
  "kind: TaskDialog",
  "action:",
  "  kind: InvokeExternalAgentTaskAction",
  "  connectionProperties:",
  "    mode: Maker",
  "",
  "  operationDetails:",
  "    kind: ModelContextProtocolMetadata",
  "    operationId: InvokeServer",
  "",
].join("\n");

const tests: [string, () => void][] = [
  ["expected tools: typed tools equal the SDK agent's, code only where Foundry has a shell", () => {
    for (const a of specialists) assert.deepEqual(expectedTools(a.id).typed, a.tools.map((t) => t.name), a.id);
    assert.equal(expectedTools("zero-day-triage").code, true);
    assert.equal(expectedTools("field-weather-advisor").code, false);
  }],
  ["Standard: adds a specific-tools selection after operationId and is idempotent", () => {
    const once = scopeStandardMcp(standard, ["get_recent_earthquakes", "geocode_location"]);
    assert.match(once, /operationId: InvokeServer\n {4}tools:\n {6}kind: UseSpecificTools\n {6}tools:\n {8}- get_recent_earthquakes\n {8}- geocode_location/);
    assert.deepEqual(scopedNames(once), ["get_recent_earthquakes", "geocode_location"]);
    assert.equal(scopeStandardMcp(once, ["get_recent_earthquakes", "geocode_location"]), once);
  }],
  ["Standard: replaces an earlier selection and the cached knownTools list, keeping other keys", () => {
    const old = standard.replace("    operationId: InvokeServer\n", "    operationId: InvokeServer\n    tools:\n      kind: UseAllTools\n    knownTools:\n      - name: list_issues\n        description: x\n");
    const out = scopeStandardMcp(old, ["get_epss"]);
    assert.deepEqual(scopedNames(out), ["get_epss"]);
    assert.doesNotMatch(out, /knownTools|UseAllTools|list_issues/);
    assert.match(out, /connectionProperties:\n {4}mode: Maker/);
  }],
  ["Standard: refuses a file with no MCP operation", () => assert.throws(() => scopeStandardMcp("kind: TaskDialog\n", ["a"]), /No MCP/)],
  ["GitHub harness: scopes an unfiltered tool catalog and is idempotent", () => {
    const yaml = "kind: McpTool\r\nauthMode: Maker\r\nconnectionReference: existing\r\noperationId: InvokeServer\r\n";
    const out = scopeHarnessMcp(yaml, ["get_epss", "get_cisa_kev"]);
    assert.match(out, /operationId: InvokeServer\r\nallowedTools:\r\n {2}- get_epss\r\n {2}- get_cisa_kev/);
    assert.match(out, /connectionReference: existing/);
    assert.equal(scopeHarnessMcp(out, ["get_epss", "get_cisa_kev"]), out);
  }],
  ["GitHub harness: replaces stale allowed tools without changing later properties", () => {
    const out = scopeHarnessMcp("kind: McpTool\noperationId: InvokeServer\nallowedTools:\n  - list_issues\nother: preserved\n", ["get_epss"]);
    assert.match(out, /allowedTools:\n {2}- get_epss\nother: preserved/);
    assert.doesNotMatch(out, /list_issues/);
    assert.throws(() => scopeHarnessMcp("kind: TaskDialog\n", ["get_epss"]), /No McpTool/);
  }],
  ["code interpreter: updates an existing flag, adds to an existing block, or creates the block", () => {
    assert.match(setCodeInterpreter("gptCapabilities:\n  webBrowsing: true\n  codeInterpreter: false\naISettings:\n  x: 1\n", true), /codeInterpreter: true\naISettings/);
    assert.match(setCodeInterpreter("gptCapabilities:\n  webBrowsing: true\n", true), /gptCapabilities:\n {2}codeInterpreter: true\n {2}webBrowsing: true/);
    assert.match(setCodeInterpreter("instructions: |\n  hi\n", true), /gptCapabilities:\n {2}codeInterpreter: true/);
    assert.match(setCodeInterpreter("gptCapabilities:\n  codeInterpreter: true\n", false), /codeInterpreter: false/);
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
