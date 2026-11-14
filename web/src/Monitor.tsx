import { useCallback, useEffect, useState } from "react";
import type { Metrics } from "../../server/telemetry";
import { RUNTIME_LABEL } from "./api";
import { SourceLatency } from "./SourceLatency";

type Win = "15m" | "1h" | "24h" | "7d";
const WINDOWS: { id: Win; label: string }[] = [
  { id: "15m", label: "15 min" },
  { id: "1h", label: "1 hour" },
  { id: "24h", label: "24 hours" },
  { id: "7d", label: "7 days" },
];

const ms = (n: number) => (n >= 60_000 ? `${(n / 60_000).toFixed(1)} min` : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
const ago = (t: number | null, now: number) => {
  if (t === null) return "never";
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86_400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86_400)}d ago`;
};
const num = (n: number) => n.toLocaleString("en-US");
const usd = (n: number) => `$${n < 1 ? n.toFixed(4) : n.toFixed(2)}`;
const clock = (t: number, windowMs: number) =>
  new Date(t).toLocaleString("en-US", windowMs > 86_400_000 ? { month: "short", day: "numeric", hour: "numeric" } : { hour: "numeric", minute: "2-digit" });

type Tone = "good" | "warn" | "bad" | "idle";
const TONE_ICON: Record<Tone, string> = { good: "●", warn: "▲", bad: "■", idle: "○" };

function Status({ tone, label }: { tone: Tone; label: string }) {
  return <span className={`status ${tone}`}><span aria-hidden="true">{TONE_ICON[tone]}</span> {label}</span>;
}

const sourceTone = (s: string): Tone => (s === "up" ? "good" : s === "degraded" ? "warn" : s === "down" ? "bad" : "idle");
const agentTone = (s: string): Tone => (s === "healthy" ? "good" : s === "warning" ? "warn" : s === "critical" ? "bad" : "idle");

function Ring({ value, label }: { value: number | null; label: string }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  const tone: Tone = value === null ? "idle" : value >= 95 ? "good" : value >= 80 ? "warn" : "bad";
  return (
    <svg className={`ring ${tone}`} viewBox="0 0 80 80" role="img" aria-label={`${label}: ${value === null ? "no data" : value + "%"}`}>
      <circle cx="40" cy="40" r={r} className="track" />
      {value !== null && <circle cx="40" cy="40" r={r} className="arc" strokeDasharray={`${(value / 100) * c} ${c}`} transform="rotate(-90 40 40)" />}
      <text x="40" y="45" textAnchor="middle">{value === null ? "n/a" : `${value}%`}</text>
    </svg>
  );
}

function Sparkline({ values, width = 120, height = 28, title, markMissing = false }: { values: (number | null)[]; width?: number; height?: number; title: string; markMissing?: boolean }) {
  const nums = values.filter((v): v is number => v !== null);
  if (nums.length === 0) return <span className="muted">no data</span>;
  const max = Math.max(...nums, 1);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const y = (v: number) => height - 3 - (v / max) * (height - 6);
  const segs: string[] = [];
  let cur: string[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (cur.length) segs.push(cur.join(" "));
      cur = [];
    } else cur.push(`${(i * step).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (cur.length) segs.push(cur.join(" "));
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title}>
      <title>{title}</title>
      {segs.map((s, i) => <polyline key={i} points={s} />)}
      {markMissing && values.map((v, i) => v === null && <circle key={i} cx={i * step} cy={height - 4} r="2.5" className="miss" />)}
    </svg>
  );
}

