import { type Cost, type CostBasis, type TurnStats, type Verdict } from "./api";

export const BASIS_LABEL: Record<CostBasis, string> = { measured: "Measured", calculated: "Calculated", estimated: "Estimated", unknown: "Unknown" };

export const BASIS_HELP: Record<CostBasis, string> = {
  measured: "Reported by the service for this exact turn.",
  calculated: "Usage reported by the service (tokens) multiplied by a published list price.",
  estimated: "A published rate-card cost applied to something the service does not report. Not a bill.",
  unknown: "The service reports no usage and no per-turn rate was verified.",
};

export const usdText = (n: number | null) => (n === null ? "unknown" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`);

/** A cost figure that always carries its basis in words, never color alone. */
export function CostBadge({ cost }: { cost: Cost }) {
  return (
    <span className="cost" title={`${BASIS_HELP[cost.basis]} ${cost.detail}`}>
      <strong>{usdText(cost.usd)}</strong> <span className={`basis ${cost.basis}`}>{BASIS_LABEL[cost.basis]}</span>
    </span>
  );
}

export const seconds = (ms: number | null) => (ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`);

/** One line under a reply: time, steps and cost. */
export function StatsLine({ stats }: { stats: TurnStats }) {
  return (
    <div className="stats-line" aria-label="Reply statistics">
      <span>{seconds(stats.totalMs)}</span>
      <span>{stats.steps ? `${stats.steps} tool ${stats.steps === 1 ? "call" : "calls"}` : "no tool steps shown"}</span>
      {stats.tokens && <span>{stats.tokens.input.toLocaleString("en-US")} in / {stats.tokens.output.toLocaleString("en-US")} out tokens</span>}
      <CostBadge cost={stats.cost} />
      <span className="muted">{stats.cost.units}</span>
    </div>
  );
}

export const VERDICT_LABEL: Record<Verdict["status"], { icon: string; text: string }> = {
  correct: { icon: "✔", text: "Correct" },
  partial: { icon: "◐", text: "Partly right" },
  wrong: { icon: "✖", text: "Wrong" },
  declined: { icon: "○", text: "Declined to guess" },
  unchecked: { icon: "–", text: "Not checked" },
};

export function VerdictBadge({ verdict }: { verdict: Verdict }) {
  const v = VERDICT_LABEL[verdict.status];
  return <span className={`verdict ${verdict.status}`} title={verdict.note}>{v.icon} {v.text}</span>;
}
