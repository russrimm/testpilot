import { RUNTIME_LABEL, type AgentInfo, type ChatMessage, type Deployment, type Runtime, type ToolCall, type TurnStats, type Verdict } from "./api";
import type { RunMetadata } from "../../server/runMetadata";
import { BASIS_HELP, BASIS_LABEL, VERDICT_LABEL, usdText } from "./Stats";

export interface SubmissionSnapshot {
  prompt: string;
  submittedAt: string;
  agent: { id: string; name: string };
  deployments: Deployment[];
}

/** Snapshot only selected, user-visible fields; never retain an agent/auth object. */
export function snapshotSubmission(agent: AgentInfo, deployments: Deployment[], prompt: string, submittedAt = new Date().toISOString()): SubmissionSnapshot {
  return {
    prompt, submittedAt, agent: { id: agent.id, name: agent.name },
    deployments: deployments.map((d) => ({ runtime: d.runtime, label: d.label, ref: d.ref })),
  };
}

export interface ExportResult {
  outcome?: import("./recovery").Outcome;
  attempt?: { number: number; submittedAt: string; retryOf?: string };
  text: string;
  tools: ToolCall[];
  completed: boolean;
  error?: string;
  stats?: TurnStats;
  run?: RunMetadata;
  verdict?: Verdict;
}

export interface ComparisonExport {
  submission: SubmissionSnapshot;
  columns: Partial<Record<Runtime, ExportResult>>;
  running?: boolean;
  completionObserved?: boolean;
}

const UNKNOWN_COST = { usd: null, basis: "unknown", units: "not reported", detail: "No cost statistics available." } as const;
const LIMITATIONS = "Configured models are configuration snapshots, not service-confirmed answering models. Reported models are included only when returned by the service. Missing trace does not mean no tools ran. Costs retain their individual basis and exclusions, are not a measured total or billing confirmation, and may be incomplete for partial/error runs. Accuracy checks cover only the original source check where available, not every claim or edited prompt. Answers are informational, not operational or financial advice.";
export const EXPORT_DISCLOSURE = "Downloads stay local to your browser; no public link or server storage is created. Exports include prompts, answers, errors, and available tool arguments/results, which may contain sensitive data. Review before sharing. Copy answer copies only the answer text (including partial text).";

function runRecord(run?: RunMetadata) {
  return run ? {
    agentId: run.agentId, runtime: run.runtime, target: run.target, startedAt: run.startedAt,
    configuredModel: { id: run.configuredModel.id, name: run.configuredModel.name, basis: run.configuredModel.basis },
  } : null;
}

function resultRecord(result: ExportResult, running = false) {
  const s = result.stats;
  const cost = s?.cost ? { usd: s.cost.usd, basis: s.cost.basis, units: s.cost.units, detail: s.cost.detail } : { ...UNKNOWN_COST };
  return {
    status: result.outcome ?? (result.error ? "error" : result.completed ? "complete" : running ? "in-progress" : "incomplete"),
    attempt: result.attempt ? { number: result.attempt.number, submittedAt: result.attempt.submittedAt, retryOf: result.attempt.retryOf ?? null } : null,
    answer: result.text, error: result.error ?? null,
    run: runRecord(result.run ?? s?.run),
    reportedModel: s?.model ?? null,
    stats: s ? {
      runtime: s.runtime, totalMs: s.totalMs, firstTokenMs: s.firstTokenMs, steps: s.steps,
      toolNames: [...s.toolNames], tokens: s.tokens ? { input: s.tokens.input, cached: s.tokens.cached, output: s.tokens.output } : null,
    } : null,
    cost,
    tools: result.tools.map((t) => ({ id: t.id, name: t.name, args: t.args, status: t.status, result: t.result ?? null })),
  };
}

function verdictRecord(verdict?: Verdict) {
  return verdict ? { status: verdict.status, note: verdict.note, truth: verdict.truth } : null;
}

function submissionRecord(submission: SubmissionSnapshot) {
  return {
    prompt: submission.prompt, submittedAt: submission.submittedAt, timestampBasis: "client-submission",
    agent: { id: submission.agent.id, name: submission.agent.name },
    deployments: submission.deployments.map((d) => ({ runtime: d.runtime, label: d.label, ref: d.ref })),
  };
}

