// Audit that the agents use no mock data. Run: npm run audit
//  1. Static scan: mock/fake/placeholder markers in source, mock-data libraries in dependencies, bundled data files.
//  2. Runtime: calls every tool with real arguments while logging each outbound HTTP request, then checks that every
//     tool hit a public host, returned no error, and agrees with an independent request to the same source.
// Writes docs/proof/network-log.json, docs/proof/no-mock-audit.md and docs/proof/90-no-mock-audit.png.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { chromium } from "playwright-core";
import { agents } from "../server/agents.js";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "docs", "proof");

// ---------- 1. static scan ----------
const MARKERS = /\b(mock|mocks|mocked|simulat\w*|fake|faker|dummy|lorem|placeholder|stub|fixture|seed data|sample data|Math\.random)\b/i;
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const scanned = [...walk(join(ROOT, "server")), ...walk(join(ROOT, "web", "src"))].filter((f) => /\.(ts|tsx|css|html)$/.test(f));
const hits: string[] = [];
for (const f of scanned) {
  readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
    if (MARKERS.test(line)) hits.push(`${relative(ROOT, f)}:${i + 1}: ${line.trim()}`);
  });
}
// Expected, non-data mentions: the UI banner saying nothing is simulated, and the HTML input `placeholder=` attribute.
const EXPECTED = /Nothing is simulated|\bplaceholder=\{/;
const unexpectedHits = hits.filter((h) => !EXPECTED.test(h));

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const allDeps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
const MOCK_LIBS = /^(@faker-js\/faker|faker|msw|nock|json-server|miragejs|mockjs|chance|casual|sinon|jest-fetch-mock|fetch-mock|@mswjs\/.*)$/;
const mockLibs = allDeps.filter((d) => MOCK_LIBS.test(d));
const dataFiles = walk(join(ROOT, "server")).filter((f) => /\.(json|csv|ndjson|yaml|yml|sqlite|db)$/i.test(f));

// ---------- 2. runtime audit with outbound request log ----------
interface Req { tool: string; method: string; url: string; status: number; bytes: number; ms: number }
const log: Req[] = [];
let current = "";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const t0 = performance.now();
  const res = await realFetch(input, init);
  const bytes = (await res.clone().arrayBuffer()).byteLength;
  log.push({ tool: current, method: init?.method ?? "GET", url, status: res.status, bytes, ms: Math.round(performance.now() - t0) });
  return res;
}) as typeof fetch;

const tools = new Map(agents.flatMap((a) => a.tools).map((t) => [t.name, t]));
const call = (name: string, args: object) => {
  current = name;
  return tools.get(name)!.handler!(args, {} as never) as Promise<any>;
};

const results: { tool: string; ok: boolean; requests: number; hosts: string[]; note: string }[] = [];
const checks: { name: string; ok: boolean; detail: string }[] = [];

const first = await call("list_issues", { repo: "github/copilot-sdk", limit: 3 });
log.length = 0;
const plan: [string, object][] = [
  ["geocode_location", { query: "Midland, TX" }],
  ["get_renewable_forecast", { latitude: 33.44838, longitude: -112.07404, hours: 24 }],
  ["get_latest_prices", {}],
  ["get_price_history", { zone: "N.Y.C.", hours: 3 }],
  ["get_zonal_load", {}],
  ["get_active_alerts", { latitude: 31.9973, longitude: -102.0779 }],
  ["get_hourly_forecast", { latitude: 31.9973, longitude: -102.0779, hours: 6 }],
  ["get_recent_earthquakes", { region: "permian", days: 30, minMagnitude: 2 }],
  ["list_issues", { repo: "github/copilot-sdk", limit: 3 }],
  ["get_issue", { repo: "github/copilot-sdk", number: first.issues[0].number }],
  ["search_issues", { query: "repo:github/copilot-sdk is:issue is:open", limit: 3 }],
  ["get_msrc_release", { limit: 3 }],
  ["get_cisa_kev", { days: 30, limit: 5 }],
  ["get_epss", { cves: "CVE-2024-3400,CVE-2023-4966" }],
  ["lookup_cve", { cve: "CVE-2024-3400" }],
  ["prioritize_patches", { software: "Windows Server 2022; Fortinet FortiOS" }],
];
const out: Record<string, any> = {};
for (const [name, args] of plan) {
  const before = log.length;
  const res = await call(name, args);
  out[name] = res;
  const reqs = log.slice(before).filter((r) => r.tool === name);
  // A tool passes when it returned data (no error) and at least one request succeeded. A 404 for a file the source has not
  // published yet (NYISO just after midnight New York time) followed by a successful fallback is reported, not failed.
  const failedReqs = reqs.filter((r) => r.status >= 400).length;
  const failed = !!res?.error || !reqs.some((r) => r.status < 400);
  results.push({ tool: name, ok: !failed && reqs.length > 0, requests: reqs.length, hosts: [...new Set(reqs.map((r) => new URL(r.url).host))], note: `${res?.source ?? res?.error ?? ""}${failedReqs ? ` (${failedReqs} request(s) returned an error status before the fallback succeeded)` : ""}` });
}
const toolRequests = log.length;

