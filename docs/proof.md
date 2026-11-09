# Proof: the agent data is live, not mock

Every answer in this app comes from a live public API. This page shows that with screenshots: for each agent, the
app answering (with its **tool calls and raw tool results expanded**) next to the **original public source** for the same
data, captured within seconds of each other. Every image carries a banner with the URL and capture time.

All captures were taken on **2026-11-08, 21:42–21:43 CST (03:42–03:43 UTC)** by `npm run proof`. The prompt wording was
later changed from British to US spelling ("Summarise" to "Summarize"); the screenshots predate that edit and are otherwise unaffected.
The raw tool results and answers are saved in [`proof/evidence.json`](proof/evidence.json).

## Summary

| Agent | What the app reported | What the independent source showed | Match |
|---|---|---|---|
| [Grid & Market Analyst](#1-grid--market-analyst-nyiso) | N.Y.C. **$29.14**/MWh (losses +1.83), Long Island **$29.71**, West **$25.07**, system load **14,718 MW**, interval 22:40 | Raw NYISO file rows for 22:40: same values. NYISO's own dashboard map: NYC $29.14, Long Island $29.71, West $25.07; load 14,718.16 MW | exact |
| [Induced Seismicity Monitor](#2-induced-seismicity-monitor-usgs) | **158** M2+ events in the Permian box, last 30 days | USGS event-count endpoint for the same box and window: **158** | exact |
| [Field Operations Weather Advisor](#3-field-operations-weather-advisor-nws) | Showers chance 33–37 % from 21:00–02:00, 17 % at 06:00–08:00, humidity 96–100 %, winds 0–5 mph, high 64 °F | NWS hourly table and forecast page for Midland: same numbers | exact |
| [Renewable Output Forecaster](#4-renewable-output-forecaster-open-meteo) | Window starts 2026-11-08 20:00 MST, peak **667 W/m²** at 13:00 on Nov 9, peak capacity factor **0.534** | Open-Meteo API response for the same window: `shortwave_radiation` peaks at 667; 667/1000 × 0.80 = 0.534 | exact |
| [GitHub Issue Triage](#5-github-issue-triage-github) | Issues **#2911, #2907, #2906 …** newest first; **#2897**, **#2896** flagged as top urgency | github.com issues page lists the same issue numbers and titles, newest first | exact |
| [Zero-Day Triage](#6-zero-day-triage-microsoft-msrc-cisa-kev-firstorg-epss) | P0 **CVE-2026-96951** (Windows Server 2022): CVSS 8.8, EPSS **9.8%**, in CISA KEV; 1,031 CVEs matched across 2 MSRC releases | FIRST.org EPSS API: 0.09813; Microsoft Update Guide: CVSS 8.8, released Oct 13; CISA KEV page: 1,769 entries, same newest items | exact |
| [Mission Control](#7-mission-control-multi-agent-orchestrator) | Brief built from 3 delegated specialists: 3 seismic events (M2.3 to 2.5) in 7 days, wind 0 to 5 mph, 53 to 69 °F; credits 3.37 / 3.94 / 4.65 | USGS count for the same circle and window: **3**; NWS hourly table: same wind and temperatures; Monitoring tab: same per-specialist credits | exact |

## How to read the screenshots

1. **App, tool calls** (`…-app-1-tool-calls.png`): the green check rows are the actual tool calls. Open one and you see
   the arguments the agent chose and the raw result, which names its source (for example
   `"source":"NYISO public real-time zonal LBMP (mis.nyiso.com)"`).
2. **App, answer** (`…-app-2-answer.png`): the final answer, built only from those results.
3. **Source** (`…-source-N.png`): the original data fetched independently at the same moment, with the URL in the banner.

Because markets, weather and earthquakes change by the minute, a mock could not match an independent source to the
cent and the minute. The source views are aligned to what the app reported (the same interval, the same hour window,
the same query), so matching values are a like-for-like comparison.

---

## 1. Grid & Market Analyst (NYISO)

Prompt: *"Which NYISO zones have the highest prices right now, and is congestion the reason?"*

**App: tool calls.** `get_latest_prices` reports interval `11/08/2026 22:40:00`; `get_zonal_load` reports `22:25:00 EST`.

![Grid app, tool calls](proof/01-grid-market-analyst-app-1-tool-calls.png)

**Source 1: the raw NYISO file** (`mis.nyiso.com/public/csv/realtime/20261108realtime_zone.csv`). The rows for the
interval the app reported are highlighted. Compare: N.Y.C. `29.14,1.83,0.00`, LONGIL `29.71,2.40`, WEST `25.07`,
O H `24.71`, GENESE `26.02`, all identical to the app's table.

![NYISO raw file](proof/01-grid-market-analyst-source-1.png)

**Source 2: NYISO's own Real-Time Dashboard** (Real Time tab). The dashboard clock reads 22:42 EST, matching the capture
time. Map values: NYC-J $29.14, Long Island-K $29.71, Millwood-H $28.94, Dunwoodie-I $29.08, West-A $25.07,
Genesee-B $26.02, and NYS real-time load 14,718.16 MW (the app reported 14,718 MW).

![NYISO dashboard](proof/01-grid-market-analyst-source-2.png)

**App: answer.**

![Grid app, answer](proof/01-grid-market-analyst-app-2-answer.png)

## 2. Induced Seismicity Monitor (USGS)

Prompt: *"Summarize the last 30 days of M2+ earthquakes in the Permian Basin."*

**App.** The tool queries the USGS catalog with `region: permian, days: 30, minMagnitude: 2` and the answer reports
**158** events (148 in M2–3, 9 in M3–4, 1 in M4–5) with a weekly trend.

![Seismicity app, tool calls](proof/02-seismicity-monitor-app-1-tool-calls.png)

**Source 1: USGS's own event count** for the identical bounding box, magnitude and 30-day window, fetched directly:
**158**.

![USGS count](proof/02-seismicity-monitor-source-1.png)

**Source 2: the USGS event list** for the same query, with individual event IDs, times, depths and locations.

![USGS event list](proof/02-seismicity-monitor-source-2.png)

## 3. Field Operations Weather Advisor (NWS)

Prompt: *"Any weather alerts or hazards for operations near Midland, TX in the next 24 hours?"*

**App.** The agent geocodes Midland, then calls `get_active_alerts` (0 alerts as of 03:37 UTC) and
`get_hourly_forecast`.

![Weather app, tool calls](proof/03-field-weather-advisor-app-1-tool-calls.png)
![Weather app, answer](proof/03-field-weather-advisor-app-2-answer.png)

**Source 1: the National Weather Service forecast page** for Midland. Current conditions at Midland Airpark: 55 °F,
last update 8 Nov 9:35 pm CST; tonight 40 % chance of showers; Monday high 64 °F.

![NWS forecast page](proof/03-field-weather-advisor-source-1.png)

**Source 2: the NWS hourly forecast table.** Precipitation potential is 37 % for 21:00–23:00 and 33 % for 00:00–02:00,
then 17 % for 06:00–08:00; relative humidity 96–100 %; surface wind 0–5 mph. These are the figures in the app's answer.

![NWS hourly table](proof/03-field-weather-advisor-source-2.png)

## 4. Renewable Output Forecaster (Open-Meteo)

Prompt: *"Forecast solar output for Phoenix, AZ over the next 48 hours. When are the low-output windows?"*

**App.** The agent geocodes Phoenix (33.448, −112.074) and calls `get_renewable_forecast`. The answer says the data
begins 2026-11-08 20:00 MST, with peak irradiance 667 W/m² at 13:00 on Nov 9 and peak capacity factor 0.534.

![Renewable app, tool calls](proof/04-renewable-forecaster-app-1-tool-calls.png)
![Renewable app, answer](proof/04-renewable-forecaster-app-2-answer.png)

**Source: the raw Open-Meteo API response** for the same site and the same window (from 2026-11-08T20:00 local). The
`shortwave_radiation` array rises through 83, 274, 449, 581, 657 and peaks at **667** before falling to 610, 489, 318,
110. The capacity factor is derived as 667 / 1000 × 0.80 = 0.534, exactly as the tool's stated assumption.

![Open-Meteo raw response](proof/04-renewable-forecaster-source-1.png)

## 5. GitHub Issue Triage (GitHub)

Prompt: *"Triage the 15 newest open issues in github/copilot-sdk. Group them by theme and rank by urgency."*

**App.** `list_issues` is called with `repo: github/copilot-sdk, state: open, limit: 15`; the first issue in the raw
result is **#2911** ("Extension commands: let `CommandDefinition` declare an input hint and choices"). The answer ranks
real issues such as #2897 and #2896 and links each by number.

![GitHub app, tool calls](proof/05-github-triage-app-1-tool-calls.png)
![GitHub app, answer](proof/05-github-triage-app-2-answer.png)

**Source: github.com's issues page**, newest first (180 open issues at capture). The same numbers and titles appear:
#2911, #2907, #2906, #2905, #2904, #2903, #2900, #2899, #2897 and #2896.

![GitHub issues page](proof/05-github-triage-source-1.png)

## 6. Zero-Day Triage (Microsoft MSRC, CISA KEV, FIRST.org EPSS)

Prompt: *"I run Windows Server 2022, Exchange Server 2019 and SQL Server 2022. What do I patch first?"* (captured 2026-11-09 05:28 UTC)

**App.** One `prioritize_patches` call scans the two newest Microsoft security releases (2026-Nov early release, 93 CVEs;
2026-Oct, 3,491 CVEs) and CISA KEV catalog version 2026.11.06, matches 1,031 CVEs to the three products, scores the 200 most
relevant with EPSS and returns tiers **P0 = 1, P2 = 199**. The single P0 is **CVE-2026-96951** (Windows Shell Security
Feature Bypass) on Windows Server 2022: CVSS 8.8, EPSS 9.8%, in the CISA KEV catalog (added 2026-10-13, due 2026-10-16) and
flagged "Exploited" by Microsoft. The answer leads with it, notes the CISA deadline has passed, then lists the top P2 items
per product.

![Zero-Day Triage app, tool calls](proof/06-zero-day-triage-app-1-tool-calls.png)
![Zero-Day Triage app, answer](proof/06-zero-day-triage-app-2-answer.png)

**Source 1: FIRST.org EPSS API** for CVE-2026-96951 returns `epss: 0.098130000` (9.8%), percentile 0.9558 (96th), the same
numbers the app reported.

![FIRST.org EPSS API response](proof/06-zero-day-triage-source-1.png)

**Source 2: the CISA Known Exploited Vulnerabilities catalog**, newest first (1,769 entries, the same count the tool
reported): CVE-2026-19868 (SonicWall, added 2026-11-06), CVE-2024-27834 (Apple, 2026-11-04) and the rest of the first page.

![CISA KEV catalog page](proof/06-zero-day-triage-source-2.png)

**Source 3: Microsoft's Security Update Guide page for CVE-2026-96951**: released Oct 13, 2026, impact Security Feature
Bypass, max severity Important, CVSS:3.1 8.8, matching the app.

![Microsoft Security Update Guide](proof/06-zero-day-triage-source-3.png)

## 7. Mission Control (multi-agent orchestrator)

Prompt: *"I'm deciding whether to run crews and a lift at a solar site near Midland, TX over the next 48 hours. Give me a
go/no-go brief covering weather, solar output and recent seismic activity."* (captured 2026-11-09 05:52 UTC)

**App.** Mission Control has no data tools. It makes three `consult_agent` calls in the same step, one each to
`field-weather-advisor`, `renewable-forecaster` and `seismicity-monitor`. Each starts that specialist as its own Copilot SDK
session with its own prompt and live-data tools, and returns an answer. Mission Control merges them into one brief
(verdict first, a section per domain, cross-domain risks) and ends with a "Consulted" table of tools and AI credits.
Expanding a `consult_agent` row in the trace shows the question it sent and the specialist's full JSON answer.

![Mission Control app, delegation trace](proof/07-mission-control-app-1-tool-calls.png)
![Mission Control app, brief](proof/07-mission-control-app-2-answer.png)

**Source 1: USGS event count** for 100 km around Midland, M2+, last 7 days, returns **3**. The brief says "Past 7 days: 3
events, M2.3 to 2.5, the closest about 11 km south of Midland on 11/3".

![USGS count](proof/07-mission-control-source-1.png)

**Source 2: the National Weather Service hourly table** for Midland carries the same wind (0 to 5 mph), temperature
(53 to 69 °F) and 92 to 100% overnight humidity that the brief reports.

![NWS hourly table](proof/07-mission-control-source-2.png)

**Cost is attributable.** The three specialists' credits in the brief's table (3.37, 3.94, 4.65) equal what the
**Monitoring** tab records for the three delegated turns, each tagged "via Mission Control".

---

## What the proof process caught

Mission Control's first live run failed immediately: the Copilot runtime already has a built-in tool named `list_agents`
and rejected a custom tool with the same name. It was renamed `list_specialists`. A second bug showed up in the first
successful brief: its "Consulted" table reported 0 credits because delegated sessions were not wired to the usage
recorder. After the fix the table matches monitoring exactly.

Two further bugs in the Zero-Day Triage tool were caught by running it against the real feeds before its capture: the
first version scored only the first 150 matches before ranking, which dropped the exploited CVE entirely (P0 = 0), and it
labeled CISA-only entries as "Microsoft reports exploited". Both were fixed (rank, then cap at 200; separate flags) and
the live result above shows P0 = 1 with accurate reasons.

While reviewing the first capture, the grid agent's "latest" price interval was **11/09/2026 00:00**, ahead of the
22:35 wall clock. Inspecting the raw file showed NYISO appends **forward-looking 15-minute advisory intervals** after
the 5-minute actuals, and the tool had picked the last row in the file. That was a real bug, not mock data: advisory
prices were being presented as real-time actuals. `server/sources/nyiso.ts` now only treats intervals at or before the
current New York time as real-time data (the final screenshots above show the corrected 22:40 interval, and the file still
contains the advisory rows after it).

## Code-level checks

`npm run audit` automates these and writes [`proof/no-mock-audit.md`](proof/no-mock-audit.md),
[`proof/network-log.json`](proof/network-log.json) and the screenshot below. Result at capture: **PASS**.

![No-mock-data audit](proof/90-no-mock-audit.png)

- **Static scan:** 23 source files in `server/` and `web/src/` contain 0 mock/fake/placeholder/stub/fixture/`Math.random`
  markers (the two expected mentions are the UI banner saying nothing is simulated and the chat box's HTML
  `placeholder` attribute). No mock-data libraries are dependencies (faker, msw, nock, json-server, miragejs and others
  were checked) and there are no bundled data files under `server/`.
- **Runtime:** every one of the 16 tools was called with real arguments while all outbound HTTP was logged (the numbers
  below are from the latest run, so they change with each `npm run audit`; see
  [`proof/no-mock-audit.md`](proof/no-mock-audit.md) and the screenshot above). Responses carry real payload sizes (for example the NYISO
  price file is about 230 KB). Each tool contacted a public host and returned data. In the latest run one request returned
  HTTP 404: the audit ran just after midnight New York time, when NYISO had not yet published the new day's load file,
  and the tool correctly fell back to the previous day's file. The audit passes a tool when it returns data and at least
  one request succeeded, and it reports any error statuses instead of hiding them.
- **Independent agreement:** at the original capture the USGS count equaled the tool's total (158 = 158), the NYISO
  interval was 2 minutes old and not in the future, the N.Y.C. price equaled the raw CSV row ($32.15), GitHub's newest open
  issue equaled the tool's (#2911) and the NWS location matched (Midland). The latest run repeats these checks with
  current values (for example USGS 157 = 157). The security tools add four more: the CISA KEV catalog total and version, an
  EPSS score, the MSRC release's CVE count (93 = 93) and an NVD CVSS score each equal what the source itself returns.
- The agents can only reach ten public hosts, all in `server/sources/`: `api.open-meteo.com`,
  `geocoding-api.open-meteo.com`, `mis.nyiso.com`, `api.weather.gov`, `earthquake.usgs.gov`, `api.github.com`,
  `api.msrc.microsoft.com`, `www.cisa.gov`, `api.first.org` and `services.nvd.nist.gov`.
- The session permission handler rejects shell, file and arbitrary URL access, so an agent cannot read data from anywhere else.

## Scope and limits

- This proves the **Copilot SDK runtime** uses live data. The Copilot Studio versions use Studio's built-in web search
  rather than these tools, and are **not** covered by these screenshots. They are also measurably less accurate: asked the
  same Permian question on 2026-11-08, the published Studio agent answered 38 events (and a different "largest event"),
  while USGS's own count for the identical query is 158. Studio agents cannot run an API query, so treat their numbers as
  unverified until they are given the same typed tools (for example through an MCP server). The Zero-Day Triage Studio agent
  did answer "newest three CISA KEV additions" exactly (CVE-2026-19868, CVE-2024-27834, CVE-2026-119977, matching the
  catalog) because that is a direct lookup on a page Studio can search; computing a ranked patch list across three feeds
  needs the typed `prioritize_patches` tool.
- Matching an independent source at the same moment shows the data is live and correct at capture time; it is not a
  guarantee about the upstream providers' own accuracy.
- Weather, markets and earthquakes change continuously, so re-running will show different numbers that will again match
  their sources.

## Reproduce it

```bash
npm start          # terminal 1
npm run proof      # terminal 2; needs Microsoft Edge (installed with Windows), no browser download
npm run audit      # static scan + every tool's real HTTP requests + independent agreement checks
```

This regenerates every screenshot and `evidence.json` against the current data. Re-running at a different time is the
simplest demonstration that the values change with the world and not with the code.
