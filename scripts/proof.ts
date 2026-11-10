// Captures proof that agent answers come from live public sources: for each agent, screenshots of the app (tool-call
// trace + answer) and of the original public source for the same data, taken moments apart. Every image carries a
// banner with the URL and capture time, and the source views are aligned to what the app reported (same interval,
// same hour window, same query).
//   npm start            (in another terminal)
//   npm run proof        -> docs/proof/*.png and docs/proof/evidence.json
// Uses Microsoft Edge (installed with Windows) through Playwright; no browser download is needed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { agents } from "../server/agents.js";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3001";
const OUT = join(import.meta.dirname, "..", "docs", "proof");
mkdirSync(OUT, { recursive: true });

const nyDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).replaceAll("-", "");
const stamp = () => new Date().toISOString();

interface ToolTrace { name: string; args: string; result: string; status: string }

interface Source {
  label: string;
  url: string;
  /** "page" opens the URL in the browser; "raw" fetches it and shows the exact response body. */
  mode: "page" | "raw";
  /** Raw mode: highlight (and scroll to) lines containing this text, e.g. the interval the app reported. */
  highlight?: string;
  zoom?: number;
  /** Page mode: text of a tab/button to click once loaded. */
  click?: string;
  /** Page mode: scroll so the first element containing this text is at the top of the capture. */
  scrollTo?: string;
  settleMs?: number;
}

interface Ctx { tools: ToolTrace[]; sentAt: string }
interface Case { agentId: string; sources: (ctx: Ctx) => Source[] | Promise<Source[]> }

const days30 = new Date(Date.now() - 30 * 86_400_000).toISOString();
const usgsBox = "minlatitude=30.5&maxlatitude=33.5&minlongitude=-105&maxlongitude=-100&minmagnitude=2";

