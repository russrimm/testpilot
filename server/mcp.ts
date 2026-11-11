import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { dataTools, getAgent, specialists } from "./agents.js";
import { hooks } from "./hooks.js";

export const MCP_SERVER_NAME = "testpilot-live-data";
export const MCP_SERVER_VERSION = "1.0.0";

/**
 * Builds an MCP server that exposes the live-data tools the agents use. Tool definitions are passed straight through
 * (name, description, JSON schema), so the MCP surface can never drift from what the agents call. `allowed` limits it to
 * those tool names (an agent-scoped key); without it every tool is exposed.
 * Stateless by design: build one per request (HTTP) or one for the process (stdio).
 */
export function createMcpServer(transport: "http" | "stdio", allowed?: string[]) {
  const server = new Server({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }, { capabilities: { tools: {} } });
  const visible = allowed ? dataTools.filter((t) => allowed.includes(t.name)) : dataTools;

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: visible.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      inputSchema: (t.parameters ?? { type: "object", properties: {} }) as { type: "object"; properties?: Record<string, unknown> },
      annotations: { readOnlyHint: true, openWorldHint: true },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const t0 = performance.now();
    const tool = visible.find((t) => t.name === req.params.name);
    if (!tool?.handler) {
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: `Unknown tool '${req.params.name}'` }) }] };
    }
    const result = (await tool.handler(req.params.arguments ?? {}, {} as never)) as unknown;
    const failed = typeof result === "object" && result !== null && "error" in result;
    hooks.mcp?.({ tool: tool.name, ms: Math.round(performance.now() - t0), ok: !failed, transport });
    return { isError: failed, content: [{ type: "text" as const, text: JSON.stringify(result) }] };
  });

  return server;
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const jsonRpcError = (message: string) => ({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });

/** Registers the stateless Streamable HTTP endpoint at /mcp on a Fastify app. */
export function registerMcpRoutes(app: FastifyInstance) {
  app.post("/mcp", async (req, reply) => {
    const auth = authorizeMcp(req.headers);
    if (!auth.ok) {
      req.log.warn({ headersSeen: headerNames(req.headers) }, "mcp auth rejected");
      return reply.code(auth.status).send(jsonRpcError(auth.message));
    }
    reply.hijack();
    req.log.info({ scope: auth.agentId ?? "master" }, "mcp request");
    const server = createMcpServer("http", auth.agentId ? getAgent(auth.agentId)?.tools.map((t) => t.name) : undefined);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (e) {
      req.log.error(e);
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "Content-Type": "application/json" });
        reply.raw.end(JSON.stringify(jsonRpcError("Internal server error")));
      }
    }
  });
  for (const method of ["get", "delete"] as const) {
    app[method]("/mcp", async (_req, reply) => reply.code(405).header("Allow", "POST").send(jsonRpcError("This MCP endpoint is stateless; use POST.")));
  }
}

const KEY_HEADERS = ["authorization", "x-api-key", "api-key", "ocp-apim-subscription-key"];

/** Header names (never values) present on a request, for diagnosing rejected credentials. */
export function headerNames(headers: Record<string, unknown>): string[] {
  return Object.keys(headers).filter((h) => !/^(host|connection|accept|content-|user-agent|x-forwarded|x-ms-tunnel|x-request|traceparent|tracestate)/i.test(h));
}

/**
 * The key for one agent: HMAC-SHA256 of its id under the master key. It unlocks only that agent's tools, needs no storage, and
 * changes whenever the master key does. Put it in that agent's Copilot Studio connection instead of the master key.
 */
export const agentKey = (masterKey: string, agentId: string) => createHmac("sha256", masterKey).update(`testpilot-agent:${agentId}`).digest("hex");

type Auth = { ok: true; agentId?: string } | { ok: false; status: number; message: string };

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Authorizes an HTTP request to /mcp. With MCP_API_KEY set, a key is required (use this whenever the endpoint is reachable
 * from other machines): the master key allows every tool, an agent key (see agentKey) allows that agent's tools only.
 * Without MCP_API_KEY, only loopback Host/Origin values are accepted, which also blocks DNS-rebinding attacks from web pages.
 */
export function authorizeMcp(headers: Record<string, string | string[] | undefined>): Auth {
  const key = process.env.MCP_API_KEY;
  if (key) {
    // Copilot Studio connections send an API key under varying header names, with or without the Bearer prefix.
    for (const name of KEY_HEADERS) {
      const raw = headers[name];
      if (!raw) continue;
      const given = String(Array.isArray(raw) ? raw[0] : raw).replace(/^Bearer\s+/i, "").trim();
      if (same(given, key)) return { ok: true };
      for (const a of specialists) if (same(given, agentKey(key, a.id))) return { ok: true, agentId: a.id };
    }
    return { ok: false, status: 401, message: "Missing or invalid API key." };
  }
  const host = String(headers.host ?? "");
  const origin = headers.origin ? String(headers.origin) : undefined;
  if (!LOOPBACK_HOST.test(host) || (origin && !LOOPBACK_HOST.test(origin.replace(/^https?:\/\//i, "")))) {
    return { ok: false, status: 403, message: "Set MCP_API_KEY to allow non-local access to /mcp." };
  }
  return { ok: true };
}
