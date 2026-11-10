import { LIVE_DATA_RULES, getAgent } from "./agents.js";

/**
 * Microsoft Foundry "Managed Harness" (Copilot harness) versions of six TestPilot specialists. These run on the
 * Foundry-managed Copilot harness, so they call live public APIs themselves with the harness's built-in web tool
 * (and shell, where noted) instead of this app's typed tools. Their prompts are the specialists' own L2 prompts, the
 * shared L1 parent prompt, and the harness layer below, which names the exact endpoints to use.
 */
export interface HarnessAgent {
  /** Specialist this agent is derived from (server/agents.ts). */
  sourceId: string;
  /** Foundry agent and azd service name. */
  name: string;
  /** Copilot toolset built-ins to enable. */
  builtins: ("web" | "shell")[];
  /** Live endpoints the agent should call, with how to use them. */
  endpoints: string[];
  /** Tool-specific guidance that replaces references to the typed tools in the original prompt. */
  method: string;
}

export const HARNESS_MODEL = "gpt-5.4-mini";

export const harnessAgents: HarnessAgent[] = [
  {
    sourceId: "zero-day-triage",
    name: "zero-day-triage-harness",
    builtins: ["web", "shell"],
    endpoints: [
      "CISA Known Exploited Vulnerabilities (JSON, about 1.5 MB; download it with the shell and filter, do not paste it): https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json . Fields: cveID, vendorProject, product, vulnerabilityName, dateAdded, dueDate, knownRansomwareCampaignUse.",
      "FIRST.org EPSS (probability of exploitation in 30 days, up to 50 CVEs per call): https://api.first.org/data/v1/epss?cve=CVE-A,CVE-B",
      "NVD CVE detail (5 requests per 30 seconds without a key): https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=CVE-YYYY-NNNN",
      "Microsoft Security Response Center release list: https://api.msrc.microsoft.com/cvrf/v3.0/updates (send the header Accept: application/json). The full release documents at https://api.msrc.microsoft.com/cvrf/v3.0/cvrf/<ID> can be about 30 MB, so process them with the shell and extract only what you need: Vulnerability[].CVE, Title.Value, CVSSScoreSets[].BaseScore, and Threats[] where Type 1 holds strings such as 'Exploited:Yes'.",
    ],
    method:
      "Method: keep every command's output small, because large outputs overload the model's rate limit. Download files to disk with the shell and filter them with a short Python or jq program that prints at most 40 lines; never print or paste raw JSON, and never print more than 40 lines from any single command. For a software list: (1) filter the KEV catalog to entries whose vendorProject or product matches; (2) fetch the latest MSRC release that covers the products, load it in Python, keep only the CVEs affecting those products whose Threats show Exploited:Yes or whose CVSS base score is 8.5 or higher, and print just CVE, title, CVSS and flags; (3) fetch EPSS for at most 20 candidates in one call; (4) rank. P0 = in CISA KEV or Microsoft says Exploited:Yes. P1 = EPSS 10% or higher, or CVSS 9 or higher with public disclosure. P2 = EPSS 1% or higher, or CVSS 7 or higher. P3 = the rest (you may summarize P3 as a count). Lead with P0 items and give each a one-line reason and the CISA due date. Say plainly when a product matched nothing, and remind the reader to confirm exact build applicability in the Microsoft Update Guide before patching.",
  },
  {
    sourceId: "field-weather-advisor",
    name: "field-weather-advisor-harness",
    builtins: ["web"],
    endpoints: [
      "Geocoding (place name to coordinates): https://geocoding-api.open-meteo.com/v1/search?name=Midland&count=1&country_code=US",
      "NWS point lookup (returns the forecastHourly URL for the point): https://api.weather.gov/points/{latitude},{longitude}",
      "NWS hourly forecast: the properties.forecastHourly URL from the point lookup (send a User-Agent header such as bropilot-harness)",
      "NWS active alerts for a point: https://api.weather.gov/alerts/active?point={latitude},{longitude}",
    ],
    method:
      "Method: resolve the location, fetch active alerts and the hourly forecast, and report the hours that call for review using the thresholds in your original prompt. Quote the forecast's own update time.",
  },
  {
    sourceId: "seismicity-monitor",
    name: "seismicity-monitor-harness",
    builtins: ["web", "shell"],
    endpoints: [
      "USGS earthquake query (GeoJSON): https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&orderby=time&minmagnitude=2&starttime=<ISO time>&minlatitude=..&maxlatitude=..&minlongitude=..&maxlongitude=.. (or latitude, longitude and maxradiuskm for a circle). Limit is 20000 events.",
      "USGS event count for the same filters, for cross-checking: https://earthquake.usgs.gov/fdsnws/event/1/count?<same filters>",
      "Basin boxes (minlatitude,maxlatitude,minlongitude,maxlongitude): Permian 30.5,33.5,-105,-100; Oklahoma 33.6,37,-103,-94.4; Eagle Ford 28,30.2,-100.2,-96.8; Bakken 46,49,-105,-101.",
      "Geocoding for place names: https://geocoding-api.open-meteo.com/v1/search?name=Pecos&count=1&country_code=US",
    ],
    method:
      "Method: query the catalog for the requested area and window, then use the shell to count events by magnitude band and by week (week -0 is the most recent seven days) and to find the largest event. Confirm the total against the count endpoint and say if they differ.",
  },
  {
    sourceId: "github-triage",
    name: "github-triage-harness",
    builtins: ["web", "shell"],
    endpoints: [
      "GitHub issues for a repository (newest first; the list also contains pull requests, which carry a pull_request field and must be dropped): https://api.github.com/repos/{owner}/{repo}/issues?state=open&per_page=100&sort=created&direction=desc (add &labels=a,b to filter). Useful fields: number, title, state, labels[].name, user.login, comments, reactions.total_count, created_at, updated_at, html_url, body.",
      "One issue: https://api.github.com/repos/{owner}/{repo}/issues/{number} and its first comments: https://api.github.com/repos/{owner}/{repo}/issues/{number}/comments?per_page=10",
      "Issue search (include is:issue so pull requests are excluded): https://api.github.com/search/issues?q=<url-encoded query such as repo:owner/name is:issue is:open label:bug windows>&per_page=15&sort=updated&order=desc",
      "Send the headers Accept: application/vnd.github+json and a User-Agent such as bropilot-harness. Unauthenticated calls are limited to 60 per hour (search: 10 per minute); if you are rate limited, say so.",
    ],
    method:
      "Method: fetch the issues with the shell (curl), then use a short Python or jq program to drop pull requests, trim each body to 300 characters and print at most 40 lines; never paste raw JSON. Group the issues by theme, rank urgency, mark likely duplicates, and link each issue by number and URL.",
  },
  {
    sourceId: "grid-market-analyst",
    name: "grid-market-analyst-harness",
    builtins: ["web", "shell"],
    endpoints: [
      "NYISO real-time zonal prices (CSV, one file per day, the date is in New York time): http://mis.nyiso.com/public/csv/realtime/YYYYMMDDrealtime_zone.csv . Columns: Time Stamp, Name, PTID, LBMP ($/MWHr), Marginal Cost Losses ($/MWHr), Marginal Cost Congestion ($/MWHr). Time Stamp is New York local time (MM/DD/YYYY HH:mm:ss). The file holds 5-minute actuals followed by forward-looking 15-minute advisory intervals, so treat only the intervals at or before the current New York time as real-time data.",
      "NYISO real-time integrated load (CSV, same naming): http://mis.nyiso.com/public/csv/pal/YYYYMMDDpal.csv . Columns: Time Stamp, Time Zone, Name, PTID, Load (MW). The system total is the sum of the zones at the latest Time Stamp.",
      "Just after midnight today's file may be missing or have no actuals yet; use yesterday's file then. Zone names are the Name column (for example N.Y.C., LONGIL, WEST, CAPITL).",
    ],
    method:
      "Method: download the CSV files with the shell (curl) and analyze them with a short Python program that prints at most 40 lines. For current prices, take the latest actual interval for every zone and report LBMP with its congestion and losses components; for a trend, use the last N hours of one zone and report hourly mean, min and max; for load, take the latest interval for every zone. Explain price separation with the congestion and losses components. Quote the interval time and say it is New York local time. This is analysis, not trading or financial advice.",
  },
  {
    sourceId: "renewable-forecaster",
    name: "renewable-forecaster-harness",
    builtins: ["web", "shell"],
    endpoints: [
      "Geocoding (place name to coordinates): https://geocoding-api.open-meteo.com/v1/search?name=Midland&count=5&country_code=US",
      "Open-Meteo hourly forecast: https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&hourly=temperature_2m,cloud_cover,shortwave_radiation,wind_speed_100m,wind_gusts_10m&wind_speed_unit=ms&forecast_days=5&timezone=auto . Times are in the site's local timezone; start from the current hour and cover at most the horizon asked for (default 48 hours, at most 96).",
    ],
    method:
      "Method: fetch the forecast with the shell (curl) and compute capacity factors in Python, printing at most 40 lines. Solar capacity factor = min(1, max(0, shortwave_radiation / 1000 x 0.80)). Wind capacity factor from the 100 m wind speed v in m/s: 0 if v < 3 or v >= 25; 1 if v >= 12; otherwise (v^3 - 27) / (12^3 - 27). Report per-day mean solar and wind capacity factors and the best and worst hours. State that these generic models are indicative only, not plant-specific.",
  },
];

