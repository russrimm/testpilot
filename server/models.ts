import { exec } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { agents, getAgent } from "./agents.js";
import { dv } from "./dataverse.js";
import { deploymentsFor, type RuntimeKind } from "./deployments.js";
import { azdEnvValue, foundryToken, projectEndpoint } from "./foundry.js";
import { studioGhAgents } from "./harness.js";
import { pacAsync } from "./pac.js";

const sh = promisify(exec);
const ROOT = join(import.meta.dirname, "..");
const CONFIG_FILE = join(ROOT, "config", "models.json");

/** One selectable model. `verified` means the stored identifier was seen written by Copilot Studio or is documented by Microsoft. */
export interface ModelOption {
  id: string;
  name: string;
  provider?: string;
  note?: string;
  verified: boolean;
  /** Foundry only: choosing it first creates this model deployment in the project. */
  deploy?: { model: string; version: string };
}

export interface ModelInfo {
  agentId: string;
  runtime: RuntimeKind;
  ref: string | null;
  /** The identifier stored on the agent, or null when none is set (Studio then uses its default) or it is chosen per chat. */
  current: string | null;
  currentName: string;
  provider?: string;
  /** configured = read from the deployed agent's settings; per-chat = picked in the chat header. */
  basis: "configured" | "per-chat";
  options: ModelOption[];
  allowCustom: boolean;
  warning?: string;
  /** Set when this agent's model differs from the other agents on the same platform. */
  differs?: string;
  error?: string;
}

export const RETIREMENTS: Record<string, { date: string; replacement: string }> = {
  GPT5Chat: { date: "2026-11-12", replacement: "GPT-6 Luna" },
};

/** Standard harness: hint values documented by Microsoft or read from agents here. Others can be entered as a custom value. */
export const STANDARD_MODELS: ModelOption[] = [
  { id: "GPT5Chat", name: "GPT-5 Chat", note: "Retires 2026-11-12 (replacement: GPT-6 Luna)", verified: true },
  { id: "Sonnet46", name: "Claude Sonnet 4.6", provider: "Anthropic", verified: true },
];

/** GitHub Copilot harness: `series` values read from agents here (the second was chosen in the Studio picker). */
export const GH_MODELS: ModelOption[] = [
  { id: "Sonnet46", name: "Claude Sonnet 4.6", verified: true },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", verified: true },
];

/** Models that can be deployed to the Foundry project without leaving the app (GlobalStandard, versions from `az cognitiveservices model list`). */
export const FOUNDRY_DEPLOYABLE: { model: string; version: string; name: string }[] = [
  { model: "gpt-5.4", version: "2026-03-05", name: "GPT-5.4" },
  { model: "gpt-5.4-nano", version: "2026-03-17", name: "GPT-5.4 nano" },
  { model: "gpt-6-luna", version: "2026-09-22", name: "GPT-6 Luna" },
];
const FOUNDRY_CAPACITY = 300;

const FOUNDRY_PRICE_NOTE = "No confirmed list price here, so cost shows as unknown.";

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
export function readHint(yaml: string): { hint: string | null; provider?: string } {
  const model = /^\s*model:\s*\r?\n((?:[ \t]+\S.*\r?\n?)*)/m.exec(yaml)?.[1] ?? "";
  const hint = /modelNameHint:\s*(\S+)/.exec(model)?.[1] ?? null;
  const provider = /provider:\s*(\S+)/.exec(model)?.[1];
  return { hint, provider };
}

/** Sets aISettings.model.modelNameHint (and provider) in agent.mcs.yml, creating the blocks when absent. No `kind` is written. */
export function setHint(yaml: string, hint: string, provider?: string): string {
  const eol = yaml.includes("\r\n") ? "\r\n" : "\n";
  const lines = yaml.split(/\r?\n/);
  const block = (indent: string) => [`${indent}modelNameHint: ${hint}`, ...(provider ? [`${indent}provider: ${provider}`] : [])];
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
  const kept = lines.slice(mi + 1, mEnd).filter((l) => !/^\s+(modelNameHint|provider):/.test(l));
  lines.splice(mi + 1, mEnd - mi - 1, ...block("    "), ...kept);
  return lines.join(eol);
}

