// Offline tests for the Copilot Studio agent builder: the CLI wrapper (spawn, argument fidelity, env filtering), the instruction
// editor, request guards and the whole project lifecycle against a fake msagent that follows the CLI's documented JSON contracts.
// No sign-in, network or billable request is made.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import Fastify from "fastify";
import { readAgentFile, writeInstructions } from "../server/agentYaml.js";
import { INSTRUCTION_LIMIT, QUERY_LIMIT } from "../server/builderRules.js";
import { BuilderService, builderTemplates, contentTypeProblem, registerBuilderRoutes, requestProblem, slugFor } from "../server/builder.js";
import { assessStandardAgent } from "../server/migration.js";
import { MsagentNotFoundError, findMsagent, parseJson, redact, resolveShim, runMsagent } from "../server/msagent.js";
import { specialists } from "../server/agents.js";
import { FakeCli, fail, run, sleep } from "./builder-fake.js";

const repo = resolve(import.meta.dirname, "..");
async function until(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting for a condition");
    await sleep(5);
  }
}

// ------------------------------------------------------------------------------------------------------------- harness

const tmp = mkdtempSync(join(tmpdir(), "testpilot-builder-test-"));
let n = 0;
function setup(options: { installed?: boolean; signedIn?: boolean; env?: string; removeTree?: (path: string) => Promise<void> } = {}) {
  const fake = new FakeCli();
  fake.signedIn = options.signedIn ?? true;
  fake.envId = options.env ?? "env-1";
  const root = join(tmp, `root-${++n}`);
  const service = new BuilderService({ root, run: fake.run, locate: () => (options.installed === false ? undefined : { path: "fake-msagent", source: "PATH" }), removeTree: options.removeTree });
  return { fake, service, root };
}
const newInput = (over: Partial<{ name: string; description: string; instructions: string; flavor: "cli" | "classic"; template?: string }> = {}) => ({ name: "Support Helper", description: "Helps with support questions.", instructions: "Help users with support questions.", flavor: "cli" as const, ...over });

async function app(service: BuilderService) {
  const server = Fastify({ logger: false });
  await registerBuilderRoutes(server, service);
  await server.ready();
  return server;
}
const sse = (text: string) => text.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => JSON.parse(c.slice(6)) as { type: string; text?: string; message?: string; result?: any });
const LOCAL = { host: "127.0.0.1:3001" };
const rejects = async (p: Promise<unknown>, status: number, pattern?: RegExp) => {
  await assert.rejects(p, (e: any) => {
    assert.equal(e.status, status, `expected status ${status}, got ${e.status}: ${e.message}`);
    if (pattern) assert.match(e.message, pattern);
    return true;
  });
};

// ---------------------------------------------------------------------------------------------------------------- tests

