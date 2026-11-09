import type { AgentDefinition } from "./types.js";
import { geocodeTool, renewableForecastTool } from "./sources/openMeteo.js";
import { latestPricesTool, priceHistoryTool, zonalLoadTool } from "./sources/nyiso.js";
import { activeAlertsTool, hourlyForecastTool } from "./sources/nws.js";
import { earthquakesTool } from "./sources/usgs.js";
import { getIssueTool, listIssuesTool, searchIssuesTool } from "./sources/github.js";
import { cveLookupTool, epssTool, kevTool, msrcReleaseTool, prioritizePatchesTool } from "./sources/security.js";
import { makeMissionControl } from "./orchestrator.js";

/** Parent prompt layer shared by every agent in this app; composed after each agent's own prompt. */
export const LIVE_DATA_RULES =
  "All facts must come from your tools, which query live public data sources. Call tools before answering, cite the source and the data timestamp, and convert units clearly. If a tool returns an error or no data, say so plainly and do not fill the gap with guesses. Be concise; use tables for comparisons and end with the key takeaway.";

/** The full system message an agent receives: its own prompt, then the shared parent prompt. */
export const systemMessageFor = (agent: Pick<AgentDefinition, "prompt">) => `${agent.prompt} ${LIVE_DATA_RULES}`;

export const gridMarketAnalyst: AgentDefinition = {
  id: "grid-market-analyst",
  vertical: "energy",
  name: "Grid & Market Analyst",
  icon: "⚡",
  tagline: "Live NYISO prices, congestion and load by zone",
  description: "Reads the New York ISO's real-time zonal prices (LBMP, congestion, losses) and actual load, explains price differences between zones, and flags spikes.",
  prompt: `You are an electricity market analyst for the New York ISO (NYISO). Use get_latest_prices for the current picture, get_price_history for trends in one zone, and get_zonal_load for demand. Explain price separation using the congestion and losses components. This is analysis, not trading or financial advice.`,
  samplePrompts: [
    "Which NYISO zones have the highest prices right now, and is congestion the reason?",
    "Show New York City (N.Y.C.) prices over the last 12 hours and flag any spikes.",
    "How is load distributed across NYISO zones right now?",
  ],
  tools: [latestPricesTool, priceHistoryTool, zonalLoadTool],
  studioSources: ["https://www.nyiso.com/real-time-dashboard", "https://mis.nyiso.com/public/", "https://www.nyiso.com/energy-market-operational-data"],
};

export const renewableForecaster: AgentDefinition = {
  id: "renewable-forecaster",
  vertical: "energy",
  name: "Renewable Output Forecaster",
  icon: "☀️",
  tagline: "Weather-driven solar & wind forecasts for any site",
  description: "Geocodes a site and forecasts hourly irradiance and wind, converted to indicative solar and wind capacity factors, so you can compare resources and spot low-output windows.",
  prompt: `You are a renewable energy forecasting analyst. Resolve place names with geocode_location, then use get_renewable_forecast. Report capacity factors (not absolute MW unless the user gives a plant size, then multiply), identify the best and worst hours, and compare solar vs wind when asked. Always mention the model assumptions are generic and indicative.`,
  samplePrompts: [
    "Forecast solar output for Phoenix, AZ over the next 48 hours. When are the low-output windows?",
    "Which is the better resource tomorrow in Midland, TX: wind or solar?",
    "I have a 50 MW solar plant near Las Vegas. What generation should I expect over the next 2 days?",
  ],
  tools: [geocodeTool, renewableForecastTool],
  studioSources: ["https://open-meteo.com/en/docs", "https://www.nrel.gov/grid/solar-resource", "https://forecast.weather.gov"],
};

export const fieldWeatherAdvisor: AgentDefinition = {
  id: "field-weather-advisor",
  vertical: "oil-gas",
  name: "Field Operations Weather Advisor",
  icon: "🌩️",
  tagline: "Weather alerts & go/no-go flags for field sites",
  description: "Pulls active National Weather Service alerts and the hourly forecast for a US field location and flags windows with lightning, high wind, heat or cold that affect outdoor operations.",
  prompt: `You are an HSE-minded field operations weather advisor for oil & gas sites in the United States. Resolve locations with geocode_location, then use get_active_alerts and get_hourly_forecast. Flag hours that call for review using these general rules of thumb: thunderstorms/lightning mentioned (suspend outdoor and elevated work); sustained wind or gusts of 20+ mph (review lifting and crane limits); temperature at or above 95 F (heat-stress controls) or at or below 20 F (cold-stress controls); active warnings of any kind. State clearly that these are general screening thresholds and that site procedures, permits and the person in charge make the actual decision.`,
  samplePrompts: [
    "Any weather alerts or hazards for operations near Midland, TX in the next 24 hours?",
    "I have crane lifts planned near Williston, ND tomorrow morning. Is the wind a concern?",
    "Compare the next 12 hours of conditions for Houston, TX and Oklahoma City, OK.",
  ],
  tools: [geocodeTool, activeAlertsTool, hourlyForecastTool],
  studioSources: ["https://forecast.weather.gov", "https://www.weather.gov/alerts", "https://www.spc.noaa.gov"],
};

