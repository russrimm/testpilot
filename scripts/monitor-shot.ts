// Captures the Monitoring dashboard as it looks right now (real activity only).
//   npm start            (in another terminal; chat with the agents or run `npm run smoke` first)
//   npm run monitor:shot -> docs/monitoring/*.png
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3001";
const OUT = join(import.meta.dirname, "..", "docs", "monitoring");
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
await page.goto(`${BASE}/#monitor`, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "24 hours" }).click();
// Let the first health probes finish so the data-source panel is populated.
await page.waitForFunction(() => document.querySelectorAll(".status.good").length > 4, undefined, { timeout: 60_000 }).catch(() => {});
await page.waitForTimeout(1500);

const stamp = new Date().toISOString();
await page.evaluate((s) => {
  const d = document.createElement("div");
  d.textContent = `TestPilot Monitoring | ${location.origin}/#monitor | window 24 hours | captured ${s}`;
  d.style.cssText = "position:fixed;bottom:0;left:0;right:0;z-index:99;background:#0b0b0b;color:#4ade80;font:600 13px Consolas,monospace;padding:7px 12px;border-top:2px solid #4ade80";
  document.body.appendChild(d);
}, stamp);

await page.screenshot({ path: join(OUT, "dashboard-top.png") });
await page.locator(".panel", { hasText: "MCP server" }).first().scrollIntoViewIfNeeded();
await page.waitForTimeout(500);
await page.screenshot({ path: join(OUT, "dashboard-mcp.png") });
await page.locator(".mon").evaluate((el) => el.scrollTo(0, el.scrollHeight));
await page.waitForTimeout(500);
await page.screenshot({ path: join(OUT, "dashboard-bottom.png") });
await browser.close();
console.log(`wrote docs/monitoring/dashboard-top.png and dashboard-bottom.png (${stamp})`);
