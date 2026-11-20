import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.BASE_URL ?? "http://localhost:5173";
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const originalFetch = window.fetch;
    window.compareRuns = 0;
    window.fetch = (input, init) => {
      if (input !== "/api/compare/run") return originalFetch(input, init);
      window.compareRuns++;
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          window.compareStream = controller;
          init.signal.addEventListener("abort", () => {
            window.compareAborted = true;
            controller.error(new DOMException("Aborted", "AbortError"));
          });
        },
      }), { headers: { "Content-Type": "text/event-stream" } }));
    };
  });
  let caseRequests = 0;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    let json;
    if (path === "/api/agents") json = [{
      id: "seismicity-monitor", name: "Seismicity", vertical: "oil-gas", icon: "",
      tagline: "", description: "", studioSchemaName: "", samplePrompts: [], tools: [],
      deployments: [
        { runtime: "sdk", label: "Copilot SDK Agent", ref: null },
        { runtime: "studio", label: "Standard Harness Agent", ref: "fixture" },
      ],
    }];
    else if (path === "/api/compare/case") {
      caseRequests++;
      json = { question: "Default comparison prompt?", checked: false };
    } else if (path === "/api/models/live") json = { models: [] };
    else if (path === "/api/studio/status") json = { configured: true, signedIn: true };
    else if (path === "/api/metrics") json = { health: "healthy" };
    else if (path === "/api/status") json = { ok: true };
    else throw new Error(`Unexpected API request: ${path}`);
    return route.fulfill({ json });
  });
  const emit = (message) => page.evaluate((value) => {
    window.compareStream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`));
  }, message);
  const tab = (name) => page.getByRole("tab", { name, exact: true }).click();
  const prompt = page.getByRole("textbox", { name: "Prompt for every deployment" });
  const compare = page.locator(".compare");
  await page.goto(base);
  await tab("Compare");
  await page.waitForFunction(() => document.querySelector(".compare textarea")?.value === "Default comparison prompt?");
  await prompt.fill("Keep my edited comparison prompt?");
  await page.getByRole("button", { name: "Ask all 2", exact: true }).click();
  await emit({ runtime: "sdk", event: { type: "delta", text: "First partial answer." } });
  await page.getByText("First partial answer.", { exact: true }).waitFor();
  await tab("Agents");
  assert.equal(await compare.isVisible(), false);
  await emit({ runtime: "sdk", event: { type: "delta", text: " Updated while away." } });
  await tab("Compare");
  assert.equal(await prompt.inputValue(), "Keep my edited comparison prompt?");
  assert.equal(await page.getByRole("button", { name: "Stop", exact: true }).isVisible(), true);
  assert.equal(await prompt.isDisabled(), true);
  await page.getByText("First partial answer. Updated while away.", { exact: true }).waitFor();

  await tab("Help & About");
  assert.equal(await compare.isVisible(), false);
  for (const runtime of ["sdk", "studio"]) {
    await emit({ runtime, result: {
      answer: `${runtime} completed while away.`,
      verdict: { status: "unchecked", note: "Not scored", truth: "" },
      stats: {
        runtime, totalMs: 1200, firstTokenMs: 100, steps: 0, toolNames: [], tokens: null,
        cost: { usd: null, basis: "unknown", units: "not reported", detail: "Test fixture" },
      },
    } });
  }
  await emit({ done: true });
  await tab("Compare");
  await page.getByText("sdk completed while away.", { exact: true }).waitFor();
  await page.getByText("studio completed while away.", { exact: true }).waitFor();
  await page.getByRole("heading", { name: /Scorecard/ }).waitFor();
  assert.equal(await prompt.isEnabled(), true);
  assert.equal(await page.evaluate(() => window.compareRuns), 1);
  assert.equal(caseRequests, 1, "navigation must not refetch the default prompt");

  await page.getByRole("button", { name: "Ask all 2", exact: true }).click();
  await emit({ runtime: "sdk", event: { type: "delta", text: "Second comparison." } });
  await tab("Agents");
  await tab("Compare");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.waitForFunction(() => window.compareAborted);
  await page.waitForFunction(() => !document.querySelector(".compare textarea").disabled);
  assert.equal(await page.evaluate(() => window.compareRuns), 2);
  await page.getByText("Second comparison.", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("Compare preserves the prompt, live stream, background results, scorecard, and Stop control across tab navigation.");
} finally {
  await browser.close();
}