export const harnessLayer = (h: HarnessAgent) =>
  `Runtime: you run on the Microsoft Foundry managed Copilot harness. You have no typed data tools; call the live public endpoints below yourself with the built-in web tool${h.builtins.includes("shell") ? " and, for large files and calculations, the shell" : ""}. Never answer from memory: if an endpoint fails, say so. Use these endpoints:\n${h.endpoints.map((e) => `- ${e}`).join("\n")}\n${h.method} Where your original prompt names tools such as get_*, prioritize_patches or lookup_cve, use the endpoints above instead.`;

/** The full instructions deployed to Foundry: original prompt, shared parent prompt, then the harness layer. */
export function harnessInstructionsFor(h: HarnessAgent): string {
  const source = getAgent(h.sourceId);
  if (!source) throw new Error(`Unknown source agent ${h.sourceId}`);
  return `${source.prompt} ${LIVE_DATA_RULES}\n\n${harnessLayer(h)}`;
}

/**
 * Modern Copilot Studio agents (GitHub Copilot harness, authoring model CliCopilot). The six specialists, deployed
 * with `pac copilot init --authoring-mode cli-copilot`. Display names are at most 30 characters. They were created under the
 * app's former name, Bropilot; schema names cannot be renamed in place, so the names and schemas below are unchanged.
 */
