import { exec } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { agents, getAgent } from "./agents.js";
import { dv, orgUrl } from "./dataverse.js";
import { deploymentsFor, type RuntimeKind } from "./deployments.js";
import { foundryToken, projectEndpoint } from "./foundry.js";
import { studioGhAgents } from "./harness.js";
import { pacAsync } from "./pac.js";
import { foundryAccountScope, foundryCatalog, studioCatalogs, type ModelOption, type StudioModelKind } from "./modelCatalogs.js";

export type { ModelOption } from "./modelCatalogs.js";
const sh = promisify(exec);
const ROOT = join(import.meta.dirname, "..");
const CONFIG_FILE = join(ROOT, "config", "models.json");

export interface ModelInfo {
  agentId: string;
  runtime: RuntimeKind;
  ref: string | null;
  /** The saved SDK default or cloud agent identifier; null when the platform default is selected. */
  current: string | null;
  currentName: string;
  provider?: string;
  /** SDK defaults are saved per agent; cloud models are read from the deployed agent. */
  basis: "configured" | "per-agent";
  options: ModelOption[];
  allowCustom: boolean;
  warning?: string;
  /** Set when this agent's model differs from the other agents on the same platform. */
  differs?: string;
  error?: string;
  optionsError?: string;
}

export const RETIREMENTS: Record<string, { date: string; replacement: string }> = {
  GPT5Chat: { date: "2026-11-12", replacement: "a currently available model" },
};

/** Friendly labels for older stored values, not selectable model catalogs. */
const STANDARD_MODELS: ModelOption[] = [
  { id: "GPT5Chat", name: "GPT-5 Chat", note: "Retires 2026-11-12 (replacement: GPT-6 Luna)", verified: true },
  { id: "Sonnet46", name: "Claude Sonnet 4.6", provider: "Anthropic", verified: true },
];

/** GitHub Copilot harness: `series` values read from agents here (the second was chosen in the Studio picker). */
const GH_MODELS: ModelOption[] = [
  { id: "Sonnet46", name: "Claude Sonnet 4.6", verified: true },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", verified: true },
];

export const friendlyName = (runtime: RuntimeKind, id: string | null): string => {
  if (!id) return runtime === "foundry" ? "Unknown" : "Not set (Copilot Studio default)";
  const catalog = runtime === "studio" ? STANDARD_MODELS : runtime === "studio-gh" ? GH_MODELS : [];
  return catalog.find((m) => m.id === id)?.name ?? id;
};

/** A retirement or fallback warning for a stored model id, relative to `now`. */
export function warningFor(runtime: RuntimeKind, id: string | null, now = new Date()): string | undefined {
  if (runtime !== "studio" || !id) return undefined;
  const r = RETIREMENTS[id];
  if (!r) return undefined;
  const gone = now.getTime() >= Date.parse(`${r.date}T00:00:00Z`);
  return gone
    ? `${friendlyName(runtime, id)} retired on ${r.date}. Copilot Studio falls back to its default model for agents that still reference it. Move to ${r.replacement}.`
    : `${friendlyName(runtime, id)} retires on ${r.date}. Plan a move to ${r.replacement}.`;
}

// ---------- pure YAML edits (exported for tests) ----------

/** Sets `series` inside the GitHub Copilot harness settings. Throws if the file has no model series. */
export function setSeries(yaml: string, series: string): string {
  if (!/^\s*series:\s*\S+/m.test(yaml)) throw new Error("settings.mcs.yml has no model series to change.");
  return yaml.replace(/^(\s*series:\s*).*$/m, `$1${series}`);
}

/** Reads the model hint and provider from a standard agent's GPT component or agent.mcs.yml. */
export function readHint(yaml: string): { hint: string | null; provider?: string; kind?: string } {
  const model = /^\s*model:\s*\r?\n((?:[ \t]+\S.*\r?\n?)*)/m.exec(yaml)?.[1] ?? "";
  const hint = /^ {4}modelNameHint:\s*(\S+)/m.exec(model)?.[1] ?? null;
  const provider = /^ {4}provider:\s*(\S+)/m.exec(model)?.[1];
  const kind = /^ {4}kind:\s*(\S+)/m.exec(model)?.[1];
  return { hint, provider, ...(kind ? { kind } : {}) };
}

