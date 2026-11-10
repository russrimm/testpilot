// Unit tests for monitoring: aggregation, percentiles, alert thresholds, persistence and Prometheus output.
// Inputs are SYNTHETIC records written to an isolated temp directory so threshold logic can be verified; they never
// touch the dashboard's real data (data/telemetry.jsonl). Run: npm test
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hooks } from "../server/hooks.js";
import { Telemetry, type TurnRecord } from "../server/telemetry.js";

const dirs: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "testpilot-telemetry-"));
  dirs.push(dir);
  return { dir, t: new Telemetry(dir) };
};

let n = 0;
const turn = (o: Partial<TurnRecord> = {}): TurnRecord => ({
  id: `t${n++}`, ts: Date.now(), agentId: "seismicity-monitor", runtime: "sdk", model: "claude-sonnet-5.5", conversation: "abc12345",
  status: "ok", durationMs: 5000, firstTokenMs: 1200, tools: [{ name: "get_recent_earthquakes", ok: true, ms: 600 }], apiCalls: 2,
  inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, aiCredits: 3, creditsReported: true, studioEstimatedCredits: 0, answerChars: 500, ...o,
});
const HOUR = 3_600_000;
const titles = (t: Telemetry) => t.metrics(HOUR).alerts.map((a) => `${a.level}:${a.title}`);

