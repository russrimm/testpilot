// Unit tests for the MCP API-key check: the header shapes Copilot Studio connections send, and the rejections.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { specialists } from "../server/agents.js";
import { agentKey, authorizeMcp, createMcpServer, headerNames } from "../server/mcp.js";

process.env.MCP_API_KEY = "k".repeat(64);
const key = process.env.MCP_API_KEY;
const ok = (headers: Record<string, string>) => authorizeMcp(headers).ok;

const tests: [string, () => void | Promise<void>][] = [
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
  ["agent keys are derived, distinct per agent, and differ from the master key", () => {
    const keys = specialists.map((a) => agentKey(key, a.id));
    assert.equal(new Set(keys).size, specialists.length);
    assert.ok(keys.every((k) => k !== key && /^[0-9a-f]{64}$/.test(k)));
    assert.notEqual(agentKey("other".repeat(16), specialists[0].id), keys[0]);
  }],
  ["an agent key authorizes as that agent only; the master key as no agent", () => {
    const a = specialists[2];
    assert.deepEqual(authorizeMcp({ "x-api-key": agentKey(key, a.id) }), { ok: true, agentId: a.id });
    assert.deepEqual(authorizeMcp({ authorization: `Bearer ${agentKey(key, a.id)}` }), { ok: true, agentId: a.id });
    assert.deepEqual(authorizeMcp({ "x-api-key": key }), { ok: true });
    assert.equal(authorizeMcp({ "x-api-key": agentKey(key, "not-an-agent") }).ok, false);
  }],
  ["a scoped server lists and serves only the allowed tools", async () => {
    const [client, server] = InMemoryTransport.createLinkedPair();
    const allowed = specialists.find((a) => a.id === "seismicity-monitor")!.tools.map((t) => t.name);
    await createMcpServer("stdio", allowed).connect(server);
    const c = new Client({ name: "t", version: "1" });
    await c.connect(client);
    assert.deepEqual((await c.listTools()).tools.map((t) => t.name).sort(), [...allowed].sort());
    const denied = (await c.callTool({ name: "get_cisa_kev", arguments: {} })) as { isError?: boolean; content: { text: string }[] };
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /Unknown tool/);
    await c.close();
  }],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${(e as Error).message}`);
  }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
