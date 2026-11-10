import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { dataTools } from "./agents.js";
import { hooks } from "./hooks.js";

export const MCP_SERVER_NAME = "testpilot-live-data";
export const MCP_SERVER_VERSION = "1.0.0";

const byName = new Map(dataTools.map((t) => [t.name, t]));

/**
 * Builds an MCP server that exposes every live-data tool the agents use. Tool definitions are passed straight through
 * (name, description, JSON schema), so the MCP surface can never drift from what the agents call.
 * Stateless by design: build one per request (HTTP) or one for the process (stdio).
 */
export function createMcpServer(transport: "http" | "stdio") {
  const server = new Server({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: dataTools.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      inputSchema: (t.parameters ?? { type: "object", properties: {} }) as { type: "object"; properties?: Record<string, unknown> },
      annotations: { readOnlyHint: true, openWorldHint: true },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const t0 = performance.now();
    const tool = byName.get(req.params.name);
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
    const server = createMcpServer("http");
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
 * Authorizes an HTTP request to /mcp. With MCP_API_KEY set, a matching Bearer token is required (use this whenever the
 * endpoint is reachable from other machines). Without it, only loopback Host/Origin values are accepted, which also
 * blocks DNS-rebinding attacks from web pages.
 */
export function authorizeMcp(headers: Record<string, string | string[] | undefined>): { ok: true } | { ok: false; status: number; message: string } {
  const key = process.env.MCP_API_KEY;
  if (key) {
    // Copilot Studio connections send an API key under varying header names, with or without the Bearer prefix.
    const want = Buffer.from(key);
    for (const name of KEY_HEADERS) {
      const raw = headers[name];
      if (!raw) continue;
      const given = Buffer.from(String(Array.isArray(raw) ? raw[0] : raw).replace(/^Bearer\s+/i, "").trim());
      if (given.length === want.length && timingSafeEqual(given, want)) return { ok: true };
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