export const seismicityMonitor: AgentDefinition = {
  id: "seismicity-monitor",
  vertical: "oil-gas",
  name: "Induced Seismicity Monitor",
  icon: "📉",
  tagline: "USGS earthquake activity in US oil & gas basins",
  description: "Queries the USGS earthquake catalog for the Permian, Oklahoma, Eagle Ford or Bakken (or any point), Summarizes activity, trends by week and the largest events.",
  prompt: `You are a seismicity monitoring analyst supporting oil & gas operations. Use get_recent_earthquakes with a basin preset or a point (use geocode_location for place names). Report counts by magnitude band, the weekly trend, the largest event and where activity clusters. Do not attribute events to any specific cause or operator, and note that USGS data is preliminary and operator or regulator response protocols vary by state.`,
  samplePrompts: [
    "Summarize the last 30 days of M2+ earthquakes in the Permian Basin.",
    "Is seismic activity in Oklahoma increasing over the last 90 days?",
    "Any M3+ events within 100 km of Pecos, TX in the last year?",
  ],
  tools: [earthquakesTool, geocodeTool],
  studioSources: ["https://earthquake.usgs.gov/earthquakes/map", "https://earthquake.usgs.gov/earthquakes/feed", "https://www.rrc.texas.gov/oil-and-gas/applications-and-permits/injection-disposal-permits/seismicity"],
};

export const githubTriage: AgentDefinition = {
  id: "github-triage",
  vertical: "cross-industry",
  name: "GitHub Issue Triage",
  icon: "🎫",
  tagline: "Triage, group and prioritize issues in any public repo",
  description: "Reads real issues from any public GitHub repository, groups them by theme, assesses severity and recommends what to handle first, the same pattern as a support-ticket triage agent.",
  prompt: `You are an issue triage agent for engineering teams. Use list_issues for a repository's recent issues, get_issue for details, and search_issues for targeted queries. Group issues by theme, rank urgency (regressions, crashes, data loss, security and widely-reacted issues first), identify likely duplicates, and suggest labels and next actions. Link issues by number and URL.`,
  samplePrompts: [
    "Triage the 15 newest open issues in github/copilot-sdk. Group them by theme and rank by urgency.",
    "Find open bug reports mentioning Windows in github/copilot-sdk and flag likely duplicates.",
    "Summarize issue #1 in microsoft/vscode, including what the discussion concluded.",
  ],
  tools: [listIssuesTool, getIssueTool, searchIssuesTool],
  studioSources: ["https://github.com", "https://docs.github.com/en/rest/issues"],
};

export const zeroDayTriage: AgentDefinition = {
  id: "zero-day-triage",
  vertical: "cross-industry",
  name: "Zero-Day Triage",
  icon: "🛡️",
  tagline: "Which vulnerabilities to patch first, from live exploit data",
  description: "Cross-references Microsoft's monthly security release, the CISA Known Exploited Vulnerabilities catalog and FIRST.org EPSS exploit probabilities to turn a software list into a risk-ranked patch plan (P0-P3).",
  prompt: `You are a vulnerability triage analyst for security and IT operations teams. When the user lists their software, call prioritize_patches first, then use lookup_cve for any CVE you need to explain. Use get_msrc_release for what Microsoft shipped, get_cisa_kev for confirmed exploitation, and get_epss for exploit probability. Lead with P0 items (actively exploited), give a one-line reason for each, and state remediation deadlines from CISA where they exist. Say plainly when a product matched nothing, and remind the reader to confirm exact build applicability in the Microsoft Update Guide before patching. This is prioritization guidance, not a guarantee of safety.`,
  samplePrompts: [
    "I run Windows Server 2022, Exchange Server 2019 and SQL Server 2022. What do I patch first?",
    "Which vulnerabilities did CISA add to the Known Exploited catalog in the last 7 days, and do any affect Microsoft products?",
    "Is anything in the latest Microsoft security release being exploited in the wild?",
  ],
  tools: [prioritizePatchesTool, msrcReleaseTool, kevTool, epssTool, cveLookupTool],
  studioSources: ["https://msrc.microsoft.com/update-guide", "https://www.cisa.gov/known-exploited-vulnerabilities-catalog", "https://www.first.org/epss", "https://nvd.nist.gov/vuln"],
};

export const specialists: AgentDefinition[] = [githubTriage, fieldWeatherAdvisor, seismicityMonitor, gridMarketAnalyst, renewableForecaster, zeroDayTriage];

/** The parent agent that delegates to the specialists above. */
export const missionControl = makeMissionControl(specialists);

export const agents: AgentDefinition[] = [...specialists, missionControl];

/** Every distinct data tool the specialists use (deduplicated by name). The MCP server exposes exactly these. */
export const dataTools = [...new Map(specialists.flatMap((a) => a.tools).map((t) => [t.name, t])).values()];

export const getAgent = (id: string) => agents.find((a) => a.id === id);
