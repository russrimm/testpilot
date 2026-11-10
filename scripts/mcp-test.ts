// Verifies the MCP server end to end against live data. Run with the app server started (`npm start`): npm run mcp:test
//  1. Streamable HTTP: list tools (must equal the agents' tools) and call one, then compare with the tool called directly.
//  2. Auth: the MCP-only server (`npm run mcp:http`) with MCP_API_KEY rejects missing/wrong tokens (401), accepts the
//     right one and refuses to bind 0.0.0.0 without a key; the keyless app server rejects a non-loopback Host (403).
//  3. stdio: spawn `server/mcp-stdio.ts` and call a tool over stdin/stdout.
//  4. A real Copilot SDK agent session that gets its tools ONLY from the MCP server and answers from them.
//  5. The MCP calls show up in the app's monitoring metrics.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CopilotClient, type PermissionHandler } from "@github/copilot-sdk";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataTools } from "../server/agents.js";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3001";
const ROOT = join(import.meta.dirname, "..");
const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} (${detail})`);
};
const textOf = (r: any) => (r.content as { type: string; text: string }[]).map((c) => c.text).join("");
const connectHttp = async (url: string, headers?: Record<string, string>) => {
  const c = new Client({ name: "testpilot-mcp-test", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return c;
};

const mcpBefore = ((await (await fetch(`${BASE}/api/metrics?window=15m`)).json()) as any).mcp?.calls ?? 0;

// ---------- 1. Streamable HTTP ----------
const http = await connectHttp(`${BASE}/mcp`);
const listed = await http.listTools();
const names = listed.tools.map((t) => t.name).sort();
const expected = dataTools.map((t) => t.name).sort();
check("HTTP: tool list equals the agents' tools", JSON.stringify(names) === JSON.stringify(expected), `${names.length} tools`);
check("HTTP: tools carry JSON schemas and read-only hints", listed.tools.every((t) => t.inputSchema.type === "object" && t.annotations?.readOnlyHint === true), names.slice(0, 3).join(", ") + ", ...");

const viaMcp = JSON.parse(textOf(await http.callTool({ name: "get_cisa_kev", arguments: { days: 14, limit: 3 } })));
const direct: any = await dataTools.find((t) => t.name === "get_cisa_kev")!.handler!({ days: 14, limit: 3 }, {} as never);
check("HTTP: get_cisa_kev over MCP equals the tool called directly", viaMcp.catalogVersion === direct.catalogVersion && viaMcp.entries[0]?.cve === direct.entries[0]?.cve, `v${viaMcp.catalogVersion}, newest ${viaMcp.entries[0]?.cve}`);

const quakes = JSON.parse(textOf(await http.callTool({ name: "get_recent_earthquakes", arguments: { region: "permian", days: 7 } })));
const usgsCount = Number(await (await fetch(`https://earthquake.usgs.gov/fdsnws/event/1/count?minlatitude=30.5&maxlatitude=33.5&minlongitude=-105&maxlongitude=-100&minmagnitude=2&starttime=${encodeURIComponent(quakes.window.from)}&endtime=${encodeURIComponent(quakes.window.to)}`)).text());
check("HTTP: USGS earthquake count over MCP equals USGS's own count", quakes.totalEvents === usgsCount, `mcp=${quakes.totalEvents} usgs=${usgsCount}`);

const bad = await http.callTool({ name: "no_such_tool", arguments: {} });
check("HTTP: unknown tool returns isError", bad.isError === true, textOf(bad).slice(0, 60));
const failing = await http.callTool({ name: "get_epss", arguments: { cves: "not-a-cve" } });
check("HTTP: a tool error is reported as isError", failing.isError === true, textOf(failing).slice(0, 70));
await http.close();