function StackedBars({ series, windowMs }: { series: Metrics["series"]; windowMs: number }) {
  const W = 640, H = 150, pad = 22;
  const max = Math.max(1, ...series.map((b) => b.ok + b.error + b.aborted));
  const bw = (W - pad) / series.length;
  const h = (v: number) => (v / max) * (H - pad - 8);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Turns over time by outcome">
      {[0, 0.5, 1].map((f) => <line key={f} x1={pad} x2={W} y1={H - pad - f * (H - pad - 8)} y2={H - pad - f * (H - pad - 8)} className="grid" />)}
      <text x="0" y={H - pad + 4} className="axis">0</text>
      <text x="0" y={14} className="axis">{max}</text>
      {series.map((b, i) => {
        const x = pad + i * bw + 1;
        const base = H - pad;
        const okH = h(b.ok), errH = h(b.error), abH = h(b.aborted);
        return (
          <g key={b.t}>
            <title>{`${clock(b.t, windowMs)}: ${b.ok} ok, ${b.error} failed, ${b.aborted} aborted`}</title>
            <rect x={x} y={base - okH} width={bw - 2} height={okH} className="b-ok" />
            <rect x={x} y={base - okH - errH} width={bw - 2} height={errH} className="b-err" />
            <rect x={x} y={base - okH - errH - abH} width={bw - 2} height={abH} className="b-ab" />
          </g>
        );
      })}
      <text x={pad} y={H - 6} className="axis">{clock(series[0].t, windowMs)}</text>
      <text x={W} y={H - 6} textAnchor="end" className="axis">{clock(series[series.length - 1].t, windowMs)}</text>
    </svg>
  );
}

function Tile({ label, value, sub, tone = "idle", children }: { label: string; value: string; sub?: string; tone?: Tone; children?: React.ReactNode }) {
  return (
    <div className={`tile ${tone}`}>
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
      {sub && <div className="tile-sub">{sub}</div>}
      {children}
    </div>
  );
}

function Bar({ value, max, tone }: { value: number; max: number; tone?: Tone }) {
  return <span className="hbar" aria-hidden="true"><span className={`fill ${tone ?? "good"}`} style={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} /></span>;
}

