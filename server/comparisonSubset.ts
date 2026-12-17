import type { preValidationHookHandler } from "fastify";
import type { RuntimeKind } from "./deployments.js";

export function comparisonSubset(supported: (body: { agentId?: string }) => RuntimeKind[]): preValidationHookHandler {
  return async (req, reply) => {
    const body = req.body as { agentId?: string; runtimes?: unknown } | undefined;
    if (!body || body.runtimes === undefined) return;
    const list = body.runtimes;
    const allowed = supported(body);
    if (!Array.isArray(list) || !list.length || new Set(list).size !== list.length || list.some((r) => !allowed.includes(r))) {
      return reply.code(400).send({ error: "runtimes must be a nonempty, unique list of supported deployments for this agent" });
    }
  };
}