export const studioGhAgents = [
  { sourceId: "zero-day-triage", dir: "zero-day-triage", displayName: "Bropilot GH Zero-Day", schema: "new_BropilotGHZeroDay" },
  { sourceId: "field-weather-advisor", dir: "field-weather-advisor", displayName: "Bropilot GH Field Weather", schema: "new_BropilotGHFieldWeather" },
  { sourceId: "seismicity-monitor", dir: "seismicity-monitor", displayName: "Bropilot GH Seismicity", schema: "new_BropilotGHSeismicity" },
  { sourceId: "github-triage", dir: "github-triage", displayName: "Bropilot GH Issue Triage", schema: "new_BropilotGHIssueTriage" },
  { sourceId: "grid-market-analyst", dir: "grid-market-analyst", displayName: "Bropilot GH Grid Analyst", schema: "new_BropilotGHGridAnalyst" },
  { sourceId: "renewable-forecaster", dir: "renewable-forecaster", displayName: "Bropilot GH Renewables", schema: "new_BropilotGHRenewables" },
] as const;

const verifyEndpoints: Record<string, string[]> = {
  "github-triage": ["https://api.github.com/repos/OWNER/REPO/issues?state=open&per_page=30", "https://api.github.com/search/issues?q=repo:OWNER/REPO+is:issue+is:open"],
  "grid-market-analyst": ["http://mis.nyiso.com/public/csv/realtime/YYYYMMDDrealtime_zone.csv", "http://mis.nyiso.com/public/csv/pal/YYYYMMDDpal.csv"],
  "renewable-forecaster": ["https://api.open-meteo.com/v1/forecast?latitude=LAT&longitude=LON&hourly=shortwave_radiation,wind_speed_100m&wind_speed_unit=ms&timezone=auto"],
  "zero-day-triage": [
    "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
    "https://api.first.org/data/v1/epss?cve=CVE-YYYY-NNNN",
    "https://api.msrc.microsoft.com/cvrf/v3.0/updates",
  ],
  "field-weather-advisor": ["https://api.weather.gov/alerts/active?point=LAT,LON", "https://api.weather.gov/points/LAT,LON"],
  "seismicity-monitor": [
    "https://earthquake.usgs.gov/fdsnws/event/1/count?minmagnitude=2&starttime=YYYY-MM-DD&minlatitude=..&maxlatitude=..&minlongitude=..&maxlongitude=..",
    "https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&orderby=magnitude&limit=1&minmagnitude=2&starttime=YYYY-MM-DD",
  ],
};

/**
 * Instructions for the Copilot Studio GitHub Copilot harness version (no braces: Copilot Studio parses them as Power Fx).
 * With `withMcp`, the Bropilot MCP server is attached to the agent, so it must prefer those typed tools.
 */
export function studioGhInstructionsFor(sourceId: string, withMcp = false): string {
  const source = getAgent(sourceId);
  if (!source) throw new Error(`Unknown source agent ${sourceId}`);
  const layer = (withMcp
    ? [
        "COPILOT STUDIO GITHUB COPILOT HARNESS RUNTIME WITH THE BROPILOT DATA TOOLS",
        `- The Bropilot data tools (an attached MCP server) provide the typed tools named above. Call them FIRST for every question they can answer, and answer from their results. Your own tools are: ${source.tools.map((t) => t.name).join(", ")}. Do not use web search or knowledge sources for a figure a tool can return.`,
        "- Use knowledge sources only as a fallback when no tool covers the question or a tool fails, and say which source you used.",
        "- Never present a figure you did not get from a tool or a source. If you cannot find current data, say so plainly and do not estimate.",
        "- Counts and rankings from search results can be incomplete. When you report one that did not come from a tool, say so, and give the exact source URL the reader can open to verify it. Authoritative API URLs to offer for verification:",
      ]
    : [
        "COPILOT STUDIO GITHUB COPILOT HARNESS RUNTIME",
        "- You do not have the typed API tools mentioned above, and your sandbox cannot call public APIs directly. Wherever the guidance names a tool, search your knowledge sources instead.",
        "- Never present a figure you did not find in a knowledge source. If you cannot find current data, say so plainly and do not estimate.",
        "- Counts and rankings from search results can be incomplete. When you report one, say so, and give the exact source URL the reader can open to verify it. Authoritative API URLs to offer for verification:",
      ]
  )
    .concat(verifyEndpoints[sourceId].map((u) => `  - ${u}`))
    .join("\n");
  return `${source.prompt} ${LIVE_DATA_RULES}\n\n${layer}`;
}

