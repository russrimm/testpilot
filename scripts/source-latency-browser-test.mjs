import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { BAR_X, FINAL_FRAME, frameAt, snapshot } from "../media/data-sources/assets/latency.mjs";

const base = process.env.BASE_URL ?? "http://127.0.0.1:5184";
const out = resolve(process.env.LATENCY_EVIDENCE_DIR ?? "media\\data-sources\\.hyperframes\\artifacts\\integration");
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errors = [];
  const baselineWarnings = [];
  const metricRequests = [];
  const videoRequests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (message.location().url === `${base}/favicon.ico`) baselineWarnings.push("Pre-existing missing favicon.ico (404)");
    else errors.push(`${message.text()} (${message.location().url})`);
  });
  page.on("request", (request) => {
    if (request.url().includes("/api/metrics?")) metricRequests.push(request.url());
    if (request.url().includes("data-sources-latency.mp4")) videoRequests.push(request.url());
  });
  await page.goto(`${base}/#monitor`, { waitUntil: "networkidle" });
  const panel = page.locator(".data-sources-panel");
  await panel.waitFor();
  const list = panel.locator(".source-latency-values");
  const button = panel.getByRole("button", { name: "Play 10-second animation" });
  assert.equal(await panel.locator("video").count(), 0);
  assert.equal(videoRequests.length, 0, "no video fetch or autoplay on page load");
  assert.equal(await list.locator("li").count(), snapshot.sources.length);
  for (const source of snapshot.sources) {
    const text = await list.locator("li").filter({ hasText: source.label }).innerText();
    assert.ok(text.includes(source.ms === null ? "Not measured" : `${source.ms} ms`));
  }
  assert.equal(await panel.locator("table tbody tr").count(), 9);
  assert.deepEqual(await panel.locator("thead th").allTextContents(), ["Source", "Status", "Latency", "Uptime", "Trend", "Agent calls"]);
  const staticValues = await list.innerText();
  const before = metricRequests.length;
  await button.click();
  await page.waitForFunction(() => {
    const video = document.querySelector(".source-latency-video");
    return video && video.readyState >= 2 && video.currentTime > 0;
  });
  const video = panel.locator("video");
  assert.equal(await video.evaluate((element) => element.muted && !element.loop && element.controls), true);
  assert.equal(await video.evaluate((element) => element.videoWidth), 688);
  assert.equal(await video.evaluate((element) => element.videoHeight), 496);
  await video.evaluate((element) => { element.pause(); element.currentTime = 8; });
  await page.waitForFunction(() => document.querySelector(".source-latency-video")?.readyState >= 2);
  await page.screenshot({ path: resolve(out, "desktop-playing.png") });
  await video.evaluate((element) => { element.currentTime = 9.7; void element.play(); });
  await button.waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector(".source-latency-video"));
  assert.equal(await list.innerText(), staticValues);
  assert.equal(await button.evaluate((element) => document.activeElement === element), true);
  // Observe a real poll rather than replacing the telemetry endpoint with a fixture.
  if (metricRequests.length <= before) await page.waitForResponse((response) => response.url().includes("/api/metrics?window=1h"));
  assert.ok(metricRequests.length > before);
  assert.equal(await list.innerText(), staticValues, "polling does not replace captured values");
  await panel.locator("h3").scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(out, "desktop-static.png") });

  await page.setViewportSize({ width: 375, height: 900 });
  const box = await panel.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 375);
  assert.equal(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
  assert.ok(await panel.locator(".source-table-scroll").evaluate((element) => element.scrollWidth > element.clientWidth));
  await panel.locator("h3").scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(out, "narrow-static.png") });
  await button.click();
  await page.waitForFunction(() => document.querySelector(".source-latency-video")?.readyState >= 2);
  assert.ok(await panel.locator(".source-latency-scroll").evaluate((element) => element.scrollWidth > element.clientWidth));
  await panel.locator("video").evaluate((element) => new Promise((resolve) => {
    element.pause();
    element.addEventListener("seeked", resolve, { once: true });
    element.currentTime = 8;
  }));
  await panel.locator(".source-latency-scroll").evaluate((element) => { element.scrollLeft = element.scrollWidth; });
  await panel.locator(".source-latency-scroll").scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(out, "narrow-playing.png") });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => !document.querySelector(".source-latency-video"));
  assert.equal(await button.isDisabled(), true);
  assert.ok((await panel.innerText()).includes("Reduced motion: static snapshot shown."));
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await button.isDisabled(), true, "reduced motion is respected on first mount");
  assert.equal(await panel.locator("video").count(), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/metrics?window=15m")),
    page.getByRole("button", { name: "15 min", exact: true }).click(),
  ]);
  assert.equal(await panel.locator("table tbody tr").count(), 9);
  assert.equal(errors.length, 0, `unexpected browser errors: ${errors.join("; ")}`);
  console.log("Integrated page: desktop/narrow static and playback; native controls; end focus; no autoplay/loop; real polling/time windows; reduced motion. Console errors: []");
  console.log(`Baseline warnings: ${JSON.stringify([...new Set(baselineWarnings)])}`);
  await page.route("**/media/data-sources-latency.mp4", (route) => route.abort());
  await button.click();
  await panel.getByRole("alert").waitFor();
  assert.ok((await panel.getByRole("alert").innerText()).includes("could not load"));
  assert.equal(await panel.locator("video").count(), 0);
  assert.equal(await list.innerText(), staticValues);
  console.log("Video loading failure is surfaced explicitly; captured values remain available.");

  // Verify the actual seeked DOM used by the renderer, not only the pure frame model.
  if (process.env.HYPERFRAMES_PREVIEW_URL) {
    const composition = await browser.newPage();
    const previewOrigin = new URL(process.env.HYPERFRAMES_PREVIEW_URL).origin;
    await composition.goto(`${previewOrigin}/api/projects/data-sources/preview?__hf_shader_capture_scale=1&__hf_shader_loading=player`);
    await composition.waitForFunction(() => Boolean(window.__timelines?.latency));
    const times = [0, 3.5, 6, 8, 9, FINAL_FRAME, 3.5, FINAL_FRAME];
    for (const time of times) {
      const actual = await composition.evaluate((t) => {
        window.__timelines.latency.seek(t, false);
        return {
          rows: [...document.querySelectorAll("g[id^=latency-]")].filter((group) => group.querySelector(".source-line")).map((group) => ({
            label: group.querySelector(".source-value").textContent,
            end: Number(group.querySelector(".source-line").getAttribute("x2")),
            labelX: Number(group.querySelector(".source-value").getAttribute("x")),
          })),
          cap: Number(document.querySelector("#latency-msrc .source-cap").getAttribute("x")),
          flare: Number(document.querySelector("#latency-flare").getAttribute("opacity")),
        };
      }, time);
      const expected = frameAt(time);
      assert.equal(actual.rows.length, 8);
      actual.rows.forEach((row, i) => {
        assert.equal(row.label, expected.rows[i].label);
        assert.ok(Math.abs(row.end - BAR_X - expected.rows[i].width) < 0.001);
        assert.ok(Math.abs(row.labelX - row.end - 36) < 0.001);
      });
      assert.ok(Math.abs(actual.cap - (BAR_X + expected.rows[0].width - 2 + expected.pulsePx)) < 0.001);
      assert.ok(Math.abs(actual.flare - expected.flare * 0.85) < 0.001);
    }
    console.log("Compiled HyperFrames DOM: exact labels, line endpoints, stationary held labels, +16px cap, final rest, repeatable backward seeks.");
  }
} finally {
  await browser.close();
}
