# Monitoring

TestPilot monitors all agent activity from inside the app. There is nothing extra to deploy, no new Azure resources and
**no added cost**: the dashboard is served by the same server, history is a local file, and the data sources are probed
with free calls. Open it from the **Monitoring** tab (or `http://127.0.0.1:3001/#monitor`).

![Monitoring dashboard, top](monitoring/dashboard-top.png)

*Top of the Monitoring tab: an overall health banner, tiles for turns, success rate, latency (p50/p95 with p99 and first
token), tool calls, AI credits, tokens and in-flight turns, then turns over time and a data-source table with each source's
status, probe latency, uptime, trend and agent-call count.*

![Monitoring dashboard, bottom](monitoring/dashboard-bottom.png)

*Bottom of the Monitoring tab: the recent-turns table, with the failed turn showing the error text the runtime returned,
next to successful turns with their duration, first-token time, tool count and credits.*

![Monitoring dashboard, middle](monitoring/dashboard-mcp.png)

*Middle of the Monitoring tab: per-tool calls, errors, average and p95 latency, credits and tokens per model, the MCP server
panel, and the start of the recent-turns strip.*

*Captured from live activity, with the real tool failure described [below](#a-real-problem-it-caught).*

## What is monitored

| Signal | How it is collected | Shown as |
|---|---|---|
| **Every agent turn**, on both runtimes (Copilot SDK and Copilot Studio) | The chat route wraps each turn: outcome, duration, time to first token | Turns, success-rate ring, p50/p95/p99 latency, turns-over-time chart, recent-turns strip and table |
| **Tool calls** | Start and end events per call; a result that starts with `{"error"` counts as failed | Per-tool calls, error rate, avg and p95 latency |
| **Tokens and AI credits** (SDK) | The SDK's per-call `assistant.usage` events, including the server-reported credits | Credits, USD ($0.01 per credit), tokens in/out/cached, per agent and per model |
| **Copilot Studio usage** | Turn count and latency; credits are a floor from the published rate (2 per answer) | Marked "estimate, not measured" everywhere it appears |
| **Real calls to the data sources** | A hook in the shared HTTP client records host, latency and status for every call an agent's tool makes | "Agent calls" and p95 per source |
| **Data-source health** | Probes every 2 minutes (see below) | Up/degraded/down status, latency, uptime, trend sparkline |
| **Copilot SDK connection** | Authentication check every 2 minutes | Up/down with the signed-in account |
| **In flight now** | Counted while a turn is running | Tile |

### Data-source probes

| Source | Probe | Extra signal |
|---|---|---|
| GitHub | `GET /rate_limit` (does not use up quota) | **Rate-limit remaining** with a quota bar |
| NOAA Weather Service | `GET api.weather.gov/` | |
| USGS Earthquakes | `GET /fdsnws/event/1/version` | |
| NYISO | `HEAD` of today's price file (yesterday's just after midnight New York time) | **Data freshness** from `Last-Modified` |
| Open-Meteo | A one-hour forecast for a fixed point | |
| Microsoft MSRC | `GET /cvrf/v3.0/updates` (release list) | |
| CISA KEV catalog | `HEAD` of the catalog JSON | |
| FIRST.org EPSS | EPSS score for one CVE | |

Status: **up** (last probe succeeded in under 5 s), **degraded** (last probe failed or was slow), **down** (the last two
or more probes failed). Status is always shown with an icon and a word, not only a color.

### Data Sources latency animation

The Data Sources panel includes an **opt-in, silent 10-second animation** of a captured probe-latency snapshot.
It is **not a live chart or measured latency history**: only the final values come from telemetry. The two
overtakes are illustration, not historical events. Longer lines mean slower probes; amber identifies the
**highest latency**, not the best-performing source. Data and labels settle at 8 seconds; only the highest-latency
line's cap extends by 16 pixels and flares once during the final hold, returning to rest on frame 299.

The snapshot was captured from the existing local `GET /api/metrics?window=1h` response at
**2026-11-14 04:47:27.626 UTC**. The sanitized source, including each probe's own `lastCheckAt`, is
[`media/data-sources/assets/latency.mjs`](../media/data-sources/assets/latency.mjs). No agent turns were generated.
Final latencies: Microsoft MSRC 684 ms, NYISO 511 ms, USGS 445 ms, NOAA 325 ms, Open-Meteo 311 ms,
CISA KEV 255 ms, FIRST.org EPSS 136 ms, GitHub 107 ms. The Copilot SDK check does not measure latency,
so it is explicitly marked **Not measured**, never zero.

The default view is a responsive, accessible static list of those captured values. Animation never starts on
page load, never loops, and is disabled for reduced-motion preferences (including changes during playback).
On narrow screens the video scrolls horizontally rather than shrinking its labels below a readable size.
The original live table, status, uptime, history sparklines, agent-call counts, quotas, time-window controls and
5-second polling remain separate and unchanged. Its measurements may differ from the captured snapshot.

Editable HyperFrames source: [`media/data-sources`](../media/data-sources/).
Video: [`web/public/media/data-sources-latency.mp4`](../web/public/media/data-sources-latency.mp4).
The 688 x 496 composition fits the approximately 686 px content width measured in the existing 720 px
desktop panel at a 1500 px viewport. See its [review](../media/data-sources/REVIEW.md) for reproduction and checks.

