import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { readFile } from "node:fs/promises";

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
  const requests: { conversationId: string; message: string }[] = [];
  const agent = { id: "fixture", name: "Fixture agent", vertical: "energy", icon: "", tagline: "Fixture", description: "Mocked", studioSchemaName: "", deployments: [{ runtime: "sdk", label: "SDK", ref: null }], tools: [], samplePrompts: ["First prompt"] };
  const run = { agentId: "fixture", runtime: "sdk", target: null, startedAt: "2026-12-17T20:00:00Z", configuredModel: { id: "original-model", name: "Original model", basis: "configured" } };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/chat") {
      const body = route.request().postDataJSON();
      requests.push(body);
      await route.fulfill({ contentType: "text/event-stream", body: [
        { type: "run_started", run }, { type: "delta", text: `Answer ${body.message}` }, { type: "done" },
      ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") });
      return;
    }
    const fixtures: Record<string, unknown> = {
      "/api/agents": [agent, { ...agent, id: "other", name: "Other agent" }], "/api/status": { ok: true }, "/api/studio/status": { configured: false, signedIn: false },
      "/api/readiness": { checkedAt: "", platforms: [] }, "/api/models/live": { models: [] }, "/api/metrics": { health: "idle" },
    };
    assert.ok(path in fixtures, `Unexpected request ${path}`);
    await route.fulfill({ json: fixtures[path] });
  });
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.locator(".cards > button").first().click();
  await page.getByRole("button", { name: "First prompt", exact: true }).click();
  await page.getByText("Answer First prompt", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("testpilot.history.v1")), null);
  await page.getByText("Browser history", { exact: true }).click();
  await page.getByRole("button", { name: "Enable browser saving", exact: true }).click();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  const selector = page.getByRole("combobox", { name: "Conversation" });
  await page.getByRole("textbox", { name: "Message" }).fill("Second draft");
  await selector.selectOption({ label: "Chat 1 — live (in memory)" });
  assert.equal(await page.getByRole("textbox", { name: "Message" }).inputValue(), "");
  await page.getByRole("textbox", { name: "Message" }).fill("Follow up");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByText("Answer Follow up", { exact: true }).waitFor();
  assert.equal(requests[0].conversationId, requests[1].conversationId);
  await selector.selectOption({ label: "Chat 2 — live (in memory)" });
  assert.equal(await page.getByRole("textbox", { name: "Message" }).inputValue(), "Second draft");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByText("Answer Second draft", { exact: true }).waitFor();
  assert.notEqual(requests[0].conversationId, requests[2].conversationId);
  await page.getByRole("button", { name: "Rename chat", exact: true }).click();
  await page.getByRole("textbox", { name: "Chat name" }).fill("Saved second");
  await page.getByRole("button", { name: "Save name", exact: true }).click();
  await page.reload();
  await page.locator(".cards > button").first().click();
  await selector.selectOption({ label: "Saved second — read-only transcript" });
  await page.getByText(/Context was not restored/).waitFor();
  assert.equal(requests.length, 3, "reload must never send a request");
  assert.equal(await page.getByRole("textbox", { name: "Message" }).count(), 0);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export conversation Markdown", exact: true }).click();
  const md = await readFile((await (await download).path())!, "utf8");
  assert.match(md, /Original model/);
  assert.match(md, /Status: complete/);
  await page.getByRole("button", { name: "Reuse last prompt in new chat", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "Message" }).inputValue(), "Second draft");
  assert.equal(requests.length, 3, "prompt reuse only fills an editable draft");
  await page.getByRole("button", { name: "Delete chat", exact: true }).click();
  await page.getByRole("button", { name: "Confirm delete chat", exact: true }).click();
  await page.getByText("Browser history", { exact: true }).click();
  await page.getByRole("button", { name: "Clear saved history", exact: true }).click();
  await page.getByRole("button", { name: "Confirm clear saved history", exact: true }).click();
  assert.deepEqual(JSON.parse((await page.evaluate(() => localStorage.getItem("testpilot.history.v1")))! ).chats, []);
  await page.getByRole("button", { name: "Disable saving and delete saved history", exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem("testpilot.history.v1")), null);
  await page.reload();
  assert.equal(requests.length, 3);
  await page.addInitScript(`(() => {
    const originalFetch = window.fetch.bind(window);
    window.slowStreams = {};
    window.fetch = (url, options) => {
      if (url === "/api/chat" && JSON.parse(options.body).message.startsWith("Slow")) {
        const body = JSON.parse(options.body);
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            window.slowStreams[body.message] = controller;
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({type:"delta",text:"Partial " + body.message}) + '\\n\\n'));
          }
        }), { headers: { "Content-Type": "text/event-stream" } }));
      }
      return originalFetch(url, options);
    };
    const set = Storage.prototype.setItem;
    const get = Storage.prototype.getItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "testpilot.history.v1") {
        if (sessionStorage.getItem("fault") === "quota") throw new Error("Quota exceeded fixture");
        document.documentElement.dataset.historyWrites = String(Number(document.documentElement.dataset.historyWrites || 0) + 1);
      }
      return set.call(this, key, value);
    };
    Storage.prototype.getItem = function(key) {
      if (key.startsWith("testpilot.history") && get.call(sessionStorage, "fault") === "denied") throw new Error("Storage denied fixture");
      return get.call(this, key);
    };
  })()`);
  await page.reload();
  await page.locator(".cards > button").first().click();
  await page.getByText("Browser history", { exact: true }).click();
  await page.getByRole("button", { name: "Enable browser saving", exact: true }).click();
  await page.getByRole("textbox", { name: "Message" }).fill("Slow first");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByText("Partial Slow first", { exact: true }).waitFor();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.getByRole("textbox", { name: "Message" }).fill("Slow second");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByText("Partial Slow second", { exact: true }).waitFor();
  await page.locator(".cards > button").nth(1).click();
  await page.getByRole("textbox", { name: "Message" }).fill("Other agent draft");
  await page.locator(".cards > button").first().click();
  await selector.selectOption({ index: 0 });
  assert.equal(await page.getByText("Partial Slow second", { exact: true }).count(), 0);
  const writes = Number(await page.evaluate(() => document.documentElement.dataset.historyWrites));
  await page.evaluate(`(() => {
    const c = window.slowStreams["Slow first"];
    for (let i=0;i<30;i++) c.enqueue(new TextEncoder().encode('data: '+JSON.stringify({type:"delta",text:" token"})+'\\n\\n'));
  })()`);
  await page.getByText(/Partial Slow first token/).waitFor();
  const laterWrites = Number(await page.evaluate(() => document.documentElement.dataset.historyWrites));
  assert.ok(laterWrites - writes < 5, "stream tokens must not cause one storage write per token");
  await page.getByRole("button", { name: "Delete chat", exact: true }).click();
  await page.getByRole("button", { name: "Confirm delete chat", exact: true }).click();
  await page.evaluate(`(() => {
    const c = window.slowStreams["Slow first"];
    c.enqueue(new TextEncoder().encode('data: '+JSON.stringify({type:"delta",text:" late deleted output"})+'\\n\\n'));
    c.close();
  })()`);
  assert.equal(await page.getByText(/late deleted output/).count(), 0);
  await page.getByText("Partial Slow second", { exact: true }).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  const pending = JSON.parse((await page.evaluate(() => localStorage.getItem("testpilot.history.v1")))!);
  assert.ok(pending.chats.some((c: { busy: boolean; messages: { text: string }[] }) => c.busy && c.messages.some((m) => m.text === "Partial Slow second")));
  assert.ok(!JSON.stringify(pending).includes("late deleted output"));
  await page.reload();
  await page.locator(".cards > button").first().click();
  await page.getByText(/This chat was in flight when saved/).waitFor();
  const partialDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export conversation Markdown", exact: true }).click();
  assert.match(await readFile((await (await partialDownload).path())!, "utf8"), /Status: incomplete/);
  await page.locator(".cards > button").nth(1).click();
  await page.getByText("Saved draft: Other agent draft", { exact: true }).waitFor();
  assert.equal(requests.length, 3, "neither reload nor restoring a draft sends requests");
  await page.getByText("Browser history", { exact: true }).click();
  await page.getByRole("button", { name: "Disable saving and delete saved history", exact: true }).click();
  await page.evaluate(() => sessionStorage.setItem("fault", "denied"));
  await page.reload();
  await page.getByRole("alert").filter({ hasText: "Storage denied fixture" }).waitFor();
  await page.locator(".cards > button").first().click();
  await page.getByRole("textbox", { name: "Message" }).fill("Denied storage draft");
  await page.getByRole("alert").filter({ hasText: "Storage denied fixture" }).waitFor();
  await page.evaluate(() => sessionStorage.setItem("fault", "quota"));
  await page.getByText("Browser history", { exact: true }).click();
  await page.getByRole("button", { name: "Enable browser saving", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Quota exceeded fixture" }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Message" }).inputValue(), "Denied storage draft");
  await page.getByRole("button", { name: "Disable saving and delete saved history", exact: true }).click();
  await page.evaluate(() => { sessionStorage.removeItem("fault"); localStorage.setItem("testpilot.history.consent", "yes"); localStorage.setItem("testpilot.history.v1", "{"); });
  await page.reload();
  await page.getByRole("alert").filter({ hasText: /invalid\/corrupt/ }).waitFor();
  await page.locator(".cards > button").first().click();
  await page.getByRole("textbox", { name: "Message" }).fill("Still usable");
  assert.equal(await page.evaluate(() => localStorage.getItem("testpilot.history.v1")), "{");
  assert.deepEqual(errors, []);
  console.log("PASS history browser: opt-in, contexts/drafts, rename, reload/read-only exports, no replay, delete/clear/disable, background/late streams, debounced and lifecycle saves, denied/quota/corrupt storage.");
} finally {
  await browser?.close();
  await server.close();
}
