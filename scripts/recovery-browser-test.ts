import assert from "node:assert/strict";
import { chromium } from "playwright-core";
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
  const deployments = [{ runtime: "sdk", label: "SDK", ref: null }, { runtime: "foundry", label: "Foundry", ref: "fixture" }];
  const agent = { id: "fixture", name: "Fixture", vertical: "energy", icon: "", tagline: "Fixture", description: "Mocked only", studioSchemaName: "", deployments, tools: [], samplePrompts: [] };
  await page.addInitScript(`(() => {
    const fetch = window.fetch.bind(window);
    window.requests = [];
    window.streams = [];
    window.emit = (index, events, close = false, fail = false) => {
      const controller = window.streams[index];
      for (const event of events) controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\\n\\n'));
      if (fail) controller.error(new Error("Transport lost fixture"));
      else if (close) controller.close();
    };
    window.fetch = (url, options) => {
      if (url !== "/api/chat" && url !== "/api/compare/run") return fetch(url, options);
      window.requests.push({url, ...JSON.parse(options.body)});
      // Deliberately ignores abort to expose late-event isolation in the consumer.
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) { window.streams.push(controller); }
      }), { headers: { "Content-Type": "text/event-stream" } }));
    };
  })()`);
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const fixtures: Record<string, unknown> = {
      "/api/agents": [agent], "/api/status": { ok: true }, "/api/studio/status": { configured: false, signedIn: false },
      "/api/readiness": { checkedAt: "", platforms: [] }, "/api/models/live": { models: [] },
      "/api/metrics": { health: "idle" }, "/api/compare/case": { questions: ["Original comparison"], checked: false },
    };
    assert.ok(path in fixtures, `Unexpected API ${path}`);
    await route.fulfill({ json: fixtures[path] });
  });
  const emit = async (index: number, events: unknown[], close = false, fail = false) =>
    page.evaluate(`window.emit(${index}, ${JSON.stringify(events)}, ${close}, ${fail})`);
  const requests = async (): Promise<{ url: string; agentId: string; message?: string; prompt?: string; conversationId?: string; runtimes?: string[] }[]> => page.evaluate("window.requests");
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.locator(".cards > button").first().click();
  const send = async (text: string) => {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  };
  await send("Original chat");
  await emit(0, [{ type: "delta", text: "Partial chat" }, { type: "tool_start", id: "t", name: "lookup", args: { q: "original" } }], true);
  await page.getByText("Outcome: interrupted", { exact: true }).waitFor();
  await page.getByText(/Interrupted \/ remote outcome unknown/).waitFor();
  assert.equal((await requests()).length, 1, "missing done must never auto retry");
  await page.getByRole("button", { name: "Retry in fresh context", exact: true }).click();
  await page.getByRole("dialog", { name: "Confirm chat retry" }).waitFor();
  await page.getByRole("button", { name: "Cancel retry", exact: true }).click();
  assert.equal((await requests()).length, 1, "cancel confirmation sends nothing");
  await page.getByRole("button", { name: "Edit / reuse prompt", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "Original chat");
  assert.equal((await requests()).length, 1, "reuse only edits draft");
  const selector = page.getByRole("combobox", { name: "Conversation" });
  await selector.selectOption({ index: 0 });
  await page.getByRole("button", { name: "Retry in fresh context", exact: true }).click();
  await page.getByRole("button", { name: "Confirm paid retry", exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  let posts = await requests();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].message, "Original chat");
  assert.notEqual(posts[0].conversationId, posts[1].conversationId);
  await emit(1, [{ type: "delta", text: "Before terminal failure" }, { type: "error", message: "Terminal fixture" }, { type: "done" }], true);
  await page.getByText("Outcome: failed", { exact: true }).waitFor();
  await page.getByText(/Attempt 2/).waitFor();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await send("Stop this");
  await emit(2, [{ type: "delta", text: "Retain stopped output" }, { type: "tool_start", id: "pending", name: "source", args: {} }]);
  await page.getByText("Retain stopped output", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByText("Outcome: stopped", { exact: true }).waitFor();
  assert.equal((await requests()).length, 3);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await send("Background original");
  await emit(3, [{ type: "delta", text: "Background partial" }]);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await send("Foreground request");
  await emit(3, [{ type: "delta", text: " late old event" }, { type: "done" }], true);
  await emit(4, [{ type: "delta", text: "Foreground answer" }, { type: "done" }], true);
  await page.getByText("Outcome: completed", { exact: true }).waitFor();
  assert.equal(await page.getByText(/late old event/).count(), 0, "late background event cannot cross chat IDs");
  await selector.selectOption({ index: 4 });
  await page.getByText("Background partial late old event", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Compare", exact: true }).click();
  await page.getByRole("button", { name: "Ask question 1", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  const run = { agentId: "fixture", runtime: "sdk", target: null, startedAt: "2026-12-17T20:00:00Z", configuredModel: { id: "first", name: "Original SDK model", basis: "configured" } };
  const result = { answer: "Successful SDK answer", stats: { runtime: "sdk", totalMs: 100, firstTokenMs: null, steps: 0, toolNames: [], tokens: null, cost: { usd: 0.02, basis: "estimated", units: "fixture", detail: "Not billed" } }, verdict: { status: "correct", note: "Original verdict", truth: "fixture" } };
  await emit(5, [
    { runtime: "sdk", event: { type: "run_started", run } },
    { runtime: "sdk", event: { type: "delta", text: "Successful SDK answer" } },
    { runtime: "sdk", event: { type: "done" } },
    { runtime: "sdk", result },
    { runtime: "foundry", event: { type: "tool_start", id: "unfinished", name: "lookup", args: {} } },
  ]);
  await page.getByText("Successful SDK answer", { exact: true }).waitFor();
  await emit(5, [], false, true);
  await page.getByRole("button", { name: "Ask question 1", exact: true }).waitFor();
  const sdkColumn = page.locator(".columns .col").first();
  const foundryColumn = page.locator(".columns .col").last();
  assert.match(await sdkColumn.innerText(), /Outcome: completed/);
  assert.match(await foundryColumn.innerText(), /Outcome: interrupted/);
  assert.equal(await page.locator(".columns .thinking").count(), 0);
  const originalSdk = await sdkColumn.innerText();
  await page.getByRole("textbox", { name: "Question 1 (original)" }).fill("Edited form must not retry this");
  await page.getByRole("checkbox", { name: "Retry Microsoft Foundry Agent", exact: true }).check();
  await page.getByRole("button", { name: "Retry selected platforms", exact: true }).click();
  await page.getByRole("button", { name: "Cancel retry", exact: true }).click();
  assert.equal((await requests()).length, 6);
  await page.getByRole("button", { name: "Retry selected platforms", exact: true }).click();
  await page.getByRole("button", { name: "Confirm paid retry", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  posts = await requests();
  assert.deepEqual(posts[6], { url: "/api/compare/run", agentId: "fixture", prompt: "Original comparison", runtimes: ["foundry"] });
  const retryRun = { ...run, runtime: "foundry", target: "fixture", startedAt: "2026-12-17T21:00:00Z", configuredModel: { id: "retry", name: "Retry model", basis: "configured" } };
  await emit(6, [
    { runtime: "foundry", event: { type: "run_started", run: retryRun } },
    { runtime: "foundry", event: { type: "delta", text: "Retry partial" } },
    { runtime: "foundry", event: { type: "error", message: "Retry failed" } },
    { runtime: "foundry", event: { type: "done" } },
    { runtime: "foundry", result: { ...result, answer: "Retry partial", error: "Retry failed",
      stats: { ...result.stats, runtime: "foundry", model: "Retried served model" },
      verdict: { status: "unchecked", note: "Failed attempt verdict", truth: "" },
    } },
    { done: true },
  ], true);
  await page.getByRole("button", { name: "Ask question 1", exact: true }).waitFor();
  assert.equal(await sdkColumn.innerText(), originalSdk, "successful answer, snapshot, verdict, and timestamp survive retry");
  assert.match(await foundryColumn.innerText(), /Outcome: failed/);
  assert.match(await foundryColumn.innerText(), /Attempt 2/);
  assert.match(await foundryColumn.innerText(), /Retry model/);
  assert.match(await foundryColumn.innerText(), /Retried served model/);
  assert.ok(!(await foundryColumn.innerText()).includes("Original verdict"));
  // A retry that fails before run_started must clear the previous attempt's model and evidence.
  await page.getByRole("checkbox", { name: "Retry Microsoft Foundry Agent", exact: true }).check();
  await page.getByRole("button", { name: "Retry selected platforms", exact: true }).click();
  await page.getByRole("button", { name: "Confirm paid retry", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  await emit(7, [{ runtime: "foundry", event: { type: "error", message: "Preflight fixture failed" } }, { done: true }], true);
  await page.getByRole("button", { name: "Ask question 1", exact: true }).waitFor();
  assert.match(await foundryColumn.innerText(), /Attempt 3/);
  assert.ok(!(await foundryColumn.innerText()).includes("Retry model"));
  assert.ok(!(await foundryColumn.innerText()).includes("Retry partial"));
  assert.ok(!(await foundryColumn.innerText()).includes("Retried served model"));
  assert.ok(!(await foundryColumn.innerText()).includes("Failed attempt verdict"));
  assert.deepEqual(errors, []);
  console.log("PASS recovery browser: missing done, terminal failure, partial tools, stop, draft reuse, confirmed fresh retry/cancel, cross-chat events, comparison transport/subset/exact prompt, preserved successes, clean retry metadata.");
} finally {
  await browser?.close();
  await server.close();
}
