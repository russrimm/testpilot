// Unit tests for the model feature: reading and editing stored model settings, retirement warnings, naming, the GitHub harness change flow and pac failure messages.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changeGhSeries, friendlyName, readHint, setHint, setSeries, warningFor } from "../server/models.js";
import { describePacFailure } from "../server/pac.js";

/** A pac stand-in that, like the real one, refuses pull and push outside a workspace that has its .mcs sync state. */
function fakePac(settings: string) {
  const calls: string[][] = [];
  const pushed: { dir: string; settings: string }[] = [];
  const pac = async (args: string[]) => {
    calls.push(args);
    const [, verb] = args;
    if (verb === "clone") {
      const dir = join(args[args.indexOf("--output-dir") + 1], "Agent");
      mkdirSync(join(dir, ".mcs"), { recursive: true });
      writeFileSync(join(dir, "settings.mcs.yml"), settings);
      return "Clone complete.";
    }
    if (verb === "pull" || verb === "push") {
      const dir = args[args.indexOf("--project-dir") + 1];
      if (!existsSync(join(dir, ".mcs"))) throw new Error("No synced workspace found at the specified directory. Run 'pac copilot clone' first.");
      if (verb === "push") pushed.push({ dir, settings: readFileSync(join(dir, "settings.mcs.yml"), "utf8") });
    }
    return "";
  };
  return { pac, calls, pushed };
}

const tests: [string, () => void | Promise<void>][] = [
  ["GitHub harness: the change runs on a clone with sync state, never pulls the committed workspace", async () => {
    const fake = fakePac("agentSettings:\n    model:\n      series: Sonnet46\n");
    const logs: string[] = [];
    const result = await changeGhSeries("new_X", "claude-sonnet-5-5", (l) => logs.push(l), { pac: fake.pac, readSeries: async () => "claude-sonnet-5-5" });
    assert.equal(result.current, "claude-sonnet-5-5");
    assert.deepEqual(fake.calls.map((c) => c[1]), ["clone", "push", "publish"]);
    assert.match(fake.pushed[0].settings, /series: claude-sonnet-5-5/);
    assert.ok(!fake.pushed[0].dir.includes("copilot-studio-harness"));
    assert.ok(!existsSync(fake.pushed[0].dir), "the temporary clone is removed");
    await assert.rejects(
      changeGhSeries("new_X", "claude-sonnet-5-5", () => undefined, { pac: fake.pac, readSeries: async () => "Sonnet46" }),
      /still reports Sonnet46/,
    );
  }],
  ["pac failures name the command and the reason, without banner lines or secrets", () => {
    const err = Object.assign(new Error("Command failed: pac copilot pull --project-dir x"), {
      stdout: "Connected as a@b.com\nMicrosoft PowerPlatform CLI\nVersion: 2.14.1\n\nError: No synced workspace found.\n",
      stderr: "\x1b[31mAuthorization: Bearer abc.def.ghi\x1b[0m token=s3cret&x=1\n",
    });
    const text = describePacFailure(["copilot", "pull", "--project-dir", "x"], err);
    assert.match(text, /^pac copilot pull failed: Error: No synced workspace found\./);
    assert.doesNotMatch(text, /Connected as|Version:|abc\.def|s3cret|\[31m/);
    assert.match(describePacFailure(["copilot", "push"], { killed: true }), /timed out/);
  }],
  ["GitHub harness: series is replaced in place and nothing else changes", () => {
    const before = "agentSettings:\n    model:\n      series: Sonnet46\n\n    instructions:\n      segments:\n";
    assert.equal(setSeries(before, "claude-sonnet-5-5"), before.replace("Sonnet46", "claude-sonnet-5-5"));
    assert.throws(() => setSeries("agentSettings: {}\n", "x"), /no model series/);
  }],
  ["Standard: reads the hint and provider from a GPT component", () => {
    const yaml = "kind: GptComponentMetadata\naISettings:\n  model:\n    modelNameHint: Sonnet46\n    provider: Anthropic\n";
    assert.deepEqual(readHint(yaml), { hint: "Sonnet46", provider: "Anthropic" });
    assert.deepEqual(readHint("kind: GptComponentMetadata\ninstructions: |\n  hi\n"), { hint: null, provider: undefined });
  }],
  ["Standard: replaces an existing hint, keeps other model keys, adds provider only when given", () => {
    const yaml = "instructions: |\n  hi\naISettings:\n  model:\n    modelNameHint: GPT5Chat\n    apiType: Chat\ngptCapabilities:\n  webBrowsing: true\n";
    const out = setHint(yaml, "Sonnet46", "Anthropic");
    assert.deepEqual(readHint(out), { hint: "Sonnet46", provider: "Anthropic" });
    assert.match(out, /apiType: Chat/);
    assert.match(out, /gptCapabilities:\n {2}webBrowsing: true/);
    assert.doesNotMatch(out, /GPT5Chat/);
    assert.deepEqual(readHint(setHint(out, "GPT5Chat")), { hint: "GPT5Chat", provider: undefined });
  }],
  ["Standard: creates the model block when aISettings exists without one, and the whole block when absent", () => {
    const noModel = setHint("aISettings:\n  somethingElse: true\n", "GPT5Chat");
    assert.deepEqual(readHint(noModel), { hint: "GPT5Chat", provider: undefined });
    assert.match(noModel, /somethingElse: true/);
    const none = setHint("instructions: |\n  hi\n", "GPT5Chat");
    assert.deepEqual(readHint(none), { hint: "GPT5Chat", provider: undefined });
    assert.doesNotMatch(none, /kind:/);
  }],
  ["Standard: preserves CRLF line endings", () => {
    const out = setHint("aISettings:\r\n  model:\r\n    modelNameHint: GPT5Chat\r\n", "Sonnet46", "Anthropic");
    assert.ok(!/[^\r]\n/.test(out));
  }],
  ["GPT-5 Chat warns before and after its 2026-11-12 retirement, others do not", () => {
    assert.match(warningFor("studio", "GPT5Chat", new Date("2026-11-11T12:00:00Z"))!, /retires on 2026-11-12/);
    assert.match(warningFor("studio", "GPT5Chat", new Date("2026-11-13T12:00:00Z"))!, /retired on 2026-11-12.*falls back/);
    assert.equal(warningFor("studio", "Sonnet46", new Date("2026-11-11")), undefined);
    assert.equal(warningFor("studio-gh", "GPT5Chat", new Date("2026-11-11")), undefined);
  }],
  ["names: known ids are friendly, unknown ids are shown as stored, empty means the Studio default", () => {
    assert.equal(friendlyName("studio", "GPT5Chat"), "GPT-5 Chat");
    assert.equal(friendlyName("studio-gh", "claude-sonnet-5-5"), "Claude Sonnet 5.5");
    assert.equal(friendlyName("studio-gh", "mystery-1"), "mystery-1");
    assert.equal(friendlyName("studio", null), "Not set (Copilot Studio default)");
    assert.equal(friendlyName("foundry", "gpt-5.4-mini"), "gpt-5.4-mini");
  }],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${(e as Error).message}`);
  }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
