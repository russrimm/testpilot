import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { agents, getAgent } from "./agents.js";
import { BuilderService, registerBuilderRoutes } from "./builder.js";
import { compareQuestion, compareQuestions, hasCheck, isCheckedComparePrompt, verdictFor } from "./compare.js";
import { costFor, type TurnStats } from "./cost.js";
import { RUNTIME_LABEL, deploymentsFor, type RuntimeKind } from "./deployments.js";
import { FoundryRuntime, projectEndpoint } from "./foundry.js";
import { registerMcpRoutes } from "./mcp.js";
import { ConversationManager, type StreamEvent } from "./sessions.js";
import { StudioRuntime } from "./studio.js";
import { studioSchemaName } from "./studioNames.js";
import { Telemetry } from "./telemetry.js";
import { readModels, setModel, type ModelInfo } from "./models.js";
import { registerReadinessRoutes } from "./readiness.js";
import { snapshotRun } from "./runMetadata.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = Fastify({ logger: { level: "info" } });
const manager = new ConversationManager();
const studio = new StudioRuntime();
const foundry = new FoundryRuntime();
registerReadinessRoutes(app, {
  sdk: () => manager.authStatus(),
  studio: () => studio.status(),
  environment: () => process.env.STUDIO_ENVIRONMENT_ID,
  project: projectEndpoint,
});
const telemetry = new Telemetry(process.env.TESTPILOT_DATA_DIR ?? join(root, "data"));
// Copilot Studio agent builder (msagent CLI). Projects are local files under data/builder unless MSAGENT_PROJECTS_DIR says otherwise.
const builder = new BuilderService({ root: process.env.MSAGENT_PROJECTS_DIR ?? join(process.env.TESTPILOT_DATA_DIR ?? join(root, "data"), "builder") });
manager.telemetry = telemetry;
telemetry.copilotCheck = async () => {
  const s = await manager.authStatus();
  return { ok: !!s.isAuthenticated, detail: s.isAuthenticated ? `signed in as ${s.login}` : "Copilot is not authenticated. Run `gh auth login` or set GH_TOKEN." };
};