// ---------- 2. Auth ----------
const rawPost = (host: string) =>
  new Promise<number>((resolve, reject) => {
    const u = new URL(`${BASE}/mcp`);
    const req = request({ host: u.hostname, port: u.port, path: "/mcp", method: "POST", headers: { Host: host, "Content-Type": "application/json", Accept: "application/json, text/event-stream" } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  });
check("Auth: keyless server rejects a non-loopback Host header", (await rawPost("evil.example.com")) === 403, "HTTP 403");

const KEY = "test-key-" + Math.random().toString(36).slice(2);
const PORT = 3055;
const child = spawn(process.execPath, [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), join(ROOT, "server", "mcp-http.ts")], {
  env: { ...process.env, PORT: String(PORT), MCP_API_KEY: KEY },
  stdio: "ignore",
});
try {
  const url = `http://127.0.0.1:${PORT}/mcp`;
  for (let i = 0; i < 60; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/healthz`).then((r) => r.ok).catch(() => false)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const post = (headers: Record<string, string>) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }).then((r) => r.status);
  check("Auth: keyed server rejects a request with no token", (await post({})) === 401, "HTTP 401");
  check("Auth: keyed server rejects a wrong token", (await post({ Authorization: "Bearer wrong" })) === 401, "HTTP 401");
  const authed = await connectHttp(url, { Authorization: `Bearer ${KEY}` });
  check("Auth: keyed server accepts the right token", (await authed.listTools()).tools.length === expected.length, `${expected.length} tools`);
  await authed.close();
} finally {
  child.kill();
}
const refused = spawn(process.execPath, [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), join(ROOT, "server", "mcp-http.ts")], { env: { ...process.env, HOST: "0.0.0.0", PORT: "3057", MCP_API_KEY: "" }, stdio: "ignore" });
const refusedCode = await new Promise<number | null>((resolve) => {
  const timer = setTimeout(() => { refused.kill(); resolve(null); }, 30_000);
  refused.on("exit", (code) => { clearTimeout(timer); resolve(code); });
});
check("Auth: the MCP-only server refuses to listen on 0.0.0.0 without a key", refusedCode === 1, `exit code ${refusedCode}`);

// ---------- 3. stdio ----------
const stdio = new Client({ name: "testpilot-mcp-test", version: "1.0.0" });
await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), join(ROOT, "server", "mcp-stdio.ts")], stderr: "ignore" }));
const stdioTools = await stdio.listTools();
const stdioKev = JSON.parse(textOf(await stdio.callTool({ name: "get_cisa_kev", arguments: { days: 14, limit: 1 } })));
check("stdio: lists the same tools and returns live KEV data", stdioTools.tools.length === expected.length && stdioKev.catalogTotal > 1000, `${stdioTools.tools.length} tools, KEV total ${stdioKev.catalogTotal}`);
await stdio.close();

// ---------- 4. A Copilot SDK agent that only has the MCP tools ----------
const approvedKinds = new Set<string>();
const onPermissionRequest: PermissionHandler = (req) => {
  approvedKinds.add(req.kind);
  return req.kind === "mcp" ? { kind: "approve-once" } : { kind: "reject" };
};
const client = new CopilotClient();
await client.start();
const session = await client.createSession({
  streaming: false,
  mcpServers: { testpilot: { type: "http", url: `${BASE}/mcp`, tools: ["*"] } },
  systemMessage: { mode: "append", content: "You are a vulnerability analyst. Answer only from the MCP tools you have; call them before answering and cite the catalog version." },
  workingDirectory: tmpdir(),
  onPermissionRequest,
});
const started: string[] = [];
session.on((e) => {
  if (e.type === "tool.execution_start") started.push(e.data.toolName);
});
const reply = await session.sendAndWait({ prompt: "What are the 3 newest additions to the CISA Known Exploited Vulnerabilities catalog? List CVE, vendor and date added." }, 180_000);
const answer = reply?.data.content ?? "";
const kevNewest = (direct.entries[0]?.cve as string) ?? "";
check("Agent via MCP: the session called an MCP tool", started.some((n) => /kev/i.test(n)), `tools=[${started.join(", ")}] permission kinds=[${[...approvedKinds].join(", ")}]`);
check("Agent via MCP: the answer contains the newest live KEV entry", answer.includes(kevNewest), `expected ${kevNewest}; answer ${answer.length} chars`);
await session.disconnect().catch(() => {});
await client.stop().catch(() => {});

// ---------- 5. Monitoring ----------
const m = (await (await fetch(`${BASE}/api/metrics?window=15m`)).json()) as any;
check("Monitoring: MCP calls recorded with per-tool stats", m.mcp.calls - mcpBefore >= 4 && m.mcp.tools.some((t: any) => t.tool === "get_cisa_kev"), `${m.mcp.calls - mcpBefore} new calls (${m.mcp.http} http, ${m.mcp.stdio} stdio), ${m.mcp.errors} flagged errors`);
const prom = await (await fetch(`${BASE}/metrics`)).text();
check("Monitoring: Prometheus exposes testpilot_mcp_calls_total", /testpilot_mcp_calls_total\{tool="get_cisa_kev"/.test(prom), "counter present");

console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} passed`);
process.exit(checks.every((c) => c.ok) ? 0 : 1);
