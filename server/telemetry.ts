import { appendFile, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agents } from "./agents.js";
import type { RuntimeKind } from "./deployments.js";
import { hooks, type McpCall, type UpstreamCall } from "./hooks.js";
import { nyDate } from "./sources/nyiso.js";
import type { StreamEvent } from "./sessions.js";

export type Runtime = RuntimeKind;
export type TurnStatus = "ok" | "error" | "aborted";
export type Level = "critical" | "warning" | "info";
export type SourceStatus = "up" | "degraded" | "down" | "unknown";

export interface ToolStat { name: string; ok: boolean; ms: number }

export interface TurnRecord {
  id: string;
  ts: number;
  agentId: string;
  runtime: Runtime;
  model?: string;
  conversation: string;
  status: TurnStatus;
  durationMs: number;
  firstTokenMs?: number;
  tools: ToolStat[];
  apiCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Server-reported GitHub AI credits (SDK runtime only). 1 credit = $0.01. */
  aiCredits: number;
  creditsReported: boolean;
  /** Copilot Studio floor from the published rate card (2 credits per generative answer). An estimate, never measured. */
  studioEstimatedCredits: number;
  answerChars: number;
  /** Set when another agent (Mission Control) started this turn on its own behalf. */
  delegatedBy?: string;
  error?: string;
}

interface UpstreamRecord extends UpstreamCall { ts: number }
interface McpRecord extends McpCall { ts: number }
interface ProbeResult { ts: number; ok: boolean; ms: number; note?: string; remaining?: number; limit?: number; dataAgeMin?: number }

export interface UpstreamRow {
  id: string;
  label: string;
  host: string;
  agentIds: string[];
  status: SourceStatus;
  lastCheckAt: number | null;
  lastMs: number | null;
  note: string | null;
  remaining: number | null;
  limit: number | null;
  dataAgeMin: number | null;
  probeAvgMs: number;
  uptimePct: number | null;
  history: (number | null)[];
  agentCalls: number;
  agentCallErrors: number;
  agentCallP95Ms: number;
}

interface AlertInput {
  totals: { ok: number; errors: number; successRate: number | null; p95Ms: number; toolCalls: number; toolErrorRate: number | null };
  agentRows: { name: string; turns: number; errors: number }[];
  upstreamRows: UpstreamRow[];
  now: number;
}

const CREDIT_USD = 0.01;
const RETENTION_MS = 7 * 86_400_000;
const MAX_TURNS = 10_000;
const MAX_UPSTREAM = 20_000;
const PROBE_INTERVAL_MS = 120_000;
const PROBE_HISTORY = 30;

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] : 0);
const sortNum = (xs: number[]) => [...xs].sort((a, b) => a - b);
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const isErrorCall = (u: UpstreamCall) => u.status === "error" || u.status >= 400;

interface ProbeDef {
  id: string;
  label: string;
  host: string;
  agentIds: string[];
  url: () => string;
  /** Tried when `url` returns 404 (e.g. NYISO has not published today's file yet just after midnight). */
  fallbackUrl?: () => string;
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  /** Extracts extra signals (quota, data freshness) from a successful probe response. */
  read?: (res: Response, body: string) => Partial<ProbeResult>;
}

