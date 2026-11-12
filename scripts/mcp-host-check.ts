import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { dataTools, specialists } from "../server/agents.js";
import { agentKey } from "../server/mcp.js";

const endpoint = process.argv[2];
const key = process.env.MCP_API_KEY;
if (!endpoint || !key) throw new Error("Usage: tsx --env-file=.env scripts/mcp-host-check.ts <MCP URL>; requires MCP_API_KEY.");
const url = new URL(endpoint);
if (url.pathname !== "/mcp") throw new Error("Expected an endpoint ending in /mcp.");
const health = await fetch(new URL("/healthz", url), { signal: AbortSignal.timeout(120_000) });
assert.equal(health.status, 200);
assert.equal((await health.json() as { ok?: boolean }).ok, true);

for (const authorization of ["", "Bearer invalid-key"]) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: authorization },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(res.status, 401, "Missing and invalid keys must be rejected");
  await res.body?.cancel();
}
console.log("PASS health and API-key enforcement");

for (const agent of [undefined, ...specialists]) {
  const client = new Client({ name: "testpilot-host-check", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${agent ? agentKey(key, agent.id) : key}` } },
    }));
    const tools = (await client.listTools()).tools;
    const expected = (agent ? agent.tools : dataTools).map((t) => t.name).sort();
    assert.deepEqual(tools.map((t) => t.name).sort(), expected);
    if (agent) {
      const forbidden = dataTools.find((t) => !expected.includes(t.name));
      assert.ok(forbidden);
      assert.equal((await client.callTool({ name: forbidden.name, arguments: {} })).isError, true);
    } else {
      const result = await client.callTool({ name: "get_cisa_kev", arguments: { days: 14, limit: 1 } });
      assert.notEqual(result.isError, true, "Live data call must succeed");
      assert.ok(Array.isArray(result.content));
      const text = result.content.find((c) => c.type === "text");
      assert.ok(text && typeof text.text === "string");
      const body = JSON.parse(text.text) as { catalogTotal?: number };
      assert.ok(body.catalogTotal && body.catalogTotal > 1000, "Expected the live CISA catalog");
    }
    console.log(`PASS ${agent?.id ?? "master"}: ${tools.length} tools${agent ? ", cross-agent calls rejected" : ", live CISA call succeeded"}`);
  } finally {
    await client.close();
  }
}
