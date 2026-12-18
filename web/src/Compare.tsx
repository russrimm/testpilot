import { useEffect, useRef, useState } from "react";
import { RUNTIME_LABEL, sseJson, type AgentInfo, type CompareMessage, type Runtime, type ToolCall, type TurnStats, type Verdict } from "./api";
import { Markdown } from "./Markdown";
import { BASIS_HELP, BASIS_LABEL, CostBadge, VerdictBadge, seconds, usdText } from "./Stats";
import type { RunMetadata } from "../../server/runMetadata";
import { comparisonJson, comparisonMarkdown, snapshotSubmission, type ComparisonExport, type SubmissionSnapshot } from "./exports";
import { CopyAnswer, ExportControls } from "./ExportControls";

interface Column {
  status: "waiting" | "running" | "done";
  text: string;
  tools: ToolCall[];
  stats?: TurnStats;
  verdict?: Verdict;
  error?: string;
  run?: RunMetadata;
}

const blank = (): Column => ({ status: "waiting", text: "", tools: [] });

/** What each platform does, as built and observed in this project. */
const MATRIX: { row: string; cells: Record<Runtime, string> }[] = [
  { row: "Runs on", cells: { sdk: "GitHub Copilot runtime, inside this app", studio: "Copilot Studio, standard harness", "studio-gh": "Copilot Studio, GitHub Copilot harness", foundry: "Foundry managed Copilot harness (Prompt agent)" } },
  { row: "How it gets live data here", cells: { sdk: "Typed tools that call each API directly", studio: "The same typed tools through MCP; web search and optional code execution", "studio-gh": "The same typed tools through MCP; web search, browsing and bash", foundry: "Calls APIs with web and, on agents configured for it, shell" } },
  { row: "Steps shown by this app", cells: { sdk: "Emitted tool names, arguments and completion status", studio: "No tool trace exposed by this activity adapter; not evidence of no tools", "studio-gh": "No tool trace exposed by this activity adapter; not evidence of no tools", foundry: "Returned tool calls and completion status, including shell command arguments when present" } },
  { row: "Usage the service reports", cells: { sdk: "AI credits per turn", studio: "None in the activity stream", "studio-gh": "None in the activity stream", foundry: "Token counts per response" } },
  { row: "How it is authored", cells: { sdk: "TypeScript code", studio: "Topics and generative answers", "studio-gh": "Natural-language instructions; skills, memory and connected agents supported", foundry: "azure.yaml with azd" } },
  { row: "Model", cells: { sdk: "Saved per-agent choice or Copilot default", studio: "Configured on the deployed agent; not reported in replies", "studio-gh": "Configured on the deployed agent; not reported in replies", foundry: "Configured deployment; answering model reported when returned by the service" } },
  { row: "Sign-in", cells: { sdk: "GitHub", studio: "Microsoft Entra (Power Platform API)", "studio-gh": "Microsoft Entra (Power Platform API)", foundry: "Azure (Entra) via the Azure CLI" } },
  { row: "Where users reach it", cells: { sdk: "This app", studio: "Teams, Microsoft 365 and web channels", "studio-gh": "Teams, Microsoft 365 and web channels", foundry: "Its Foundry agent endpoint" } },
];

