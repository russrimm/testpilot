// Usage: start the server (`npm start`), then `npm run smoke`.
// Chats with every agent over the Copilot SDK runtime and checks that live-data tools were called and
// that no tool returned an error. Each case needs an authenticated Copilot environment and internet access.
const base = process.env.BASE_URL ?? "http://127.0.0.1:3001";
export {};

const cases = [
  { agentId: "github-triage", message: "Triage the 10 newest open issues in github/copilot-sdk. Group by theme.", expectTool: "list_issues" },
  { agentId: "field-weather-advisor", message: "Any weather alerts or hazards for operations near Midland, TX in the next 24 hours?", expectTool: "get_hourly_forecast" },
  { agentId: "seismicity-monitor", message: "Summarize the last 30 days of M2+ earthquakes in the Permian Basin.", expectTool: "get_recent_earthquakes" },
  { agentId: "grid-market-analyst", message: "Which NYISO zones have the highest prices right now, and is congestion the reason?", expectTool: "get_latest_prices" },
  { agentId: "renewable-forecaster", message: "Forecast solar output for Phoenix, AZ over the next 48 hours.", expectTool: "get_renewable_forecast" },
  { agentId: "zero-day-triage", message: "I run Windows Server 2022 and Exchange Server 2019. What should I patch first?", expectTool: "prioritize_patches" },
  { agentId: "mission-control", message: "Brief me on Midland, TX for the next 24 hours: weather hazards and seismic activity in the Permian Basin over the last 7 days.", expectTool: "consult_agent" },
];

const agents = (await (await fetch(`${base}/api/agents`)).json()) as { id: string; deployments: { runtime: string; label: string }[] }[];
console.log(`agents: ${agents.length}`);
if (agents.length !== cases.length) throw new Error(`expected ${cases.length} agents, got ${agents.length}`);
const LABELS: Record<string, string> = { sdk: "Copilot SDK Agent", studio: "Standard Harness Agent", "studio-gh": "Microsoft Copilot Harness Agent", foundry: "Microsoft Foundry Agent" };
const badTags = agents.filter((a) => !a.deployments.length || a.deployments.some((d) => LABELS[d.runtime] !== d.label) || !a.deployments.some((d) => d.runtime === "sdk"));
if (badTags.length) throw new Error(`agents with missing or wrong deployment tags: ${badTags.map((a) => a.id).join(", ")}`);
console.log(`PASS deployment tags: ${agents.map((a) => `${a.id}=[${a.deployments.map((d) => d.runtime).join(",")}]`).join(" ")}`);

let failed = false;
const metricsBefore = ((await (await fetch(`${base}/api/metrics?window=24h`)).json()) as any).totals;
for (const c of cases) {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId: crypto.randomUUID(), ...c }),
  });
  const text = await res.text();
  const events = text.split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
  const tools = events.filter((e) => e.type === "tool_start").map((e) => e.name);
  const toolResults = events.filter((e) => e.type === "tool_end");
  const toolErrors = toolResults.filter((e) => !e.success || /^\{"error"/.test(e.result)).map((e) => e.result.slice(0, 120));
  const reply = events.filter((e) => e.type === "delta").map((e) => e.text).join("");
  const errors = events.filter((e) => e.type === "error").map((e) => e.message);
  const stats = events.find((e) => e.type === "stats")?.stats;
  const statsOk = stats?.runtime === "sdk" && stats.cost.basis === "measured" && stats.cost.usd > 0 && stats.totalMs > 0;
  const ok = tools.includes(c.expectTool) && toolErrors.length === 0 && reply.length > 80 && events.some((e) => e.type === "done") && errors.length === 0 && statsOk;
  console.log(`${ok ? "PASS" : "FAIL"} ${c.agentId} tools=[${tools.join(",")}] replyChars=${reply.length} cost=${stats ? `$${stats.cost.usd} ${stats.cost.basis}` : "missing"}`, [...errors, ...toolErrors]);
  if (!ok) failed = true;
}

// Monitoring pipeline: the turns above must show up in the metrics with real credits, tool stats and source probes.
const before = metricsBefore;
const m = (await (await fetch(`${base}/api/metrics?window=24h`)).json()) as any;
const checks: [string, boolean, string][] = [
  ["turns recorded", m.totals.turns - before.turns >= cases.length, `${m.totals.turns - before.turns} new turns`],
  ["delegated specialist turns recorded", m.totals.delegatedTurns - before.delegatedTurns >= 2 && m.recent.some((r: any) => r.delegatedBy === "mission-control"), `${m.totals.delegatedTurns - before.delegatedTurns} delegated turns, ${(m.totals.delegatedCredits - before.delegatedCredits).toFixed(2)} credits`],
  ["no failed turns", m.totals.errors - before.errors === 0, `${m.totals.errors - before.errors} new failures`],
  ["AI credits captured", m.totals.aiCredits > before.aiCredits, `${(m.totals.aiCredits - before.aiCredits).toFixed(2)} credits`],
  ["tool calls captured", m.totals.toolCalls > before.toolCalls, `${m.totals.toolCalls - before.toolCalls} tool calls`],
  ["every agent has turns", m.agents.every((a: any) => a.turns > 0), m.agents.map((a: any) => `${a.agentId}=${a.turns}`).join(" ")],
  ["upstream calls recorded", m.totals.upstreamCalls > before.upstreamCalls, `${m.totals.upstreamCalls - before.upstreamCalls} calls`],
  ["all sources probed and up", m.upstream.length === 8 && m.upstream.every((u: any) => u.status === "up"), m.upstream.map((u: any) => `${u.id}:${u.status}`).join(" ")],
  ["Copilot SDK probed", m.copilot?.ok === true, m.copilot?.detail ?? "not probed yet"],
];
const prom = await (await fetch(`${base}/metrics`)).text();
checks.push(["prometheus output", /testpilot_turns_total\{/.test(prom) && /testpilot_ai_credits_total\{/.test(prom) && /testpilot_upstream_up\{/.test(prom), `${prom.split("\n").length} lines`]);
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? "PASS" : "FAIL"} monitoring: ${name} (${detail})`);
  if (!ok) failed = true;
}
process.exit(failed ? 1 : 0);