const WINDOWS: Record<string, number> = { "15m": 900_000, "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000 };

app.get<{ Querystring: { window?: string } }>("/api/metrics", async (req) => telemetry.metrics(WINDOWS[req.query.window ?? "1h"] ?? WINDOWS["1h"]));

app.get("/metrics", async (_req, reply) => reply.header("Content-Type", "text/plain; version=0.0.4").send(telemetry.prometheus()));

// MCP endpoint (Streamable HTTP, stateless): exposes the same live-data tools to any MCP client, such as Copilot Studio.
registerMcpRoutes(app);

// Copilot Studio agent builder: drives the msagent CLI. Guarded to localhost requests; see server/builder.ts.
await registerBuilderRoutes(app, builder);

app.get("/api/agents", async () =>
  agents.map(({ prompt, tools, ...a }) => ({
    ...a,
    studioSchemaName: studioSchemaName(a.name),
    deployments: deploymentsFor({ prompt, tools, ...a }),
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

/** The configured model of every deployment, read live from its platform. `?refresh=1` bypasses the one-minute cache. */
app.get<{ Querystring: { refresh?: string } }>("/api/models/live", async (req, reply) => {
  try {
    let sdkError: string | undefined;
    const sdk = await manager.listModels().catch((e: Error) => { sdkError = e.message; return []; });
    return { models: await readModels(sdk, req.query.refresh === "1" || !!sdkError, sdkError), checkedAt: new Date().toISOString() };
  } catch (e) {
    return reply.code(500).send({ error: (e as Error).message });
  }
});

/** Saves an SDK agent default or changes a cloud agent's model, streaming progress lines. */
app.post<{ Body: { agentId: string; runtime: RuntimeKind; model: string; provider?: string } }>("/api/models/set", async (req, reply) => {
  const b = req.body ?? ({} as never);
  if (typeof b.agentId !== "string" || !b.agentId || typeof b.runtime !== "string" || typeof b.model !== "string" || (!b.model && b.runtime !== "sdk")) return reply.code(400).send({ error: "agentId, runtime and model are required (model may be empty for the SDK default)" });
  reply.hijack();
  const write = sse(reply.raw);
  try {
    const result = await setModel(b, (text) => write({ type: "log", text }), () => manager.listModels());
    write({ type: "done", result });
  } catch (e) {
    write({ type: "error", message: (e as Error).message });
  }
  reply.raw.end();
});

/** Runs one turn on one deployment: records telemetry, streams events, and reports per-turn stats with a labeled cost. */
async function execute(kind: RuntimeKind, agentId: string, conversationId: string, message: string, model: string | undefined, out: (e: StreamEvent) => void, signal: AbortSignal, modelInfo?: ModelInfo) {
  const agent = getAgent(agentId);
  if (kind === "sdk") model = manager.modelFor(conversationId, agentId, model);
  const run = snapshotRun(agentId, kind, agent ? deploymentsFor(agent).find((d) => d.runtime === kind)?.ref ?? null : null, modelInfo, model);
  out({ type: "run_started", run });
  const rec = telemetry.begin({ agentId, runtime: kind, model: kind === "sdk" ? model || undefined : undefined, conversationId });
  let answer = "";
  const emit = (e: StreamEvent) => {
    rec.observe(e);
    if (e.type === "delta") answer += e.text;
    out(e);
  };

  let thrown: string | undefined;
  let servedModel: string | undefined;
  try {
    if (kind === "sdk") {
      await manager.chat(conversationId, agentId, message, model || undefined, emit, signal, rec);
    } else if (kind === "studio") {
      await studio.chat(conversationId, agentId, message, emit, signal);
    } else {
      const target = agent && deploymentsFor(agent).find((d) => d.runtime === kind);
      if (!target?.ref) throw new Error(`${agent?.name ?? agentId} has no ${RUNTIME_LABEL[kind]} deployment.`);
      if (kind === "studio-gh") await studio.chatBySchema(conversationId, `${agentId}:gh`, target.ref, message, emit, signal);
      else servedModel = (await foundry.chat(conversationId, target.ref, message, emit, signal, rec)).model;
    }
  } catch (e) {
    thrown = (e as Error).message;
    emit({ type: "error", message: thrown });
  }
  const snap = rec.snapshot();
  const u = snap.usage;
  const stats: TurnStats = {
    runtime: kind,
    totalMs: snap.totalMs,
    firstTokenMs: snap.firstTokenMs,
    steps: snap.toolNames.length,
    toolNames: snap.toolNames,
    tokens: kind === "sdk" || kind === "foundry" ? { input: u.inputTokens + u.cacheReadTokens, cached: u.cacheReadTokens, output: u.outputTokens } : null,
    cost: costFor(kind, { ...u, ok: u.ok && !thrown }, { orchestrator: agent?.orchestrator, model: servedModel }),
    model: servedModel,
    run,
  };
  out({ type: "stats", stats });
  rec.finish(signal.aborted, thrown);
  return { stats, answer, error: thrown };
}

const sse = (res: import("node:http").ServerResponse) => {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  return (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
};

app.post<{ Body: { conversationId: string; agentId: string; message: string; model?: string; runtime?: RuntimeKind } }>("/api/chat", async (req, reply) => {
  const { conversationId, agentId, message, model, runtime } = req.body ?? ({} as never);
  if (!conversationId || !agentId || !message) return reply.code(400).send({ error: "conversationId, agentId and message are required" });

  reply.hijack();
  const res = reply.raw;
  const write = sse(res);
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  const kind: RuntimeKind = runtime === "studio" || runtime === "studio-gh" || runtime === "foundry" ? runtime : "sdk";
  try {
    await execute(kind, agentId, conversationId, message, model || undefined, write, ac.signal);
  } finally {
    res.end();
  }
});

/** The complete default prompt and whether an original-question source check exists, for compare mode. */
app.get<{ Querystring: { agentId?: string } }>("/api/compare/case", async (req, reply) => {
  const agent = getAgent(req.query.agentId ?? "");
  if (!agent) return reply.code(404).send({ error: "Unknown agent" });
  return { agentId: agent.id, question: compareQuestion(agent), questions: compareQuestions(agent), checked: hasCheck(agent.id), deployments: deploymentsFor(agent) };
});

/**
 * Asks every deployment of one agent the same complete prompt at the same time and streams each one's events tagged with
 * its runtime, then a result per runtime with the stats, labeled cost and an original-question accuracy verdict.
 */
app.post<{ Body: { agentId: string; prompt?: string } }>("/api/compare/run", async (req, reply) => {
  const agent = getAgent(req.body?.agentId ?? "");
  if (!agent) return reply.code(404).send({ error: "Unknown agent" });
  const prompt = req.body.prompt?.trim() || compareQuestion(agent);
  const res = reply.raw;
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  // Configuration reads are nonbillable and advisory; a failed read must not block chat.
  let modelInfos: ModelInfo[] = [];
  try {
    let sdkError: string | undefined;
    const sdk = await manager.listModels().catch((e: Error) => { sdkError = e.message; return []; });
    modelInfos = await readModels(sdk, !!sdkError, sdkError);
  } catch {
    req.log.warn("Comparison model configuration read failed; model snapshots will be unknown.");
  }
  if (ac.signal.aborted) return;

  reply.hijack();
  const write = sse(res);
  await Promise.all(
    deploymentsFor(agent).map(async (d) => {
      const convId = `compare-${crypto.randomUUID()}`;
      const out = await execute(d.runtime, agent.id, convId, prompt, undefined, (event) => write({ runtime: d.runtime, event }), ac.signal, modelInfos.find((m) => m.agentId === agent.id && m.runtime === d.runtime));
      const verdict = out.error ? ({ status: "unchecked", note: `No answer to check: ${out.error}`, truth: "" } as const) : isCheckedComparePrompt(agent, prompt) ? await verdictFor(agent.id, out.answer) : ({ status: "unchecked", note: "Custom question: no independent check.", truth: "" } as const);
      write({ runtime: d.runtime, result: { stats: out.stats, verdict, answer: out.answer, error: out.error } });
      // Compare turns are one-shot; release their sessions.
      studio.reset(convId);
      foundry.reset(convId);
      await manager.reset(convId).catch(() => {});
    }),
  );
  write({ done: true });
  res.end();
});

app.post<{ Body: { conversationId: string } }>("/api/reset", async (req) => {
  studio.reset(req.body.conversationId);
  foundry.reset(req.body.conversationId);
  await manager.reset(req.body.conversationId);
  return { ok: true };
});

const dist = join(root, "web", "dist");
if (existsSync(dist)) await app.register(fastifyStatic, { root: dist });

const port = Number(process.env.PORT ?? 3001);
await app.listen({ port, host: "127.0.0.1" });
telemetry.startProbes();

const shutdown = async () => {
  telemetry.stop();
  builder.dispose();
  await app.close();
  await manager.shutdown();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