/** Production uses CurrentModels (implicit); reasoning, preview and experimental models require their own discriminator. */
export function setHint(yaml: string, hint: string, provider?: string, kind: StudioModelKind = "CurrentModels"): string {
  const eol = yaml.includes("\r\n") ? "\r\n" : "\n";
  const lines = yaml.split(/\r?\n/);
  const production = kind === "CurrentModels";
  const block = (indent: string) => [
    ...(!production ? [`${indent}kind: ${kind}`] : []),
    `${indent}modelNameHint: ${hint}`,
    ...(production && provider ? [`${indent}provider: ${provider}`] : []),
  ];
  const ai = lines.findIndex((l) => /^aISettings:\s*$/.test(l));
  if (ai < 0) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    return [...lines, "aISettings:", "  model:", ...block("    "), ""].join(eol);
  }
  let aiEnd = ai + 1;
  while (aiEnd < lines.length && (lines[aiEnd] === "" || /^\s/.test(lines[aiEnd]))) aiEnd++;
  const m = lines.slice(ai + 1, aiEnd).findIndex((l) => /^\s{2}model:\s*$/.test(l));
  if (m < 0) {
    lines.splice(ai + 1, 0, "  model:", ...block("    "));
    return lines.join(eol);
  }
  const mi = ai + 1 + m;
  let mEnd = mi + 1;
  while (mEnd < aiEnd && /^\s{3,}\S/.test(lines[mEnd])) mEnd++;
  let omit = false;
  const kept = lines.slice(mi + 1, mEnd).filter((l) => {
    const key = /^ {4}(\w+):/.exec(l)?.[1];
    if (key) omit = ["kind", "modelNameHint", "provider", ...(!production ? ["apiType", "connection"] : [])].includes(key);
    return !omit;
  });
  lines.splice(mi + 1, mEnd - mi - 1, ...block("    "), ...kept);
  return lines.join(eol);
}

// ---------- desired-model config (read by the Foundry generator so a redeploy does not revert a change) ----------

type DesiredConfig = { foundry?: Record<string, string>; sdk?: Record<string, string> };

export function readConfig(path = CONFIG_FILE): DesiredConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
  const config: unknown = JSON.parse(text);
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid model configuration.");
  for (const value of Object.values(config)) {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some((m) => typeof m !== "string")) throw new Error("Invalid model configuration.");
  }
  return config as DesiredConfig;
}

export function writeModelChoice(runtime: "sdk" | "foundry", sourceId: string, model: string, path = CONFIG_FILE) {
  const cfg = readConfig(path);
  cfg[runtime] = { ...(cfg[runtime] ?? {}), [sourceId]: model };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(cfg, null, 2)}\n`);
}

// ---------- reading ----------

async function foundryRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const project = projectEndpoint();
  if (!project) throw new Error("The Foundry project is not set up on this machine.");
  const res = await fetch(`${project}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${await foundryToken()}`, "Foundry-Features": "MicrosoftCopilot=V1Preview", ...init?.headers },
    signal: AbortSignal.timeout(init?.method ? 60_000 : 30_000),
  });
  if (!res.ok) throw new Error(`Foundry returned HTTP ${res.status} for ${path.split("?")[0]}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

interface FoundryVersion {
  version: string;
  definition: { model: string; [key: string]: unknown };
}

interface FoundryAgentRecord {
  versions?: { latest?: FoundryVersion };
  agent_endpoint?: { version_selector?: { version_selection_rules?: { type: string; agent_version: string; traffic_percentage: number }[] } };
}

