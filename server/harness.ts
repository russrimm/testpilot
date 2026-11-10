import { LIVE_DATA_RULES, getAgent } from "./agents.js";

/**
 * Microsoft Foundry "Managed Harness" (Copilot harness) versions of three Bropilot specialists. These run on the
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
 * Modern Copilot Studio agents (GitHub Copilot harness, authoring model CliCopilot). Same three specialists, deployed
 * with `pac copilot init --authoring-mode cli-copilot`. Display names are at most 30 characters.
 */
export const studioGhAgents = [
  { sourceId: "zero-day-triage", dir: "zero-day-triage", displayName: "Bropilot GH Zero-Day", schema: "new_BropilotGHZeroDay" },
  { sourceId: "field-weather-advisor", dir: "field-weather-advisor", displayName: "Bropilot GH Field Weather", schema: "new_BropilotGHFieldWeather" },
  { sourceId: "seismicity-monitor", dir: "seismicity-monitor", displayName: "Bropilot GH Seismicity", schema: "new_BropilotGHSeismicity" },
] as const;

const verifyEndpoints: Record<string, string[]> = {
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
        "- The Bropilot data tools (an attached MCP server) provide the typed tools named above, such as get_recent_earthquakes, get_active_alerts, get_cisa_kev, get_epss and lookup_cve. Call them FIRST for every question they can answer, and answer from their results. Do not use web search or knowledge sources for a figure a tool can return.",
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