// ---------- desired-model config (read by the Foundry generator so a redeploy does not revert a change) ----------

type DesiredConfig = { foundry?: Record<string, string> };

export function readConfig(): DesiredConfig {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as DesiredConfig;
  } catch {
    return {};
  }
}

export function writeFoundryChoice(sourceId: string, model: string) {
  const cfg = readConfig();
  cfg.foundry = { ...(cfg.foundry ?? {}), [sourceId]: model };
  mkdirSync(join(ROOT, "config"), { recursive: true });
  writeFileSync(CONFIG_FILE, `${JSON.stringify(cfg, null, 2)}\n`);
}

// ---------- reading ----------

const SAFE = /^[\w.-]+$/;

async function foundryGet(path: string): Promise<any> {
  const project = projectEndpoint();
  if (!project) throw new Error("The Foundry project is not set up on this machine.");
  const res = await fetch(`${project}${path}`, { headers: { Authorization: `Bearer ${await foundryToken()}`, "Foundry-Features": "MicrosoftCopilot=V1Preview" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Foundry returned HTTP ${res.status} for ${path.split("?")[0]}`);
  return res.json();
}

function accountScope() {
  const rg = azdEnvValue("AZURE_RESOURCE_GROUP");
  const account = azdEnvValue("AZURE_AI_ACCOUNT_NAME");
  if (!rg || !account || !SAFE.test(rg) || !SAFE.test(account)) throw new Error("Could not find the Foundry account in the azd environment (foundry-harness/.azure).");
  return { rg, account };
}

async function foundryDeployments(): Promise<string[]> {
  const { rg, account } = accountScope();
  const { stdout } = await sh(`az cognitiveservices account deployment list -g ${rg} -n ${account} --query "[].name" -o json`, { timeout: 90_000 });
  return JSON.parse(stdout) as string[];
}

function foundryOptions(existing: string[]): ModelOption[] {
  const out: ModelOption[] = existing.map((id) => ({ id, name: id, verified: true, note: id === "gpt-5.4-mini" ? undefined : FOUNDRY_PRICE_NOTE }));
  for (const d of FOUNDRY_DEPLOYABLE) {
    if (!existing.includes(d.model)) out.push({ id: d.model, name: d.name, verified: true, deploy: { model: d.model, version: d.version }, note: `Creates a ${d.model} deployment (Global Standard, ${FOUNDRY_CAPACITY}K tokens per minute; billed per use). ${FOUNDRY_PRICE_NOTE}` });
  }
  return out;
}

let cache: { at: number; value: ModelInfo[] } | undefined;
export const invalidateModels = () => {
  cache = undefined;
};

/** Reads the configured model of every deployment from its platform. Cached for a minute. */
export async function readModels(sdkModels: { id: string; name: string }[], force = false): Promise<ModelInfo[]> {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.value;
  const failures: Record<string, string> = {};

  const [stdRows, ghRows, depl] = await Promise.all([
    dv<{ value: { schemaname: string; data: string }[] }>("botcomponents?$select=schemaname,data&$filter=startswith(schemaname,'new_Bropilot') and endswith(schemaname,'.gpt.default')").catch((e: Error) => ((failures.studio = e.message), { value: [] })),
    dv<{ value: { schemaname: string; configuration: string }[] }>("bots?$select=schemaname,configuration&$filter=startswith(schemaname,'new_BropilotGH')").catch((e: Error) => ((failures["studio-gh"] = e.message), { value: [] })),
    foundryDeployments().catch((e: Error) => ((failures.deployments = e.message), [] as string[])),
  ]);
  const std = new Map(stdRows.value.map((r) => [r.schemaname.replace(/\.gpt\.default$/, ""), readHint(String(r.data))]));
  const gh = new Map(ghRows.value.map((r) => [r.schemaname, /"series"\s*:\s*"([^"]+)"/.exec(String(r.configuration))?.[1] ?? null]));

  const infos: ModelInfo[] = [];
  const foundryReads: Promise<void>[] = [];
  for (const agent of agents) {
    for (const d of deploymentsFor(agent)) {
      const base = { agentId: agent.id, runtime: d.runtime, ref: d.ref };
      if (d.runtime === "sdk") {
        infos.push({ ...base, current: null, currentName: "Chosen per chat", basis: "per-chat", options: sdkModels.map((m) => ({ id: m.id, name: m.name, verified: true })), allowCustom: false });
      } else if (d.runtime === "studio") {
        const r = std.get(d.ref!);
        const err = failures.studio ?? (r ? undefined : "Agent not found in the environment.");
        infos.push({ ...base, current: r?.hint ?? null, currentName: err ? "Unavailable" : friendlyName("studio", r?.hint ?? null), provider: r?.provider, basis: "configured", options: STANDARD_MODELS, allowCustom: true, warning: warningFor("studio", r?.hint ?? null), error: err });
      } else if (d.runtime === "studio-gh") {
        const s = gh.get(d.ref!);
        const err = failures["studio-gh"] ?? (gh.has(d.ref!) ? undefined : "Agent not found in the environment.");
        infos.push({ ...base, current: s ?? null, currentName: err ? "Unavailable" : friendlyName("studio-gh", s ?? null), basis: "configured", options: GH_MODELS, allowCustom: true, error: err });
      } else {
        const info: ModelInfo = { ...base, current: null, currentName: "Unavailable", basis: "configured", options: foundryOptions(depl), allowCustom: false };
        infos.push(info);
        foundryReads.push(
          foundryGet(`/agents/${encodeURIComponent(d.ref!)}?api-version=v1`).then(
            (a) => {
              const model = a?.versions?.latest?.definition?.model as string | undefined;
              info.current = model ?? null;
              info.currentName = model ?? "Unknown";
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
  if (!infos.some((i) => i.error)) cache = { at: Date.now(), value: infos };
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

export async function setModel(req: SetRequest, log: (line: string) => void): Promise<SetResult> {
  const agent = getAgent(req.agentId);
  const dep = agent && deploymentsFor(agent).find((d) => d.runtime === req.runtime);
  if (!agent || !dep?.ref) throw new Error("That agent has no cloud deployment on this platform. The SDK model is chosen in the chat header.");
  if (!ID_RE.test(req.model)) throw new Error("A model identifier may contain only letters, digits, dots, dashes and underscores.");
  if (req.provider && !/^(OpenAI|AzureOpenAI|Anthropic|GoogleVertexAI)$/.test(req.provider)) throw new Error("Unknown model provider.");
  const ref = dep.ref;
  return serialized(async () => {
    try {
      if (req.runtime === "foundry") return await setFoundry(req.agentId, ref, req.model, log);
      if (req.runtime === "studio-gh") return await setGh(ref, req.model, log);
      return await setStandard(ref, req.model, req.provider, log);
    } finally {
      invalidateModels();
    }
  });
}

async function setFoundry(sourceId: string, name: string, model: string, log: (l: string) => void): Promise<SetResult> {
  const existing = await foundryDeployments();
  if (!existing.includes(model)) {
    const d = FOUNDRY_DEPLOYABLE.find((x) => x.model === model);
    if (!d) throw new Error(`There is no deployment named ${model} in the Foundry project, and this app cannot create one for it.`);
    const { rg, account } = accountScope();
    log(`Creating the ${model} deployment (Global Standard, ${FOUNDRY_CAPACITY}K tokens per minute)...`);
    await sh(`az cognitiveservices account deployment create -g ${rg} -n ${account} --deployment-name ${model} --model-name ${d.model} --model-version ${d.version} --model-format OpenAI --sku-name GlobalStandard --sku-capacity ${FOUNDRY_CAPACITY}`, { timeout: 8 * 60_000 }).catch((e: Error & { stderr?: string }) => {
      throw new Error(`Could not create the ${model} deployment: ${(e.stderr || e.message).split("\n").find((l) => l.trim()) ?? "unknown error"}`);
    });
  }
  log(`Creating a new version of ${name} that uses ${model}...`);
  const project = projectEndpoint()!;
  const token = await foundryToken();
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Foundry-Features": "MicrosoftCopilot=V1Preview" };
  const current = await foundryGet(`/agents/${encodeURIComponent(name)}?api-version=v1`);
  const definition = { ...current.versions.latest.definition, model };
  const res = await fetch(`${project}/agents/${encodeURIComponent(name)}/versions?api-version=v1`, { method: "POST", headers, body: JSON.stringify({ definition }), signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Foundry rejected the new version (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
  log("Reading the agent back...");
  const after = (await foundryGet(`/agents/${encodeURIComponent(name)}?api-version=v1`)).versions?.latest?.definition?.model as string | undefined;
  if (after !== model) throw new Error(`The agent still reports ${after ?? "no model"} after the change.`);
  writeFoundryChoice(sourceId, model);
  return { current: model, currentName: model, note: "Takes effect on the next conversation. The response names the model that served it, which the Compare tab shows." };
}

async function setGh(schema: string, model: string, log: (l: string) => void): Promise<SetResult> {
  if (!studioGhAgents.some((g) => g.schema === schema)) throw new Error("Unknown GitHub harness agent.");
  return changeGhSeries(schema, model, log, {
    pac: pacAsync,
    readSeries: async (s) => {
      const rows = await dv<{ value: { configuration: string }[] }>(`bots?$select=configuration&$filter=schemaname eq '${s}'`);
      return /"series"\s*:\s*"([^"]+)"/.exec(String(rows.value[0]?.configuration))?.[1];
    },
  });
}

export interface GhChangeIo {
  pac: (args: string[]) => Promise<string>;
  readSeries: (schema: string) => Promise<string | undefined>;
}

/**
 * pac keeps its sync state in a self-ignored .mcs folder, so the committed workspace cannot be pulled in a fresh checkout.
 * A temporary clone always has it and carries the live agent, as for the Standard agents.
 */
export async function changeGhSeries(schema: string, model: string, log: (l: string) => void, io: GhChangeIo): Promise<SetResult> {
  const work = mkdtempSync(join(tmpdir(), "tp-model-"));
  try {
    log("Cloning the agent...");
    await io.pac(["copilot", "clone", "--bot", schema, "--output-dir", work]);
    const dir = join(work, readdirSync(work)[0]);
    const path = join(dir, "settings.mcs.yml");
    writeFileSync(path, setSeries(readFileSync(path, "utf8"), model));
    log("Pushing the change...");
    await io.pac(["copilot", "push", "--project-dir", dir]);
    log("Publishing...");
    await io.pac(["copilot", "publish", "--bot", schema]);
    log("Reading the agent back...");
    const after = await io.readSeries(schema);
    if (after !== model) throw new Error(`The agent still reports ${after ?? "no model"} after the change.`);
    return { current: model, currentName: friendlyName("studio-gh", model), note: "Copilot Studio does not validate model identifiers and does not report the model that answers. Confirm the model in the agent's settings in Copilot Studio." };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function setStandard(schema: string, model: string, provider: string | undefined, log: (l: string) => void): Promise<SetResult> {
  const work = mkdtempSync(join(tmpdir(), "tp-model-"));
  try {
    log("Cloning the agent...");
    await pacAsync(["copilot", "clone", "--bot", schema, "--output-dir", work]);
    const dir = join(work, readdirSync(work)[0]);
    const path = join(dir, "agent.mcs.yml");
    const known = STANDARD_MODELS.find((m) => m.id === model);
    writeFileSync(path, setHint(readFileSync(path, "utf8"), model, provider ?? known?.provider));
    log("Pushing the change...");
    await pacAsync(["copilot", "push", "--project-dir", dir]);
    log("Publishing...");
    await pacAsync(["copilot", "publish", "--bot", schema]);
    log("Reading the agent back...");
    const rows = await dv<{ value: { data: string }[] }>(`botcomponents?$select=data&$filter=schemaname eq '${schema}.gpt.default'`);
    const after = readHint(String(rows.value[0]?.data)).hint;
    if (after !== model) throw new Error(`The agent still reports ${after ?? "no model"} after the change.`);
    return { current: model, currentName: friendlyName("studio", model), note: "Copilot Studio does not validate model identifiers and does not report the model that answers. Confirm the model in the agent's settings in Copilot Studio." };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
