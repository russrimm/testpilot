// Browser test for the Build tab. It runs the real builder routes with the fake msagent behind the real UI, so no sign-in,
// Copilot Studio environment or billable request is involved. Requires Microsoft Edge (like test:compare:browser).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import Fastify from "fastify";
import { chromium, type Page } from "playwright-core";
import { createServer } from "vite";
import { BuilderService, registerBuilderRoutes } from "../server/builder.js";
import { FakeCli } from "./builder-fake.js";

const repo = resolve(import.meta.dirname, "..");
const root = mkdtempSync(join(tmpdir(), "testpilot-builder-browser-"));
const fake = new FakeCli();
const service = new BuilderService({ root: join(root, "projects"), run: fake.run, locate: () => ({ path: "fake-msagent", source: "PATH" }) });
const api = Fastify({ logger: false });
await registerBuilderRoutes(api, service);
await api.listen({ port: 0, host: "127.0.0.1" });
const apiPort = (api.server.address() as { port: number }).port;
const vite = await createServer({
  configFile: false,
  root: join(repo, "web"),
  plugins: [react()],
  server: { host: "127.0.0.1", port: 0, strictPort: true, proxy: { "/api": { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true } } },
});
let browser;
try {
  await vite.listen();
  const address = vite.httpServer!.address();
  assert.ok(address && typeof address !== "string");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page: Page = await browser.newPage({ viewport: { width: 1320, height: 1000 } });
  const problems: string[] = [];
  const builderRequests: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
  page.on("request", (r) => new URL(r.url()).pathname.startsWith("/api/builder") && builderRequests.push(new URL(r.url()).pathname));
  // The rest of the app is not under test: give it quiet fixtures. Builder routes go to the real server.
  await page.route((url) => url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/builder/"), async (route) => {
    const path = new URL(route.request().url()).pathname;
    const fixtures: Record<string, unknown> = { "/api/agents": [], "/api/status": { ok: true }, "/api/readiness": { checkedAt: "2026-12-17T20:00:00Z", platforms: [] }, "/api/studio/status": { configured: false, signedIn: false }, "/api/models/live": { models: [] }, "/api/metrics": { health: "idle" } };
    assert.ok(path in fixtures, `Unexpected API request: ${path}`);
    await route.fulfill({ json: fixtures[path] });
  });

  const base = `http://127.0.0.1:${address.port}/`;
  const step = (i: number) => page.locator(".b-step").nth(i);
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
  const see = (text: string | RegExp, scope = page.locator(".builder")) => scope.getByText(text).first().waitFor({ timeout: 8000 });

  // The CLI is not started until someone opens the Build tab.
  await page.goto(base);
  await page.getByRole("tab", { name: "Agents" }).waitFor();
  assert.equal(builderRequests.length, 0, "the Build tab must not call the builder API until it is opened");
  await page.getByRole("tab", { name: "Build" }).click();
  await see("Build Copilot Studio agents");
  assert.ok(builderRequests.includes("/api/builder/status"));

  // 1. CLI ready, signed out, nothing to create yet.
  await step(0).locator(".pill", { hasText: "ready" }).waitFor();
  await see("9.9.9-test+abc", step(0));
  await step(1).locator(".pill", { hasText: "signed out" }).waitFor();
  await see("Sign in first.", step(2));
  assert.equal(await button("New agent").count(), 1);
  assert.equal(await button("Create local agent project").isDisabled(), true);
  await see("Sign in first (step 2).");

  // 2. Sign in: it runs in the CLI's own window, the page follows it, and it can be canceled.
  fake.holdAuth = new Promise<void>(() => {});
  await button("Sign in").click();
  await button("Cancel sign-in").waitFor();
  await see("Opening your browser to sign in… Bearer [redacted]", step(1));
  await button("Cancel sign-in").click();
  await see("Sign-in was canceled.", step(1));
  let release!: () => void;
  fake.holdAuth = new Promise<void>((r) => (release = r));
  await button("Sign in").click();
  await button("Cancel sign-in").waitFor();
  release();
  await step(1).locator(".pill", { hasText: "signed in" }).waitFor({ timeout: 10000 });
  await see("dev@contoso.com", step(1));

  // 3. Environment.
  const env = page.getByLabel("Environment");
  await env.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('select[aria-label="Environment"] option').length === 3);
  fake.envId = undefined;
  assert.deepEqual(await env.locator("option").allInnerTexts(), ["Choose an environment…", "Dev environment", "Sandbox"]);
  await env.selectOption({ label: "Dev environment" });
  await button("Use this environment").click();
  await step(2).locator(".pill", { hasText: "selected" }).waitFor();
  await see("Active: Dev environment", step(2));
  assert.deepEqual(fake.last("env", "select")?.slice(0, 3), ["env", "select", "env-1"]);

  // 4. New agent from a template: instructions follow the template and agent type until they are edited.
  await page.getByLabel("Start from").selectOption({ label: "Zero-Day Triage" });
  assert.equal(await page.locator("#b-name").inputValue(), "Zero-Day Triage");
  const newInstructions = page.locator("#b-instructions");
  assert.match(await newInstructions.inputValue(), /GITHUB COPILOT HARNESS RUNTIME/);
  await page.getByRole("radio", { name: /Standard Harness Agent/ }).check();
  assert.match(await newInstructions.inputValue(), /COPILOT STUDIO RUNTIME/);
  assert.doesNotMatch(await newInstructions.inputValue(), /GITHUB COPILOT HARNESS RUNTIME/);
  await page.getByRole("radio", { name: /Microsoft Copilot Harness Agent/ }).check();
  await page.locator("#b-name").fill("Browser Test Agent");
  await newInstructions.fill("Bad {braces}");
  await see("Remove the { and } characters");
  assert.equal(await button("Create local agent project").isDisabled(), true);
  await newInstructions.fill("Answer questions about the weather. Cite your sources.");
  await page.locator("#b-description").fill("A browser-test agent.");
  await button("Create local agent project").click();
  await page.locator(".b-summary h2", { hasText: "Browser Test Agent" }).waitFor();
  await page.locator(".b-items .b-item", { hasText: "Browser Test Agent" }).locator(".b-state", { hasText: "Not deployed" }).waitFor();
  const create = fake.last("agent", "create")!;
  assert.ok(create.includes("--agent-name=Browser Test Agent") && create.includes("--mcs-agent-type") && create[create.indexOf("--mcs-agent-type") + 1] === "CLI");

  // 5. Instructions: edit, validation, save.
  const instructions = page.getByLabel("Agent instructions");
  assert.equal(await instructions.inputValue(), "Answer questions about the weather. Cite your sources.");
  await instructions.fill("Edited in the browser.\n\n- one\n- two");
  await button("Save instructions").click();
  await see("Saved locally. Deploy to upload it.");
  await instructions.fill("{nope}");
  assert.equal(await button("Save instructions").isDisabled(), true);
  await button("Revert").click();
  assert.equal(await instructions.inputValue(), "Edited in the browser.\n\n- one\n- two");

  // 6. Deploy a draft: confirm first, watch progress, see the result and the warning with its secret removed.
  assert.equal(fake.callsTo("agent", "deploy").length, 0);
  fake.deployMs = 400;
  await button("Deploy draft").click();
  await see("Upload Browser Test Agent as a draft to Dev environment (env-1)?");
  assert.equal(fake.callsTo("agent", "deploy").length, 0, "nothing is uploaded until the confirmation is accepted");
  await button("Upload draft").click();
  await see("Pushing components");
  await see("Draft uploaded to");
  await see("token=[redacted]");
  assert.equal(fake.callsTo("agent", "deploy").length, 1);
  assert.ok(!fake.last("agent", "deploy")!.includes("--publish"));
  await page.locator(".b-summary .b-state", { hasText: "Draft in Copilot Studio" }).waitFor();
  assert.equal(await page.getByRole("link", { name: /Open in Copilot Studio/ }).getAttribute("href"), "https://copilotstudio.microsoft.com/environments/env-1/bots/bot-1/overview");

  // 7. Publish: declining changes nothing; accepting publishes.
  await button("Deploy and publish…").click();
  await see(/Publishing makes the agent live/);
  await button("Cancel").click();
  assert.equal(fake.callsTo("agent", "deploy").length, 1);
  await button("Deploy and publish…").click();
  await button("Upload and publish").click();
  await see("Published to");
  assert.ok(fake.last("agent", "deploy")!.includes("--publish"));
  await page.locator(".b-summary .b-state", { hasText: "Published" }).waitFor();

  // 8. Test the published agent.
  await page.getByLabel("Message the agent").fill("hello there");
  await button("Send").click();
  await page.locator(".b-chat .msg.assistant", { hasText: "Hello from the agent" }).waitFor();
  await page.locator(".b-chat .msg.user", { hasText: "hello there" }).waitFor();
  assert.ok(fake.last("test", "ask")!.includes("--query=hello there"));
  await page.getByLabel("Message the agent").fill("and again");
  await button("Send").click();
  await page.locator(".b-chat .msg.assistant").nth(1).waitFor();
  assert.ok(fake.last("test", "ask")!.includes("--conversation-id=conv-1"), "the conversation continues");
  await button("New conversation").click();
  assert.equal(await page.locator(".b-chat").count(), 0);

  // 9. State survives tab switches and a reload; the files are viewable.
  await page.getByRole("tab", { name: "Agents" }).click();
  await page.getByRole("tab", { name: "Build" }).click();
  await page.locator(".b-summary h2", { hasText: "Browser Test Agent" }).waitFor();
  await page.locator(".b-files summary").click();
  await page.getByRole("button", { name: /settings\.mcs\.yml$/ }).click();
  await see("authoringModel: CliCopilot");

  // 10. A project set up with the CLI can hold several deployments: the first is the default, another is an explicit choice, deploys
  // target the chosen record, and the cloud copy can then only be deleted with the CLI.
  const [dir, entry] = [...fake.projects.entries()][0];
  const touch = () => writeFileSync(join(dir, ".config", "agent.config.json"), JSON.stringify({ touched: Date.now() }));
  entry.deployments.push({ agentId: entry.agentId, deploymentId: "dep-extra", deploymentName: "staging-test", deploymentType: "test", homeEnvironmentId: entry.environmentId, environmentId: "env-2", mcsAgentId: "bot-2" });
  touch();
  await page.reload();
  await page.locator(".b-items .b-item", { hasText: "Browser Test Agent" }).click();
  const picker = page.getByLabel("Deployment", { exact: true });
  await picker.waitFor();
  assert.deepEqual(await picker.locator("option").allInnerTexts(), ["develop (dev)", "staging-test (test)"]);
  assert.equal(await picker.inputValue(), "develop");
  await picker.selectOption("staging-test");
  await see("staging-test (test) to Sandbox (env-2)");
  await button("Deploy draft").click();
  await see(/Upload Browser Test Agent as a draft to Sandbox \(env-2\)\?/);
  await button("Upload draft").click();
  await see("Draft uploaded to");
  assert.ok(fake.last("agent", "deploy")!.includes("dep-extra"), "the chosen deployment is the one uploaded to");
  await page.locator(".b-danger summary").click();
  assert.equal(await page.getByLabel(/Delete the agent in Copilot Studio/).isDisabled(), true);
  await see("delete the cloud copy with the msagent CLI");
  entry.deployments.pop();
  touch();
  await page.reload();
  await page.locator(".b-items .b-item", { hasText: "Browser Test Agent" }).click();
  await page.locator(".b-summary h2", { hasText: "Browser Test Agent" }).waitFor();
  assert.equal(await page.getByLabel("Deployment", { exact: true }).count(), 0);

  // 11. Removing needs the typed name; cloud deletion is a separate choice.
  await page.locator(".b-danger summary").click();
  assert.equal(await button("Remove").isDisabled(), true);
  await page.getByLabel(/Delete the agent in Copilot Studio/).check();
  await page.locator("#b-confirm").fill("Browser Test");
  assert.equal(await button("Remove").isDisabled(), true);
  await page.locator("#b-confirm").fill("Browser Test Agent");
  await button("Remove").click();
  await page.getByRole("heading", { name: "New agent" }).waitFor();
  await see("No agents yet.");
  assert.equal(fake.callsTo("agent", "delete").length, 1);

  // 12. Deleting only the cloud agent leaves an orphaned folder: reported clearly, confirmed by its folder name, then removable.
  await page.locator("#b-name").fill("Orphan Agent");
  await page.locator("#b-description").fill("Orphan test.");
  await button("Create local agent project").click();
  await page.locator(".b-summary h2", { hasText: "Orphan Agent" }).waitFor();
  await button("Deploy draft").click();
  await button("Upload draft").click();
  await see("Draft uploaded to");
  await page.locator(".b-danger summary").click();
  await page.getByLabel(/Delete the agent in Copilot Studio/).check();
  await page.getByLabel("Delete the local project files").uncheck();
  await page.locator("#b-confirm").fill("Orphan Agent");
  await button("Remove").click();
  await page.locator(".b-summary .b-state", { hasText: "No registered agent" }).waitFor();
  await see("No agent is registered in this folder.");
  assert.equal(fake.callsTo("agent", "delete").length, 2);
  assert.equal(await button("Deploy draft").isDisabled(), true);
  assert.equal(await page.getByLabel(/Delete the agent in Copilot Studio/).isDisabled(), true, "nothing left to delete in the cloud");
  await page.getByLabel("Delete the local project files").check();
  await page.locator("#b-confirm").fill("Orphan Agent");
  assert.equal(await button("Remove").isDisabled(), true, "the folder name, not the old agent name, confirms an orphaned folder");
  await page.locator("#b-confirm").fill("orphan-agent");
  await button("Remove").click();
  await see("No agents yet.");

  // 13. Upgrade a Standard agent to the Copilot harness: assess, then create a copy. The original stays.
  await page.getByRole("radio", { name: /Standard Harness Agent/ }).check();
  await page.locator("#b-name").fill("Standard Source");
  await page.locator("#b-description").fill("Standard source agent.");
  await page.locator("#b-instructions").fill("Answer order questions.");
  await button("Create local agent project").click();
  await page.locator(".b-summary h2", { hasText: "Standard Source" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Upgrade to the Microsoft Copilot harness" }).count(), 1);
  assert.equal(await button("Create upgraded copy").count(), 0, "nothing is offered until the upgrade is assessed");
  await button("Assess upgrade").click();
  await see("What carries over");
  assert.equal(await page.locator("#b-mig-name").inputValue(), "Standard Source (Upgraded)");
  assert.equal(await page.locator("#b-mig-instructions").inputValue(), "Answer order questions.");
  await page.locator("#b-mig-instructions").fill("Bad {braces}");
  assert.equal(await button("Create upgraded copy").isDisabled(), true);
  await page.locator("#b-mig-instructions").fill("Answer order questions briefly.");
  const creates = fake.callsTo("agent", "create").length;
  await button("Create upgraded copy").click();
  await page.locator(".b-summary h2", { hasText: "Standard Source (Upgraded)" }).waitFor();
  await see("Upgraded from");
  await see("Upgrade report");
  assert.equal(fake.callsTo("agent", "create").length, creates + 1);
  assert.equal(await page.getByRole("heading", { name: "Upgrade to the Microsoft Copilot harness" }).count(), 0, "the copy is already on the Copilot harness");
  assert.equal(await page.getByLabel("Agent instructions").inputValue(), "Answer order questions briefly.");
  await page.locator(".b-items .b-item", { hasText: "Standard Source" }).first().waitFor();

  assert.deepEqual(problems, []);
  console.log("PASS Build browser: lazy start; setup steps; sign-in and cancel; environment; template-driven form; instruction edit and validation; confirmed draft deploy; confirmed publish; chat test; files; deployment picker; typed-name removal; orphaned folder after a cloud-only delete; Standard to Copilot harness upgrade.");
} finally {
  await browser?.close();
  await vite.close();
  await api.close();
  rmSync(root, { recursive: true, force: true });
}