export function Monitor() {
  const [win, setWin] = useState<Win>("1h");
  const [m, setM] = useState<Metrics | null>(null);
  const [err, setErr] = useState("");
  const [live, setLive] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/metrics?window=${win}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setM(await res.json());
      setErr("");
    } catch (e) {
      setErr(`Cannot reach the TestPilot server (${(e as Error).message}). Make sure \`npm start\` is running.`);
    }
  }, [win]);

  useEffect(() => {
    void load();
    if (!live) return;
    const id = setInterval(() => void load(), 5000);
    return () => clearInterval(id);
  }, [load, live]);

  if (!m) return <div className="mon"><div className="empty">{err || "Loading metrics…"}</div></div>;
  const t = m.totals;
  const now = m.generatedAt;
  const maxTurns = Math.max(1, ...m.agents.map((a) => a.turns));
  const maxCredits = Math.max(0.001, ...m.agents.map((a) => a.credits));
  const healthTone: Tone = m.health === "healthy" ? "good" : m.health === "degraded" ? "warn" : m.health === "critical" ? "bad" : "idle";
  const healthText = { healthy: "All systems healthy", degraded: "Degraded", critical: "Critical", idle: "No activity yet" }[m.health];
  const studio = m.runtimes.find((r) => r.runtime === "studio")!;
  const sdk = m.runtimes.find((r) => r.runtime === "sdk")!;

  return (
    <div className="mon">
      {err && <div className="banner bad">⚠ {err}</div>}
      <div className="mon-bar">
        <div className="segmented" role="group" aria-label="Time window">
          {WINDOWS.map((w) => <button key={w.id} className={win === w.id ? "active" : ""} onClick={() => setWin(w.id)}>{w.label}</button>)}
        </div>
        <label className="live"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Live (5 s)</label>
        <span className="muted">updated {ago(now, Date.now())} · history kept {m.retentionDays} days · <a href="/metrics" target="_blank" rel="noreferrer">Prometheus /metrics</a></span>
      </div>

      <section className={`health ${healthTone}`}>
        <div className="health-main">
          <span className="health-icon" aria-hidden="true">{TONE_ICON[healthTone]}</span>
          <div>
            <h2>{healthText}</h2>
            <p>{m.alerts.length ? `${m.alerts.length} active alert${m.alerts.length > 1 ? "s" : ""}` : m.health === "idle" ? "Chat with an agent (or run `npm run smoke`) to see activity here." : "No active alerts. Thresholds are listed in docs/monitoring.md."}</p>
          </div>
        </div>
        {m.alerts.length > 0 && (
          <ul className="alerts">
            {m.alerts.map((a, i) => (
              <li key={i} className={a.level}><span aria-hidden="true">{a.level === "critical" ? "■" : "▲"}</span> <strong>{a.title}.</strong> {a.detail}</li>
            ))}
          </ul>
        )}
      </section>

      <div className="tiles">
        <Tile label="Turns" value={num(t.turns)} sub={`${num(t.ok)} ok · ${num(t.errors)} failed · ${num(t.aborted)} aborted`} tone={t.turns ? "good" : "idle"} />
        <div className="tile"><div className="tile-label">Success rate</div><Ring value={t.successRate} label="Success rate" /></div>
        <Tile label="Latency p50 / p95" value={t.turns ? `${ms(t.p50Ms)} / ${ms(t.p95Ms)}` : "n/a"} sub={t.turns ? `p99 ${ms(t.p99Ms)} · first token ${ms(t.avgFirstTokenMs)}` : undefined} tone={!t.turns ? "idle" : t.p95Ms > 120_000 ? "bad" : t.p95Ms > 60_000 ? "warn" : "good"}>
          <Sparkline values={m.series.map((b) => (b.p95Ms ? b.p95Ms : null))} title="p95 latency per interval" />
        </Tile>
        <Tile label="Tool calls" value={num(t.toolCalls)} sub={t.toolErrorRate === null ? "none yet" : `${t.toolErrorRate}% errors (${t.toolErrors})`} tone={t.toolErrorRate === null ? "idle" : t.toolErrorRate >= 25 ? "bad" : t.toolErrorRate >= 10 ? "warn" : "good"} />
        <Tile label="AI credits (SDK)" value={t.aiCredits.toFixed(2)} sub={`${usd(t.usd)} · ${t.avgCreditsPerTurn ?? "n/a"} per turn`} tone={t.turns ? "good" : "idle"}>
          <Sparkline values={m.series.map((b) => b.credits)} title="AI credits per interval" />
        </Tile>
        <Tile label="Tokens (SDK)" value={num(t.inputTokens + t.outputTokens)} sub={`${num(t.inputTokens)} in · ${num(t.outputTokens)} out · ${num(t.cacheReadTokens)} cached`} tone="idle" />
        <Tile label="In flight now" value={String(t.active)} sub={t.active ? "agents are working" : "idle"} tone={t.active ? "warn" : "idle"} />
      </div>

      <div className="grid2">
        <section className="panel">
          <h3>Turns over time</h3>
          <StackedBars series={m.series} windowMs={m.windowMs} />
          <div className="legend"><span className="sw ok" /> ok <span className="sw err" /> failed <span className="sw ab" /> aborted</div>
        </section>

        <section className="panel data-sources-panel">
          <h3>Data Sources</h3>
          <SourceLatency />
          <p className="muted">Live measurements below · health probes every 2 min · trend sparklines show measured history</p>
          <div className="source-table-scroll" role="region" aria-label="Live data-source measurements" tabIndex={0}>
          <table aria-label="Live data-source measurements">
            <thead><tr><th>Source</th><th>Status</th><th>Latency</th><th>Uptime</th><th>Trend</th><th>Agent calls</th></tr></thead>
            <tbody>
              {m.upstream.map((u) => (
                <tr key={u.id}>
                  <td><strong>{u.label}</strong><div className="muted">{u.host}</div></td>
                  <td><Status tone={sourceTone(u.status)} label={u.status} />{u.note && <div className="muted">{u.note}</div>}</td>
                  <td>{u.lastMs === null ? "n/a" : ms(u.lastMs)}<div className="muted">avg {u.probeAvgMs ? ms(u.probeAvgMs) : "n/a"}</div></td>
                  <td>{u.uptimePct === null ? "n/a" : `${u.uptimePct}%`}</td>
                  <td><Sparkline values={u.history} width={90} title={`${u.label} probe latency (red dots are failed probes)`} markMissing /></td>
                  <td>{u.agentCalls}{u.agentCallErrors > 0 && <span className="bad-text"> ({u.agentCallErrors} failed)</span>}{u.agentCalls > 0 && <div className="muted">p95 {ms(u.agentCallP95Ms)}</div>}</td>
                </tr>
              ))}
              <tr>
                <td><strong>Copilot SDK</strong><div className="muted">GitHub Copilot runtime</div></td>
                <td>{m.copilot ? <Status tone={m.copilot.ok ? "good" : "bad"} label={m.copilot.ok ? "up" : "down"} /> : <Status tone="idle" label="unknown" />}<div className="muted">{m.copilot?.detail}</div></td>
                <td colSpan={4} className="muted">checked {ago(m.copilot?.ts ?? null, now)}</td>
              </tr>
            </tbody>
          </table>
          </div>
          {m.upstream.filter((u) => u.remaining !== null && u.limit !== null).map((u) => (
            <div key={u.id} className="quota">
              <span>{u.label} rate limit this hour</span>
              <Bar value={u.remaining as number} max={u.limit as number} tone={(u.remaining as number) <= 5 ? "bad" : (u.remaining as number) <= (u.limit as number) * 0.1 ? "warn" : "good"} />
              <strong>{u.remaining} / {u.limit}</strong>
            </div>
          ))}
        </section>
      </div>

      <section className="panel">
        <h3>Agents</h3>
        <table>
          <thead><tr><th>Agent</th><th>Health</th><th>Turns</th><th>Success</th><th>p50</th><th>p95</th><th>Tools / turn</th><th>AI credits</th><th>Cost</th><th>Last turn</th></tr></thead>
          <tbody>
            {m.agents.map((a) => (
              <tr key={a.agentId}>
                <td><span aria-hidden="true">{a.icon}</span> <strong>{a.name}</strong></td>
                <td><Status tone={agentTone(a.status)} label={a.status === "idle" ? "no turns" : a.status} /></td>
                <td><div className="cell-bar">{a.turns}<Bar value={a.turns} max={maxTurns} /></div>{a.studioTurns > 0 && <div className="muted">{a.studioTurns} Studio</div>}</td>
                <td>{a.successRate === null ? "n/a" : `${a.successRate}%`}{a.errors > 0 && <span className="bad-text"> ({a.errors} failed)</span>}</td>
                <td>{a.turns ? ms(a.p50Ms) : "n/a"}</td>
                <td>{a.turns ? ms(a.p95Ms) : "n/a"}</td>
                <td>{a.turns ? a.avgToolCalls : "n/a"}</td>
                <td><div className="cell-bar">{a.sdkTurns ? a.credits.toFixed(2) : "n/a"}<Bar value={a.credits} max={maxCredits} tone="warn" /></div></td>
                <td>{a.sdkTurns ? usd(a.usd) : "n/a"}{a.avgCreditsPerTurn !== null && <div className="muted">{a.avgCreditsPerTurn} credits/turn</div>}</td>
                <td>{ago(a.lastTurnAt, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="grid2">
        <section className="panel">
          <h3>Tools</h3>
          {m.tools.length === 0 ? <p className="muted">No tool calls in this window.</p> : (
            <table>
              <thead><tr><th>Tool</th><th>Calls</th><th>Errors</th><th>Avg</th><th>p95</th></tr></thead>
              <tbody>
                {m.tools.map((x) => (
                  <tr key={x.name}>
                    <td><code>{x.name}</code></td>
                    <td>{x.calls}</td>
                    <td><Status tone={x.errorRate >= 25 ? "bad" : x.errorRate > 0 ? "warn" : "good"} label={`${x.errors} (${x.errorRate}%)`} /></td>
                    <td>{ms(x.avgMs)}</td>
                    <td>{ms(x.p95Ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <h3>Runtimes and models</h3>
          <table>
            <thead><tr><th>Runtime</th><th>Turns</th><th>Failed</th><th>p95</th><th>Cost</th></tr></thead>
            <tbody>
              <tr><td><strong>{RUNTIME_LABEL.sdk}</strong></td><td>{sdk.turns}</td><td>{sdk.errors}</td><td>{sdk.turns ? ms(sdk.p95Ms) : "n/a"}</td><td>{sdk.credits.toFixed(2)} credits · {usd(sdk.credits * 0.01)}<div className="muted">measured, server-reported</div></td></tr>
              <tr><td><strong>{RUNTIME_LABEL.studio}</strong></td><td>{studio.turns}</td><td>{studio.errors}</td><td>{studio.turns ? ms(studio.p95Ms) : "n/a"}</td><td>{studio.studioEstimatedCredits ? `≥ ${studio.studioEstimatedCredits} Copilot Credits` : "n/a"}<div className="muted">estimate from the published rate (2 per answer), not measured</div></td></tr>
              {(["studio-gh", "foundry"] as const).map((k) => {
                const r = m.runtimes.find((x) => x.runtime === k)!;
                return (
                  <tr key={k}><td><strong>{RUNTIME_LABEL[k]}</strong></td><td>{r.turns}</td><td>{r.errors}</td><td>{r.turns ? ms(r.p95Ms) : "n/a"}</td><td>n/a<div className="muted">{k === "foundry" ? "Azure model tokens, not measured here" : "usage-based Copilot Credits, not measured here"}</div></td></tr>
                );
              })}
            </tbody>
          </table>
          {m.models.length > 0 && (
            <table className="models">
              <thead><tr><th>Model (SDK)</th><th>Turns</th><th>Credits</th><th>Tokens in / out</th></tr></thead>
              <tbody>{m.models.map((x) => <tr key={x.model}><td><code>{x.model}</code></td><td>{x.turns}</td><td>{x.credits.toFixed(2)}</td><td>{num(x.inputTokens)} / {num(x.outputTokens)}</td></tr>)}</tbody>
            </table>
          )}
        </section>
      </div>

      <section className="panel">
        <h3>MCP server <span className="muted">(live-data tools served at <code>/mcp</code> and over stdio)</span></h3>
        {m.mcp.calls === 0 ? <p className="muted">No MCP calls in this window. Point any MCP client (VS Code, Copilot Studio, another agent) at <code>/mcp</code>; see docs/mcp.md.</p> : (
          <>
            <p className="muted">{m.mcp.calls} calls ({m.mcp.http} HTTP, {m.mcp.stdio} stdio) · <Status tone={m.mcp.errors ? "warn" : "good"} label={`${m.mcp.errors} returned an error`} /></p>
            <table>
              <thead><tr><th>MCP tool</th><th>Calls</th><th>Errors</th><th>p95</th></tr></thead>
              <tbody>
                {m.mcp.tools.map((x) => (
                  <tr key={x.tool}><td><code>{x.tool}</code></td><td>{x.calls}</td><td><Status tone={x.errors ? "warn" : "good"} label={String(x.errors)} /></td><td>{ms(x.p95Ms)}</td></tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="panel">
        <h3>Recent turns <span className="muted">(newest first, last 25)</span></h3>
        {m.recent.length === 0 ? <p className="muted">No turns in this window.</p> : (
          <>
            <div className="strip" aria-label="Recent turn outcomes, oldest to newest">
              {[...m.recent].reverse().map((r) => <span key={r.id} className={`cell ${r.status}`} title={`${new Date(r.ts).toLocaleTimeString("en-US")} ${r.agentId}: ${r.status}, ${ms(r.durationMs)}`} />)}
            </div>
            <table>
              <thead><tr><th>When</th><th>Agent</th><th>Runtime</th><th>Outcome</th><th>Duration</th><th>First token</th><th>Tools</th><th>Credits</th><th>Detail</th></tr></thead>
              <tbody>
                {m.recent.map((r) => (
                  <tr key={r.id}>
                    <td>{ago(r.ts, now)}</td>
                    <td>{m.agents.find((a) => a.agentId === r.agentId)?.name ?? r.agentId}</td>
                    <td>{r.runtime === "sdk" ? "SDK" : RUNTIME_LABEL[r.runtime as keyof typeof RUNTIME_LABEL].replace(" Agent", "")}{r.model && <div className="muted">{r.model}</div>}</td>
                    <td><Status tone={r.status === "ok" ? "good" : r.status === "error" ? "bad" : "idle"} label={r.status} /></td>
                    <td>{ms(r.durationMs)}</td>
                    <td>{r.firstTokenMs === null ? "n/a" : ms(r.firstTokenMs)}</td>
                    <td>{r.tools}{r.toolErrors > 0 && <span className="bad-text"> ({r.toolErrors} failed)</span>}</td>
                    <td>{r.runtime === "sdk" ? r.aiCredits.toFixed(2) : r.studioEstimatedCredits ? `≥ ${r.studioEstimatedCredits} est.` : "n/a"}</td>
                    <td className="muted">{r.delegatedBy ? `via ${r.delegatedBy === "mission-control" ? "Mission Control" : r.delegatedBy}${r.error ? ": " : ""}` : ""}{r.error ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
      <p className="muted foot">Monitoring covers turns that go through this app (all four runtimes) and the data sources. Activity in Copilot Studio's own test panel or other channels is not visible here. Prompts and answers are not stored.</p>
    </div>
  );
}