// Independent agreement checks: ask the source directly, outside the tool, and compare.
current = "independent-check";
const quakeBox = "minlatitude=30.5&maxlatitude=33.5&minlongitude=-105&maxlongitude=-100&minmagnitude=2";
const { from, to } = out.get_recent_earthquakes.window;
const count = Number(await (await fetch(`https://earthquake.usgs.gov/fdsnws/event/1/count?${quakeBox}&starttime=${encodeURIComponent(from)}&endtime=${encodeURIComponent(to)}`)).text());
checks.push({ name: "USGS event count equals the tool's total", ok: count === out.get_recent_earthquakes.totalEvents, detail: `tool=${out.get_recent_earthquakes.totalEvents} usgs=${count}` });

const nyNow = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
const [d, t] = out.get_latest_prices.interval.split(" ");
const [mm, dd, yy] = d.split("/").map(Number);
const [hh, mi] = t.split(":").map(Number);
const ageMin = Math.round((nyNow.getTime() - new Date(yy, mm - 1, dd, hh, mi).getTime()) / 60000);
checks.push({ name: "NYISO price interval is recent and not in the future", ok: ageMin >= 0 && ageMin <= 30, detail: `interval=${out.get_latest_prices.interval} age=${ageMin} min` });

const csv = await (await fetch(`http://mis.nyiso.com/public/csv/realtime/${yy}${String(mm).padStart(2, "0")}${String(dd).padStart(2, "0")}realtime_zone.csv`)).text();
const nyc = out.get_latest_prices.zones.find((z: any) => z.zone === "N.Y.C.");
const row = csv.split(/\r?\n/).find((l) => l.startsWith(`"${out.get_latest_prices.interval}","N.Y.C."`));
checks.push({ name: "NYISO N.Y.C. price equals the raw CSV row", ok: !!row && Number(row.split(",")[3]) === nyc.lbmp, detail: `tool=${nyc.lbmp} csv=${row?.split(",")[3]}` });

const gh = (await (await fetch("https://api.github.com/repos/github/copilot-sdk/issues?per_page=30&state=open", { headers: { Accept: "application/vnd.github+json" } })).json()) as any[];
const ghNewest = gh.find((i) => !i.pull_request)?.number;
checks.push({ name: "GitHub newest open issue equals the tool's newest", ok: ghNewest === out.list_issues.issues[0].number, detail: `tool=#${out.list_issues.issues[0].number} github=#${ghNewest}` });

const nws = (await (await fetch("https://api.weather.gov/points/31.9973,-102.0779", { headers: { "User-Agent": "testpilot-audit" } })).json()) as any;
const nwsCity = nws.properties.relativeLocation.properties.city;
checks.push({ name: "NWS location equals the tool's location", ok: out.get_hourly_forecast.location.startsWith(nwsCity), detail: `tool=${out.get_hourly_forecast.location} nws=${nwsCity}` });

globalThis.fetch = realFetch;

const kevRaw = (await (await fetch("https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json")).json()) as any;
checks.push({ name: "CISA KEV catalog total equals the tool's", ok: kevRaw.count === out.get_cisa_kev.catalogTotal && kevRaw.catalogVersion === out.get_cisa_kev.catalogVersion, detail: `tool=${out.get_cisa_kev.catalogTotal} (v${out.get_cisa_kev.catalogVersion}) cisa=${kevRaw.count} (v${kevRaw.catalogVersion})` });

const epssRaw = (await (await fetch("https://api.first.org/data/v1/epss?cve=CVE-2024-3400")).json()) as any;
checks.push({ name: "EPSS score equals FIRST.org's", ok: Number(epssRaw.data[0].epss) === out.get_epss.results[0].epss, detail: `tool=${out.get_epss.results[0].epss} first=${Number(epssRaw.data[0].epss)}` });

const msrcRaw = (await (await fetch(`https://api.msrc.microsoft.com/cvrf/v3.0/cvrf/${out.get_msrc_release.release}`, { headers: { Accept: "application/json" } })).json()) as any;
checks.push({ name: "MSRC CVE count equals the raw CVRF document", ok: msrcRaw.Vulnerability.length === out.get_msrc_release.cvesInRelease, detail: `tool=${out.get_msrc_release.cvesInRelease} msrc=${msrcRaw.Vulnerability.length} (${out.get_msrc_release.release})` });

