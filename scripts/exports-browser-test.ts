import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, type Download } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: true } });
let browser;
try {
  await server.listen();
  const address = server.httpServer!.address();
  assert.ok(address && typeof address !== "string");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(`(() => {
    const createUrl = URL.createObjectURL.bind(URL);
    const revokeUrl = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = createUrl(blob);
      document.documentElement.dataset.lastCreatedUrl = url;
      return url;
    };
    URL.revokeObjectURL = (url) => {
      document.documentElement.dataset.lastRevokedUrl = url;
      revokeUrl(url);
    };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text) => {
        if (text.includes("Denied")) throw new Error("Clipboard permission denied");
        document.documentElement.dataset.copied = text;
      },
    } });
  })()`);
  const deployments = [{ runtime: "sdk", label: "SDK", ref: null }, { runtime: "foundry", label: "Foundry", ref: "fixture-target" }];
  const agent = { id: "fixture", name: "Fixture agent", vertical: "energy", icon: "", tagline: "Fixture", description: "Mocked", studioSchemaName: "", deployments, tools: [], samplePrompts: ["Original prompt", "Denied prompt"] };
  const run = { agentId: "fixture", runtime: "sdk", target: null, startedAt: "2026-12-17T20:00:00Z", configuredModel: { id: "snapshot-model", name: "Snapshot model", basis: "configured" } };
  let partial = false;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/chat") {
      const { message } = route.request().postDataJSON();
      await route.fulfill({ contentType: "text/event-stream", body: [
        { type: "run_started", run }, { type: "delta", text: `Answer: ${message}` }, { type: "done" },
      ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") });
      return;
    }
    if (path === "/api/compare/run") {
      const events = deployments.flatMap((d) => [
        { runtime: d.runtime, event: { type: "run_started", run: { ...run, runtime: d.runtime, target: d.ref } } },
        { runtime: d.runtime, event: { type: "delta", text: "Partial fixture answer" } },
        ...(partial ? [] : [{ runtime: d.runtime, event: { type: "done" } }]),
        ...(partial ? [{ runtime: d.runtime, event: { type: "error", message: "Fixture interruption" } }] : [{
          runtime: d.runtime, result: { answer: "Completed fixture answer", stats: {
            runtime: d.runtime, totalMs: 100, firstTokenMs: null, steps: 0, toolNames: [], tokens: null,
            cost: { usd: null, basis: "unknown", units: "not reported", detail: "No usage reported" },
          }, verdict: { status: "unchecked", note: "No independent check", truth: "" } },
        }]),
      ]);
      await route.fulfill({ contentType: "text/event-stream", body: [...events, { done: true }].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") });
      return;
    }
    const fixtures: Record<string, unknown> = {
      "/api/agents": [agent], "/api/status": { ok: true }, "/api/studio/status": { configured: false, signedIn: false },
      "/api/readiness": { checkedAt: "", platforms: [] }, "/api/models/live": { models: [] },
      "/api/metrics": { health: "idle" }, "/api/compare/case": { questions: ["Original comparison prompt"], checked: false },
    };
    assert.ok(path in fixtures, `Unexpected request ${path}`);
    await route.fulfill({ json: fixtures[path] });
  });
  const contents = async (download: Download) => {
    assert.match(download.suggestedFilename(), /^testpilot-[a-z0-9-]+\.(md|json)$/);
    return readFile((await download.path())!, "utf8");
  };
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.locator(".cards > button").first().click();
  assert.equal(await page.getByRole("button", { name: "Export conversation Markdown" }).isDisabled(), true);
  await page.getByRole("button", { name: "Original prompt", exact: true }).click();
  const copy = page.getByRole("button", { name: "Copy answer", exact: true }).first();
  await copy.click();
  await page.getByRole("status").filter({ hasText: "Answer copied" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.copied), "Answer: Original prompt");
  const chatDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export conversation Markdown" }).click();
  const chat = await contents(await chatDownload);
  assert.match(chat, /Original prompt/);
  assert.match(chat, /Snapshot model/);
  await page.getByRole("textbox").fill("Denied prompt");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Copy answer", exact: true }).last().click();
  await page.getByRole("alert").filter({ hasText: "Clipboard permission denied" }).waitFor();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await copy.click();
  await page.getByRole("alert").filter({ hasText: "Clipboard API is unavailable" }).waitFor();
  await page.getByRole("tab", { name: "Compare", exact: true }).click();
  await page.getByRole("button", { name: "Ask question 1", exact: true }).click();
  await page.getByRole("heading", { name: /Scorecard/ }).waitFor();
  await page.getByRole("textbox", { name: "Question 1 (original)" }).fill("Edited after run");
  const jsonDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export comparison JSON" }).click();
  const json = JSON.parse(await contents(await jsonDownload));
  assert.equal(json.submission.prompt, "Original comparison prompt");
  assert.equal(json.results[0].cost.usd, null);
  assert.equal(json.results[0].run.configuredModel.id, "snapshot-model");
  partial = true;
  await page.getByRole("button", { name: "Ask question 1", exact: true }).click();
  await page.getByText("Fixture interruption", { exact: false }).first().waitFor();
  const mdDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export comparison Markdown" }).click();
  const md = await contents(await mdDownload);
  assert.match(md, /Partial fixture answer/);
  assert.match(md, /Status: failed/);
  assert.match(md, /Edited after run/);
  await page.waitForFunction(() => !!document.documentElement.dataset.lastCreatedUrl && document.documentElement.dataset.lastCreatedUrl === document.documentElement.dataset.lastRevokedUrl);
  assert.equal(await page.locator("a[download]").count(), 0, "temporary download anchors are removed");
  await page.evaluate(() => { HTMLAnchorElement.prototype.click = () => { throw new Error("Download blocked"); }; });
  await page.getByRole("button", { name: "Export comparison JSON" }).click();
  await page.getByRole("alert").filter({ hasText: "Export failed: Download blocked" }).waitFor();
  await page.waitForFunction(() => document.documentElement.dataset.lastCreatedUrl === document.documentElement.dataset.lastRevokedUrl);
  await page.evaluate(() => { URL.createObjectURL = () => { throw new Error("Download unavailable"); }; });
  await page.getByRole("button", { name: "Export comparison JSON" }).click();
  await page.getByRole("alert").filter({ hasText: "Export failed: Download unavailable" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS export browser: answer copy; denied/missing clipboard; local Markdown/JSON downloads; exact submitted prompt; partial errors and unknown costs.");
} finally {
  await browser?.close();
  await server.close();
}
