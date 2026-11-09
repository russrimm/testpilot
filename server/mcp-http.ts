// Minimal MCP-only HTTP server for hosting (containers, Azure Container Apps): `npm run mcp:http`.
// Serves only /mcp and /healthz. No chat API, no UI, and no Copilot sign-in is needed, because the tools call public APIs.
// Binds to loopback by default. To listen on other interfaces (HOST=0.0.0.0) MCP_API_KEY is mandatory.
import Fastify from "fastify";
import { registerMcpRoutes } from "./mcp.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3002);
if (!/^(127\.0\.0\.1|localhost|::1)$/.test(host) && !process.env.MCP_API_KEY) {
  console.error(`Refusing to listen on ${host} without MCP_API_KEY. Set a long random key (clients send it as 'Authorization: Bearer <key>').`);
  process.exit(1);
}

const app = Fastify({ logger: { level: "info" } });
app.get("/healthz", async () => ({ ok: true }));
registerMcpRoutes(app);
await app.listen({ port, host });