const PROBES: ProbeDef[] = [
  {
    id: "github",
    label: "GitHub API",
    host: "api.github.com",
    agentIds: ["github-triage"],
    // The rate_limit endpoint does not count against the quota, so probing it is free.
    url: () => "https://api.github.com/rate_limit",
    headers: { Accept: "application/vnd.github+json", ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) },
    read: (_res, body) => {
      const core = JSON.parse(body).resources?.core;
      return { remaining: core?.remaining, limit: core?.limit, note: core ? `quota ${core.remaining}/${core.limit}` : undefined };
    },
  },
  { id: "nws", label: "NOAA Weather Service", host: "api.weather.gov", agentIds: ["field-weather-advisor"], url: () => "https://api.weather.gov/", headers: { Accept: "application/geo+json" } },
  { id: "usgs", label: "USGS Earthquakes", host: "earthquake.usgs.gov", agentIds: ["seismicity-monitor"], url: () => "https://earthquake.usgs.gov/fdsnws/event/1/version" },
  {
    id: "nyiso",
    label: "NYISO market files",
    host: "mis.nyiso.com",
    agentIds: ["grid-market-analyst"],
    url: () => `http://mis.nyiso.com/public/csv/realtime/${nyDate()}realtime_zone.csv`,
    fallbackUrl: () => `http://mis.nyiso.com/public/csv/realtime/${nyDate(1)}realtime_zone.csv`,
    method: "HEAD",
    read: (res) => {
      const lm = res.headers.get("last-modified");
      if (!lm) return {};
      const age = Math.round((Date.now() - Date.parse(lm)) / 60_000);
      return { dataAgeMin: age, note: `file updated ${age} min ago` };
    },
  },
  {
    id: "openmeteo",
    label: "Open-Meteo",
    host: "api.open-meteo.com",
    agentIds: ["renewable-forecaster", "field-weather-advisor", "seismicity-monitor"],
    url: () => "https://api.open-meteo.com/v1/forecast?latitude=0&longitude=0&hourly=temperature_2m&forecast_days=1",
  },
  {
    id: "msrc",
    label: "Microsoft MSRC",
    host: "api.msrc.microsoft.com",
    agentIds: ["zero-day-triage"],
    url: () => "https://api.msrc.microsoft.com/cvrf/v3.0/updates",
    headers: { Accept: "application/json" },
  },
  { id: "kev", label: "CISA KEV catalog", host: "www.cisa.gov", agentIds: ["zero-day-triage"], url: () => "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json", method: "HEAD" },
  { id: "epss", label: "FIRST.org EPSS", host: "api.first.org", agentIds: ["zero-day-triage"], url: () => "https://api.first.org/data/v1/epss?cve=CVE-2024-3400" },
];

