import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setup } from "./setup.mjs";

function write(root, relative, content) {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "testpilot-setup-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const main = join(directory, "main checkout");
  const worktree = join(directory, "linked checkout");
  mkdirSync(main);
  const git = (...args) => execFileSync("git", args, { cwd: main, stdio: "pipe" });
  git("init");
  git("-c", "user.name=Setup Test", "-c", "user.email=setup@example.invalid", "commit", "--allow-empty", "-m",
    "Initialize fixture\n\nCo-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>");
  git("worktree", "add", "--detach", worktree);
  write(worktree, "package.json", JSON.stringify({ dependencies: { example: "1.0.0" } }));
  write(worktree, join("node_modules", "example", "package.json"), "{}");
  const messages = [];
  const options = { log: (message) => messages.push(message), install: () => assert.fail("Unexpected install") };
  return { main, worktree, messages, options };
}

const azure = join("foundry-harness", ".azure");
function seed(main) {
  write(main, ".env", "STUDIO_CLIENT_ID=test-client");
  write(main, ".msal-cache.json", '{"test":"cached-sign-in"}');
  write(main, join(azure, "config.json"), '{"defaultEnvironment":"existing-project"}');
  write(main, join(azure, "existing-project", ".env"), 'FOUNDRY_PROJECT_ENDPOINT="https://example.invalid/project"');
}

test("fresh worktrees restore local configuration and cached sign-in from the main checkout", (t) => {
  const { main, worktree, messages, options } = fixture(t);
  seed(main);
  setup(worktree, options);
  for (const relative of [".env", ".msal-cache.json", join(azure, "config.json"), join(azure, "existing-project", ".env")]) {
    assert.equal(readFileSync(join(worktree, relative), "utf8"), readFileSync(join(main, relative), "utf8"));
  }
  assert.equal(messages.length, 4);
  assert.ok(messages.every((message) => !message.includes("test-client") && !message.includes("cached-sign-in")));
});

test("repeated setup never overwrites existing worktree configuration or sign-in", (t) => {
  const { main, worktree, messages, options } = fixture(t);
  seed(main);
  setup(worktree, options);
  write(worktree, ".env", "STUDIO_CLIENT_ID=local-client");
  write(worktree, ".msal-cache.json", '{"test":"local-sign-in"}');
  write(worktree, join(azure, "existing-project", ".env"), "FOUNDRY_PROJECT_ENDPOINT=local-endpoint");
  messages.length = 0;
  setup(worktree, options);
  assert.equal(readFileSync(join(worktree, ".env"), "utf8"), "STUDIO_CLIENT_ID=local-client");
  assert.equal(readFileSync(join(worktree, ".msal-cache.json"), "utf8"), '{"test":"local-sign-in"}');
  assert.equal(readFileSync(join(worktree, azure, "existing-project", ".env"), "utf8"), "FOUNDRY_PROJECT_ENDPOINT=local-endpoint");
  assert.deepEqual(messages, []);
});

test("a worktree's own Foundry environment selection is preserved", (t) => {
  const { main, worktree, options } = fixture(t);
  seed(main);
  write(worktree, join(azure, "config.json"), '{"defaultEnvironment":"custom-project"}');
  write(main, join(azure, "custom-project", ".env"), "FOUNDRY_PROJECT_ENDPOINT=custom-endpoint");
  setup(worktree, options);
  assert.equal(readFileSync(join(worktree, azure, "custom-project", ".env"), "utf8"), "FOUNDRY_PROJECT_ENDPOINT=custom-endpoint");
  assert.equal(existsSync(join(worktree, azure, "existing-project", ".env")), false);
});

test("missing source configuration is reported without inventing configuration", (t) => {
  const { worktree, messages, options } = fixture(t);
  setup(worktree, options);
  assert.equal(existsSync(join(worktree, ".env")), false);
  assert.equal(existsSync(join(worktree, azure)), false);
  assert.ok(messages.some((message) => message.includes("Copilot Studio requires configuration")));
  assert.ok(messages.some((message) => message.includes("No local Foundry")));
});

test("Foundry environment names cannot escape the local metadata directory", (t) => {
  const { worktree, options } = fixture(t);
  write(worktree, join(azure, "config.json"), '{"defaultEnvironment":"../../outside"}');
  assert.throws(() => setup(worktree, options), /valid defaultEnvironment/);
});

test("missing dependencies trigger installation and installation errors stop setup", (t) => {
  const { worktree, options } = fixture(t);
  write(worktree, "package.json", '{"dependencies":{"missing":"1.0.0"}}');
  let installs = 0;
  setup(worktree, { ...options, install: (root) => { assert.equal(root, worktree); installs++; } });
  assert.equal(installs, 1);
  assert.throws(() => setup(worktree, { ...options, install: () => { throw new Error("npm ci failed"); } }), /npm ci failed/);
});