## Alert rules (all evaluated over the selected time window)

| Condition | Warning | Critical | Minimum sample |
|---|---|---|---|
| Turn failure rate | 5% or more | 20% or more | 5 finished turns |
| One agent failing | n/a | 50% or more of its turns | 3 turns |
| Tool error rate | 10% or more | 25% or more | 5 tool calls |
| Turn latency p95 | above 60 s | above 120 s | 3 turns |
| Data source | degraded | down | n/a |
| GitHub rate limit | 10% or 5 requests left | 0 left | n/a |
| NYISO data freshness | file older than 30 min | n/a | n/a |
| Copilot SDK | n/a | not authenticated or unreachable | n/a |
| Daily AI-credit budget (optional) | 80% of budget | 100% of budget | set `MONITOR_CREDIT_BUDGET_PER_DAY` |

Overall health is **Critical** if any alert is critical, **Degraded** if any is a warning, **Healthy** otherwise, and
**No activity yet** before the first turn. The Monitoring tab shows the current state as a colored dot, polled every 15 s.
Aborted turns (the user pressed Stop) are shown but excluded from success rate and latency. The minimum samples stop a
single failure from turning a quiet dashboard red. The rules are unit tested (`npm test`, 15 tests).

## A real problem it caught

While generating the first real traffic for this dashboard, the Grid & Market Analyst's `get_zonal_load` tool failed with
`mis.nyiso.com returned HTTP 404`. The dashboard showed the tool at 100% errors and raised "Elevated tool error rate".
Cause: it was just past midnight in New York, and NYISO publishes the new day's load file later than the price file. The
agent had still answered (using the price data) so the turn counted as successful, which is exactly why tool-level
monitoring matters. The three NYISO tools and the health probe now fall back to the previous day's file. The failed
call remains in the history and in the screenshot above.

## Endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/metrics?window=15m\|1h\|24h\|7d` | Full JSON snapshot used by the dashboard (health, alerts, totals, series, agents, tools, sources, recent turns) |
| `GET /metrics` | Prometheus text format. Counters cover the current process so they stay monotonic |

Prometheus series: `testpilot_turns_total{agent,runtime,status}`, `testpilot_turn_duration_seconds_sum`,
`testpilot_turn_duration_p95_seconds`, `testpilot_tool_calls_total{tool,status}`, `testpilot_ai_credits_total{agent,model}`,
`testpilot_tokens_total{type}`, `testpilot_upstream_up{source}`, `testpilot_upstream_probe_ms`, `testpilot_active_turns`,
`testpilot_health` (0 healthy, 1 degraded, 2 critical). Before the rename to TestPilot (2026-11-10) these were `bropilot_*`;
update dashboards and alerts that use the old names.

```yaml
# prometheus.yml (Grafana, Azure Monitor managed Prometheus, or any scraper)
scrape_configs:
  - job_name: testpilot
    scrape_interval: 30s
    static_configs:
      - targets: ["127.0.0.1:3001"]
```

Scraping only helps if the scraper can reach the server; it binds to `127.0.0.1` by default. Sending the metrics to a
hosted service (Azure Monitor, Application Insights, Grafana Cloud) is optional and **would add cost**, see
[cost.md](cost.md).

## Data, privacy and limits

- **Stored locally** in `data/telemetry.jsonl` (gitignored): per turn the agent, runtime, model, outcome, timings, tool
  names and outcomes, token and credit counts, and a short error message. **Prompts and answers are not stored.** The
  conversation id is truncated to 8 characters. Set `TESTPILOT_DATA_DIR` to move it.
- **Retention:** 7 days. Expired and corrupt lines are removed on every start, and memory is capped at 10,000 turns.
- **Visibility:** only turns that go through this app, on either runtime. Chats in Copilot Studio's own test panel or in
  other channels are not seen. Studio-side credit consumption is shown only as an estimate; the real figure is in the
  Power Platform admin center.
- **Single process:** history and probes live in the Node process. Running several instances gives several separate views.
- **Not authenticated:** `/api/metrics` and `/metrics` have no login because the server listens on localhost only. Put
  authentication in front of them before exposing the port.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `MONITOR_CREDIT_BUDGET_PER_DAY` | unset | Raises warning at 80% and critical at 100% of this many AI credits in 24 hours |
| `TESTPILOT_DATA_DIR` | `./data` | Where `telemetry.jsonl` is kept (was `BROPILOT_DATA_DIR`) |
| `GITHUB_TOKEN` | unset | Raises the GitHub quota the dashboard shows from 60 to 5,000 per hour |

## Verify it

```bash
npm test               # 15 unit tests: aggregation, percentiles, every alert threshold, persistence, Prometheus format
npm start              # then, in another terminal:
npm run smoke          # chats with all 6 agents and checks the monitoring pipeline end to end
npm run monitor:shot   # re-captures the screenshots above from live activity
```

The unit tests use synthetic records in a temporary folder so thresholds can be exercised without disturbing real data.
The dashboard itself only ever shows real activity.