export class Telemetry {
  readonly startedAt = Date.now();
  private turns: TurnRecord[] = [];
  private upstream: UpstreamRecord[] = [];
  private mcp: McpRecord[] = [];
  private active = new Map<string, { agentId: string; runtime: Runtime; since: number }>();
  private probes = new Map<string, ProbeResult[]>();
  private file: string;
  private timer?: NodeJS.Timeout;
  /** Set by the server so the Copilot SDK connection can be probed too. */
  copilotCheck?: () => Promise<{ ok: boolean; detail: string }>;
  private copilotState?: { ok: boolean; detail: string; ts: number };

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "telemetry.jsonl");
    this.load();
    hooks.upstream = (c) => this.recordUpstream(c);
    hooks.mcp = (c) => this.recordMcp(c);
  }

  private load() {
    if (!existsSync(this.file)) return;
    const cutoff = Date.now() - RETENTION_MS;
    const keep: string[] = [];
    for (const line of readFileSync(this.file, "utf8").split(/\r?\n/)) {
      if (!line) continue;
      try {
        const r = JSON.parse(line);
        if (r.ts < cutoff) continue;
        if (r.k === "turn") this.turns.push(r.v);
        else if (r.k === "up") this.upstream.push(r.v);
        else if (r.k === "mcp") this.mcp.push(r.v);
        else continue;
        keep.push(line);
      } catch {
        // skip a corrupt line rather than losing the whole history
      }
    }
    // Rewrite without expired or corrupt lines so the file cannot grow without bound across restarts.
    writeFileSync(this.file, keep.length ? keep.join("\n") + "\n" : "");
  }

  private persist(k: "turn" | "up" | "mcp", ts: number, v: unknown) {
    appendFile(this.file, JSON.stringify({ k, ts, v }) + "\n", () => {});
  }

  begin(meta: { agentId: string; runtime: Runtime; model?: string; conversationId: string; delegatedBy?: string }) {
    return new TurnRecorder(this, meta);
  }

  markActive(id: string, v: { agentId: string; runtime: Runtime; since: number } | null) {
    if (v) this.active.set(id, v);
    else this.active.delete(id);
  }

  recordTurn(t: TurnRecord) {
    this.turns.push(t);
    if (this.turns.length > MAX_TURNS) this.turns.splice(0, this.turns.length - MAX_TURNS);
    this.persist("turn", t.ts, t);
  }

  private recordUpstream(c: UpstreamCall) {
    const r = { ...c, ts: Date.now() };
    this.upstream.push(r);
    if (this.upstream.length > MAX_UPSTREAM) this.upstream.splice(0, this.upstream.length - MAX_UPSTREAM);
    this.persist("up", r.ts, r);
  }

  private recordMcp(c: McpCall) {
    const r = { ...c, ts: Date.now() };
    this.mcp.push(r);
    if (this.mcp.length > MAX_UPSTREAM) this.mcp.splice(0, this.mcp.length - MAX_UPSTREAM);
    this.persist("mcp", r.ts, r);
  }

  // ---------- probes ----------
  startProbes() {
    setTimeout(() => void this.runProbes(), 1500).unref();
    this.timer = setInterval(() => void this.runProbes(), PROBE_INTERVAL_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async runProbes() {
    await Promise.all(PROBES.map((p) => this.probe(p)));
    try {
      this.copilotState = { ...((await this.copilotCheck?.()) ?? { ok: false, detail: "not configured" }), ts: Date.now() };
    } catch (e) {
      this.copilotState = { ok: false, detail: (e as Error).message, ts: Date.now() };
    }
  }

  private async probe(p: ProbeDef) {
    const t0 = performance.now();
    let result: ProbeResult;
    try {
      const send = (url: string) => fetch(url, { method: p.method ?? "GET", headers: { "User-Agent": "testpilot-monitor/1.0", ...p.headers }, signal: AbortSignal.timeout(10_000) });
      let res = await send(p.url());
      if (res.status === 404 && p.fallbackUrl) res = await send(p.fallbackUrl());
      const ms = Math.round(performance.now() - t0);
      const body = p.method === "HEAD" ? "" : await res.text();
      result = { ts: Date.now(), ok: res.ok, ms, note: res.ok ? undefined : `HTTP ${res.status}` };
      if (res.ok && p.read) result = { ...result, ...p.read(res, body) };
    } catch (e) {
      result = { ts: Date.now(), ok: false, ms: Math.round(performance.now() - t0), note: (e as Error).message };
    }
    const list = this.probes.get(p.id) ?? [];
    list.push(result);
    if (list.length > PROBE_HISTORY) list.shift();
    this.probes.set(p.id, list);
  }

  private sourceStatus(list: ProbeResult[]): SourceStatus {
    if (!list.length) return "unknown";
    const last3 = list.slice(-3);
    if (last3.length >= 2 && last3.every((r) => !r.ok)) return "down";
    const last = list[list.length - 1];
    if (!last.ok || last.ms > 5000) return "degraded";
    return "up";
  }

  // ---------- aggregation ----------
  metrics(windowMs: number) {
    const now = Date.now();
    const from = now - windowMs;
    const turns = this.turns.filter((t) => t.ts >= from);
    const up = this.upstream.filter((u) => u.ts >= from);
    const durations = sortNum(turns.filter((t) => t.status !== "aborted").map((t) => t.durationMs));
    const toolStats = turns.flatMap((t) => t.tools);
    const sdkTurns = turns.filter((t) => t.runtime === "sdk");
    const credits = sdkTurns.reduce((a, t) => a + t.aiCredits, 0);
    const ok = turns.filter((t) => t.status === "ok").length;
    const err = turns.filter((t) => t.status === "error").length;
    const aborted = turns.filter((t) => t.status === "aborted").length;
    const finished = ok + err;

    const buckets = 30;
    const bucketMs = windowMs / buckets;
    const series = Array.from({ length: buckets }, (_, i) => ({ t: Math.round(from + i * bucketMs), ok: 0, error: 0, aborted: 0, credits: 0, durations: [] as number[] }));
    for (const t of turns) {
      const b = series[Math.min(buckets - 1, Math.floor((t.ts - from) / bucketMs))];
      b[t.status]++;
      b.credits += t.aiCredits;
      if (t.status !== "aborted") b.durations.push(t.durationMs);
    }

    const agentRows = agents.map((a) => {
      const ts = turns.filter((t) => t.agentId === a.id);
      const f = ts.filter((t) => t.status !== "aborted");
      const sdk = ts.filter((t) => t.runtime === "sdk");
      const d = sortNum(f.map((t) => t.durationMs));
      const e = f.filter((t) => t.status === "error").length;
      const last = [...this.turns].reverse().find((t) => t.agentId === a.id);
      const rate = f.length ? (f.length - e) / f.length : null;
      const sdkCredits = sdk.reduce((s, t) => s + t.aiCredits, 0);
      return {
        agentId: a.id, name: a.name, icon: a.icon, vertical: a.vertical,
        turns: ts.length, errors: e, successRate: rate === null ? null : round(rate * 100, 1),
        p50Ms: pct(d, 50), p95Ms: pct(d, 95),
        avgToolCalls: round(mean(ts.map((t) => t.tools.length)), 1),
        credits: round(sdkCredits, 3), usd: round(sdkCredits * CREDIT_USD, 4),
        avgCreditsPerTurn: sdk.length ? round(sdkCredits / sdk.length, 2) : null,
        sdkTurns: sdk.length, studioTurns: ts.length - sdk.length,
        lastTurnAt: last?.ts ?? null,
        status: (rate === null ? "idle" : rate < 0.8 ? "critical" : rate < 0.95 ? "warning" : "healthy") as "idle" | "critical" | "warning" | "healthy",
      };
    });

    const toolMap = new Map<string, ToolStat[]>();
    for (const s of toolStats) toolMap.set(s.name, [...(toolMap.get(s.name) ?? []), s]);
    const toolRows = [...toolMap].map(([name, xs]) => {
      const d = sortNum(xs.map((x) => x.ms));
      const errors = xs.filter((x) => !x.ok).length;
      return { name, calls: xs.length, errors, errorRate: round((errors / xs.length) * 100, 1), avgMs: Math.round(mean(d)), p95Ms: pct(d, 95) };
    }).sort((a, b) => b.calls - a.calls);

    const runtimeRows = (["sdk", "studio", "studio-gh", "foundry"] as Runtime[]).map((r) => {
      const ts = turns.filter((t) => t.runtime === r);
      const f = ts.filter((t) => t.status !== "aborted");
      return {
        runtime: r, turns: ts.length, errors: f.filter((t) => t.status === "error").length,
        p95Ms: pct(sortNum(f.map((t) => t.durationMs)), 95),
        credits: round(ts.reduce((s, t) => s + t.aiCredits, 0), 3),
        studioEstimatedCredits: ts.reduce((s, t) => s + t.studioEstimatedCredits, 0),
      };
    });

    const modelMap = new Map<string, TurnRecord[]>();
    for (const t of sdkTurns) modelMap.set(t.model ?? "default", [...(modelMap.get(t.model ?? "default") ?? []), t]);
    const modelRows = [...modelMap].map(([model, ts]) => ({
      model, turns: ts.length, credits: round(ts.reduce((s, t) => s + t.aiCredits, 0), 3),
      inputTokens: ts.reduce((s, t) => s + t.inputTokens, 0), outputTokens: ts.reduce((s, t) => s + t.outputTokens, 0),
    }));

    const upstreamRows: UpstreamRow[] = PROBES.map((p) => {
      const list = this.probes.get(p.id) ?? [];
      const last = list[list.length - 1];
      const real = up.filter((u) => u.host === p.host);
      return {
        id: p.id, label: p.label, host: p.host, agentIds: p.agentIds,
        status: this.sourceStatus(list),
        lastCheckAt: last?.ts ?? null, lastMs: last?.ms ?? null, note: last?.note ?? null,
        remaining: last?.remaining ?? null, limit: last?.limit ?? null, dataAgeMin: last?.dataAgeMin ?? null,
        probeAvgMs: Math.round(mean(list.filter((r) => r.ok).map((r) => r.ms))),
        uptimePct: list.length ? round((list.filter((r) => r.ok).length / list.length) * 100, 1) : null,
        history: list.map((r) => (r.ok ? r.ms : null)),
        agentCalls: real.length, agentCallErrors: real.filter(isErrorCall).length,
        agentCallP95Ms: pct(sortNum(real.map((u) => u.ms)), 95),
      };
    });

    const recent = [...turns].sort((a, b) => b.ts - a.ts).slice(0, 25).map((t) => ({
      id: t.id, ts: t.ts, agentId: t.agentId, runtime: t.runtime, model: t.model ?? null, status: t.status, durationMs: t.durationMs,
      firstTokenMs: t.firstTokenMs ?? null, tools: t.tools.length, toolErrors: t.tools.filter((x) => !x.ok).length, aiCredits: round(t.aiCredits, 3),
      studioEstimatedCredits: t.studioEstimatedCredits, error: t.error ?? null, delegatedBy: t.delegatedBy ?? null,
    }));

    const toolErrors = toolStats.filter((t) => !t.ok).length;
    const totals = {
      turns: turns.length, ok, errors: err, aborted,
      successRate: finished ? round((ok / finished) * 100, 1) : null,
      p50Ms: pct(durations, 50), p95Ms: pct(durations, 95), p99Ms: pct(durations, 99),
      avgFirstTokenMs: Math.round(mean(turns.map((t) => t.firstTokenMs).filter((x): x is number => x !== undefined))),
      toolCalls: toolStats.length, toolErrors,
      toolErrorRate: toolStats.length ? round((toolErrors / toolStats.length) * 100, 1) : null,
      inputTokens: sdkTurns.reduce((a, t) => a + t.inputTokens, 0), outputTokens: sdkTurns.reduce((a, t) => a + t.outputTokens, 0),
      cacheReadTokens: sdkTurns.reduce((a, t) => a + t.cacheReadTokens, 0),
      aiCredits: round(credits, 3), usd: round(credits * CREDIT_USD, 4),
      avgCreditsPerTurn: sdkTurns.length ? round(credits / sdkTurns.length, 2) : null,
      studioEstimatedCredits: turns.reduce((a, t) => a + t.studioEstimatedCredits, 0),
      active: this.active.size,
      delegatedTurns: turns.filter((t) => t.delegatedBy).length,
      delegatedCredits: round(turns.filter((t) => t.delegatedBy).reduce((a, t) => a + t.aiCredits, 0), 3),
      upstreamCalls: up.length, upstreamErrors: up.filter(isErrorCall).length,
    };

    const alerts = this.alerts({ totals, agentRows, upstreamRows, now });
    const mcpCalls = this.mcp.filter((c) => c.ts >= from);
    const mcpByTool = new Map<string, McpRecord[]>();
    for (const c of mcpCalls) mcpByTool.set(c.tool, [...(mcpByTool.get(c.tool) ?? []), c]);
    const mcp = {
      calls: mcpCalls.length,
      errors: mcpCalls.filter((c) => !c.ok).length,
      http: mcpCalls.filter((c) => c.transport === "http").length,
      stdio: mcpCalls.filter((c) => c.transport === "stdio").length,
      tools: [...mcpByTool].map(([tool, v]) => ({ tool, calls: v.length, errors: v.filter((c) => !c.ok).length, p95Ms: pct(sortNum(v.map((c) => c.ms)), 95) })).sort((a, b) => b.calls - a.calls),
    };
    const health: "healthy" | "degraded" | "critical" | "idle" = alerts.some((a) => a.level === "critical") ? "critical" : alerts.some((a) => a.level === "warning") ? "degraded" : turns.length === 0 ? "idle" : "healthy";

    return {
      generatedAt: now, windowMs, startedAt: this.startedAt, retentionDays: RETENTION_MS / 86_400_000,
      health, alerts, totals,
      series: series.map((b) => ({ t: b.t, ok: b.ok, error: b.error, aborted: b.aborted, credits: round(b.credits, 3), p95Ms: pct(sortNum(b.durations), 95) })),
      bucketMs: Math.round(bucketMs),
      agents: agentRows, tools: toolRows, runtimes: runtimeRows, models: modelRows, upstream: upstreamRows, mcp, recent,
      copilot: this.copilotState ?? null,
      active: [...this.active.values()],
    };
  }

  private alerts(c: AlertInput) {
    const out: { level: Level; title: string; detail: string }[] = [];
    const t = c.totals;
    const finished = t.ok + t.errors;
    if (finished >= 5 && t.successRate !== null) {
      if (t.successRate < 80) out.push({ level: "critical", title: "High turn failure rate", detail: `${round(100 - t.successRate, 1)}% of ${finished} turns failed (critical at 20%).` });
      else if (t.successRate < 95) out.push({ level: "warning", title: "Elevated turn failure rate", detail: `${round(100 - t.successRate, 1)}% of ${finished} turns failed (warning at 5%).` });
    }
    for (const a of c.agentRows) {
      if (a.turns >= 3 && a.errors / a.turns >= 0.5) out.push({ level: "critical", title: `${a.name} is failing`, detail: `${a.errors} of ${a.turns} turns errored.` });
    }
    if (t.toolCalls >= 5 && t.toolErrorRate !== null) {
      if (t.toolErrorRate >= 25) out.push({ level: "critical", title: "Tool calls are failing", detail: `${t.toolErrorRate}% of ${t.toolCalls} tool calls errored.` });
      else if (t.toolErrorRate >= 10) out.push({ level: "warning", title: "Elevated tool error rate", detail: `${t.toolErrorRate}% of ${t.toolCalls} tool calls errored.` });
    }
    if (finished >= 3) {
      if (t.p95Ms > 120_000) out.push({ level: "critical", title: "Very slow turns", detail: `p95 latency is ${round(t.p95Ms / 1000, 1)}s (critical above 120s).` });
      else if (t.p95Ms > 60_000) out.push({ level: "warning", title: "Slow turns", detail: `p95 latency is ${round(t.p95Ms / 1000, 1)}s (warning above 60s).` });
    }
    for (const u of c.upstreamRows) {
      if (u.status === "down") out.push({ level: "critical", title: `${u.label} is down`, detail: `The last probes failed${u.note ? `: ${u.note}` : ""}. Agents that depend on it will report errors.` });
      else if (u.status === "degraded") out.push({ level: "warning", title: `${u.label} is degraded`, detail: u.note ?? `Last probe took ${u.lastMs} ms.` });
      if (u.remaining !== null && u.limit !== null) {
        if (u.remaining === 0) out.push({ level: "critical", title: "GitHub rate limit exhausted", detail: `0 of ${u.limit} requests left this hour. Set GITHUB_TOKEN to raise the limit to 5,000.` });
        else if (u.remaining <= Math.max(5, u.limit * 0.1)) out.push({ level: "warning", title: "GitHub rate limit nearly used", detail: `${u.remaining} of ${u.limit} requests left this hour.` });
      }
      if (u.id === "nyiso" && u.dataAgeMin !== null && u.dataAgeMin > 30) out.push({ level: "warning", title: "NYISO data looks stale", detail: `The real-time price file was last updated ${u.dataAgeMin} minutes ago.` });
    }
    if (this.copilotState && !this.copilotState.ok) out.push({ level: "critical", title: "Copilot SDK is not connected", detail: this.copilotState.detail });
    const budget = Number(process.env.MONITOR_CREDIT_BUDGET_PER_DAY);
    if (budget > 0) {
      const day = this.turns.filter((x) => x.ts >= c.now - 86_400_000).reduce((a, x) => a + x.aiCredits, 0);
      if (day >= budget) out.push({ level: "critical", title: "Daily AI-credit budget exceeded", detail: `${round(day, 1)} of ${budget} credits used in the last 24h.` });
      else if (day >= budget * 0.8) out.push({ level: "warning", title: "Daily AI-credit budget at 80%", detail: `${round(day, 1)} of ${budget} credits used in the last 24h.` });
    }
    return out;
  }

  /** Prometheus text exposition. Counters cover this process's lifetime so they stay monotonic. */
  prometheus() {
    const lines: string[] = [];
    const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    type Row = [Record<string, string>, number];
    const metric = (name: string, help: string, type: "counter" | "gauge", rows: Row[]) => {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
      for (const [labels, v] of rows) {
        const l = Object.entries(labels).map(([k, x]) => `${k}="${esc(x)}"`).join(",");
        lines.push(`${name}${l ? `{${l}}` : ""} ${v}`);
      }
    };
    const mine = this.turns.filter((t) => t.ts >= this.startedAt);
    const group = <T>(xs: T[], key: (x: T) => string) => {
      const m = new Map<string, T[]>();
      for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
      return m;
    };

    metric("testpilot_process_start_time_seconds", "Process start time.", "gauge", [[{}, Math.floor(this.startedAt / 1000)]]);
    metric("testpilot_active_turns", "Turns currently in flight.", "gauge", [[{}, this.active.size]]);
    metric("testpilot_turns_total", "Completed agent turns.", "counter",
      [...group(mine, (t) => `${t.agentId}|${t.runtime}|${t.status}`)].map(([k, v]): Row => { const [agent, runtime, status] = k.split("|"); return [{ agent, runtime, status }, v.length]; }));
    metric("testpilot_turn_duration_seconds_sum", "Total turn duration.", "counter",
      [...group(mine, (t) => `${t.agentId}|${t.runtime}`)].map(([k, v]): Row => { const [agent, runtime] = k.split("|"); return [{ agent, runtime }, round(v.reduce((a, t) => a + t.durationMs, 0) / 1000, 3)]; }));
    metric("testpilot_turn_duration_p95_seconds", "p95 turn duration over this process's turns.", "gauge",
      [...group(mine, (t) => t.agentId)].map(([agent, v]): Row => [{ agent }, round(pct(sortNum(v.filter((t) => t.status !== "aborted").map((t) => t.durationMs)), 95) / 1000, 3)]));
    metric("testpilot_tool_calls_total", "Tool calls made by agents.", "counter",
      [...group(mine.flatMap((t) => t.tools), (x) => `${x.name}|${x.ok ? "ok" : "error"}`)].map(([k, v]): Row => { const [tool, status] = k.split("|"); return [{ tool, status }, v.length]; }));
    metric("testpilot_ai_credits_total", "GitHub AI credits consumed (1 credit = $0.01).", "counter",
      [...group(mine.filter((t) => t.runtime === "sdk"), (t) => `${t.agentId}|${t.model ?? "default"}`)].map(([k, v]): Row => { const [agent, model] = k.split("|"); return [{ agent, model }, round(v.reduce((a, t) => a + t.aiCredits, 0), 4)]; }));
    metric("testpilot_tokens_total", "Model tokens used (SDK runtime).", "counter", [
      [{ type: "input" }, mine.reduce((a, t) => a + t.inputTokens, 0)],
      [{ type: "output" }, mine.reduce((a, t) => a + t.outputTokens, 0)],
      [{ type: "cache_read" }, mine.reduce((a, t) => a + t.cacheReadTokens, 0)],
    ]);
    const m = this.metrics(3_600_000);
    metric("testpilot_mcp_calls_total", "Tool calls served by the MCP endpoint.", "counter",
      [...group(this.mcp.filter((c) => c.ts >= this.startedAt), (c) => `${c.tool}|${c.transport}|${c.ok ? "ok" : "error"}`)].map(([k, v]): Row => { const [tool, transport, status] = k.split("|"); return [{ tool, transport, status }, v.length]; }));
    metric("testpilot_upstream_up", "1 if the data source is up (last probe succeeded and was fast), else 0.", "gauge", m.upstream.map((u): Row => [{ source: u.id }, u.status === "up" ? 1 : 0]));
    metric("testpilot_upstream_probe_ms", "Last probe latency in milliseconds.", "gauge", m.upstream.filter((u) => u.lastMs !== null).map((u): Row => [{ source: u.id }, u.lastMs as number]));
    metric("testpilot_health", "Overall health: 0 healthy or idle, 1 degraded, 2 critical.", "gauge", [[{}, m.health === "critical" ? 2 : m.health === "degraded" ? 1 : 0]]);
    return lines.join("\n") + "\n";
  }
}

export type Metrics = ReturnType<Telemetry["metrics"]>;

export class TurnRecorder {
  private rec: TurnRecord;
  private t0 = Date.now();
  private toolStart = new Map<string, { name: string; at: number }>();
  private failed?: string;

  constructor(private store: Telemetry, meta: { agentId: string; runtime: Runtime; model?: string; conversationId: string; delegatedBy?: string }) {
    this.rec = {
      id: crypto.randomUUID(), ts: this.t0, agentId: meta.agentId, runtime: meta.runtime, model: meta.model, conversation: meta.conversationId.slice(0, 8),
      status: "ok", durationMs: 0, tools: [], apiCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      aiCredits: 0, creditsReported: true, studioEstimatedCredits: 0, answerChars: 0, delegatedBy: meta.delegatedBy,
    };
    store.markActive(this.rec.id, { agentId: meta.agentId, runtime: meta.runtime, since: this.t0 });
  }

  get aiCredits() {
    return this.rec.aiCredits;
  }

  /** What this turn has used so far, for the per-turn stats line. */
  snapshot() {
    return {
      totalMs: Date.now() - this.t0,
      firstTokenMs: this.rec.firstTokenMs ?? null,
      toolNames: this.rec.tools.map((t) => t.name),
      usage: {
        aiCredits: this.rec.aiCredits,
        creditsReported: this.rec.creditsReported,
        inputTokens: this.rec.inputTokens,
        cacheReadTokens: this.rec.cacheReadTokens,
        outputTokens: this.rec.outputTokens,
        ok: !this.failed,
      },
    };
  }

  /** Observe every stream event the runtime emits to the client. */
  observe(e: StreamEvent) {
    const now = Date.now();
    if (e.type === "delta") {
      this.rec.firstTokenMs ??= now - this.t0;
      this.rec.answerChars += e.text.length;
    } else if (e.type === "tool_start") {
      this.toolStart.set(e.id, { name: e.name, at: now });
    } else if (e.type === "tool_end") {
      const s = this.toolStart.get(e.id);
      this.toolStart.delete(e.id);
      this.rec.tools.push({ name: s?.name ?? "unknown", ok: e.success && !/^\{"error"/.test(e.result), ms: s ? now - s.at : 0 });
    } else if (e.type === "error") {
      this.failed = e.message;
    }
  }

  /** Observe a model call's usage event (Copilot SDK runtime). */
  usage(d: { model?: string; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; copilotUsage?: { totalNanoAiu?: number } }) {
    this.rec.apiCalls++;
    this.rec.inputTokens += d.inputTokens ?? 0;
    this.rec.outputTokens += d.outputTokens ?? 0;
    this.rec.cacheReadTokens += d.cacheReadTokens ?? 0;
    this.rec.cacheWriteTokens += d.cacheWriteTokens ?? 0;
    if (d.copilotUsage?.totalNanoAiu === undefined) this.rec.creditsReported = false;
    this.rec.aiCredits += (d.copilotUsage?.totalNanoAiu ?? 0) / 1e9;
    if (d.model) this.rec.model = d.model;
  }

  finish(aborted: boolean, thrown?: string) {
    const msg = thrown ?? this.failed;
    this.rec.status = msg ? "error" : aborted ? "aborted" : "ok";
    if (msg) this.rec.error = msg.slice(0, 300);
    this.rec.durationMs = Date.now() - this.t0;
    if (this.rec.runtime === "studio" && this.rec.status === "ok") this.rec.studioEstimatedCredits = 2;
    this.store.markActive(this.rec.id, null);
    this.store.recordTurn(this.rec);
  }
}
