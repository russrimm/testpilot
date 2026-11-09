import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { agents } from "./agents.js";
import { ConversationManager, type StreamEvent } from "./sessions.js";
import { StudioRuntime } from "./studio.js";
import { studioSchemaName } from "./studioNames.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = Fastify({ logger: { level: "info" } });
const manager = new ConversationManager();
const studio = new StudioRuntime();

app.get("/api/agents", async () =>
  agents.map(({ prompt, tools, ...a }) => ({
    ...a,
    studioSchemaName: studioSchemaName(a.name),
    tools: tools.map((t) => ({ name: t.name, description: t.description })),
  })),
);

app.get("/api/studio/status", async () => studio.status());

app.post("/api/studio/login", async (_req, reply) => {
  try {
    studio.startLogin();
    return { ok: true, started: true };
  } catch (e) {
    return reply.code(500).send({ ok: false, error: (e as Error).message });
  }
});

app.get("/api/models", async () => {
  try {
    return { models: await manager.listModels() };
  } catch (e) {
    return { models: [], error: (e as Error).message };
  }
});

app.get("/api/status", async () => {
  try {
    return { ok: true, auth: await manager.authStatus() };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
});

app.post<{ Body: { conversationId: string; agentId: string; message: string; model?: string; runtime?: "sdk" | "studio" } }>("/api/chat", async (req, reply) => {
  const { conversationId, agentId, message, model, runtime } = req.body ?? ({} as never);
  if (!conversationId || !agentId || !message) return reply.code(400).send({ error: "conversationId, agentId and message are required" });

  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const emit = (e: StreamEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);

  const ac = new AbortController();
  res.on("close", () => ac.abort());
  try {
    if (runtime === "studio") await studio.chat(conversationId, agentId, message, emit, ac.signal);
    else await manager.chat(conversationId, agentId, message, model || undefined, emit, ac.signal);
  } catch (e) {
    emit({ type: "error", message: (e as Error).message });
  } finally {
    res.end();
  }
});

app.post<{ Body: { conversationId: string } }>("/api/reset", async (req) => {
  studio.reset(req.body.conversationId);
  await manager.reset(req.body.conversationId);
  return { ok: true };
});

const dist = join(root, "web", "dist");
if (existsSync(dist)) await app.register(fastifyStatic, { root: dist });

const port = Number(process.env.PORT ?? 3001);
await app.listen({ port, host: "127.0.0.1" });

const shutdown = async () => {
  await app.close();
  await manager.shutdown();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
