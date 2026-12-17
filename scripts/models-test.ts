// Unit tests for stored model settings, Foundry endpoint version selection, retirement warnings and Studio model changes.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeFoundryModel, changeGhSeries, friendlyName, readConfig, readFoundryVersion, readHint, requireModelOption, setHint, setModel, setSeries, setStandard, warningFor, writeModelChoice } from "../server/models.js";
import { foundryOptions, studioOptions, type FoundryModel, type StudioModel, type StudioModelFamily } from "../server/modelCatalogs.js";
import { describePacFailure } from "../server/pac.js";
import { resolveOrgUrl } from "../server/dataverse.js";
import { ConversationManager } from "../server/sessions.js";

/** A pac stand-in that, like the real one, refuses pull and push outside a workspace that has its .mcs sync state. */
function fakePac(settings: string, fileName = "settings.mcs.yml") {
  const calls: string[][] = [];
  const pushed: { dir: string; settings: string }[] = [];
  const pac = async (args: string[]) => {
    calls.push(args);
    const [, verb] = args;
    if (verb === "clone") {
      const dir = join(args[args.indexOf("--output-dir") + 1], "Agent");
      mkdirSync(join(dir, ".mcs"), { recursive: true });
      writeFileSync(join(dir, fileName), settings);
      return "Clone complete.";
    }
    if (verb === "pull" || verb === "push") {
      const dir = args[args.indexOf("--project-dir") + 1];
      if (!existsSync(join(dir, ".mcs"))) throw new Error("No synced workspace found at the specified directory. Run 'pac copilot clone' first.");
      if (verb === "push") pushed.push({ dir, settings: readFileSync(join(dir, fileName), "utf8") });
    }
    return "";
  };
  return { pac, calls, pushed };
}

function fakeFoundry(selected: string | undefined = "1") {
  const versions: Record<string, { version: string; definition: { model: string; instructions: string; tools: { type: string }[] } }> = {
    "1": { version: "1", definition: { model: "original-model", instructions: "Serving instructions", tools: [{ type: "microsoft_copilot_toolset_preview" }] } },
    "2": { version: "2", definition: { model: "draft-model", instructions: "Unselected draft instructions", tools: [] } },
  };
  const state: { selected: string | undefined; latest: string; ignoreSelection: boolean; advanceLatest: boolean } = {
    selected, latest: "2", ignoreSelection: false, advanceLatest: false,
  };
  const calls: { path: string; init?: RequestInit }[] = [];
  const request: NonNullable<Parameters<typeof changeFoundryModel>[3]> = async <T>(path: string, init?: RequestInit): Promise<T> => {
    calls.push({ path, init });
    const base = "/agents/seismicity-monitor-harness";
    let result: unknown;
    if (path === `${base}/versions?api-version=v1` && init?.method === "POST") {
      const { definition } = JSON.parse(String(init.body)) as { definition: typeof versions[string]["definition"] };
      versions["3"] = { version: "3", definition };
      state.latest = "3";
      result = versions["3"];
      if (state.advanceLatest) {
        versions["4"] = { ...versions["2"], version: "4" };
        state.latest = "4";
      }
    } else if (path === `${base}?api-version=v1` && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as { agent_endpoint: { version_selector: { version_selection_rules: { agent_version: string }[] } } };
      if (!state.ignoreSelection) state.selected = body.agent_endpoint.version_selector.version_selection_rules[0].agent_version;
      result = {};
    } else if (path === `${base}?api-version=v1` && !init?.method) {
      result = {
        versions: { latest: versions[state.latest] },
        agent_endpoint: state.selected === undefined ? {} : {
          version_selector: { version_selection_rules: [{ type: "FixedRatio", agent_version: state.selected, traffic_percentage: 100 }] },
        },
      };
    } else {
      const version = /^\/agents\/seismicity-monitor-harness\/versions\/([^?]+)\?api-version=v1$/.exec(path)?.[1];
      if (!version || !versions[version] || init?.method) throw new Error(`Unexpected Foundry request: ${path}`);
      result = versions[version];
    }
    return structuredClone(result) as T;
  };
  return { request, calls, state, versions };
}