const cases: Case[] = [
  {
    agentId: "grid-market-analyst",
    sources: ({ tools }) => {
      const interval = tools.find((t) => t.name === "get_latest_prices")?.result.match(/"interval":"([^"]+)"/)?.[1];
      return [
        { label: `NYISO raw real-time price file; rows for the interval the app reported (${interval})`, url: `http://mis.nyiso.com/public/csv/realtime/${nyDate()}realtime_zone.csv`, mode: "raw", highlight: interval },
        { label: "NYISO Real-Time Dashboard (Real Time tab)", url: "https://www.nyiso.com/real-time-dashboard", mode: "page", click: "Real Time", settleMs: 6000 },
      ];
    },
  },
  {
    agentId: "seismicity-monitor",
    sources: () => [
      { label: "USGS event count, Permian box, M2+, last 30 days", url: `https://earthquake.usgs.gov/fdsnws/event/1/count?${usgsBox}&starttime=${encodeURIComponent(days30)}`, mode: "page", zoom: 6 },
      { label: "USGS event list, same query (newest first)", url: `https://earthquake.usgs.gov/fdsnws/event/1/query?format=text&orderby=time&limit=30&${usgsBox}&starttime=${encodeURIComponent(days30)}`, mode: "page" },
    ],
  },
  {
    agentId: "field-weather-advisor",
    sources: () => [
      { label: "National Weather Service: Midland TX forecast page", url: "https://forecast.weather.gov/MapClick.php?lat=31.9973&lon=-102.0779", mode: "page", settleMs: 3000 },
      { label: "National Weather Service: Midland TX hourly forecast table", url: "https://forecast.weather.gov/MapClick.php?lat=31.9973&lon=-102.0779&FcstType=digital", mode: "page", settleMs: 3000 },
    ],
  },
  {
    agentId: "renewable-forecaster",
    sources: async () => {
      // Align the raw API response to the same window the tool returned: from the current local hour for 30 hours.
      const probe = (await (await fetch("https://api.open-meteo.com/v1/forecast?latitude=33.44838&longitude=-112.07404&hourly=temperature_2m&timezone=auto&forecast_days=1")).json()) as { utc_offset_seconds: number };
      const local = new Date(Date.now() + probe.utc_offset_seconds * 1000);
      const start = local.toISOString().slice(0, 13) + ":00";
      const end = new Date(local.getTime() + 30 * 3_600_000).toISOString().slice(0, 13) + ":00";
      return [
        {
          label: `Open-Meteo API response for Phoenix AZ, ${start} to ${end} local (the call the tool makes)`,
          url: `https://api.open-meteo.com/v1/forecast?latitude=33.44838&longitude=-112.07404&hourly=temperature_2m,cloud_cover,shortwave_radiation,wind_speed_100m&wind_speed_unit=ms&timezone=auto&start_hour=${start}&end_hour=${end}`,
          mode: "raw",
        },
      ];
    },
  },
  {
    agentId: "github-triage",
    sources: () => [{ label: "github.com/github/copilot-sdk issues (live site, newest first)", url: "https://github.com/github/copilot-sdk/issues", mode: "page", settleMs: 2000 }],
  },
  {
    agentId: "zero-day-triage",
    sources: ({ tools }) => {
      const cve = tools.find((t) => t.name === "prioritize_patches")?.result.match(/"cve":\s*"(CVE-[^"]+)"/)?.[1] ?? "CVE-2024-3400";
      return [
        { label: `FIRST.org EPSS API for ${cve}, the top-ranked CVE in the app's answer`, url: `https://api.first.org/data/v1/epss?cve=${cve}`, mode: "raw" },
        { label: "CISA Known Exploited Vulnerabilities catalog (live site, newest first)", url: "https://www.cisa.gov/known-exploited-vulnerabilities-catalog", mode: "page", settleMs: 3000, scrollTo: "Showing 1 to" },
        { label: `Microsoft Security Update Guide page for ${cve} (CVSS, impact and release date)`, url: `https://msrc.microsoft.com/update-guide/vulnerability/${cve}`, mode: "page", settleMs: 9000 },
      ];
    },
  },
  {
    agentId: "mission-control",
    sources: () => [
      { label: "USGS event count, 100 km around Midland TX, M2+, last 7 days", url: `https://earthquake.usgs.gov/fdsnws/event/1/count?latitude=31.9973&longitude=-102.0779&maxradiuskm=100&minmagnitude=2&starttime=${encodeURIComponent(new Date(Date.now() - 7 * 86_400_000).toISOString())}`, mode: "page", zoom: 6 },
      { label: "National Weather Service: Midland TX hourly forecast table", url: "https://forecast.weather.gov/MapClick.php?lat=31.9973&lon=-102.0779&FcstType=digital", mode: "page", settleMs: 3000 },
    ],
  },
];

async function banner(page: Page, text: string) {
  await page.evaluate((t) => {
    const d = document.createElement("div");
    d.textContent = t;
    d.style.cssText = "position:fixed;bottom:0;left:0;right:0;z-index:2147483647;background:#0b0b0b;color:#4ade80;font:600 13px Consolas,monospace;padding:7px 12px;border-top:2px solid #4ade80";
    document.body.appendChild(d);
    document.body.style.paddingBottom = "40px";
  }, text);
}

const evidence: Record<string, unknown>[] = [];
// ONLY=agent-id[,agent-id] captures just those agents and merges them into the existing evidence.json,
// so earlier captures (whose prose in docs/proof.md cites their exact values) are left untouched.
const only = process.env.ONLY?.split(",");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, locale: "en-US" });