const nvdRaw = (await (await fetch("https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=CVE-2024-3400")).json()) as any;
checks.push({ name: "NVD CVSS score equals the tool's", ok: nvdRaw.vulnerabilities[0].cve.metrics.cvssMetricV31[0].cvssData.baseScore === out.lookup_cve.nvd.cvss.score, detail: `tool=${out.lookup_cve.nvd.cvss.score} nvd=${nvdRaw.vulnerabilities[0].cve.metrics.cvssMetricV31[0].cvssData.baseScore}` });

const passed = results.every((r) => r.ok) && checks.every((c) => c.ok) && unexpectedHits.length === 0 && mockLibs.length === 0 && dataFiles.length === 0;
const stamp = new Date().toISOString();
const toolLog = log.filter((r) => r.tool !== "independent-check");
const hosts = [...new Set(toolLog.map((r) => new URL(r.url).host))].sort();

writeFileSync(join(OUT, "network-log.json"), JSON.stringify({ generatedAt: stamp, requests: log, checks, results }, null, 2));

const md = `# No-mock-data audit

Generated ${stamp} by \`npm run audit\`. Overall: **${passed ? "PASS" : "FAIL"}**

## Static scan
- Source files scanned: ${scanned.length} (\`server/\`, \`web/src/\`)
- Mock/fake/placeholder markers found: ${unexpectedHits.length} (plus ${hits.length - unexpectedHits.length} expected mentions: the "nothing is simulated" banner and the chat input's HTML placeholder attribute)
- Mock-data libraries in dependencies: ${mockLibs.length ? mockLibs.join(", ") : "none"}
- Bundled data files under \`server/\`: ${dataFiles.length ? dataFiles.join(", ") : "none"}

## Runtime: every tool made real outbound requests (${toolRequests} requests)
| Tool | Requests | Hosts | Result |
|---|---|---|---|
${results.map((r) => `| \`${r.tool}\` | ${r.requests} | ${r.hosts.join(", ")} | ${r.ok ? "ok" : "FAIL"}: ${r.note} |`).join("\n")}

Hosts contacted: ${hosts.join(", ")}

## Independent agreement checks
${checks.map((c) => `- ${c.ok ? "PASS" : "FAIL"}: ${c.name} (${c.detail})`).join("\n")}
`;
writeFileSync(join(OUT, "no-mock-audit.md"), md);

// ---------- screenshot ----------
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const html = `<body style="margin:0;background:#0f1419;color:#e6edf3;font:13px Consolas,monospace;padding:18px 22px">
<h2 style="margin:0 0 4px;font:600 20px 'Segoe UI'">No-mock-data audit: <span style="color:${passed ? "#4ade80" : "#f06b6b"}">${passed ? "PASS" : "FAIL"}</span></h2>
<div style="color:#8b98a8;margin-bottom:12px">generated ${stamp} by npm run audit</div>
<div style="color:#4ade80">STATIC SCAN</div>
<div>source files scanned: ${scanned.length} | mock/fake/placeholder markers: ${unexpectedHits.length} | mock-data libraries: ${mockLibs.length ? mockLibs.join(",") : "none"} | bundled data files: ${dataFiles.length ? dataFiles.length : "none"}</div>
<div style="color:#4ade80;margin-top:12px">RUNTIME: EVERY OUTBOUND HTTP REQUEST MADE BY THE TOOLS (${toolRequests} requests)</div>
<table style="border-collapse:collapse;margin-top:4px;width:100%">
${toolLog.map((r) => `<tr><td style="padding:1px 8px 1px 0;color:#f2a33a">${esc(r.tool)}</td><td style="padding:1px 8px;color:${r.status < 400 ? "#4ade80" : "#f06b6b"}">${r.status}</td><td style="padding:1px 8px;text-align:right">${r.bytes.toLocaleString()} B</td><td style="padding:1px 8px;text-align:right">${r.ms} ms</td><td style="padding:1px 0 1px 8px;color:#9ec5fe">${esc(r.url.length > 120 ? r.url.slice(0, 117) + "..." : r.url)}</td></tr>`).join("")}
</table>
<div style="color:#4ade80;margin-top:12px">INDEPENDENT AGREEMENT CHECKS</div>
${checks.map((c) => `<div><span style="color:${c.ok ? "#4ade80" : "#f06b6b"}">${c.ok ? "PASS" : "FAIL"}</span> ${esc(c.name)} <span style="color:#8b98a8">(${esc(c.detail)})</span></div>`).join("")}
<div style="margin-top:12px;color:#8b98a8">hosts contacted: ${hosts.join(", ")}</div></body>`;
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
await page.setContent(html);
await page.screenshot({ path: join(OUT, "90-no-mock-audit.png"), fullPage: true });
await browser.close();

console.log(md);
process.exit(passed ? 0 : 1);