const tests: [string, () => void | Promise<void>][] = [
  ["Dataverse resolves the configured Studio environment when PAC has no active environment", async () => {
    const calls: string[] = [];
    const org = await resolveOrgUrl({ STUDIO_ENVIRONMENT_ID: "11111111-1111-1111-1111-111111111111" }, async (args) => {
      assert.fail(`Configured discovery must not depend on PAC: ${args.join(" ")}`);
    }, async (environment) => {
      calls.push(environment);
      return { properties: { runtimeEndpoints: {}, linkedEnvironmentMetadata: { instanceUrl: "https://configured.crm.dynamics.com/" } } };
    });
    assert.equal(org, "https://configured.crm.dynamics.com");
    assert.deepEqual(calls, ["11111111-1111-1111-1111-111111111111"]);
  }],
  ["Dataverse explicit URL overrides PAC and the Studio environment without querying another organization", async () => {
    const org = await resolveOrgUrl({ DATAVERSE_URL: "https://explicit.crm.dynamics.com/", STUDIO_ENVIRONMENT_ID: "other-environment" }, async () => {
      assert.fail("An explicit Dataverse URL must not require PAC's active environment.");
    }, async () => {
      assert.fail("An explicit Dataverse URL must not query environment metadata.");
    });
    assert.equal(org, "https://explicit.crm.dynamics.com");
  }],
  ["Dataverse retains the PAC current-profile fallback only when no target is configured", async () => {
    assert.equal(await resolveOrgUrl({}, async (args) => {
      assert.deepEqual(args, ["org", "who"]);
      return "Org URL: https://active.crm.dynamics.com\n";
    }), "https://active.crm.dynamics.com");
  }],
  ["Dataverse rejects invalid explicit configuration without falling back to PAC defaults", async () => {
    for (const env of [
      { DATAVERSE_URL: "" }, { DATAVERSE_URL: "http://insecure.crm.dynamics.com" },
      { DATAVERSE_URL: "https://example.com/path" }, { DATAVERSE_URL: "https://user:pass@example.com" },
      { STUDIO_ENVIRONMENT_ID: "" }, { STUDIO_ENVIRONMENT_ID: "../other-environment" },
    ]) {
      await assert.rejects(resolveOrgUrl(env, async () => {
        assert.fail("Invalid explicit configuration must fail before invoking PAC.");
      }), /DATAVERSE_URL|STUDIO_ENVIRONMENT_ID/);
    }
  }],
  ["Dataverse configured-target failures preserve setup guidance and never retry an unrelated active environment", async () => {
    for (const env of [{ STUDIO_ENVIRONMENT_ID: "configured-environment" }, {}]) {
      let pacAttempts = 0;
      let metadataAttempts = 0;
      const failure = new Error(env.STUDIO_ENVIRONMENT_ID
        ? "Model discovery returned HTTP 403 for configured environment metadata."
        : "pac org who failed: No active environment set for the current auth profile.");
      await assert.rejects(resolveOrgUrl(env, async () => {
        pacAttempts++;
        if (env.STUDIO_ENVIRONMENT_ID) assert.fail("A failed configured lookup must not try the PAC active environment.");
        throw failure;
      }, async () => {
        metadataAttempts++;
        throw failure;
      }), (e: unknown) => e instanceof Error && e.message.includes(failure.message)
        && /STUDIO_ENVIRONMENT_ID/.test(e.message) && /DATAVERSE_URL/.test(e.message));
      assert.equal(pacAttempts, env.STUDIO_ENVIRONMENT_ID ? 0 : 1);
      assert.equal(metadataAttempts, env.STUDIO_ENVIRONMENT_ID ? 1 : 0);
    }
    const noPac = async () => { assert.fail("Configured resolution must not query PAC."); };
    for (const instanceUrl of [undefined, "http://insecure.crm.dynamics.com", "https://example.com/path"]) {
      await assert.rejects(resolveOrgUrl({ STUDIO_ENVIRONMENT_ID: "configured-environment" }, noPac, async () => ({
        properties: { runtimeEndpoints: {}, linkedEnvironmentMetadata: { instanceUrl } },
      })), /Dataverse URL.*DATAVERSE_URL/);
    }
    assert.equal(await resolveOrgUrl({ STUDIO_ENVIRONMENT_ID: "configured-environment" }, noPac, async () => ({
      properties: { runtimeEndpoints: {}, linkedEnvironmentMetadata: { instanceUrl: "https://recovered.crm.dynamics.com" } },
    })), "https://recovered.crm.dynamics.com");
  }],
  ["Foundry model reads follow the endpoint's selected version, not a newer unselected draft", async () => {
    const fake = fakeFoundry();
    const version = await readFoundryVersion("seismicity-monitor-harness", fake.request);
    assert.equal(version.version, "1");
    assert.equal(version.definition.model, "original-model");
    assert.deepEqual(fake.calls.map((c) => c.path), [
      "/agents/seismicity-monitor-harness?api-version=v1",
      "/agents/seismicity-monitor-harness/versions/1?api-version=v1",
    ]);
  }],
  ["Foundry latest routing and legacy endpoints without a selector use the current latest without another version read", async () => {
    for (const selection of ["@latest", "2", undefined]) {
      const fake = fakeFoundry();
      fake.state.selected = selection;
      assert.equal((await readFoundryVersion("seismicity-monitor-harness", fake.request)).definition.model, "draft-model");
      assert.equal(fake.calls.length, 1);
    }
  }],
  ["Foundry changes promote the created version so new Compare conversations use the chosen model", async () => {
    const fake = fakeFoundry();
    const servingDefinition = structuredClone(fake.versions["1"].definition);
    await changeFoundryModel("seismicity-monitor-harness", "chosen-deployment", () => {}, fake.request);
    assert.equal(fake.state.selected, "3", "creating latest must also move the stale endpoint selector");
    assert.deepEqual(fake.versions["3"].definition, { ...servingDefinition, model: "chosen-deployment" });
    assert.equal((await readFoundryVersion("seismicity-monitor-harness", fake.request)).definition.model, "chosen-deployment");
    const patch = fake.calls.find((c) => c.init?.method === "PATCH")!;
    assert.equal(patch.path, "/agents/seismicity-monitor-harness?api-version=v1");
    assert.deepEqual(patch.init?.headers, { "Content-Type": "application/merge-patch+json" });
    assert.deepEqual(JSON.parse(String(patch.init?.body)), {
      agent_endpoint: { version_selector: { version_selection_rules: [{ type: "FixedRatio", agent_version: "3", traffic_percentage: 100 }] } },
    }, "only routing for the same agent is patched; protocols and authorization are untouched");
    assert.equal(fake.versions["1"].definition.model, "original-model");
  }],
  ["Foundry promotion uses the returned concrete version even if another version becomes latest", async () => {
    const fake = fakeFoundry("@latest");
    fake.state.advanceLatest = true;
    await changeFoundryModel("seismicity-monitor-harness", "chosen-deployment", () => {}, fake.request);
    assert.equal(fake.state.latest, "4");
    assert.equal(fake.state.selected, "3");
    assert.equal((await readFoundryVersion("seismicity-monitor-harness", fake.request)).definition.model, "chosen-deployment");
  }],
  ["Foundry changes reject a stale selector instead of claiming the latest model is active", async () => {
    for (const oldModel of ["original-model", "chosen-deployment"]) {
      const fake = fakeFoundry();
      fake.versions["1"].definition.model = oldModel;
      fake.state.ignoreSelection = true;
      await assert.rejects(changeFoundryModel("seismicity-monitor-harness", "chosen-deployment", () => {}, fake.request), /endpoint does not select version 3/);
      assert.equal(fake.state.selected, "1");
      assert.equal(fake.versions[fake.state.latest].definition.model, "chosen-deployment", "latest-only or model-only verification would incorrectly succeed");
    }
  }],
  ["Foundry selected-version lookup failures do not fall back to the latest default or create a new version", async () => {
    const fake = fakeFoundry("missing");
    await assert.rejects(changeFoundryModel("seismicity-monitor-harness", "chosen-deployment", () => {}, fake.request), /Unexpected Foundry request/);
    assert.ok(fake.calls.every((c) => !c.init?.method));
    const missingModel = fakeFoundry();
    missingModel.versions["1"].definition.model = "";
    await assert.rejects(readFoundryVersion("seismicity-monitor-harness", missingModel.request), /did not return the selected version and model/);
  }],
  ["Foundry promotion errors are surfaced without reporting success or retrying a cloud mutation", async () => {
    const fake = fakeFoundry();
    let attempts = 0;
    const request: typeof fake.request = (path, init) => {
      if (init?.method === "PATCH") {
        attempts++;
        throw new Error("Endpoint update forbidden");
      }
      return fake.request(path, init);
    };
    await assert.rejects(changeFoundryModel("seismicity-monitor-harness", "chosen-deployment", () => {}, request), /Endpoint update forbidden/);
    assert.equal(attempts, 1);
    assert.equal(fake.state.selected, "1");
  }],
  ["Studio catalogs preserve harness-specific identifiers and exclude disabled, unsupported and retired models", () => {
    const shared: StudioModel = { modelHint: "hint-1", modelSeries: "series-1", modelDisplayName: "Shared", supportedBy: ["Default", "CLI"], provider: "Anthropic", sortOrder: 2 };
    const rows: StudioModel[] = [
      shared,
      { ...shared, modelHint: "retired", retirementDate: "2020-01-01" },
      { ...shared, modelHint: "disabled", isEnabled: false },
      { ...shared, modelHint: "blocked" },
      { ...shared, modelHint: "other-harness", supportedBy: ["Voice"] },
      { ...shared, modelHint: "reasoning", modelDisplayName: "Reasoning", supportedBy: ["Default"], sortOrder: 1 },
      { ...shared, modelHint: "cli-hint", modelSeries: "gpt-6-1-sol", modelDisplayName: "GPT 6.1 Sol", supportedBy: ["CLI"] },
    ];
    const families: StudioModelFamily[] = [
      { modelHint: "hint-1", modelFamily: "ProductionModels", isEnabled: true },
      { modelHint: "reasoning", modelFamily: "ReasoningPreviewModels", isEnabled: true },
      { modelHint: "blocked", modelFamily: "ProductionModels", isEnabled: false },
    ];
    assert.deepEqual(studioOptions(rows, "Default", families).map((m) => [m.id, m.studioKind, m.provider]), [
      ["reasoning", "ReasoningPreviewModels", "Anthropic"], ["hint-1", "CurrentModels", "Anthropic"],
    ]);
    assert.deepEqual(studioOptions(rows.filter((r) => r.modelHint !== "blocked"), "CLI").map((m) => m.id), ["series-1", "gpt-6-1-sol"]);
    assert.throws(() => studioOptions([shared], "Default"), /did not report the model type/);
    assert.throws(() => studioOptions([shared], "Default", [{ ...families[0], modelFamily: "UnknownModels" }]), /unsupported model type/);
  }],
  ["Studio catalogs show provider-retention notices without leaking the metadata envelope into the UI", () => {
    const row: StudioModel = {
      modelHint: "fable", modelSeries: "fable-5", modelDisplayName: "Fable 5", supportedBy: ["CLI"], publicStatus: "Preview",
      modelDescription: 'Deep reasoning [#MODELMETA:v1#] {"badge":"warning","notice":{"text":"Your prompts and responses are retained by the provider."}}',
    };
    const option = studioOptions([row], "CLI")[0];
    assert.match(option.note!, /Preview.*Deep reasoning.*prompts and responses are retained/);
    assert.doesNotMatch(option.note!, /MODELMETA|"badge"/);
  }],
  ["Foundry discovers response-capable agent models, preserves deployment aliases and uses the catalog's SKU and format", () => {
    const model: FoundryModel = {
      name: "model-a", version: "2026-01-01", format: "OpenAI", isDefaultVersion: true,
      capabilities: { responses: "true", agentsV2: "true" },
      skus: [{ name: "GlobalStandard", capacity: { default: 10 } }],
    };
    const models: FoundryModel[] = [
      model, { ...model, name: "model-b", format: "Microsoft", skus: [{ name: "Standard", capacity: { default: 5 } }] },
      { ...model, name: "retired", deprecation: { inference: "2020-01-01" } },
      { ...model, name: "deprecated", lifecycleStatus: "Deprecated" },
      { ...model, name: "embedding", capabilities: { embeddings: "true" } },
      { ...model, name: "audio", capabilities: { responses: "true" } },
      { ...model, name: "no-sku", skus: [] },
      { ...model, name: "expired-sku", skus: [{ name: "GlobalStandard", deprecationDate: "2020-01-01" }] },
      { ...model, name: "collision" },
      { ...model, name: "old-version", isDefaultVersion: false },
    ];
    const options = foundryOptions([
      { name: "custom-alias", properties: { provisioningState: "Succeeded", model: { name: model.name, version: model.version, format: model.format } } },
      { name: "old-but-deployed", properties: { provisioningState: "Succeeded", model: { name: "old-version", version: model.version, format: model.format } } },
      { name: "collision", properties: { provisioningState: "Failed", model: { name: "collision", version: model.version, format: model.format } } },
    ], models);
    assert.deepEqual(options.map((m) => m.id), ["custom-alias", "old-but-deployed", "model-a", "model-b"]);
    assert.equal(options[0].deploy, undefined);
    assert.deepEqual(options[3].deploy, { model: "model-b", version: "2026-01-01", format: "Microsoft", sku: "Standard", capacity: 5 });
    assert.match(options[3].note!, /billed per use.*quota.*compatibility/i);
  }],
  ["Model changes reject identifiers outside the harness catalog before saving or publishing", async () => {
    const options = [{ id: "gpt-6-1-sol", name: "Studio Sol", verified: true }];
    assert.equal(requireModelOption(options, "gpt-6-1-sol"), options[0]);
    assert.throws(() => requireModelOption(options, "gpt-6.1-sol"), /not available for this harness/);
    await assert.rejects(setModel({ agentId: "grid-market-analyst", runtime: "sdk", model: "invented" }, () => {}, async () => options), /not available for this harness/);
  }],
  ["SDK defaults persist independently per agent without overwriting Foundry choices; malformed config is not silently discarded", () => {
    const dir = mkdtempSync(join(tmpdir(), "tp-model-config-"));
    const path = join(dir, "models.json");
    try {
      assert.deepEqual(readConfig(path), {});
      writeModelChoice("foundry", "grid-market-analyst", "existing-deployment", path);
      writeModelChoice("sdk", "grid-market-analyst", "model-a", path);
      writeModelChoice("sdk", "seismicity-monitor", "model-b", path);
      assert.deepEqual(readConfig(path), { foundry: { "grid-market-analyst": "existing-deployment" }, sdk: { "grid-market-analyst": "model-a", "seismicity-monitor": "model-b" } });
      writeModelChoice("sdk", "grid-market-analyst", "", path);
      assert.equal(readConfig(path).sdk?.["seismicity-monitor"], "model-b");
      writeFileSync(path, "{broken");
      assert.throws(() => writeModelChoice("sdk", "grid-market-analyst", "model-a", path), SyntaxError);
      assert.equal(readFileSync(path, "utf8"), "{broken");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }],
  ["SDK defaults apply to new direct, Compare and delegated sessions, while open sessions (including platform default) keep their model", async () => {
    const defaults: Record<string, string> = { "grid-market-analyst": "model-a", "seismicity-monitor": "model-b" };
    const opened: (string | undefined)[] = [];
    let disconnected = 0;
    const manager = new ConversationManager({
      start: async () => {}, stop: async () => [],
      listModels: async () => [], getAuthStatus: async () => ({ isAuthenticated: true }),
      createSession: async (config) => {
        opened.push(config?.model);
        return { on: () => () => {}, abort: async () => {}, sendAndWait: async () => undefined, disconnect: async () => { disconnected++; } };
      },
    }, (agentId) => defaults[agentId] || undefined);
    const chat = (id: string, agentId: string) => manager.chat(id, agentId, "question", undefined, () => {}, new AbortController().signal);
    try {
      await chat("direct", "grid-market-analyst");
      await chat("other-agent", "seismicity-monitor");
      await chat("platform-default", "github-triage");
      defaults["grid-market-analyst"] = "model-new";
      defaults["github-triage"] = "model-new";
      await chat("direct", "grid-market-analyst");
      await chat("platform-default", "github-triage");
      assert.deepEqual(opened, ["model-a", "model-b", undefined]);
      assert.equal(disconnected, 0, "changing a default must not discard conversation history");
      await chat("compare-new", "grid-market-analyst");
      await manager.consult("grid-market-analyst", "question", "mission-control");
      assert.deepEqual(opened, ["model-a", "model-b", undefined, "model-new", "model-new"]);
    } finally {
      await manager.shutdown();
    }
  }],
  ["GitHub harness: the change runs on a clone with sync state, never pulls the committed workspace", async () => {
    const fake = fakePac("agentSettings:\n    model:\n      series: Sonnet46\n");
    const logs: string[] = [];
    const orgUrl = async () => "https://configured.crm.dynamics.com";
    const result = await changeGhSeries("new_X", "claude-sonnet-5-5", (l) => logs.push(l), { pac: fake.pac, orgUrl, readSeries: async () => "claude-sonnet-5-5" });
    assert.equal(result.current, "claude-sonnet-5-5");
    assert.deepEqual(fake.calls.map((c) => c[1]), ["clone", "push", "publish"]);
    for (const call of fake.calls.filter((c) => c[1] !== "push")) {
      assert.equal(call[call.indexOf("--environment") + 1], "https://configured.crm.dynamics.com");
    }
    assert.ok(!fake.calls[1].includes("--environment"), "push uses clone metadata; it has no environment flag");
    assert.match(fake.pushed[0].settings, /series: claude-sonnet-5-5/);
    assert.ok(!fake.pushed[0].dir.includes("copilot-studio-harness"));
    assert.ok(!existsSync(fake.pushed[0].dir), "the temporary clone is removed");
    await assert.rejects(
      changeGhSeries("new_X", "claude-sonnet-5-5", () => undefined, { pac: fake.pac, orgUrl, readSeries: async () => "Sonnet46" }),
      /still reports Sonnet46/,
    );
  }],
  ["GitHub model changes stop before cloning when the intended environment cannot be resolved", async () => {
    await assert.rejects(changeGhSeries("new_X", "Sonnet46", () => {}, {
      orgUrl: async () => { throw new Error("Configure STUDIO_ENVIRONMENT_ID or DATAVERSE_URL."); },
      pac: async () => { assert.fail("An unresolved target must not run a model-change command."); },
      readSeries: async () => { assert.fail("An unresolved target must not be read back."); },
    }), /Configure STUDIO_ENVIRONMENT_ID/);
  }],
  ["Standard model changes scope clone and publish to the resolved environment and preserve sync state", async () => {
    const fake = fakePac("aISettings:\n  model:\n    modelNameHint: GPT5Chat\n", "agent.mcs.yml");
    const result = await setStandard("new_X", { id: "Sonnet46", name: "Sonnet", provider: "Anthropic", studioKind: "CurrentModels", verified: true }, () => {}, {
      pac: fake.pac,
      orgUrl: async () => "https://configured.crm.dynamics.com",
      readModel: async () => ({ hint: "Sonnet46", provider: "Anthropic" }),
    });
    assert.equal(result.current, "Sonnet46");
    assert.deepEqual(fake.calls.map((c) => c[1]), ["clone", "push", "publish"]);
    for (const call of fake.calls.filter((c) => c[1] !== "push")) {
      assert.equal(call[call.indexOf("--environment") + 1], "https://configured.crm.dynamics.com");
    }
    assert.ok(!fake.calls[1].includes("--environment"));
    assert.deepEqual(readHint(fake.pushed[0].settings), { hint: "Sonnet46", provider: "Anthropic" });
    assert.ok(!existsSync(fake.pushed[0].dir));
  }],
  ["Studio model changes never publish when a scoped clone fails", async () => {
    const calls: string[][] = [];
    const io = {
      orgUrl: async () => "https://configured.crm.dynamics.com",
      pac: async (args: string[]) => {
        calls.push(args);
        assert.equal(args[args.indexOf("--environment") + 1], "https://configured.crm.dynamics.com");
        throw new Error("Access denied to configured environment.");
      },
      readSeries: async () => { assert.fail("Clone failure must stop readback."); },
      readModel: async () => { assert.fail("Clone failure must stop readback."); },
    };
    await assert.rejects(changeGhSeries("new_X", "Sonnet46", () => {}, io), /Access denied to configured environment/);
    await assert.rejects(setStandard("new_X", { id: "Sonnet46", name: "Sonnet", studioKind: "CurrentModels", verified: true }, () => {}, io), /Access denied to configured environment/);
    assert.deepEqual(calls.map((args) => args[1]), ["clone", "clone"]);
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
  ["Standard: reasoning and preview kinds replace production-only settings, preserve nested summarization, and clear on return to production", () => {
    const yaml = "aISettings:\n  model:\n    modelNameHint: GPT56Chat\n    provider: OpenAI\n    apiType: Chat\n    connection:\n      name: old\n    summarization:\n      provider: Anthropic\n      enabled: true\n";
    const reasoning = setHint(yaml, "GPT5Reasoning", "OpenAI", "ReasoningPreviewModels");
    assert.deepEqual(readHint(reasoning), { hint: "GPT5Reasoning", provider: undefined, kind: "ReasoningPreviewModels" });
    assert.doesNotMatch(reasoning, / {4}provider: OpenAI|apiType:|connection:|name: old/);
    assert.match(reasoning, /summarization:\n {6}provider: Anthropic\n {6}enabled: true/);
    const production = setHint(reasoning, "Sonnet46", "Anthropic", "CurrentModels");
    assert.equal(readHint(production).hint, "Sonnet46");
    assert.doesNotMatch(production, /kind: Reasoning/);
    assert.match(production, / {4}provider: Anthropic/);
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