const tests: [string, () => void][] = [
  ["empty store is idle with no alerts", () => {
    const { t } = fresh();
    const m = t.metrics(HOUR);
    assert.equal(m.health, "idle");
    assert.equal(m.alerts.length, 0);
    assert.equal(m.totals.turns, 0);
    assert.equal(m.totals.successRate, null);
  }],
  ["healthy traffic reports success rate, credits and cost", () => {
    const { t } = fresh();
    for (let i = 0; i < 6; i++) t.recordTurn(turn());
    const m = t.metrics(HOUR);
    assert.equal(m.health, "healthy");
    assert.equal(m.totals.successRate, 100);
    assert.equal(m.totals.aiCredits, 18);
    assert.equal(m.totals.usd, 0.18);
    assert.equal(m.totals.avgCreditsPerTurn, 3);
    assert.equal(m.totals.toolCalls, 6);
  }],
  ["percentiles use nearest-rank", () => {
    const { t } = fresh();
    for (const d of [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10_000]) t.recordTurn(turn({ durationMs: d }));
    const m = t.metrics(HOUR);
    assert.equal(m.totals.p50Ms, 5000);
    assert.equal(m.totals.p95Ms, 10_000);
  }],
  ["25% failures is a critical alert", () => {
    const { t } = fresh();
    for (let i = 0; i < 6; i++) t.recordTurn(turn());
    for (let i = 0; i < 2; i++) t.recordTurn(turn({ status: "error", error: "boom" }));
    const m = t.metrics(HOUR);
    assert.equal(m.totals.successRate, 75);
    assert.equal(m.health, "critical");
    assert.ok(titles(t).includes("critical:High turn failure rate"));
  }],
  ["10% failures is only a warning", () => {
    const { t } = fresh();
    for (let i = 0; i < 9; i++) t.recordTurn(turn());
    t.recordTurn(turn({ status: "error", error: "boom" }));
    const a = titles(t);
    assert.ok(a.includes("warning:Elevated turn failure rate"), a.join(", "));
    assert.equal(t.metrics(HOUR).health, "degraded");
  }],
  ["alerts need a minimum sample (no alert on 4 turns)", () => {
    const { t } = fresh();
    for (let i = 0; i < 3; i++) t.recordTurn(turn());
    t.recordTurn(turn({ status: "error", error: "boom" }));
    assert.equal(titles(t).filter((x) => /failure rate/.test(x)).length, 0);
  }],
  ["aborted turns are excluded from success rate and latency", () => {
    const { t } = fresh();
    for (let i = 0; i < 5; i++) t.recordTurn(turn());
    t.recordTurn(turn({ status: "aborted", durationMs: 500_000 }));
    const m = t.metrics(HOUR);
    assert.equal(m.totals.aborted, 1);
    assert.equal(m.totals.successRate, 100);
    assert.equal(m.totals.p95Ms, 5000);
  }],
  ["tool error rate: 11% warns, 30% is critical", () => {
    const a = fresh().t;
    for (let i = 0; i < 8; i++) a.recordTurn(turn());
    a.recordTurn(turn({ tools: [{ name: "get_zonal_load", ok: false, ms: 80 }] }));
    assert.ok(titles(a).includes("warning:Elevated tool error rate"), titles(a).join(", "));
    const b = fresh().t;
    for (let i = 0; i < 7; i++) b.recordTurn(turn());
    for (let i = 0; i < 3; i++) b.recordTurn(turn({ tools: [{ name: "get_zonal_load", ok: false, ms: 80 }] }));
    assert.ok(titles(b).includes("critical:Tool calls are failing"), titles(b).join(", "));
    const row = b.metrics(HOUR).tools.find((x) => x.name === "get_zonal_load")!;
    assert.equal(row.errors, 3);
    assert.equal(row.errorRate, 100);
  }],
  ["slow p95 raises latency alerts (60s warn, 120s critical)", () => {
    const a = fresh().t;
    for (let i = 0; i < 4; i++) a.recordTurn(turn({ durationMs: 70_000 }));
    assert.ok(titles(a).includes("warning:Slow turns"), titles(a).join(", "));
    const b = fresh().t;
    for (let i = 0; i < 4; i++) b.recordTurn(turn({ durationMs: 130_000 }));
    assert.ok(titles(b).includes("critical:Very slow turns"), titles(b).join(", "));
  }],
  ["one failing agent is called out", () => {
    const { t } = fresh();
    for (let i = 0; i < 3; i++) t.recordTurn(turn({ agentId: "github-triage", status: "error", error: "x" }));
    for (let i = 0; i < 5; i++) t.recordTurn(turn());
    assert.ok(titles(t).includes("critical:GitHub Issue Triage is failing"), titles(t).join(", "));
    assert.equal(t.metrics(HOUR).agents.find((a) => a.agentId === "github-triage")!.status, "critical");
  }],
  ["Studio turns are counted separately and credits are an estimate only", () => {
    const { t } = fresh();
    t.recordTurn(turn({ runtime: "studio", model: undefined, aiCredits: 0, studioEstimatedCredits: 2, tools: [], apiCalls: 0, inputTokens: 0, outputTokens: 0 }));
    t.recordTurn(turn());
    const m = t.metrics(HOUR);
    assert.equal(m.totals.aiCredits, 3, "Studio turns must not add measured AI credits");
    assert.equal(m.totals.studioEstimatedCredits, 2);
    assert.equal(m.runtimes.find((r) => r.runtime === "studio")!.turns, 1);
  }],
  ["time window excludes old turns", () => {
    const { t } = fresh();
    t.recordTurn(turn({ ts: Date.now() - 3 * HOUR }));
    t.recordTurn(turn());
    assert.equal(t.metrics(HOUR).totals.turns, 1);
    assert.equal(t.metrics(24 * HOUR).totals.turns, 2);
  }],
  ["daily credit budget alerts at 80% and 100%", () => {
    process.env.MONITOR_CREDIT_BUDGET_PER_DAY = "100";
    try {
      const a = fresh().t;
      a.recordTurn(turn({ aiCredits: 85 }));
      assert.ok(titles(a).includes("warning:Daily AI-credit budget at 80%"), titles(a).join(", "));
      const b = fresh().t;
      b.recordTurn(turn({ aiCredits: 101 }));
      assert.ok(titles(b).includes("critical:Daily AI-credit budget exceeded"), titles(b).join(", "));
    } finally {
      delete process.env.MONITOR_CREDIT_BUDGET_PER_DAY;
    }
  }],
  ["history survives a restart", async () => {
    const { dir, t } = fresh();
    t.recordTurn(turn());
    t.recordTurn(turn({ status: "error", error: "x" }));
    await new Promise((r) => setTimeout(r, 100));
    const reloaded = new Telemetry(dir);
    assert.equal(reloaded.metrics(HOUR).totals.turns, 2);
    assert.equal(reloaded.metrics(HOUR).totals.errors, 1);
  }],
  ["prometheus output is well formed", () => {
    const { t } = fresh();
    t.recordTurn(turn({ ts: Date.now() + 1 }));
    const text = t.prometheus();
    assert.match(text, /# TYPE testpilot_turns_total counter/);
    assert.match(text, /testpilot_turns_total\{agent="seismicity-monitor",runtime="sdk",status="ok"\} 1/);
    assert.match(text, /testpilot_ai_credits_total\{agent="seismicity-monitor",model="claude-sonnet-5.5"\} 3/);
    assert.match(text, /testpilot_tool_calls_total\{tool="get_recent_earthquakes",status="ok"\} 1/);
    for (const line of text.trim().split("\n")) assert.ok(line.startsWith("#") || /^[a-z0-9_]+(\{[^}]*\})? -?[\d.]+$/.test(line), `bad line: ${line}`);
  }],
  ["delegated turns are tagged and totaled", () => {
    const { t } = fresh();
    t.recordTurn(turn({ agentId: "mission-control", aiCredits: 1 }));
    t.recordTurn(turn({ agentId: "seismicity-monitor", aiCredits: 2, delegatedBy: "mission-control" }));
    t.recordTurn(turn({ agentId: "field-weather-advisor", aiCredits: 3, delegatedBy: "mission-control" }));
    const m = t.metrics(HOUR);
    assert.equal(m.totals.delegatedTurns, 2);
    assert.equal(m.totals.delegatedCredits, 5);
    assert.equal(m.totals.aiCredits, 6);
    assert.equal(m.recent.filter((r) => r.delegatedBy === "mission-control").length, 2);
  }],
  ["MCP calls are aggregated per tool, persisted and exported", async () => {
    const { dir, t } = fresh();
    hooks.mcp!({ tool: "get_cisa_kev", ms: 100, ok: true, transport: "http" });
    hooks.mcp!({ tool: "get_cisa_kev", ms: 300, ok: false, transport: "stdio" });
    hooks.mcp!({ tool: "get_epss", ms: 50, ok: true, transport: "http" });
    const m = t.metrics(HOUR).mcp;
    assert.equal(m.calls, 3);
    assert.equal(m.errors, 1);
    assert.equal(m.http, 2);
    assert.equal(m.stdio, 1);
    assert.deepEqual(m.tools.map((x) => [x.tool, x.calls, x.errors]), [["get_cisa_kev", 2, 1], ["get_epss", 1, 0]]);
    assert.match(t.prometheus(), /testpilot_mcp_calls_total\{tool="get_cisa_kev",transport="stdio",status="error"\} 1/);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(new Telemetry(dir).metrics(HOUR).mcp.calls, 3);
  }],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${(e as Error).message}`);
  }
}
for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