export function Compare({ agents, studioReady, hidden = false }: { agents: AgentInfo[]; studioReady: boolean; hidden?: boolean }) {
  const candidates = agents.filter((a) => a.deployments.length > 1);
  const [agentId, setAgentId] = useState<string>("");
  const [questions, setQuestions] = useState<string[]>([]);
  const [defaultQuestions, setDefaultQuestions] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const [cols, setCols] = useState<Partial<Record<Runtime, Column>>>({});
  const [running, setRunning] = useState(false);
  const [ranAt, setRanAt] = useState<string>("");
  const [submission, setSubmission] = useState<SubmissionSnapshot>();
  const abort = useRef<AbortController | null>(null);

  const agent = candidates.find((a) => a.id === agentId);
  const prompt = questions.join("\n\n");
  const defaultQuestion = defaultQuestions.join("\n\n");

  useEffect(() => {
    if (!agentId && candidates.length) setAgentId((candidates.find((a) => a.id === "seismicity-monitor") ?? candidates[0]).id);
  }, [candidates, agentId]);

  useEffect(() => {
    if (!agentId) return;
    setCols({});
    setSubmission(undefined);
    setQuestions([]);
    const ac = new AbortController();
    fetch(`/api/compare/case?agentId=${encodeURIComponent(agentId)}`, { signal: ac.signal })
      .then((r) => r.json())
      .then((c: { questions: string[]; checked: boolean }) => {
        if (ac.signal.aborted) return;
        setQuestions(c.questions);
        setDefaultQuestions(c.questions);
        setChecked(c.checked);
      })
      .catch(() => {});
    return () => ac.abort();
  }, [agentId]);

  const patch = (rt: Runtime, fn: (c: Column) => Column) => setCols((prev) => ({ ...prev, [rt]: fn(prev[rt] ?? blank()) }));

  const run = async (prompt: string) => {
    if (!agent || abort.current || !prompt.trim()) return;
    setRunning(true);
    setSubmission(snapshotSubmission(agent, agent.deployments, prompt));
    setRanAt(new Date().toLocaleTimeString("en-US"));
    setCols(Object.fromEntries(agent.deployments.map((d) => [d.runtime, { ...blank(), status: "running" as const }])));
    const ac = new AbortController();
    abort.current = ac;
    try {
      for await (const m of sseJson<CompareMessage>("/api/compare/run", { agentId: agent.id, prompt }, ac.signal)) {
        if ("done" in m) break;
        if ("event" in m) {
          const e = m.event;
          if (e.type === "run_started") patch(m.runtime, (c) => ({ ...c, run: e.run }));
          else if (e.type === "delta") patch(m.runtime, (c) => ({ ...c, text: c.text + e.text }));
          else if (e.type === "tool_start") patch(m.runtime, (c) => ({ ...c, tools: [...c.tools, { id: e.id, name: e.name, args: e.args, status: "running" }] }));
          else if (e.type === "tool_end") patch(m.runtime, (c) => ({ ...c, tools: c.tools.map((t) => (t.id === e.id ? { ...t, status: e.success ? "ok" : "error", result: e.result } : t)) }));
          else if (e.type === "error") patch(m.runtime, (c) => ({ ...c, error: e.message }));
        } else {
          patch(m.runtime, (c) => ({ ...c, status: "done", run: m.result.stats.run ?? c.run, stats: m.result.stats, verdict: m.result.verdict, text: m.result.answer || c.text, error: m.result.error ?? c.error }));
        }
      }
    } catch (e) {
      if (!ac.signal.aborted) {
        const error = e instanceof Error ? e.message : String(e);
        setCols((prev) => Object.fromEntries(Object.entries(prev).map(([rt, c]) => [rt, c.status === "done" ? c : { ...c, error }])));
      }
    } finally {
      abort.current = null;
      setRunning(false);
    }
  };

  const done = agent ? agent.deployments.filter((d) => cols[d.runtime]?.stats) : [];
  const priced = done.map((d) => cols[d.runtime]!.stats!.cost);
  const known = priced.map((c) => c.usd).filter((n): n is number => n !== null);
  const exportInput: ComparisonExport | undefined = submission ? {
    submission, running,
    columns: Object.fromEntries(Object.entries(cols).map(([rt, c]) => [rt, { ...c, completed: c.status === "done" }])),
  } : undefined;

  return (
    <div className="compare" hidden={hidden}>
      <div className="compare-head">
        <h2>Compare the same agent across platforms</h2>
        <p className="muted">Ask one question or all questions across every deployment of an agent at the same moment. Each question is editable. Asking all sends the questions together as one complete prompt. Each reply is timed, its steps are listed, its cost is labeled by how it was obtained, and (where available) the original source check is scored.</p>
        <div className="chips">
          {candidates.map((a) => (
            <button key={a.id} className={`pick ${a.id === agentId ? "active" : ""}`} onClick={() => setAgentId(a.id)} disabled={running}>{a.icon} {a.name}</button>
          ))}
        </div>
        {agent && (
          <form onSubmit={(e) => { e.preventDefault(); void run(prompt); }} className="compare-form">
            {questions.map((question, i) => (
              <div className="compare-question" key={i}>
                <label htmlFor={`compare-question-${i}`}>Question {i + 1}{i === 0 ? " (original)" : ""}</label>
                <textarea id={`compare-question-${i}`} value={question} onChange={(e) => setQuestions((prev) => prev.map((q, index) => index === i ? e.target.value : q))} rows={3} disabled={running} />
                <div className="compare-actions">
                  <button type="button" disabled={running || !question.trim()} onClick={() => void run(question)}>Ask question {i + 1}</button>
                </div>
              </div>
            ))}
            <p className="muted small">Each Ask button sends only that field's text to all {agent.deployments.length} platforms. Questions run independently; replace references to earlier questions if needed.</p>
            <div className="compare-actions">
              <button type="submit" disabled={running || !prompt.trim()}>{running ? "Asking…" : `Ask all ${questions.length} questions`}</button>
              {running && <button type="button" onClick={() => abort.current?.abort()}>Stop</button>}
              {prompt !== defaultQuestion && <button type="button" onClick={() => setQuestions(defaultQuestions)} disabled={running}>Use the default prompt</button>}
            </div>
            <p className="muted small">{checked ? "Only the unchanged original question is accuracy-checked, when asked alone or as part of the unchanged default prompt. Added questions and edited prompts are not independently validated." : "No independent accuracy check is defined for this agent; time, steps and cost are still compared."}{!studioReady && " Studio sign-in has not been established. Review Platform readiness before sending a billable comparison."}</p>
          </form>
        )}
      </div>

      <ExportControls kind="comparison" disabled={!exportInput} markdown={() => comparisonMarkdown(exportInput!)} json={() => comparisonJson(exportInput!)} />

      {agent && Object.keys(cols).length > 0 && (
        <>
          <div className="columns" style={{ gridTemplateColumns: `repeat(${agent.deployments.length}, minmax(0, 1fr))` }}>
            {agent.deployments.map((d) => {
              const c = cols[d.runtime] ?? blank();
              return (
                <section key={d.runtime} className="col" aria-label={RUNTIME_LABEL[d.runtime]}>
                  <header>
                    <span className={`runtime-tag ${d.runtime} on`}>{RUNTIME_LABEL[d.runtime]}</span>
                    {c.verdict && <VerdictBadge verdict={c.verdict} />}
                  </header>
                  <div className="muted small">{d.ref ?? "in-process session"}</div>
                  <RunModel run={c.run} />
                  {c.stats?.model && <div className="muted small" title="Reported by the service in its response, so this is the model that actually answered.">Served by {c.stats.model}</div>}
                  {c.status === "running" && <div className="thinking">working…</div>}
                  {c.error && <div className="error">⚠ {c.error}</div>}
                  {c.tools.length > 0 && (
                    <details className="trace-box">
                      <summary>{c.tools.length} tool {c.tools.length === 1 ? "call" : "calls"}</summary>
                      {c.tools.map((t) => (
                        <details key={t.id} className={t.status}>
                          <summary>{t.status === "ok" ? "✅" : t.status === "error" ? "❌" : "⏳"} <code>{t.name}</code></summary>
                          <pre>{JSON.stringify(t.args, null, 2).slice(0, 1200)}</pre>
                        </details>
                      ))}
                    </details>
                  )}
                  {c.text && <div className="answer"><Markdown text={c.text} /></div>}
                  <CopyAnswer text={c.text} partial={c.status !== "done" || !!c.error} />
                  {c.verdict && <p className="small verdict-note"><strong>{c.verdict.note}</strong>{c.verdict.truth && <><br />Source: {c.verdict.truth}</>}</p>}
                </section>
              );
            })}
          </div>

          {done.length > 0 && (
            <section className="panel">
              <h3>Scorecard <span className="muted">(asked at {ranAt})</span></h3>
              <table>
                <thead><tr><th>Platform</th><th>Model</th><th>Answer</th><th>Total time</th><th>Steps</th><th>Cost per turn</th><th>Per 1,000 turns</th><th>What was counted</th></tr></thead>
                <tbody>
                  {agent.deployments.map((d) => {
                    const c = cols[d.runtime];
                    if (!c?.stats) return <tr key={d.runtime}><td><span className={`runtime-tag ${d.runtime} on`}>{RUNTIME_LABEL[d.runtime]}</span></td><td colSpan={7} className="muted">{c?.error ?? "waiting"}</td></tr>;
                    const s = c.stats;
                    return (
                      <tr key={d.runtime}>
                        <td><span className={`runtime-tag ${d.runtime} on`}>{RUNTIME_LABEL[d.runtime]}</span></td>
                        <td>{s.model ? <>{s.model}<div className="muted small">reported by the service</div></> : <RunModel run={c.run} />}</td>
                        <td>{c.verdict ? <VerdictBadge verdict={c.verdict} /> : "–"}</td>
                        <td>{seconds(s.totalMs)}</td>
                        <td>{s.steps ? `${s.steps} (${[...new Set(s.toolNames)].join(", ")})` : "none shown"}</td>
                        <td><CostBadge cost={s.cost} /></td>
                        <td>{s.cost.usd === null ? "unknown" : `$${(s.cost.usd * 1000).toFixed(2)}`}<div className="muted small">{BASIS_LABEL[s.cost.basis].toLowerCase()}</div></td>
                        <td className="muted small">{s.cost.units}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="legend small">
                {(Object.keys(BASIS_LABEL) as (keyof typeof BASIS_LABEL)[]).map((b) => <span key={b}><span className={`basis ${b}`}>{BASIS_LABEL[b]}</span> {BASIS_HELP[b]}</span>)}
              </div>
              <p className="muted small">The four figures are in different currencies: GitHub AI credits, Copilot Studio Copilot Credits and Azure model tokens are billed by different meters, so they appear here converted at published rates and are comparable only as rough orders of magnitude.{priced.some((c) => c.basis !== "measured") && " Only the Copilot SDK figure is the service's own measurement."}{known.length > 0 && ` Cheapest priced turn: ${usdText(Math.min(...known))}.`}</p>
            </section>
          )}
        </>
      )}

      <details className="panel matrix">
        <summary><h3>What differs between the platforms</h3></summary>
        <table>
          <thead><tr><th></th>{(Object.keys(RUNTIME_LABEL) as Runtime[]).map((r) => <th key={r}><span className={`runtime-tag ${r} on`}>{RUNTIME_LABEL[r]}</span></th>)}</tr></thead>
          <tbody>
            {MATRIX.map((m) => (
              <tr key={m.row}><th scope="row">{m.row}</th>{(Object.keys(RUNTIME_LABEL) as Runtime[]).map((r) => <td key={r}>{m.cells[r]}</td>)}</tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">As built and observed in this project (see docs/platform-comparison.md). Platform capabilities beyond this build, such as Copilot Studio skills and memory, are listed in Microsoft's documentation.</p>
      </details>
    </div>
  );
}

function RunModel({ run }: { run?: RunMetadata }) {
  const model = run?.configuredModel;
  return <div className="model-line" title={run ? `Captured at ${run.startedAt}. Cloud configuration may use the existing one-minute model cache.` : undefined}><span className="model-label">Model</span> {model?.name ?? "Unknown"}<div className="muted small">{model?.basis === "configured" ? "configuration snapshot, not service-confirmed" : model?.basis === "platform-default" ? "platform default at run start, answering model unconfirmed" : "configuration unknown at run start"}</div></div>;
}