for (const [i, c] of cases.entries()) {
  if (only && !only.includes(c.agentId)) continue;
  const agent = agents.find((a) => a.id === c.agentId)!;
  const n = String(i + 1).padStart(2, "0");
  const page = await ctx.newPage();
  console.log(`\n[${n}] ${agent.name}`);

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: new RegExp(agent.name.replace(/[&]/g, ".")) }).first().click();
  const prompt = agent.samplePrompts[0];
  const sentAt = stamp();
  await page.getByRole("button", { name: prompt.slice(0, 40) }).click();
  await page.waitForFunction(
    () => (document.querySelector("form input") as HTMLInputElement | null)?.disabled === false && (document.querySelector(".msg.assistant .md")?.textContent?.length ?? 0) > 80,
    undefined,
    { timeout: 300_000, polling: 1000 },
  );
  const answeredAt = stamp();

  // Expand every tool call so arguments and the raw tool result are visible.
  await page.evaluate(() => document.querySelectorAll(".trace details").forEach((d) => ((d as HTMLDetailsElement).open = true)));
  const tools: ToolTrace[] = await page.evaluate(() =>
    [...document.querySelectorAll(".trace details")].map((d) => ({
      name: d.querySelector("code")?.textContent ?? "",
      args: d.querySelectorAll("pre")[0]?.textContent ?? "",
      result: d.querySelectorAll("pre")[1]?.textContent ?? "",
      status: d.className,
    })),
  );
  await banner(page, `TestPilot app (Copilot SDK runtime) | ${BASE} | prompt sent ${sentAt} | answered ${answeredAt}`);
  await page.evaluate(() => (document.querySelector(".messages") as HTMLElement).scrollTo(0, 0));
  await page.screenshot({ path: join(OUT, `${n}-${agent.id}-app-1-tool-calls.png`) });
  await page.evaluate(() => (document.querySelector(".messages") as HTMLElement).scrollTo(0, 1e6));
  await page.screenshot({ path: join(OUT, `${n}-${agent.id}-app-2-answer.png`) });
  const answer = await page.evaluate(() => document.querySelector(".msg.assistant .md")?.textContent ?? "");

  const sourceShots: { label: string; url: string; capturedAt: string; file: string }[] = [];
  for (const [j, s] of (await c.sources({ tools, sentAt })).entries()) {
    const sp = await ctx.newPage();
    const capturedAt = stamp();
    if (s.mode === "raw") {
      const body = await (await fetch(s.url)).text();
      const esc = body.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      const lines = esc.split(/\r?\n/).map((l) => (s.highlight && l.includes(`"${s.highlight}"`) ? `<mark>${l}</mark>` : l));
      await sp.setContent(`<body style="margin:0;background:#fff"><pre style="font:12px Consolas,monospace;margin:0;padding:8px;white-space:pre-wrap;word-break:break-all">${lines.join("\n")}</pre></body>`);
      await sp.evaluate(() => {
        const m = document.querySelector("mark");
        if (m) {
          m.scrollIntoView({ block: "start" });
          window.scrollBy(0, -20);
        }
      });
    } else {
      await sp.goto(s.url, { waitUntil: "load", timeout: 90_000 }).catch((e) => console.log(`  warn: ${s.url}: ${(e as Error).message.split("\n")[0]}`));
      if (s.click) await sp.getByText(s.click, { exact: true }).first().click({ timeout: 10_000 }).catch(() => console.log(`  warn: could not click '${s.click}'`));
      if (s.settleMs) await sp.waitForTimeout(s.settleMs);
      if (s.zoom) await sp.evaluate((z) => ((document.body.style as CSSStyleDeclaration & { zoom: string }).zoom = String(z)), s.zoom);
  if (s.scrollTo) await sp.getByText(s.scrollTo).first().evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => console.log(`  warn: could not scroll to '${s.scrollTo}'`));
    }
    await banner(sp, `SOURCE: ${s.label} | ${s.url.length > 130 ? s.url.slice(0, 127) + "..." : s.url} | captured ${capturedAt}`);
    const file = `${n}-${agent.id}-source-${j + 1}.png`;
    await sp.screenshot({ path: join(OUT, file) });
    sourceShots.push({ label: s.label, url: s.url, capturedAt, file });
    await sp.close();
    console.log(`  source ${j + 1}: ${s.label}`);
  }

  evidence.push({ n, agent: agent.name, agentId: agent.id, prompt, sentAt, answeredAt, tools, answerExcerpt: answer.slice(0, 700), sources: sourceShots });
  await page.close();
  console.log(`  tools: ${tools.map((t) => `${t.name}(${t.status})`).join(", ")}`);
}

const evidencePath = join(OUT, "evidence.json");
const previous: { agentId: string }[] = only && existsSync(evidencePath) ? JSON.parse(readFileSync(evidencePath, "utf8")) : [];
const merged = [...previous.filter((e) => !evidence.some((n) => n.agentId === e.agentId)), ...evidence];
writeFileSync(evidencePath, JSON.stringify(merged, null, 2));
await browser.close();
console.log("\nwrote docs/proof/*.png and evidence.json");
