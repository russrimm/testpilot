import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { agents } from "../server/agents.js";
import { compareQuestion, compareQuestions } from "../server/compare.js";
import { deploymentsFor } from "../server/deployments.js";

// Browser fixtures exercise the real UI without contacting paid agent runtimes.
const agent = agents.find((a) => a.id === "seismicity-monitor")!;
const deployments = deploymentsFor(agent);
const defaults = compareQuestions(agent);
const server = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: true } });
let browser;
try {
  await server.listen();
  const address = server.httpServer!.address();
  assert.ok(address && typeof address !== "string");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1300, height: 1000 } });
  const requests: { agentId: string; prompt: string }[] = [];
  const errors: string[] = [];
  let savedModel = "Saved SDK model";
  let readinessFails = false;
  page.on("pageerror", (error) => errors.push(error.message));
  let release: (() => void) | undefined;
  let holdNext = false;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/compare/run") {
      requests.push(route.request().postDataJSON());
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((resolve) => { release = resolve; });
      }
      const messages = deployments.flatMap(({ runtime }) => [
        { runtime, event: { type: "run_started", run: {
          agentId: agent.id, runtime, target: deployments.find((d) => d.runtime === runtime)!.ref,
          startedAt: "2026-12-17T20:01:00Z",
          configuredModel: { id: runtime === "sdk" ? "saved-sdk" : "cloud-model", name: runtime === "sdk" ? savedModel : "Cloud configured model", basis: "configured" },
        } } },
        { runtime, event: { type: "delta", text: `Answer from ${runtime}` } },
        { runtime, event: { type: "done" } },
        { runtime, result: {
          answer: `Answer from ${runtime}`,
          stats: { totalMs: 100, steps: 0, toolNames: [], cost: { usd: null, basis: "unknown", units: "fixture", detail: "fixture" } },
          verdict: { status: "unchecked", note: "Browser fixture", truth: "" },
        } },
      ]);
      await route.fulfill({ contentType: "text/event-stream", body: [...messages, { done: true }].map((m) => `data: ${JSON.stringify(m)}\n\n`).join("") });
      return;
    }
    const fixtures: Record<string, unknown> = {
      "/api/agents": [{ ...agent, deployments }],
      "/api/status": { ok: false, auth: { isAuthenticated: false } },
      "/api/readiness": { checkedAt: "2026-12-17T20:00:00Z", platforms: deployments.map(({ runtime }) => ({
        runtime, state: runtime === "sdk" ? "sign-in-required" : "configured-unverified",
        evidence: runtime === "sdk" ? "SDK reports signed out." : "Configuration present.",
        guidance: "Check configuration and Recheck.", limitation: "Chat access is not verified.",
      })) },
      "/api/studio/status": { configured: true, signedIn: true },
      "/api/models/live": { models: deployments.map(({ runtime, ref }) => ({
        agentId: agent.id, runtime, ref, current: runtime === "sdk" ? "saved-sdk" : "configured",
        currentName: runtime === "sdk" ? savedModel : "Cloud configured model", basis: runtime === "sdk" ? "per-agent" : "configured",
        options: [], allowCustom: false, optionsError: "Catalog read denied",
      })) },
      "/api/metrics": { health: "idle" },
      "/api/compare/case": { question: compareQuestion(agent), questions: defaults, checked: true },
    };
    assert.ok(path in fixtures, `Unexpected API request: ${path}`);
    if (path === "/api/readiness" && readinessFails) {
      await route.fulfill({ status: 503, json: { error: "fixture unavailable" } });
      return;
    }
    await route.fulfill({ json: fixtures[path] });
  });
  await page.goto(`http://127.0.0.1:${address.port}/#compare`);
  await page.getByText("Copilot sign-in required", { exact: true }).waitFor();
  assert.equal(await page.getByText("Copilot connected", { exact: true }).count(), 0);
  await page.getByRole("tab", { name: "Platform readiness", exact: true }).click();
  await page.getByRole("heading", { name: "Platform readiness", exact: true }).waitFor();
  assert.equal(await page.locator(".readiness .b-step").count(), 4);
  for (const summary of await page.locator(".readiness details summary").all()) await summary.click();
  assert.ok((await page.locator(".readiness").innerText()).includes("Catalog read denied"));
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  assert.equal(await page.locator(".cards > button").count(), 4, "signed-out platforms stay inspectable");
  await page.locator(".cards > button").last().click();
  await page.getByRole("tab", { name: "Compare", exact: true }).click();
  const fields = defaults.map((_, i) => page.getByRole("textbox", { name: `Question ${i + 1}${i === 0 ? " (original)" : ""}`, exact: true }));
  for (const [i, field] of fields.entries()) assert.equal(await field.inputValue(), defaults[i]);
  const all = page.getByRole("button", { name: "Ask all 3 questions", exact: true });
  const ask = (i: number) => page.getByRole("button", { name: `Ask question ${i + 1}`, exact: true });

  for (let i = 0; i < fields.length; i++) {
    // Keyboard activation proves this does not depend on highlighted textarea text.
    await ask(i).focus();
    await page.keyboard.press("Enter");
    await all.waitFor();
    assert.equal(requests.length, i + 1, "exactly one POST per individual Ask");
    assert.deepEqual(requests[i], { agentId: agent.id, prompt: defaults[i] });
    assert.equal(await page.locator(".columns > section").count(), deployments.length);
    for (const { runtime } of deployments) assert.ok(await page.locator(`.columns .runtime-tag.${runtime}`).count());
    assert.ok((await page.getByRole("heading", { name: /Scorecard/ }).innerText()).includes("Scorecard"));
  }
  await all.click();
  await all.waitFor();
  assert.equal(requests.length, 4);
  assert.equal(requests[3].prompt, compareQuestion(agent), "run-all sends one combined prompt");

  const edited = "What changed? Keep this instruction.\n\nDo not split this field into more questions.";
  await fields[1].fill(edited);
  await ask(1).click();
  await all.waitFor();
  assert.equal(requests.length, 5);
  assert.equal(requests[4].prompt, edited, "edited single field is sent intact");
  assert.equal(await fields[0].inputValue(), defaults[0], "other questions are not deleted");
  await all.click();
  await all.waitFor();
  assert.equal(requests.length, 6);
  assert.equal(requests[5].prompt, [defaults[0], edited, defaults[2]].join("\n\n"));
  await fields[1].fill("   ");
  assert.equal(await ask(1).isDisabled(), true);
  assert.equal(await all.isEnabled(), true);
  await page.getByRole("button", { name: "Use the default prompt" }).click();
  for (const [i, field] of fields.entries()) assert.equal(await field.inputValue(), defaults[i]);

  holdNext = true;
  // Same-turn clicks happen before React can disable the button.
  await ask(1).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  for (const field of fields) assert.equal(await field.isDisabled(), true);
  for (let i = 0; i < fields.length; i++) assert.equal(await ask(i).isDisabled(), true);
  assert.equal(requests.length, 7);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await all.waitFor();
  assert.equal(await fields[1].isEnabled(), true);
  release!();
  await ask(0).click();
  await all.waitFor();
  assert.equal(requests.length, 8);
  assert.equal(requests[7].prompt, defaults[0], "can run again after cancellation");
  assert.ok((await page.locator(".columns .col").first().innerText()).includes("Saved SDK model"));
  savedModel = "Changed SDK model";
  await page.getByRole("tab", { name: "Platform readiness", exact: true }).click();
  await page.getByRole("button", { name: "Recheck", exact: true }).click();
  await page.getByRole("button", { name: "Recheck", exact: true }).waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>(".readiness button")?.disabled);
  await page.getByRole("tab", { name: "Compare", exact: true }).click();
  assert.ok((await page.locator(".columns .col").first().innerText()).includes("Saved SDK model"), "completed runs keep their start-time model");
  assert.ok(!(await page.locator(".columns .col").first().innerText()).includes("Changed SDK model"));
  await page.locator(".matrix > summary").click();
  assert.ok((await page.locator(".matrix").innerText()).includes("MCP"));
  await page.getByRole("tab", { name: "Platform readiness", exact: true }).click();
  readinessFails = true;
  await page.getByRole("button", { name: "Recheck", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "fixture unavailable" }).waitFor();
  assert.ok((await page.locator(".readiness").innerText()).includes("Previous evidence"));
  assert.deepEqual(errors, []);
  console.log("PASS Compare/readiness browser: signed-out header; four inspectable checklist/cards; model-read uncertainty; Recheck/failure; server model snapshots survive refresh; MCP capability labels; exact question payloads; busy guards; Stop and rerun.");
} finally {
  await browser?.close();
  await server.close();
}