/** Dynamic fences keep untrusted Markdown/code out of the export's metadata sections. */
function fence(text: string, language = "text") {
  let length = 3;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const ticks = "`".repeat(length);
  return `${ticks}${language}\n${text}\n${ticks}`;
}
const jsonFence = (value: unknown) => fence(JSON.stringify(value, null, 2), "json");

function resultMarkdown(result: ExportResult, running = false) {
  const r = resultRecord(result, running);
  return [
    `Status: ${r.status}${r.status !== "complete" && r.status !== "completed" ? " (output may be partial; success is not confirmed)" : ""}`,
    `Attempt (client timestamps; retries are not simultaneous benchmarks): ${jsonFence(r.attempt)}`,
    r.run ? `Server run start (server timestamp): ${jsonFence(r.run)}` : "Server run start: unknown\n\nConfigured model: unknown (not service-confirmed)",
    `Reported model: ${r.reportedModel ? fence(r.reportedModel) : "unknown (not returned by the service)"}`,
    `Cost: ${usdText(r.cost.usd)} (${BASIS_LABEL[r.cost.basis]})\n\n${BASIS_HELP[r.cost.basis]}\n\n${jsonFence(r.cost)}`,
    `### Answer\n\n${fence(r.answer)}`,
    ...(r.error ? [`### Error\n\n${fence(r.error)}`] : []),
    `### Available statistics\n\n${jsonFence(r.stats)}`,
    `### Available tool trace (arguments and results)\n\n${jsonFence(r.tools)}`,
  ].join("\n\n");
}

export function comparisonJson(input: ComparisonExport): string {
  return JSON.stringify({
    format: "testpilot-comparison", version: 1, disclosure: EXPORT_DISCLOSURE, limitations: LIMITATIONS,
    submission: submissionRecord(input.submission),
    completionObserved: input.completionObserved ?? null,
    results: input.submission.deployments.map((d) => ({
      runtime: d.runtime, ...resultRecord(input.columns[d.runtime] ?? { text: "", tools: [], completed: false }, input.running),
      verdict: verdictRecord(input.columns[d.runtime]?.verdict),
    })),
  }, null, 2);
}

export function comparisonMarkdown(input: ComparisonExport): string {
  return [
    "# TestPilot comparison", EXPORT_DISCLOSURE, LIMITATIONS,
    `Latest comparison stream completion marker: ${input.completionObserved === undefined ? "unknown (legacy record)" : input.completionObserved ? "observed" : "not observed; comparison may be incomplete"}. Completed individual platforms retain their own outcomes. Retries are separate attempts, not a simultaneous benchmark.`,
    "## Submitted request",
    `Client submission (client timestamp): ${fence(input.submission.submittedAt)}`,
    jsonFence(submissionRecord(input.submission)),
    `### Exact submitted prompt\n\n${fence(input.submission.prompt)}`,
    ...input.submission.deployments.map((d) => {
      const c = input.columns[d.runtime] ?? { text: "", tools: [], completed: false };
      return `## ${RUNTIME_LABEL[d.runtime]}\n\n${resultMarkdown(c, input.running)}\n\n### Source check / verdict\n\n${c.verdict ? `${VERDICT_LABEL[c.verdict.status].text}\n\n${jsonFence(verdictRecord(c.verdict))}` : "Not checked / unavailable"}`;
    }),
  ].join("\n\n") + "\n";
}

export function conversationMarkdown(messages: ChatMessage[], busy = false): string {
  return [
    "# TestPilot conversation", EXPORT_DISCLOSURE, LIMITATIONS,
    ...messages.map((m, i) => m.role === "user" ? `## User prompt\n\n${fence(m.text)}` : [
      "## Assistant",
      m.submission ? `Client submission (client timestamp): ${fence(m.submission.submittedAt)}\n\n${jsonFence(submissionRecord(m.submission))}\n\n### Exact submitted prompt\n\n${fence(m.submission.prompt)}` : "Timestamp: unknown (legacy message; no submission snapshot)",
      resultMarkdown({ ...m, completed: m.completionObserved === true }, busy && i === messages.length - 1),
      "Source check / verdict: not independently scored in direct chat.",
    ].join("\n\n")),
  ].join("\n\n") + "\n";
}