const tests: [string, () => void | Promise<void>][] = [
  // ----- spawn wrapper, using node itself as a stand-in executable -----
  ["runMsagent passes tricky arguments through unchanged (no shell, no re-parsing)", async () => {
    const saved = process.env.MSAGENT_PATH;
    process.env.MSAGENT_PATH = process.execPath;
    try {
      const tricky = ["--initial-prompt=- be nice\n- be brief", 'Say "hi" and use C:\\path\\x and a trailing backslash\\', "--publish", "a b", "$(calc)", "x & del *", ""];
      const r = await runMsagent(["-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...tricky]);
      assert.equal(r.exitCode, 0);
      assert.deepEqual(JSON.parse(r.stdout), tricky);
    } finally {
      process.env.MSAGENT_PATH = saved;
      if (saved === undefined) delete process.env.MSAGENT_PATH;
    }
  }],
  ["runMsagent withholds this app's credentials from the CLI and streams redacted lines", async () => {
    const saved = { path: process.env.MSAGENT_PATH, gh: process.env.GH_TOKEN, mcp: process.env.MCP_API_KEY };
    process.env.MSAGENT_PATH = process.execPath;
    process.env.GH_TOKEN = "ghp_secret";
    process.env.MCP_API_KEY = "mcp_secret";
    try {
      const lines: [string, string][] = [];
      const script = "console.log(JSON.stringify({gh:process.env.GH_TOKEN,mcp:process.env.MCP_API_KEY,skip:process.env.AH_CLI_SKIP_UPDATE_CHECK})); console.error('auth Bearer abc123 here'); console.log('second')";
      const r = await runMsagent(["-e", script], { onLine: (line, stream) => lines.push([stream, line]) });
      assert.deepEqual(JSON.parse(r.stdout.split("\n")[0]), { skip: "true" });
      assert.ok(lines.some(([s, l]) => s === "stderr" && l === "auth Bearer [redacted] here"), JSON.stringify(lines));
      assert.ok(lines.some(([s, l]) => s === "stdout" && l === "second"));
    } finally {
      process.env.MSAGENT_PATH = saved.path;
      if (saved.path === undefined) delete process.env.MSAGENT_PATH;
      if (saved.gh === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = saved.gh;
      if (saved.mcp === undefined) delete process.env.MCP_API_KEY;
      else process.env.MCP_API_KEY = saved.mcp;
    }
  }],
  ["runMsagent enforces timeouts and abort signals, and reports a missing CLI", async () => {
    const saved = process.env.MSAGENT_PATH;
    process.env.MSAGENT_PATH = process.execPath;
    try {
      const slow = "setTimeout(() => {}, 30000)";
      const timed = await runMsagent(["-e", slow], { timeoutMs: 300 });
      assert.equal(timed.timedOut, true);
      assert.ok(timed.ms < 10_000);
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 100);
      const aborted = await runMsagent(["-e", slow], { signal: ac.signal });
      assert.equal(aborted.aborted, true);
      process.env.MSAGENT_PATH = join(tmp, "does-not-exist.exe");
      const saveToolsHome = process.env.DOTNET_CLI_HOME;
      const savePath = process.env.PATH;
      process.env.DOTNET_CLI_HOME = join(tmp, "no-home");
      process.env.PATH = "";
      try {
        await assert.rejects(runMsagent(["--version"]), /msagent CLI was not found/);
      } finally {
        process.env.PATH = savePath;
        if (saveToolsHome === undefined) delete process.env.DOTNET_CLI_HOME;
        else process.env.DOTNET_CLI_HOME = saveToolsHome;
      }
    } finally {
      process.env.MSAGENT_PATH = saved;
      if (saved === undefined) delete process.env.MSAGENT_PATH;
    }
  }],
  ["findMsagent honors MSAGENT_PATH and reads a Windows .cmd tool shim instead of running cmd.exe", () => {
    const dir = join(tmp, "shim");
    const exeDir = join(dir, ".store", "pkg", "tools");
    mkdirSync(exeDir, { recursive: true });
    const exe = join(exeDir, "Microsoft.Agents.Hosting.Cli.exe");
    writeFileSync(exe, "");
    writeFileSync(join(dir, "msagent.cmd"), '@echo off\r\n"%~dp0.store\\pkg\\tools\\Microsoft.Agents.Hosting.Cli.exe" %*\r\n');
    if (process.platform === "win32") {
      assert.equal(resolveShim(join(dir, "msagent.cmd")), exe);
      assert.deepEqual(findMsagent({ MSAGENT_PATH: join(dir, "msagent.cmd"), PATH: "" }), { path: exe, source: "MSAGENT_PATH" });
      writeFileSync(join(dir, "broken.cmd"), "@echo off\r\necho hi\r\n");
      assert.equal(resolveShim(join(dir, "broken.cmd")), undefined);
      assert.equal(findMsagent({ MSAGENT_PATH: join(dir, "broken.cmd"), PATH: "", DOTNET_CLI_HOME: join(tmp, "none") }), undefined);
    }
    assert.deepEqual(findMsagent({ MSAGENT_PATH: exe, PATH: "" }), { path: exe, source: "MSAGENT_PATH" });
    assert.equal(findMsagent({ PATH: "", DOTNET_CLI_HOME: join(tmp, "none") }), undefined);
  }],
  ["parseJson and redact", () => {
    assert.deepEqual(parseJson('\uFEFF{"success":true}\n'), { success: true });
    assert.deepEqual(parseJson('banner line\n{"a":{"b":1}}\n'), { a: { b: 1 } });
    assert.equal(parseJson("[1,2]"), undefined);
    assert.equal(parseJson("not json"), undefined);
    assert.equal(parseJson(""), undefined);
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc-def";
    const text = redact(`Authorization: Bearer ${jwt} then ${jwt} and https://x/y?sig=abc123&sv=2 \x1b[31mred\x1b[0m`);
    assert.ok(!text.includes("abc-def") && !text.includes("abc123") && !text.includes("\x1b"), text);
  }],

  // ----- instruction editor, against the real agent files this repo already contains -----
  ["the instruction editor round-trips both real agent layouts and changes nothing else", () => {
    const next = 'New "quoted" text: with #hash, \\ backslash\n\n- bullet\n- bullet two';
    // Where each layout's instruction value starts, and the first line after it.
    const layouts = [
      ["copilot-studio-harness/github-triage/settings.mcs.yml", "cli", /^\s+value:/, /^\s*authoringModel:/],
      ["copilot-studio/github-triage/agent.mcs.yml", "classic", /^instructions:/, /^conversationStarters:/],
    ] as const;
    for (const [file, expectedFlavor, valueStart, afterValue] of layouts) {
      const source = readFileSync(join(repo, file), "utf8");
      const name = basename(file);
      const info = readAgentFile(name, source)!;
      assert.equal(info.flavor, expectedFlavor);
      assert.equal(info.editable, true);
      assert.ok(info.text.includes("issue triage agent"));
      assert.ok(info.model);
      const out = writeInstructions(name, source, next);
      const again = readAgentFile(name, out)!;
      assert.equal(again.text, next);
      assert.equal(again.model, info.model);
      // Everything before and after the instruction value survives line for line (a final newline may be added).
      const outside = (text: string) => {
        const lines = text.split(/\r?\n/);
        const from = lines.findIndex((l) => valueStart.test(l));
        const to = lines.findIndex((l) => afterValue.test(l));
        assert.ok(from > 0 && to > from, `${file}: markers not found`);
        return [lines.slice(0, from), lines.slice(to).join("\n").trimEnd().split("\n")];
      };
      assert.deepEqual(outside(out), outside(source));
    }
  }],
  ["the instruction editor refuses shapes it does not understand and never writes them back", () => {
    const multi = "configuration:\n  agentSettings:\n    instructions:\n      segments:\n        - kind: StaticSegment\n          value: a\n        - kind: DynamicSegment\n          value: b\n";
    const info = readAgentFile("settings.mcs.yml", multi)!;
    assert.equal(info.editable, false);
    assert.match(info.reason!, /several segments/);
    assert.throws(() => writeInstructions("settings.mcs.yml", multi, "x"), /several segments/);
    assert.equal(readAgentFile("settings.mcs.yml", "displayName: x\n"), undefined);
    assert.equal(readAgentFile("topics/Greeting.mcs.yml", "kind: AdaptiveDialog\n"), undefined);
    assert.equal(readAgentFile("settings.mcs.yml", "a: [unclosed"), undefined);
    assert.equal(readAgentFile("agent.mcs.yml", "instructions: 5\n"), undefined);
  }],
  ["the instruction editor keeps a byte order mark and CRLF line endings", () => {
    const source = "\uFEFFdisplayName: X\r\nconfiguration:\r\n  agentSettings:\r\n    instructions:\r\n      segments:\r\n        - kind: StaticSegment\r\n          value: \"old\"\r\n";
    const out = writeInstructions("settings.mcs.yml", source, "new text");
    assert.ok(out.startsWith("\uFEFF"));
    assert.ok(!/(^|[^\r])\n/.test(out.slice(1)), "mixed line endings");
    assert.equal(readAgentFile("settings.mcs.yml", out)!.text, "new text");
  }],

  // ----- templates and validation -----
  ["every template fits Copilot Studio's limits for both agent types", () => {
    const templates = builderTemplates();
    assert.equal(templates.length, specialists.length + 1);
    assert.equal(new Set(templates.map((t) => t.id)).size, templates.length);
    for (const t of templates) {
      assert.ok(t.name.length <= 42, `${t.id} name`);
      assert.ok(t.description.trim().length > 0 && t.description.length <= 2000, `${t.id} description`);
      for (const flavor of ["cli", "classic"] as const) {
        const text = t.instructions[flavor];
        assert.ok(text.trim().length > 20 && text.length <= INSTRUCTION_LIMIT, `${t.id}/${flavor} length ${text.length}`);
        assert.ok(!/[{}]/.test(text), `${t.id}/${flavor} has braces`);
      }
    }
  }],
  ["slugs are safe folder names and request guards accept only local, same-origin JSON callers", () => {
    assert.equal(slugFor("Café Ünïcode / Agent!!"), "cafe-unicode-agent");
    assert.equal(slugFor("   "), "agent");
    assert.equal(slugFor("../../etc/passwd"), "etc-passwd");
    assert.match(slugFor("x".repeat(100)), /^x{40}$/);
    assert.equal(requestProblem({ host: "127.0.0.1:3001" }), undefined);
    assert.equal(requestProblem({ host: "localhost:3001", origin: "http://localhost:5173", "sec-fetch-site": "same-origin" }), undefined);
    assert.equal(requestProblem({ host: "[::1]:3001", origin: "http://[::1]:3001", "sec-fetch-site": "none" }), undefined);
    assert.ok(requestProblem({ host: "evil.example" }));
    assert.ok(requestProblem({ host: "127.0.0.1.evil.example:3001" }));
    assert.ok(requestProblem({ host: "127.0.0.1:3001", origin: "https://evil.example" }));
    assert.ok(requestProblem({ host: "127.0.0.1:3001", origin: "null" }));
    // Another page, even on a different localhost port, is "same-site" to the browser and must be refused too.
    for (const site of ["cross-site", "same-site", "bogus"]) assert.ok(requestProblem({ host: "127.0.0.1:3001", "sec-fetch-site": site }), site);
    assert.ok(requestProblem({}));
    assert.equal(contentTypeProblem("GET", {}), undefined);
    assert.equal(contentTypeProblem("POST", { "content-type": "application/json" }), undefined);
    assert.equal(contentTypeProblem("PUT", { "content-type": "application/json; charset=utf-8" }), undefined);
    for (const type of [undefined, "text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "application/jsonx"]) assert.ok(contentTypeProblem("POST", { "content-type": type }), String(type));
  }],

  // ----- status and sign-in -----
  ["status reports a missing CLI, a signed-out CLI and a signed-in CLI with its environment", async () => {
    const missing = setup({ installed: false });
    const m = await missing.service.status();
    assert.equal(m.cli.installed, false);
    assert.match(m.install.command, /dotnet tool install --global Microsoft\.Agents\.Hosting\.Cli --prerelease/);
    assert.equal(missing.fake.calls.length, 0);

    const out = setup({ signedIn: false, env: "" });
    out.fake.envId = undefined;
    const o = await out.service.status();
    assert.equal(o.cli.version, "9.9.9-test+abc");
    assert.equal(o.auth.state, "signed-out");
    assert.equal(o.environment, null);

    const inn = setup();
    const i = await inn.service.status();
    assert.deepEqual([i.auth.state, i.auth.account, i.environment], ["signed-in", "dev@contoso.com", { id: "env-1", name: "Dev environment" }]);
    const before = inn.fake.calls.length;
    await inn.service.status();
    assert.equal(inn.fake.calls.length, before, "a second status read inside the cache window must not spawn the CLI again");
    await inn.service.status(true);
    assert.ok(inn.fake.calls.length > before);
  }],
  ["sign-in runs in the background, streams redacted output, then refreshes status", async () => {
    const { fake, service } = setup({ signedIn: false });
    let release!: () => void;
    fake.holdAuth = new Promise<void>((r) => (release = r));
    assert.equal((await service.status()).auth.state, "signed-out");
    const started = service.startSignIn({ deviceCode: true, profileName: "Dev" });
    assert.equal(started.running, true);
    assert.equal(service.startSignIn().running, true, "a second start joins the running sign-in");
    assert.equal(fake.callsTo("auth", "create").length, 1);
    assert.deepEqual(fake.last("auth", "create"), ["auth", "create", "--name=Dev", "--deviceCode"]);
    await until(() => service.signInSnapshot().lines.length > 0);
    assert.equal(service.signInSnapshot().lines[0], "Opening your browser to sign in… Bearer [redacted]");
    release();
    await until(() => !service.signInSnapshot().running);
    assert.equal(service.signInSnapshot().ok, true);
    assert.equal((await service.status()).auth.state, "signed-in");
  }],
  ["sign-in can be canceled and rejects unsafe profile names", async () => {
    const { fake, service } = setup({ signedIn: false });
    fake.holdAuth = new Promise<void>(() => {});
    service.startSignIn();
    service.cancelSignIn();
    await until(() => !service.signInSnapshot().running);
    assert.equal(service.signInSnapshot().ok, false);
    assert.match(service.signInSnapshot().error!, /canceled/);
    assert.throws(() => service.startSignIn({ profileName: "x".repeat(31) }), /1 to 30/);
    assert.throws(() => service.startSignIn({ profileName: "bad\u0007name" }), /1 to 30/);
  }],
  ["environments list and select, and an option-shaped environment ID never reaches the CLI", async () => {
    const { fake, service } = setup();
    const envs = await service.environments();
    assert.deepEqual(envs.map((e) => [e.id, e.name, e.active]), [["env-1", "Dev environment", true], ["env-2", "Sandbox", false]]);
    await service.selectEnvironment("env-2");
    assert.deepEqual(fake.last("env", "select"), ["env", "select", "env-2", "--non-interactive", "--json"]);
    const before = fake.calls.length;
    for (const bad of ["--publish", "-x", "a b", "env;rm", "", "../x"]) await rejects(service.selectEnvironment(bad), 400);
    assert.equal(fake.calls.length, before);
  }],

  // ----- project lifecycle -----
  ["create scaffolds with exact, injection-safe arguments and a local deployment record", async () => {
    const { fake, service, root } = setup();
    const input = newInput({ name: "Support Helper", description: "Helps; with $(whoami) & more", instructions: "- Be kind\n--publish is just text\nSay \"hi\" C:\\x\\", template: "blank" });
    const detail = await service.create(input);
    assert.equal(detail.id, "support-helper");
    assert.equal(detail.dir, join(root, "support-helper"));
    assert.deepEqual(fake.callsTo("agent", "create")[0], ["agent", "create", "--agent-type", "MCSAgent", "--mcs-agent-type", "CLI", `--agent-name=${input.name}`, `--description=${input.description}`, `--initial-prompt=${input.instructions}`, "--project", detail.dir, "--non-interactive", "--json"]);
    const dep = fake.last("deployment", "create")!;
    assert.deepEqual(dep.slice(0, 9), ["deployment", "create", "--project", detail.dir, "--agent-id", "agent-1", "--deployment-type", "dev", "--deployment-name"]);
    assert.equal(dep[9], "develop");
    assert.equal(detail.name, "Support Helper");
    assert.equal(detail.flavor, "cli");
    assert.equal(detail.deployments[0].name, "develop");
    assert.equal(detail.instructions!.text, input.instructions);
    assert.equal(detail.instructions!.editable, true);
    assert.equal(detail.model, "Sonnet46");
    assert.ok(detail.files.some((f) => f.path.endsWith("settings.mcs.yml")));
    assert.ok(!detail.files.some((f) => f.path.startsWith(".config") || f.path.includes(".mcs/")));
    // A second agent with the same name gets its own folder.
    const again = await service.create(newInput({ name: "Support Helper" }));
    assert.equal(again.id, "support-helper-2");
    assert.deepEqual((await service.list()).map((p) => p.id), ["support-helper", "support-helper-2"]);
  }],
  ["create supports the Standard (classic) layout", async () => {
    const { fake, service } = setup();
    const detail = await service.create(newInput({ name: "Classic One", flavor: "classic" }));
    assert.equal(fake.callsTo("agent", "create")[0][fake.callsTo("agent", "create")[0].indexOf("--mcs-agent-type") + 1], "Classic");
    assert.equal(detail.flavor, "classic");
    assert.equal(detail.instructions!.file.endsWith("agent.mcs.yml"), true);
    assert.equal(detail.model, "GPT5Chat");
  }],
  ["the CLI's JSON is read the same whether its fields are camelCase or PascalCase", async () => {
    assert.deepEqual(parseJson('{"Success":true,"ErrorMessage":"x"}'), { success: true, errorMessage: "x" });
    const fake = new FakeCli();
    fake.signedIn = true;
    fake.envId = "env-1";
    const pascal = (v: unknown): unknown => (Array.isArray(v) ? v.map(pascal) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.charAt(0).toUpperCase() + k.slice(1), pascal(x)])) : v);
    const service = new BuilderService({
      root: join(tmp, `root-${++n}`),
      locate: () => ({ path: "fake", source: "PATH" }),
      run: async (args, options) => {
        const r = await fake.run(args, options);
        return ["agent", "deployment", "env"].includes(args[0]) ? { ...r, stdout: JSON.stringify(pascal(JSON.parse(r.stdout))) } : r;
      },
    });
    const detail = await service.create(newInput());
    assert.deepEqual([detail.name, detail.agentId, detail.deployments[0]?.name], ["Support Helper", "agent-1", "develop"]);
    assert.deepEqual((await service.environments()).map((e) => e.id), ["env-1", "env-2"]);
    const result = await service.deploy(detail.id, { publish: true, confirmPublish: true });
    assert.deepEqual([result.published, result.mcsAgentId, result.pushed], [true, "bot-1", 3]);
  }],
  ["create validates before running anything and cleans up when the CLI fails", async () => {
    const { fake, service, root } = setup();
    const cases: [object, RegExp][] = [
      [{ name: "" }, /name is required/i],
      [{ name: "x".repeat(43) }, /limited to 42/],
      [{ name: "bad<name>" }, /cannot contain/],
      [{ description: " " }, /description is required/i],
      [{ instructions: "" }, /required/i],
      [{ instructions: "use {braces}" }, /braces/],
      [{ instructions: "x".repeat(INSTRUCTION_LIMIT + 1) }, /limited to 8,000/],
      [{ instructions: "bad\u0000" }, /control/],
      [{ flavor: "other" }, /agent type/],
      [{ template: "nope" }, /template/i],
    ];
    for (const [over, pattern] of cases) await rejects(service.create(newInput(over as never)), 400, pattern);
    assert.equal(fake.calls.length, 0);

    fake.signedIn = false;
    await rejects(service.create(newInput()), 401, /signed in/i);
    assert.deepEqual(await service.list(), []);

    // A scaffold that writes files and then fails must not leave a half-registered folder behind.
    fake.signedIn = true;
    fake.failAfterScaffold = true;
    await rejects(service.create(newInput()), 502, /could not be completed/);
    assert.equal(fake.scaffolded.length, 1, "the fake really wrote files before failing");
    assert.ok(!existsSync(fake.scaffolded[0]), "the half-written project folder was removed");
    assert.ok(!existsSync(join(root, "support-helper")));
    assert.deepEqual(await service.list(), []);
    fake.failAfterScaffold = false;
    assert.equal((await service.create(newInput())).id, "support-helper", "the name is free again afterwards");
  }],
  ["saving instructions rewrites only the instruction value, validates, and respects the busy lock", async () => {
    const { service } = setup();
    const created = await service.create(newInput());
    const saved = await service.saveInstructions(created.id, "Updated instructions.\n\n- one\n- two");
    assert.equal(saved.instructions!.text, "Updated instructions.\n\n- one\n- two");
    const file = readFileSync(join(created.dir, created.instructions!.file), "utf8");
    assert.match(file, /schemaName: "con_supporthelper"/);
    assert.match(file, /authoringModel: CliCopilot/);
    await rejects(service.saveInstructions(created.id, "has {braces}"), 400, /braces/);
    await rejects(service.saveInstructions(created.id, " "), 400);
    await rejects(service.saveInstructions("missing-project", "ok"), 404);
    await rejects(service.saveInstructions("../etc", "ok"), 404);
  }],
  ["deploy uploads a draft by default, publishes only when confirmed, and never overwrites", async () => {
    const { fake, service } = setup();
    const created = await service.create(newInput());
    const logs: string[] = [];
    const draft = await service.deploy(created.id, {}, (l) => logs.push(l));
    const args = fake.last("agent", "deploy")!;
    assert.deepEqual(args, ["agent", "deploy", "--project", created.dir, "--agent-id", "agent-1", "--deployment-id", created.deployments[0].id, "--non-interactive", "--json"]);
    assert.ok(!args.includes("--publish") && !args.includes("--overwrite") && !args.includes("--retarget"));
    assert.equal(draft.published, false);
    assert.equal(draft.created, true);
    assert.equal(draft.mcsAgentId, "bot-1");
    assert.equal(draft.pushed, 3);
    assert.deepEqual(draft.warnings, ["Heads up. token=[redacted]"]);
    assert.ok(logs.some((l) => l.includes("as a draft")) && logs.includes("Pushing components") && !logs.some((l) => l.includes("must not be forwarded")));
    assert.equal((await service.detail(created.id)).lastDeploy?.published, false);

    await rejects(service.deploy(created.id, { publish: true }), 400, /explicit confirmation/);
    await rejects(service.deploy(created.id, { publish: true, confirmPublish: false }), 400, /explicit confirmation/);
    const callsBefore = fake.callsTo("agent", "deploy").length;
    assert.equal(callsBefore, 1, "unconfirmed publish must not reach the CLI");

    const live = await service.deploy(created.id, { publish: true, confirmPublish: true });
    assert.ok(fake.last("agent", "deploy")!.includes("--publish"));
    assert.equal(live.published, true);
    assert.equal(live.created, false);
    assert.equal((await service.detail(created.id)).lastDeploy?.published, true);
    await rejects(service.deploy(created.id, { deployment: "nope-name" }), 409, /no deployment named/);
    // A name that merely looks like an option is only ever compared with known records; the CLI is handed a record ID.
    const before = fake.calls.length;
    await rejects(service.deploy(created.id, { deployment: "--publish" }), 409, /no deployment named/);
    await rejects(service.deploy(created.id, { deployment: "bad name;rm" }), 400, /Invalid deployment name/);
    assert.equal(fake.calls.slice(before).filter((c) => c[0] === "agent" && c[1] === "deploy").length, 0);
  }],
  ["deploy creates the local deployment record when none exists, and one deploy runs at a time", async () => {
    const { fake, service } = setup();
    const created = await service.create(newInput());
    fake.projects.get(created.dir)!.deployments.length = 0;
    writeFileSync(join(created.dir, ".config", "agent.config.json"), '{"reset":true}');
    fake.deployMs = 150;
    const first = service.deploy(created.id, {});
    await until(() => fake.callsTo("agent", "deploy").length === 1);
    await rejects(service.deploy(created.id, {}), 409, /busy \(deploying\)/);
    assert.throws(() => service.assertIdle(created.id), /busy/);
    const result = await first;
    assert.equal(fake.callsTo("deployment", "create").length, 2, "one at creation and one when deploying found none");
    assert.equal(result.deployment, "develop");
    service.assertIdle(created.id);
  }],
  ["deploy failures keep the CLI's message and remediation, and never leak a token", async () => {
    const { fake, service } = setup();
    const created = await service.create(newInput());
    fake.fail.push({ when: (a) => a[0] === "agent" && a[1] === "deploy", result: fail(1, 17025, "Cloud changes would be overwritten. Bearer abc.def.ghi", { errorKind: "drift", remediation: "Run `msagent agent pull` first." }) });
    await assert.rejects(service.deploy(created.id, {}), (e: any) => {
      assert.equal(e.status, 502);
      assert.match(e.message, /would be overwritten/);
      assert.ok(!e.message.includes("abc.def.ghi"));
      assert.equal(e.detail.remediation, "Run `msagent agent pull` first.");
      assert.equal(e.detail.errorKind, "drift");
      return true;
    });
    fake.fail[0] = { when: fake.fail[0].when, result: run({ timedOut: true, exitCode: null }) };
    await rejects(service.deploy(created.id, {}), 504, /timed out/);
  }],
  ["test sends one query to a deployed agent and returns only the agent's messages", async () => {
    const { fake, service } = setup();
    const created = await service.create(newInput());
    await rejects(service.test(created.id, { query: "hi" }), 409, /Deploy and publish/);
    await service.deploy(created.id, { publish: true, confirmPublish: true });
    const result = await service.test(created.id, { query: "--help me\nplease", conversationId: "conv-9" });
    assert.deepEqual(fake.last("test", "ask"), ["test", "ask", "--project", created.dir, "--agent-id", "agent-1", "--deployment-id", created.deployments[0].id, "--query=--help me\nplease", "--conversation-id=conv-9", "--json", "--non-interactive"]);
    assert.deepEqual(result.messages, ["Hello from the agent"]);
    assert.equal(result.conversationId, "conv-9");
    assert.equal(result.success, true);
    assert.equal(result.activityCount, 3);
    await rejects(service.test(created.id, { query: " " }), 400);
    await rejects(service.test(created.id, { query: "x".repeat(QUERY_LIMIT + 1) }), 400, /limited/);
    await rejects(service.test(created.id, { query: "ok", conversationId: "--bad id" }), 400, /conversation/i);
    fake.fail.push({ when: (a) => a[0] === "test", result: run({ exitCode: 2, stdout: JSON.stringify({ schemaVersion: "1", activities: [], status: "failed", success: false, errorKind: "not-published", errorMessage: "The agent is not published.", remediation: "Publish it first." }) }) });
    const failed = await service.test(created.id, { query: "again" });
    assert.deepEqual([failed.success, failed.error, failed.remediation], [false, "The agent is not published.", "Publish it first."]);
  }],
  ["remove needs the typed name and an explicit scope, never deletes a cloud agent that was not deployed, and only deletes inside the builder folder", async () => {
    const { fake, service, root } = setup();
    const created = await service.create(newInput());
    await rejects(service.remove(created.id, { confirmName: "Support Helper" }), 400, /what to remove/);
    await rejects(service.remove(created.id, { confirmName: "support helper", cloud: true, files: true }), 400, /exactly/);
    await rejects(service.remove(created.id, { confirmName: "", files: true }), 400, /exactly/);
    // Never deployed: the CLI would look the cloud copy up by schema name, which can match an unrelated agent.
    await rejects(service.remove(created.id, { confirmName: "Support Helper", cloud: true }), 409, /never deployed/);
    assert.equal(fake.callsTo("agent", "delete").length, 0);
    await service.deploy(created.id, {});
    const gone = await service.remove(created.id, { confirmName: "Support Helper", cloud: true, files: true });
    assert.deepEqual([gone.cloudDeleted, gone.filesRemoved], [true, true]);
    const del = fake.last("agent", "delete")!;
    assert.deepEqual(del, ["agent", "delete", "--project", join(root, created.id), "--agent-id", "agent-1", "--deployment-id", created.deployments[0].id, "--non-interactive", "--json"]);
    assert.ok(!del.includes("--all-resources"));
    assert.ok(!existsSync(created.dir));
    const second = await service.create(newInput({ name: "Second One" }));
    const local = await service.remove(second.id, { confirmName: "Second One", files: true });
    assert.deepEqual([local.cloudDeleted, local.filesRemoved], [false, true]);
    assert.equal(fake.callsTo("agent", "delete").length, 1, "files-only removal must not touch Copilot Studio");
    await rejects(service.remove("../..", { confirmName: "x", files: true }), 404);
  }],
  ["deleting only the cloud agent leaves an orphaned folder that is reported clearly and can still be removed", async () => {
    const { service } = setup();
    const third = await service.create(newInput({ name: "Third One" }));
    await service.deploy(third.id, {});
    const cloudOnly = await service.remove(third.id, { confirmName: "Third One", cloud: true });
    assert.deepEqual([cloudOnly.cloudDeleted, cloudOnly.filesRemoved], [true, false]);
    assert.ok(existsSync(third.dir), "the CLI leaves the files, and so does the builder unless asked");
    const orphan = (await service.list()).find((p) => p.id === third.id)!;
    assert.deepEqual([orphan.orphaned, orphan.name, orphan.agentId, orphan.deployments.length], [true, undefined, undefined, 0]);
    assert.match(orphan.error!, /No agent is registered/);
    await rejects(service.deploy(third.id, {}), 409, /No agent is registered/);
    await rejects(service.test(third.id, { query: "hi" }), 409);
    // With no agent name to confirm with, the folder name is the confirmation, and an empty one never passes.
    await rejects(service.remove(third.id, { confirmName: "", files: true }), 400, /folder name/);
    await rejects(service.remove(third.id, { confirmName: "Third One", files: true }), 400, /folder name/);
    assert.ok(existsSync(third.dir));
    const cleaned = await service.remove(third.id, { confirmName: third.id, files: true });
    assert.deepEqual([cleaned.cloudDeleted, cleaned.filesRemoved], [false, true]);
    assert.ok(!existsSync(third.dir));
  }],
  ["a locked folder after a cloud deletion is reported as a partial result, and alone it is an error", async () => {
    const { service } = setup({ removeTree: async () => { throw new Error("EBUSY: resource busy or locked, rmdir 'C:\\x'"); } });
    const one = await service.create(newInput({ name: "Locked One" }));
    await service.deploy(one.id, {});
    const partial = await service.remove(one.id, { confirmName: "Locked One", cloud: true, files: true });
    assert.deepEqual([partial.cloudDeleted, partial.filesRemoved], [true, false]);
    assert.match(partial.warnings.join(" "), /deleted in Copilot Studio\. The local folder could not be removed \(EBUSY/);
    const two = await service.create(newInput({ name: "Locked Two" }));
    await rejects(service.remove(two.id, { confirmName: "Locked Two", files: true }), 500, /could not be removed/);
    assert.ok(existsSync(two.dir));
  }],
  ["the file viewer is read-only, confined to the project, and hides generated state in any spelling", async () => {
    const { service } = setup();
    const created = await service.create(newInput());
    const settings = created.files.find((f) => f.path.endsWith("settings.mcs.yml"))!.path;
    const agentDir = settings.split("/")[0];
    const view = await service.readFileIn(created.id, settings);
    assert.match(view.content, /authoringModel: CliCopilot/);
    const cases: [string, number][] = [
      ["../outside.yml", 400], ["/etc/passwd", 400], ["C:\\Windows\\win.ini", 400],
      [".config/agent.config.json", 403], [`${agentDir}/.mcs/conn.json`, 403],
      // File systems on Windows and macOS ignore case, so these name the same folders.
      [".CONFIG/agent.config.json", 403], [".Config/Agent.Config.json", 403], [`${agentDir}/.MCS/conn.json`, 403], ["NODE_MODULES/x.json", 403], [".GIT/config.json", 403],
      [settings.replace(".yml", ".exe"), 415], ["missing/file.yml", 404], ["", 400], ["a//b.yml", 400], ["x\u0000.yml", 400],
    ];
    for (const [bad, status] of cases) await rejects(service.readFileIn(created.id, bad), status);
    await rejects(service.readFileIn("unknown-project", settings), 404);
  }],

  // ----- HTTP layer -----
  ["every builder route refuses other pages and non-JSON writes, and none of them reaches the CLI", async () => {
    const { fake, service } = setup();
    const server = Fastify({ logger: false });
    const routes: { method: string; url: string }[] = [];
    server.addHook("onRoute", (r) => {
      if (!r.url.startsWith("/api/builder")) return;
      for (const method of [r.method].flat()) if (method !== "HEAD" && method !== "OPTIONS") routes.push({ method, url: r.url.replace(":id", "x") });
    });
    await registerBuilderRoutes(server, service);
    await server.ready();
    assert.ok(routes.length >= 14, `expected to find every builder route, found ${routes.length}`);
    const hostile = [
      { host: "evil.example" },
      { ...LOCAL, origin: "https://evil.example" },
      { ...LOCAL, "sec-fetch-site": "cross-site" },
      // Another page on a different localhost port: "same-site" to the browser, still not this app.
      { ...LOCAL, origin: "http://localhost:8080", "sec-fetch-site": "same-site" },
    ];
    for (const { method, url } of routes) {
      for (const headers of hostile) {
        const res = await server.inject({ method: method as "GET", url, headers: { ...headers, "content-type": "application/json" }, payload: method === "GET" ? undefined : "{}" });
        assert.equal(res.statusCode, 403, `${method} ${url} ${JSON.stringify(headers)}`);
      }
      if (method === "GET") continue;
      // A "simple" cross-origin request (no preflight) can only carry these, so every write route must refuse them.
      for (const type of ["text/plain", "application/x-www-form-urlencoded"]) {
        const res = await server.inject({ method: method as "POST", url, headers: { ...LOCAL, origin: "http://localhost:8080", "content-type": type }, payload: "a=b" });
        assert.equal(res.statusCode, 415, `${method} ${url} ${type}`);
      }
      assert.equal((await server.inject({ method: method as "POST", url, headers: LOCAL })).statusCode, 415, `${method} ${url} without a body`);
    }
    assert.equal(fake.calls.length, 0, "no refused request reached the CLI");
    const good = await server.inject({ method: "GET", url: "/api/builder/status", headers: { ...LOCAL, origin: "http://localhost:5173", "sec-fetch-site": "same-origin" } });
    assert.equal(good.statusCode, 200);
    assert.equal(good.json().cli.installed, true);
    await server.close();
  }],
  ["the HTTP API runs the whole lifecycle, streams deploy progress and maps CLI failures to useful statuses", async () => {
    const { fake, service } = setup();
    const server = await app(service);
    const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => server.inject({ method, url: `/api/builder${url}`, headers: { ...LOCAL, "content-type": "application/json" }, payload: payload === undefined ? undefined : JSON.stringify(payload) });

    const templates = (await call("GET", "/templates")).json();
    assert.equal(templates.templates.length, specialists.length + 1);
    assert.equal(templates.limits.instructions, INSTRUCTION_LIMIT);

    assert.equal((await call("POST", "/projects", { name: "Bad", description: "d", instructions: "x", flavor: "weird" })).statusCode, 400);
    assert.equal((await call("POST", "/projects", { description: "d", instructions: "x", flavor: "cli" })).statusCode, 400);
    const created = await call("POST", "/projects", { name: "HTTP Agent", description: "Made over HTTP.", instructions: "Be useful.", flavor: "cli", template: "blank" });
    assert.equal(created.statusCode, 201);
    const id = created.json().id as string;
    assert.equal((await call("GET", "/projects")).json().projects.length, 1);
    assert.equal((await call("GET", `/projects/${id}`)).json().instructions.text, "Be useful.");
    assert.equal((await call("GET", "/projects/nope")).statusCode, 404);
    assert.equal((await call("PUT", `/projects/${id}/instructions`, { instructions: "Better." })).json().instructions.text, "Better.");
    assert.equal((await call("PUT", `/projects/${id}/instructions`, { instructions: "{bad}" })).statusCode, 400);
    const file = created.json().files[0].path as string;
    assert.equal((await call("GET", `/projects/${id}/file?path=${encodeURIComponent(file)}`)).statusCode, 200);
    assert.equal((await call("GET", `/projects/${id}/file?path=${encodeURIComponent("../../secret.yml")}`)).statusCode, 400);

    const refused = await call("POST", `/projects/${id}/deploy`, { publish: true });
    assert.equal(refused.statusCode, 400);
    assert.match(refused.json().error, /explicit confirmation/);
    assert.equal(fake.callsTo("agent", "deploy").length, 0);

    const draft = await call("POST", `/projects/${id}/deploy`, {});
    assert.equal(draft.statusCode, 200);
    assert.match(String(draft.headers["content-type"]), /text\/event-stream/);
    const events = sse(draft.body);
    assert.ok(events.some((e) => e.type === "log" && e.text === "Pushing components"));
    const done = events.find((e) => e.type === "done")!;
    assert.equal(done.result.published, false);
    assert.equal(events.at(-1)!.type, "done");

    fake.fail.push({ when: (a) => a[0] === "agent" && a[1] === "deploy", result: fail(3, 12002, "No active AgentHost account is signed in.", { remediation: "Run `msagent auth create`." }) });
    const failed = sse((await call("POST", `/projects/${id}/deploy`, {})).body);
    assert.deepEqual([failed.at(-1)!.type, failed.at(-1)!.message], ["error", "No active AgentHost account is signed in."]);
    fake.fail.length = 0;

    const tested = await call("POST", `/projects/${id}/test`, { query: "hello" });
    assert.equal(tested.statusCode, 200);
    assert.deepEqual(tested.json().messages, ["Hello from the agent"]);
    assert.equal((await call("POST", `/projects/${id}/test`, {})).statusCode, 400);

    fake.signedIn = false;
    fake.fail.push({ when: (a) => a[0] === "env" && a[1] === "list", result: fail(3, 12002, "No active AgentHost account is signed in.", { remediation: "Run `msagent auth create` to sign in, then retry." }) });
    const unauth = await call("GET", "/environments");
    assert.equal(unauth.statusCode, 401);
    assert.deepEqual([unauth.json().code, unauth.json().remediation], ["sign-in-required", "Run `msagent auth create` to sign in, then retry."]);
    fake.fail.length = 0;

    const removed = await call("POST", `/projects/${id}/delete`, { confirmName: "HTTP Agent", files: true });
    assert.equal(removed.statusCode, 200);
    assert.equal((await call("GET", "/projects")).json().projects.length, 0);
    await server.close();
  }],
  ["upgrading to the Copilot harness: the assessment inventories components by purpose and flags blockers", () => {
    const topic = (trigger: string, body = "  actions: []") => `kind: AdaptiveDialog\nbeginDialog:\n  kind: ${trigger}\n  id: main\n${body}\n`;
    const a = assessStandardAgent({
      name: "A".repeat(40),
      description: "Does things.",
      files: [
        { path: "x/agent.mcs.yml", text: 'kind: GptComponentMetadata\ninstructions: "Be helpful."\nconversationStarters:\n  - title: Hi\n    text: Say hi\naISettings:\n  useModelKnowledge: false\n  model:\n    modelNameHint: GPT5Chat\n' },
        { path: "x/settings.mcs.yml", text: "authenticationMode: Custom\n" },
        { path: "x/topics/Greeting.mcs.yml", text: topic("OnRecognizedIntent") },
        { path: "x/topics/OrderStatus.mcs.yml", text: `${topic("OnRecognizedIntent", "  actions:\n    - kind: SetVariable\n      value: =Now()\n    - kind: InvokeFlowAction")}` },
        { path: "x/topics/Approval.mcs.yml", text: topic("OnRecognizedIntent", "  actions:\n    - kind: AdaptiveCardPrompt") },
        { path: "x/topics/Log.mcs.yml", text: topic("OnActivity") },
        { path: "x/actions/Lookup.mcs.yml", text: "mcs.metadata:\n  componentName: Lookup\nkind: TaskDialog\naction:\n  kind: InvokeConnectorTaskAction\n" },
        { path: "x/knowledge/Search.mcs.yml", text: "kind: KnowledgeSourceConfiguration\nsource:\n  kind: AzureAISearchSource\n" },
        { path: "x/agents/Helper.mcs.yml", text: "kind: AgentDialog\n" },
        { path: "x/broken.mcs.yml", text: "kind: [unclosed" },
      ],
    });
    assert.equal(a.instructions, "Be helpful.");
    assert.equal(a.instructionProblem, undefined);
    assert.equal(a.suggestedName, `${"A".repeat(31)} (Upgraded)`);
    assert.equal(a.suggestedName.length, 42);
    assert.deepEqual(a.starterPrompts, [{ title: "Hi", text: "Say hi" }]);
    assert.deepEqual(a.inventory, { customTopics: 2, systemTopics: 2, tools: 1, knowledgeSources: 1, childAgents: 1, adaptiveCardTopics: 1, powerFxExpressions: 1, interceptors: 1, starterPrompts: 1, groundedOnly: true });
    assert.equal(a.blockers.length, 1);
    assert.match(a.blockers[0], /Approval/);
    const byArea = Object.fromEntries(a.items.map((i) => [i.area, i]));
    assert.equal(byArea["Instructions"].status, "migrated");
    assert.deepEqual(byArea["Custom topics"].entries, ["OrderStatus → workflow", "Approval → skill"]);
    assert.equal(byArea["Knowledge sources"].status, "skipped");
    assert.match(byArea["Knowledge sources"].detail, /Foundry IQ/);
    assert.equal(byArea["Child agents"].status, "skipped");
    assert.equal(byArea["Power Fx"].status, "skipped");
    assert.equal(byArea["Authentication"].status, "attention");
    assert.ok(byArea["Grounded answers only"] && byArea["Message and response interception"] && byArea["Suggested prompts"] && byArea["Model"]);

    const plain = assessStandardAgent({ name: "Plain", files: [{ path: "agent.mcs.yml", text: "kind: GptComponentMetadata\ninstructions: Use {Topic.x} here.\n" }] });
    assert.deepEqual(plain.blockers, []);
    assert.match(plain.instructionProblem ?? "", /braces/);
    assert.equal(plain.items[0].status, "attention");
    assert.match(assessStandardAgent({ name: "Empty", files: [] }).instructionProblem ?? "", /no instructions/);
  }],
  ["upgrading creates a Copilot harness copy, leaves the original alone and keeps the report", async () => {
    const { fake, service } = setup();
    const source = await service.create(newInput({ name: "Order Bot", flavor: "classic", instructions: "Answer order questions." }));
    const folder = join(source.dir, source.schemaName!);
    mkdirSync(join(folder, "topics"), { recursive: true });
    writeFileSync(join(folder, "topics", "Track.mcs.yml"), "kind: AdaptiveDialog\nbeginDialog:\n  kind: OnRecognizedIntent\n  id: main\n");
    const before = readFileSync(join(folder, "agent.mcs.yml"), "utf8");

    const plan = await service.assessMigration(source.id);
    assert.equal(plan.suggestedName, "Order Bot (Upgraded)");
    assert.equal(plan.inventory.customTopics, 1);

    const created = await service.migrate(source.id, {});
    assert.equal(created.name, "Order Bot (Upgraded)");
    assert.equal(created.flavor, "cli");
    assert.equal(created.instructions!.text, "Answer order questions.");
    assert.equal(created.description, "Helps with support questions.");
    assert.equal(created.migration.sourceId, source.id);
    assert.equal(created.migratedFrom?.name, "Order Bot");
    assert.notEqual(created.id, source.id);
    const createArgs = fake.callsTo("agent", "create").at(-1)!;
    assert.equal(createArgs[createArgs.indexOf("--mcs-agent-type") + 1], "CLI");
    assert.equal(readFileSync(join(folder, "agent.mcs.yml"), "utf8"), before);
    assert.equal(fake.callsTo("agent", "deploy").length, 0);

    const reread = await service.detail(created.id);
    assert.equal(reread.migration?.items.find((i) => i.area === "Custom topics")?.status, "attention");
    const list = await service.list();
    assert.deepEqual(list.map((p) => p.migratedFrom?.name), [undefined, "Order Bot"]);

    await rejects(service.migrate(created.id, {}), 409, /Only Standard harness agents/);
    await rejects(service.migrate(source.id, { name: "" }), 400);
    await rejects(service.migrate(source.id, { instructions: "Use {x}" }), 400, /braces/);
    assert.equal((await service.list()).length, 2);

    const edited = await service.migrate(source.id, { name: "Order Bot v2", instructions: "Shorter instructions." });
    assert.equal(edited.instructions!.text, "Shorter instructions.");
    assert.equal(edited.migration.items.find((i) => i.area === "Instructions")?.detail, "Carried over with your edits.");
  }],
  ["upgrading refuses an agent that uses Adaptive Cards until the maker accepts the gap", async () => {
    const { fake, service } = setup();
    const source = await service.create(newInput({ name: "Card Bot", flavor: "classic" }));
    const folder = join(source.dir, source.schemaName!);
    mkdirSync(join(folder, "topics"), { recursive: true });
    writeFileSync(join(folder, "topics", "Form.mcs.yml"), "kind: AdaptiveDialog\nbeginDialog:\n  kind: OnRecognizedIntent\n  id: main\n  actions:\n    - kind: AdaptiveCardPrompt\n");
    const creates = fake.callsTo("agent", "create").length;
    await rejects(service.migrate(source.id, {}), 409, /Adaptive Cards/);
    assert.equal(fake.callsTo("agent", "create").length, creates);
    const created = await service.migrate(source.id, { acceptBlockers: true });
    assert.equal(created.migration.blockersAccepted, true);
    assert.equal(created.flavor, "cli");
  }],
  ["upgrading is available over HTTP and needs a Standard agent that has a name", async () => {
    const { service } = setup();
    const server = await app(service);
    const call = (method: "GET" | "POST", url: string, payload?: object) => server.inject({ method, url: `/api/builder${url}`, headers: { ...LOCAL, ...(payload && { "content-type": "application/json" }) }, payload: payload && JSON.stringify(payload) });
    const classic = (await call("POST", "/projects", { name: "Http Classic", description: "d", instructions: "Do it.", flavor: "classic" })).json();
    const modern = (await call("POST", "/projects", { name: "Http Modern", description: "d", instructions: "Do it.", flavor: "cli" })).json();

    const plan = await call("GET", `/projects/${classic.id}/migration`);
    assert.equal(plan.statusCode, 200);
    assert.equal(plan.json().suggestedName, "Http Classic (Upgraded)");
    assert.equal((await call("GET", `/projects/${modern.id}/migration`)).statusCode, 409);
    assert.equal((await call("POST", `/projects/${modern.id}/migrate`, {})).statusCode, 409);
    assert.equal((await call("GET", "/projects/nope/migration")).statusCode, 404);

    const done = await call("POST", `/projects/${classic.id}/migrate`, { name: "Http Upgraded" });
    assert.equal(done.statusCode, 201);
    assert.equal(done.json().flavor, "cli");
    assert.equal(done.json().migration.sourceName, "Http Classic");
    await server.close();
  }],
  ["a missing CLI is reported as 424 with install guidance, not a crash", async () => {
    const service = new BuilderService({ root: join(tmp, "missing-cli-root"), run: () => Promise.reject(new MsagentNotFoundError()), locate: () => undefined });
    const server = await app(service);
    const status = await server.inject({ method: "GET", url: "/api/builder/status", headers: LOCAL });
    assert.equal(status.statusCode, 200);
    assert.equal(status.json().cli.installed, false);
    const envs = await server.inject({ method: "GET", url: "/api/builder/environments", headers: LOCAL });
    assert.equal(envs.statusCode, 424);
    assert.equal(envs.json().code, "cli-missing");
    assert.match(envs.json().error, /dotnet tool install/);
    await server.close();
  }],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${(e as Error).stack ?? (e as Error).message}`);
  }
}
rmSync(tmp, { recursive: true, force: true });
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
