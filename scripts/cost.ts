// Measures what each agent actually costs on the Copilot SDK runtime. Runs every agent's first sample prompt and
// sums the server-reported usage (assistant.usage events): API calls, tokens, and AI credits (1 credit = $0.01).
//   npm run cost                                   -> default model
//   npm run cost -- --models default,claude-haiku-4.5
//   npm run cost -- --repeat 3                     -> repeats each prompt to show run-to-run variance
// Writes docs/cost/measured-usage.json. Requires an authenticated Copilot environment; it makes real (billable) requests.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CopilotClient, type PermissionHandler } from "@github/copilot-sdk";
import { agents, systemMessageFor } from "../server/agents.js";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const models = opt("--models", "default").split(",");
const repeat = Number(opt("--repeat", "1"));
const OUT = join(import.meta.dirname, "..", "docs", "cost");
mkdirSync(OUT, { recursive: true });

const allow: PermissionHandler = (r) => (r.kind === "custom-tool" ? { kind: "approve-once" } : { kind: "reject" });
const client = new CopilotClient();
await client.start();

const catalog = (await client.listModels()).map((m) => ({ id: m.id, name: m.name, multiplier: m.billing?.multiplier, tokenPrices: m.billing?.tokenPrices }));

interface Run { agent: string; model: string; run: number; apiCalls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; aiCredits: number; creditsReported: boolean; usd: number; seconds: number; toolCalls: number; modelsSeen: string[] }
const runs: Run[] = [];

for (const model of models) {
  for (const agent of agents.filter((a) => !a.orchestrator)) {
    for (let i = 1; i <= repeat; i++) {
      const session = await client.createSession({
        model: model === "default" ? undefined : model,
        tools: agent.tools,
        availableTools: ["custom:*"],
        systemMessage: { mode: "append", content: systemMessageFor(agent) },
        onPermissionRequest: allow,
      });
      const r: Run = { agent: agent.id, model, run: i, apiCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, aiCredits: 0, creditsReported: true, usd: 0, seconds: 0, toolCalls: 0, modelsSeen: [] };
      session.on((ev: any) => {
        if (ev.type === "tool.execution_start") r.toolCalls++;
        if (ev.type !== "assistant.usage") return;
        const d = ev.data;
        r.apiCalls++;
        r.inputTokens += d.inputTokens ?? 0;
        r.outputTokens += d.outputTokens ?? 0;
        r.cacheReadTokens += d.cacheReadTokens ?? 0;
        r.cacheWriteTokens += d.cacheWriteTokens ?? 0;
        if (d.copilotUsage?.totalNanoAiu === undefined) r.creditsReported = false;
        r.aiCredits += (d.copilotUsage?.totalNanoAiu ?? 0) / 1e9;
        if (d.model && !r.modelsSeen.includes(d.model)) r.modelsSeen.push(d.model);
      });
      const t0 = Date.now();
      await session.sendAndWait(agent.samplePrompts[0], 240_000);
      r.seconds = Math.round((Date.now() - t0) / 1000);
      r.usd = r.aiCredits * 0.01;
      await session.disconnect();
      runs.push(r);
      console.log(`${model.padEnd(18)} ${agent.id.padEnd(24)} calls=${r.apiCalls} tools=${r.toolCalls} in=${r.inputTokens} out=${r.outputTokens} cacheR=${r.cacheReadTokens} credits=${r.aiCredits.toFixed(3)} ($${r.usd.toFixed(4)}) ${r.seconds}s models=${r.modelsSeen.join("/")}${r.creditsReported ? "" : " [credits not reported]"}`);
    }
  }
}

writeFileSync(join(OUT, "measured-usage.json"), JSON.stringify({ measuredAt: new Date().toISOString(), creditUsd: 0.01, prompts: Object.fromEntries(agents.filter((a) => !a.orchestrator).map((a) => [a.id, a.samplePrompts[0]])), models: catalog, runs }, null, 2));
await client.stop();
console.log("wrote docs/cost/measured-usage.json");
process.exit(0);
