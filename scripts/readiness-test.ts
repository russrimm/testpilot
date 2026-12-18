import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerReadinessRoutes, type ReadinessSources, type ReadinessResponse } from "../server/readiness.js";
import { snapshotRun } from "../server/runMetadata.js";
import type { ModelInfo } from "../server/models.js";

const sources = (overrides: Partial<ReadinessSources> = {}): ReadinessSources => ({
  sdk: async () => ({ isAuthenticated: false }),
  studio: async () => ({ configured: false, signedIn: false }),
  environment: () => undefined,
  project: () => undefined,
  ...overrides,
});
const tests: [string, () => Promise<void> | void][] = [
  ["successful signed-out SDK auth reads never report connected", async () => {
    const app = Fastify();
    registerReadinessRoutes(app, sources());
    try {
      const body = (await app.inject("/api/status")).json();
      assert.equal(body.ok, false);
      assert.equal(body.auth.isAuthenticated, false);
    } finally { await app.close(); }
  }],
  ["missing Studio and Foundry configuration stays inspectable with setup guidance", async () => {
    const app = Fastify();
    registerReadinessRoutes(app, sources());
    try {
      const body: ReadinessResponse = (await app.inject("/api/readiness")).json();
      assert.deepEqual(body.platforms.map((p) => [p.runtime, p.state]), [
        ["sdk", "sign-in-required"], ["studio", "not-configured"], ["studio-gh", "not-configured"], ["foundry", "not-configured"],
      ]);
      assert.ok(body.platforms.every((p) => p.guidance.length > 0 && p.limitation.length > 0));
    } finally { await app.close(); }
  }],
  ["cached Studio identity is unverified, SDK authentication does not certify chat permissions", async () => {
    const app = Fastify();
    registerReadinessRoutes(app, sources({
      sdk: async () => ({ isAuthenticated: true, login: "sdk-user", token: "secret" }),
      studio: async () => ({ configured: true, signedIn: true, user: "studio-user" }),
      environment: () => "environment-123",
      project: () => "https://example.services.ai.azure.com/api/projects/demo?secret=hidden",
    }));
    try {
      const body: ReadinessResponse = (await app.inject("/api/readiness")).json();
      assert.deepEqual(body.platforms.map((p) => p.state), ["authenticated", "configured-unverified", "configured-unverified", "configured-unverified"]);
      assert.equal(body.platforms[0].account, "sdk-user");
      assert.equal(body.platforms[1].account, "studio-user");
      assert.equal(body.platforms[2].target, "environment-123");
      assert.equal(body.platforms[3].target, "https://example.services.ai.azure.com/api/projects/demo");
      assert.ok(body.platforms.every((p) => /not|unverified/i.test(p.limitation)));
      assert.ok(!JSON.stringify(body).includes("secret"));
      const status = (await app.inject("/api/status")).json();
      assert.deepEqual(status, { ok: true, auth: { isAuthenticated: true, login: "sdk-user" } });
    } finally { await app.close(); }
  }],
  ["failed reads preserve uncertainty, do not claim signed out, and do not leak diagnostics", async () => {
    const app = Fastify();
    registerReadinessRoutes(app, sources({
      sdk: async () => { throw new Error("Authorization: Bearer secret"); },
      studio: async () => { throw new Error("cache secret"); },
      environment: () => "configured-environment",
      project: () => "https://user:password@example.com/project",
    }));
    try {
      const status = (await app.inject("/api/status")).json();
      assert.equal(status.ok, false);
      assert.match(status.error, /could not/i);
      const body: ReadinessResponse = (await app.inject("/api/readiness")).json();
      assert.equal(body.platforms[0].state, "configured-unverified");
      assert.equal(body.platforms[1].state, "configured-unverified");
      assert.equal(body.platforms[0].evidence, "Status read failed.");
      assert.equal(body.platforms[3].target, undefined);
      assert.ok(!JSON.stringify([status, body]).includes("secret"));
      assert.ok(!JSON.stringify(body).includes("password"));
    } finally { await app.close(); }
  }],
  ["configured Studio without an account requires sign-in for both harnesses", async () => {
    const app = Fastify();
    registerReadinessRoutes(app, sources({ studio: async () => ({ configured: true, signedIn: false }) }));
    try {
      const body: ReadinessResponse = (await app.inject("/api/readiness")).json();
      assert.deepEqual(body.platforms.slice(1, 3).map((p) => p.state), ["sign-in-required", "sign-in-required"]);
    } finally { await app.close(); }
  }],
  ["run model snapshots preserve saved SDK defaults rather than later live settings", () => {
    const info: ModelInfo = { agentId: "a", runtime: "sdk", ref: null, current: "saved-model", currentName: "Saved model", basis: "per-agent", options: [], allowCustom: false };
    const snap = snapshotRun("a", "sdk", null, info, "saved-model");
    info.current = "changed";
    info.currentName = "Changed";
    assert.equal(snap.configuredModel.id, "saved-model");
    assert.equal(snap.configuredModel.name, "Saved model");
    assert.equal(snap.configuredModel.basis, "configured");
    assert.ok(!Number.isNaN(Date.parse(snap.startedAt)));
    assert.equal(snapshotRun("a", "sdk", null, undefined, "server-default").configuredModel.id, "server-default");
    assert.equal(snapshotRun("a", "sdk", null, undefined, undefined).configuredModel.basis, "platform-default");
  }],
  ["catalog failures do not erase known configuration or imply unavailable chat", () => {
    const info: ModelInfo = { agentId: "a", runtime: "studio", ref: "schema", current: "model", currentName: "Model", basis: "configured", options: [], allowCustom: false, optionsError: "catalog denied" };
    const snap = snapshotRun("a", "studio", "schema", info);
    assert.equal(snap.configuredModel.id, "model");
    assert.equal(snap.configuredModel.basis, "configured");
    info.error = "agent model read failed";
    const unknown = snapshotRun("a", "studio", "schema", info);
    assert.equal(unknown.configuredModel.basis, "unknown");
    assert.equal(unknown.configuredModel.id, null);
    assert.equal(snapshotRun("a", "foundry", "agent").configuredModel.basis, "unknown");
  }],
];
let failures = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures++; console.error(`FAIL ${name}`, error); }
}
assert.equal(failures, 0, `${failures} readiness regressions failed`);
