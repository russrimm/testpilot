// Unit tests for the MCP API-key check: the header shapes Copilot Studio connections send, and the rejections.
import assert from "node:assert/strict";
import { authorizeMcp, headerNames } from "../server/mcp.js";

process.env.MCP_API_KEY = "k".repeat(64);
const key = process.env.MCP_API_KEY;
const ok = (headers: Record<string, string>) => authorizeMcp(headers).ok;

const tests: [string, () => void][] = [
  ["accepts Authorization: Bearer <key>", () => assert.equal(ok({ authorization: `Bearer ${key}` }), true)],
  ["accepts a bare key in Authorization", () => assert.equal(ok({ authorization: key }), true)],
  ["accepts x-api-key", () => assert.equal(ok({ "x-api-key": key }), true)],
  ["accepts api-key and ocp-apim-subscription-key", () => assert.equal(ok({ "api-key": key }) && ok({ "ocp-apim-subscription-key": key }), true)],
  ["rejects a wrong key in any header", () => assert.equal(ok({ "x-api-key": "k".repeat(63) + "x" }) || ok({ authorization: "Bearer nope" }), false)],
  ["rejects a request with no key", () => {
    const r = authorizeMcp({});
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.status, 401);
  }],
  ["lists header names without values", () => {
    const names = headerNames({ "x-api-key": key, host: "x", "content-type": "application/json", "x-ms-tunnel-id": "t" });
    assert.deepEqual(names, ["x-api-key"]);
    assert.ok(!JSON.stringify(names).includes(key));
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