/** Resolve the version served by the same agent endpoint that chat and Compare invoke, not an unpublished latest version. */
export async function readFoundryVersion(name: string, request = foundryRequest): Promise<FoundryVersion> {
  const path = `/agents/${encodeURIComponent(name)}`;
  const agent = await request<FoundryAgentRecord>(`${path}?api-version=v1`);
  const rules = agent.agent_endpoint?.version_selector?.version_selection_rules;
  if (rules && (rules.length !== 1 || rules[0].type !== "FixedRatio" || rules[0].traffic_percentage !== 100 || !rules[0].agent_version)) {
    throw new Error(`Cannot resolve the selected Foundry version for ${name}. Refresh the agent's endpoint routing.`);
  }
  const selected = rules?.[0].agent_version;
  const latest = agent.versions?.latest;
  const version = !selected || selected === "@latest" || selected === latest?.version
    ? latest
    : await request<FoundryVersion>(`${path}/versions/${encodeURIComponent(selected)}?api-version=v1`);
  if (!version?.version || !version.definition?.model || (selected && selected !== "@latest" && version.version !== selected)) {
    throw new Error(`Foundry did not return the selected version and model for ${name}.`);
  }
  return version;
}

/** Creating a version alone does not move a pinned endpoint. Promote and verify the exact version returned by the create. */
export async function changeFoundryModel(name: string, model: string, log: (line: string) => void, request = foundryRequest): Promise<void> {
  const path = `/agents/${encodeURIComponent(name)}`;
  const current = await readFoundryVersion(name, request);
  log(`Creating a new version of ${name} that uses ${model}...`);
  const created = await request<FoundryVersion>(`${path}/versions?api-version=v1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ definition: { ...current.definition, model } }),
  });
  if (!created.version || created.definition?.model !== model) throw new Error("Foundry did not confirm the new agent version and model.");
  log(`Selecting version ${created.version} for new conversations...`);
  await request<unknown>(`${path}?api-version=v1`, {
    method: "PATCH",
    headers: { "Content-Type": "application/merge-patch+json" },
    body: JSON.stringify({
      agent_endpoint: { version_selector: { version_selection_rules: [{ type: "FixedRatio", agent_version: created.version, traffic_percentage: 100 }] } },
    }),
  });
  log("Reading the agent endpoint back...");
  const after = await readFoundryVersion(name, request);
  if (after.version !== created.version || after.definition.model !== model) {
    throw new Error(`The agent endpoint does not select version ${created.version} with model ${model} after the change.`);
  }
}

let cache: { at: number; value: ModelInfo[] } | undefined;
export const invalidateModels = () => {
  cache = undefined;
};

/** Reads the configured model of every deployment from its platform. Cached for a minute. */
export async function readModels(sdkModels: { id: string; name: string }[], force = false, sdkError?: string, selection?: { agentId: string; runtimes: RuntimeKind[] }): Promise<ModelInfo[]> {
  const wanted = (runtime: RuntimeKind) => !selection || selection.runtimes.includes(runtime);
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.value.filter((m) => !selection || (m.agentId === selection.agentId && wanted(m.runtime)));
  const failures: Record<string, string> = {};

  const [stdRows, ghRows, foundryModels, studioModels] = await Promise.all([
    wanted("studio") ? dv<{ value: { schemaname: string; data: string }[] }>("botcomponents?$select=schemaname,data&$filter=startswith(schemaname,'new_Bropilot') and endswith(schemaname,'.gpt.default')").catch((e: Error) => ((failures.studio = e.message), { value: [] })) : { value: [] },
    wanted("studio-gh") ? dv<{ value: { schemaname: string; configuration: string }[] }>("bots?$select=schemaname,configuration&$filter=startswith(schemaname,'new_BropilotGH')").catch((e: Error) => ((failures["studio-gh"] = e.message), { value: [] })) : { value: [] },
    wanted("foundry") ? foundryCatalog().catch((e: Error) => ((failures.foundryOptions = e.message), [] as ModelOption[])) : [],
    wanted("studio") || wanted("studio-gh") ? studioCatalogs().catch((e: Error) => ((failures.studioOptions = e.message), { studio: [] as ModelOption[], "studio-gh": [] as ModelOption[] })) : { studio: [], "studio-gh": [] },
  ]);
  const config = readConfig();
  const std = new Map(stdRows.value.map((r) => [r.schemaname.replace(/\.gpt\.default$/, ""), readHint(String(r.data))]));
  const gh = new Map(ghRows.value.map((r) => [r.schemaname, /"series"\s*:\s*"([^"]+)"/.exec(String(r.configuration))?.[1] ?? null]));

  const infos: ModelInfo[] = [];
  const foundryReads: Promise<void>[] = [];
  for (const agent of agents) {
    if (selection && agent.id !== selection.agentId) continue;
    for (const d of deploymentsFor(agent)) {
      if (!wanted(d.runtime)) continue;
      const base = { agentId: agent.id, runtime: d.runtime, ref: d.ref };
      if (d.runtime === "sdk") {
        const current = config.sdk?.[agent.id] || null;
        infos.push({ ...base, current, currentName: sdkModels.find((m) => m.id === current)?.name ?? current ?? "Copilot default", basis: "per-agent", options: sdkModels.map((m) => ({ id: m.id, name: m.name, verified: true })), allowCustom: false, optionsError: sdkError, warning: current && !sdkError && !sdkModels.some((m) => m.id === current) ? "This saved model is no longer in the SDK catalog. Choose an available model before starting a new chat." : undefined });
      } else if (d.runtime === "studio") {
        const r = std.get(d.ref!);
        const err = failures.studio ?? (r ? undefined : "Agent not found in the environment.");
        infos.push({ ...base, current: r?.hint ?? null, currentName: err ? "Unavailable" : studioModels.studio.find((m) => m.id === r?.hint)?.name ?? friendlyName("studio", r?.hint ?? null), provider: r?.provider, basis: "configured", options: studioModels.studio, allowCustom: false, warning: warningFor("studio", r?.hint ?? null), error: err, optionsError: failures.studioOptions });
      } else if (d.runtime === "studio-gh") {
        const s = gh.get(d.ref!);
        const err = failures["studio-gh"] ?? (gh.has(d.ref!) ? undefined : "Agent not found in the environment.");
        infos.push({ ...base, current: s ?? null, currentName: err ? "Unavailable" : studioModels["studio-gh"].find((m) => m.id === s)?.name ?? friendlyName("studio-gh", s ?? null), basis: "configured", options: studioModels["studio-gh"], allowCustom: false, error: err, optionsError: failures.studioOptions });
      } else {
        const info: ModelInfo = { ...base, current: null, currentName: "Unavailable", basis: "configured", options: foundryModels, allowCustom: false, optionsError: failures.foundryOptions };
        infos.push(info);
        foundryReads.push(
          readFoundryVersion(d.ref!).then(
            (version) => {
              info.current = version.definition.model;
              info.currentName = version.definition.model;
            },
            (e: Error) => {
              info.error = e.message;
            },
          ),
        );
      }
    }
  }
  await Promise.all(foundryReads);

  // Flag agents whose model differs from the most common one on the same platform.
  for (const runtime of ["studio", "studio-gh", "foundry"] as RuntimeKind[]) {
    const group = infos.filter((i) => i.runtime === runtime && i.current && !i.error);
    const counts = new Map<string, number>();
    for (const i of group) counts.set(i.current!, (counts.get(i.current!) ?? 0) + 1);
    const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (common && counts.size > 1) for (const i of group) if (i.current !== common) i.differs = `The other ${runtime === "studio" ? "Standard" : runtime === "studio-gh" ? "GitHub harness" : "Foundry"} agents use ${friendlyName(runtime, common)}, so comparisons across agents are not like for like.`;
  }

  // A read that hit an error is not cached, so the next request retries instead of repeating the failure.
  if (!selection && !infos.some((i) => i.error || i.optionsError)) cache = { at: Date.now(), value: infos };
  return infos;
}

// ---------- changing ----------

let chain: Promise<unknown> = Promise.resolve();
/** One cloud change at a time: pac workspaces and publishes must not interleave. */
const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
};

export interface SetRequest {
  agentId: string;
  runtime: RuntimeKind;
  model: string;
  provider?: string;
}

export interface SetResult {
  current: string;
  currentName: string;
  note?: string;
}

const ID_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;

export function requireModelOption(options: ModelOption[], model: string): ModelOption {
  const option = options.find((m) => m.id === model);
  if (!option) throw new Error("That model is not available for this harness. Refresh the models and choose an available model.");
  return option;
}

export async function setModel(req: SetRequest, log: (line: string) => void, sdkModels?: () => Promise<{ id: string; name: string }[]>): Promise<SetResult> {
  const agent = getAgent(req.agentId);
  const dep = agent && deploymentsFor(agent).find((d) => d.runtime === req.runtime);
  if (!agent || !dep) throw new Error("That agent has no deployment on this platform.");
  if (req.runtime !== "sdk" && !ID_RE.test(req.model)) throw new Error("A model identifier may contain only letters, digits, dots, dashes and underscores.");
  return serialized(async () => {
    try {
      if (req.runtime === "sdk") {
        if (!sdkModels) throw new Error("SDK model discovery is unavailable.");
        const options = (await sdkModels()).map((m) => ({ ...m, verified: true }));
        const option = req.model ? requireModelOption(options, req.model) : undefined;
        log("Saving this agent's SDK model...");
        writeModelChoice("sdk", req.agentId, req.model);
        return { current: req.model, currentName: option?.name ?? "Copilot default", note: "Saved for this agent's new chats, comparisons and delegated sessions. Existing chats keep their model; start a new chat to use the change." };
      }
      const options = req.runtime === "foundry" ? await foundryCatalog() : (await studioCatalogs())[req.runtime];
      const option = requireModelOption(options, req.model);
      const ref = dep.ref!;
      if (req.runtime === "foundry") return await setFoundry(req.agentId, ref, option, log);
      const result = req.runtime === "studio-gh" ? await setGh(ref, option.id, log) : await setStandard(ref, option, log);
      return { ...result, currentName: option.name, note: "The stored model was verified after publishing. Copilot Studio does not report which model serves a response. Start a new chat to use the change." };
    } finally {
      invalidateModels();
    }
  });
}

async function setFoundry(sourceId: string, name: string, option: ModelOption, log: (l: string) => void): Promise<SetResult> {
  const model = option.id;
  if (option.deploy) {
    const d = option.deploy;
    if (![model, d.model, d.version, d.format, d.sku].every((v) => /^[\w.-]+$/.test(v)) || !Number.isSafeInteger(d.capacity) || d.capacity < 1) throw new Error("Foundry returned invalid deployment settings.");
    const { rg, account } = foundryAccountScope();
    log(`Creating the ${model} deployment (${d.sku}, capacity ${d.capacity})...`);
    await sh(`az cognitiveservices account deployment create -g ${rg} -n ${account} --deployment-name ${model} --model-name ${d.model} --model-version ${d.version} --model-format ${d.format} --sku-name ${d.sku} --sku-capacity ${d.capacity}`, { timeout: 8 * 60_000 }).catch((e: Error & { stderr?: string }) => {
      throw new Error(`Could not create the ${model} deployment: ${(e.stderr || e.message).split("\n").find((l) => l.trim()) ?? "unknown error"}`);
    });
  }
  await changeFoundryModel(name, model, log);
  writeModelChoice("foundry", sourceId, model);
  return { current: model, currentName: model, note: "Takes effect on the next conversation. The response names the model that served it, which the Compare tab shows." };
}

async function setGh(schema: string, model: string, log: (l: string) => void): Promise<SetResult> {
  if (!studioGhAgents.some((g) => g.schema === schema)) throw new Error("Unknown GitHub harness agent.");
  return changeGhSeries(schema, model, log, {
    pac: pacAsync,
    orgUrl,
    readSeries: async (s) => {
      const rows = await dv<{ value: { configuration: string }[] }>(`bots?$select=configuration&$filter=schemaname eq '${s}'`);
      return /"series"\s*:\s*"([^"]+)"/.exec(String(rows.value[0]?.configuration))?.[1];
    },
  });
}

export interface GhChangeIo {
  pac: (args: string[]) => Promise<string>;
  orgUrl: () => Promise<string>;
  readSeries: (schema: string) => Promise<string | undefined>;
}

/**
 * pac keeps its sync state in a self-ignored .mcs folder, so the committed workspace cannot be pulled in a fresh checkout.
 * A temporary clone always has it and carries the live agent, as for the Standard agents.
 */
export async function changeGhSeries(schema: string, model: string, log: (l: string) => void, io: GhChangeIo): Promise<SetResult> {
  const environment = await io.orgUrl();
  const work = mkdtempSync(join(tmpdir(), "tp-model-"));
  try {
    log("Cloning the agent...");
    await io.pac(["copilot", "clone", "--bot", schema, "--output-dir", work, "--environment", environment]);
    const dir = join(work, readdirSync(work)[0]);
    const path = join(dir, "settings.mcs.yml");
    writeFileSync(path, setSeries(readFileSync(path, "utf8"), model));
    log("Pushing the change...");
    await io.pac(["copilot", "push", "--project-dir", dir]);
    log("Publishing...");
    await io.pac(["copilot", "publish", "--bot", schema, "--environment", environment]);
    log("Reading the agent back...");
    const after = await io.readSeries(schema);
    if (after !== model) throw new Error(`The agent still reports ${after ?? "no model"} after the change.`);
    return { current: model, currentName: friendlyName("studio-gh", model), note: "Copilot Studio does not validate model identifiers and does not report the model that answers. Confirm the model in the agent's settings in Copilot Studio." };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

interface StandardChangeIo {
  pac: (args: string[]) => Promise<string>;
  orgUrl: () => Promise<string>;
  readModel: (schema: string) => Promise<ReturnType<typeof readHint>>;
}

export async function setStandard(schema: string, option: ModelOption, log: (l: string) => void, io: StandardChangeIo = {
  pac: pacAsync,
  orgUrl,
  readModel: async (s) => {
    const rows = await dv<{ value: { data: string }[] }>(`botcomponents?$select=data&$filter=schemaname eq '${s}.gpt.default'`);
    return readHint(String(rows.value[0]?.data));
  },
}): Promise<SetResult> {
  const { id: model, provider, studioKind } = option;
  if (!studioKind) throw new Error("The catalog did not report the Standard model's type.");
  const environment = await io.orgUrl();
  const work = mkdtempSync(join(tmpdir(), "tp-model-"));
  try {
    log("Cloning the agent...");
    await io.pac(["copilot", "clone", "--bot", schema, "--output-dir", work, "--environment", environment]);
    const dir = join(work, readdirSync(work)[0]);
    const path = join(dir, "agent.mcs.yml");
    writeFileSync(path, setHint(readFileSync(path, "utf8"), model, provider, studioKind));
    log("Pushing the change...");
    await io.pac(["copilot", "push", "--project-dir", dir]);
    log("Publishing...");
    await io.pac(["copilot", "publish", "--bot", schema, "--environment", environment]);
    log("Reading the agent back...");
    const after = await io.readModel(schema);
    if (after.hint !== model || (after.kind ?? "CurrentModels") !== studioKind || (studioKind === "CurrentModels" && (after.provider ?? "OpenAI") !== (provider ?? "OpenAI"))) throw new Error(`The agent's model settings did not match ${model} after the change.`);
    return { current: model, currentName: friendlyName("studio", model), note: "Copilot Studio does not validate model identifiers and does not report the model that answers. Confirm the model in the agent's settings in Copilot Studio." };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
