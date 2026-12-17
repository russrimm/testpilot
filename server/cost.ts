import type { RuntimeKind } from "./deployments.js";
import { HARNESS_MODEL } from "./harness.js";
import type { RunMetadata } from "./runMetadata.js";

/**
 * How a cost figure was obtained. Shown next to every number so an estimate is never mistaken for a bill.
 * - measured:   reported by the service for this exact turn
 * - calculated: measured usage (tokens) multiplied by a published list price
 * - estimated:  published rate-card unit cost applied to a count the service does not report
 * - unknown:    the service reports nothing and no rate was verified
 */
export type CostBasis = "measured" | "calculated" | "estimated" | "unknown";

export interface Cost {
  usd: number | null;
  basis: CostBasis;
  /** What was counted, for example "3.12 GitHub AI credits". */
  units: string;
  /** Where the number comes from and what it leaves out. */
  detail: string;
}

export interface TurnStats {
  runtime: RuntimeKind;
  totalMs: number;
  firstTokenMs: number | null;
  /** Tool calls (SDK, Foundry) or 0 where the platform does not expose steps. */
  steps: number;
  toolNames: string[];
  tokens: { input: number; cached: number; output: number } | null;
  cost: Cost;
  /** The model that served this turn, when the platform reports it (Foundry does; Copilot Studio does not). */
  model?: string;
  run?: RunMetadata;
}

/** Published prices, so the arithmetic can be audited. Update with the retrieval date when they change. */
export const PRICES = {
  /** 1 GitHub AI credit = $0.01 (GitHub Copilot usage-based billing). */
  githubCreditUsd: 0.01,
  /** Copilot Studio pay-as-you-go. The 25,000-credit pack is $200, or $0.008 per credit, when fully used. */
  studioCreditUsd: 0.01,
  /** Copilot Studio rate card: one generative answer. */
  studioGenerativeAnswerCredits: 2,
  /** Copilot Studio rate card: one agent action (a tool call such as an MCP tool). */
  studioAgentActionCredits: 5,
  /**
   * Azure OpenAI Global Standard, eastus, per 1M tokens (Azure Retail Prices API, retrieved 2026-11-11). Only models whose
   * input, cached-input and output prices were all confirmed are listed; any other model gets no dollar figure.
   */
  foundryModels: {
    "gpt-5.4-mini": { inputPerM: 0.75, cachedInputPerM: 0.075, outputPerM: 4.5 },
  } as Record<string, { inputPerM: number; cachedInputPerM: number; outputPerM: number }>,
  /** The default Foundry model, used when a response does not name one. */
  foundryDefaultModel: HARNESS_MODEL,
};

/** "gpt-5.4-mini-2026-03-17" and "gpt-5.4-mini" are the same price entry. */
export const baseModel = (model: string) => model.replace(/-\d{4}-\d{2}-\d{2}$/, "");

export interface UsageSnapshot {
  aiCredits: number;
  creditsReported: boolean;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  ok: boolean;
}

export function costFor(runtime: RuntimeKind, u: UsageSnapshot, opts: { orchestrator?: boolean; model?: string } = {}): Cost {
  const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
  if (runtime === "sdk") {
    if (!u.creditsReported && u.aiCredits === 0) return { usd: null, basis: "unknown", units: "no usage reported", detail: "The Copilot SDK did not report credits for this turn." };
    return {
      usd: round(u.aiCredits * PRICES.githubCreditUsd),
      basis: "measured",
      units: `${u.aiCredits.toFixed(2)} GitHub AI credits`,
      detail: `Server-reported credits for this turn at $${PRICES.githubCreditUsd} each.${opts.orchestrator ? " Excludes the specialist sessions this agent delegated to; they are billed as their own turns (see Monitoring)." : ""}`,
    };
  }
  if (runtime === "foundry") {
    if (!u.inputTokens && !u.cacheReadTokens && !u.outputTokens) return { usd: null, basis: "unknown", units: "no usage reported", detail: "The response carried no token usage." };
    const model = baseModel(opts.model ?? PRICES.foundryDefaultModel);
    const p = PRICES.foundryModels[model];
    const units = `${(u.inputTokens + u.cacheReadTokens).toLocaleString("en-US")} in (${u.cacheReadTokens.toLocaleString("en-US")} cached) / ${u.outputTokens.toLocaleString("en-US")} out tokens`;
    if (!p) return { usd: null, basis: "unknown", units, detail: `Token usage was reported, but this app has no confirmed list price for ${model}, so no dollar figure is shown. Look up its Global Standard price and multiply.` };
    const usd = (u.inputTokens * p.inputPerM + u.cacheReadTokens * p.cachedInputPerM + u.outputTokens * p.outputPerM) / 1e6;
    return {
      usd: round(usd),
      basis: "calculated",
      units,
      detail: `Token usage from the response multiplied by ${model} Global Standard list prices ($${p.inputPerM} in, $${p.cachedInputPerM} cached in, $${p.outputPerM} out per 1M tokens, eastus). Excludes any charge for the harness sandbox, which the service does not report.`,
    };
  }
  if (runtime === "studio") {
    if (!u.ok) return { usd: 0, basis: "estimated", units: "0 Copilot Credits", detail: "The turn failed, so no generative answer was billed." };
    const credits = PRICES.studioGenerativeAnswerCredits;
    return {
      usd: round(credits * PRICES.studioCreditUsd),
      basis: "estimated",
      units: `${credits} Copilot Credits (rate card)`,
      detail: `The Studio activity stream carries no usage, so this applies the published rate of ${credits} credits per generative answer at $${PRICES.studioCreditUsd} per credit (pay-as-you-go). It is a floor: each tool call (agent action, for example an MCP tool) adds ${PRICES.studioAgentActionCredits} credits and the stream does not report tool calls. The real charge appears only in the Power Platform admin center.`,
    };
  }
  return {
    usd: null,
    basis: "unknown",
    units: "usage-based Copilot Credits",
    detail: "Agents on the GitHub Copilot harness bill by usage in Copilot Credits, but the activity stream reports none and no per-turn rate was verified. Check the Power Platform admin center billing and capacity pages.",
  };
}
