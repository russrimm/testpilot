import type { FastifyInstance } from "fastify";
import type { RuntimeKind } from "./deployments.js";
import type { ModelInfo } from "./models.js";
import type { StreamEvent } from "./sessions.js";
import type { TurnStats } from "./cost.js";
import { getAgent } from "./agents.js";
import { deploymentsFor } from "./deployments.js";
import { compareQuestion, isCheckedComparePrompt, verdictFor } from "./compare.js";
import { comparisonSubset } from "./comparisonSubset.js";

export interface ComparisonDependencies {
  models: (agentId: string, runtimes: RuntimeKind[]) => Promise<ModelInfo[]>;
  execute: (runtime: RuntimeKind, agentId: string, conversationId: string, prompt: string, emit: (event: StreamEvent) => void, signal: AbortSignal, model?: ModelInfo) => Promise<{ answer: string; stats: TurnStats; error?: string }>;
  release: (runtime: RuntimeKind, conversationId: string) => void | Promise<void>;
}

export function registerComparisonRun(app: FastifyInstance, dependencies: ComparisonDependencies) {
  app.post<{ Body: { agentId: string; prompt?: string; runtimes?: RuntimeKind[] } }>("/api/compare/run", {
    preValidation: comparisonSubset((body) => {
      const agent = getAgent(body.agentId ?? "");
      return agent ? deploymentsFor(agent).map((d) => d.runtime) : [];
    }),
  }, async (req, reply) => {
    const agent = getAgent(req.body?.agentId ?? "");
    if (!agent) return reply.code(404).send({ error: "Unknown agent" });
    if (req.body.prompt !== undefined && typeof req.body.prompt !== "string") return reply.code(400).send({ error: "prompt must be a string" });
    const prompt = req.body.prompt?.trim() ? req.body.prompt : compareQuestion(agent);
    const selected = deploymentsFor(agent).filter((d) => !req.body.runtimes || req.body.runtimes.includes(d.runtime));
    const ac = new AbortController();
    const res = reply.raw;
    res.on("close", () => ac.abort());
    let models: ModelInfo[] = [];
    try { models = await dependencies.models(agent.id, selected.map((d) => d.runtime)); }
    catch (e) { req.log.warn({ err: e }, "Comparison configuration read failed; model snapshots will be unknown"); }
    if (ac.signal.aborted) return;
    reply.hijack();
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const write = (value: unknown) => { if (!ac.signal.aborted) res.write(`data: ${JSON.stringify(value)}\n\n`); };
    await Promise.all(selected.map(async (d) => {
      const conversationId = `compare-${crypto.randomUUID()}`;
      try {
        const out = await dependencies.execute(d.runtime, agent.id, conversationId, prompt, (event) => write({ runtime: d.runtime, event }), ac.signal, models.find((m) => m.agentId === agent.id && m.runtime === d.runtime));
        if (ac.signal.aborted) return;
        const verdict = out.error
          ? { status: "unchecked", note: `No answer to check: ${out.error}`, truth: "" }
          : isCheckedComparePrompt(agent, prompt) ? await verdictFor(agent.id, out.answer)
            : { status: "unchecked", note: "Custom question: no independent check.", truth: "" };
        write({ runtime: d.runtime, result: { ...out, verdict } });
      } catch (e) {
        req.log.warn({ err: e, runtime: d.runtime }, "Comparison platform failed");
        write({ runtime: d.runtime, event: { type: "error", message: e instanceof Error ? e.message : String(e) } });
      } finally {
        try { await dependencies.release(d.runtime, conversationId); }
        catch (e) { req.log.warn({ err: e, runtime: d.runtime }, "Comparison session release failed"); }
      }
    }));
    write({ done: true });
    res.end();
  });
}
