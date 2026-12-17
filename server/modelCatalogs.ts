import { exec } from "node:child_process";
import { promisify } from "node:util";
import { azdEnvValue } from "./foundry.js";

const sh = promisify(exec);
const SAFE = /^[\w.-]+$/;
const STUDIO_KINDS = ["CurrentModels", "PreviewModels", "ExperimentalModels", "ReasoningProductionModels", "ReasoningPreviewModels", "ReasoningExperimentalModels", "TurboProductionModels", "TurboPreviewModels", "TurboExperimentalModels", "DeferredUpdateModels"] as const;
export type StudioModelKind = (typeof STUDIO_KINDS)[number];

export interface ModelOption {
  id: string;
  name: string;
  provider?: string;
  note?: string;
  verified: boolean;
  studioKind?: StudioModelKind;
  deploy?: { model: string; version: string; format: string; sku: string; capacity: number };
}

export interface StudioModelFamily {
  modelHint: string;
  modelFamily: string;
  isEnabled: boolean;
}

export interface StudioModel {
  modelHint: string;
  modelSeries: string;
  modelDisplayName: string;
  modelDescription?: string;
  provider?: string;
  supportedBy: string[];
  isEnabled?: boolean;
  publicStatus?: string;
  retirementDate?: string | null;
  sortOrder?: number;
}

function studioDescription(description = ""): string {
  const [text, metadata] = description.split("[#MODELMETA:v1#]");
  if (!metadata) return text.trim();
  const parsed: unknown = JSON.parse(metadata);
  const notice = parsed && typeof parsed === "object" && "notice" in parsed ? parsed.notice : undefined;
  const warning = notice && typeof notice === "object" && "text" in notice && typeof notice.text === "string" ? notice.text : "";
  return [text.trim(), warning].filter(Boolean).join(" ");
}

export function studioOptions(rows: StudioModel[], harness: "Default" | "CLI", families: StudioModelFamily[] = [], now = Date.now()): ModelOption[] {
  const options = new Map<string, ModelOption>();
  for (const row of [...rows].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))) {
    if (!row.supportedBy.includes(harness) || row.isEnabled === false || row.publicStatus === "Retired") continue;
    if (row.retirementDate && Date.parse(row.retirementDate) <= now) continue;
    const id = harness === "CLI" ? row.modelSeries : row.modelHint;
    if (!id || !SAFE.test(id)) throw new Error("Copilot Studio returned an invalid model identifier.");
    let studioKind: StudioModelKind | undefined;
    if (harness === "Default") {
      const family = families.find((f) => f.modelHint === row.modelHint && f.modelFamily !== "DeferredUpdateModels");
      if (!family) throw new Error(`Copilot Studio did not report the model type for ${id}.`);
      if (!family.isEnabled) continue;
      const kind = family.modelFamily === "ProductionModels" ? "CurrentModels" : family.modelFamily;
      studioKind = STUDIO_KINDS.find((k) => k === kind);
      if (!studioKind) throw new Error(`Copilot Studio returned an unsupported model type: ${kind}.`);
    }
    options.set(id, {
      id, name: row.modelDisplayName, provider: row.provider, verified: true, studioKind,
      note: [row.publicStatus, studioDescription(row.modelDescription)].filter(Boolean).join(". "),
    });
  }
  return [...options.values()];
}

async function azureToken(resource: string): Promise<string> {
  try {
    const { stdout } = await sh(`az account get-access-token --resource ${resource} --query accessToken -o tsv`, { timeout: 60_000 });
    if (!stdout.trim()) throw new Error("Empty access token.");
    return stdout.trim();
  } catch {
    throw new Error(`Could not authenticate to ${resource}. Sign in with Azure CLI for the configured environment.`);
  }
}

async function getJson<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Model discovery returned HTTP ${res.status} for ${new URL(url).pathname}.`);
  return res.json() as Promise<T>;
}

export interface StudioEnvironment {
  properties: {
    runtimeEndpoints: Record<string, string>;
    linkedEnvironmentMetadata?: { instanceUrl?: string };
  };
}

/** Use the configured Power Platform environment, independently of PAC's selected organization or auth profile. */
export async function studioEnvironment(environment: string): Promise<StudioEnvironment> {
  if (!environment || !SAFE.test(environment)) throw new Error("Set STUDIO_ENVIRONMENT_ID to the intended Power Platform environment ID.");
  return getJson<StudioEnvironment>(
    `https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${environment}?api-version=2020-10-01`,
    await azureToken("https://service.powerapps.com/"),
  );
}

/** Resolve the regional authoring endpoint rather than assuming the environment is in the US. */
export async function studioCatalogs(): Promise<{ studio: ModelOption[]; "studio-gh": ModelOption[] }> {
  const environment = process.env.STUDIO_ENVIRONMENT_ID;
  const tenant = process.env.STUDIO_TENANT_ID;
  if (!environment || !tenant || !SAFE.test(environment) || !SAFE.test(tenant)) throw new Error("Set STUDIO_ENVIRONMENT_ID and STUDIO_TENANT_ID to discover Copilot Studio models.");
  const [env, token] = await Promise.all([studioEnvironment(environment), azureToken("https://api.powerplatform.com")]);
  const endpoint = env.properties.runtimeEndpoints["microsoft.PowerVirtualAgents"];
  if (!endpoint) throw new Error("The environment did not report a Copilot Studio authoring endpoint.");
  const host = new URL(endpoint);
  if (host.protocol !== "https:" || !/(\.powerapps\.com|\.powerva\.microsoft\.com)$/.test(host.hostname)) throw new Error("The environment returned an unrecognized Copilot Studio endpoint.");
  const base = `${host.origin}/chatbotmanagement/tenants/${tenant}/environments/${environment}/api/featureSettings/modelSettings/v2`;
  const [standard, cli, families] = await Promise.all([
    getJson<StudioModel[]>(`${base}?supportedBy=Default`, token),
    getJson<StudioModel[]>(`${base}?supportedBy=CLI`, token),
    getJson<StudioModelFamily[]>(base.replace(/\/v2$/, ""), token),
  ]);
  return { studio: studioOptions(standard, "Default", families), "studio-gh": studioOptions(cli, "CLI") };
}

export interface FoundryModel {
  name: string;
  version: string;
  format: string;
  isDefaultVersion?: boolean;
  lifecycleStatus?: string;
  capabilities?: Record<string, string>;
  deprecation?: { inference?: string | null };
  skus?: { name: string; deprecationDate?: string | null; capacity?: { default?: number | null; minimum?: number | null; maximum?: number | null; step?: number | null } }[];
}

export interface FoundryDeployment {
  name: string;
  properties: { provisioningState?: string; model: { name: string; version: string; format: string } };
}

export function foundryAccountScope() {
  const rg = azdEnvValue("AZURE_RESOURCE_GROUP");
  const account = azdEnvValue("AZURE_AI_ACCOUNT_NAME");
  if (!rg || !account || !SAFE.test(rg) || !SAFE.test(account)) throw new Error("Could not find the Foundry account in the azd environment (foundry-harness/.azure).");
  return { rg, account };
}

function supportsAgent(model: FoundryModel, now: number): boolean {
  const c = model.capabilities;
  return c?.responses === "true" && (c.agentsV2 === "true" || c.assistants === "true")
    && !/^(Deprecated|Retired)$/i.test(model.lifecycleStatus ?? "")
    && (!model.deprecation?.inference || Date.parse(model.deprecation.inference) > now);
}

/** Keep deployment names distinct from model names, and never offer embeddings/audio/image-only models. */
export function foundryOptions(deployments: FoundryDeployment[], models: FoundryModel[], now = Date.now()): ModelOption[] {
  const supported = models.filter((m) => supportsAgent(m, now));
  const out: ModelOption[] = [];
  for (const d of deployments) {
    const m = d.properties.model;
    if (d.properties.provisioningState !== "Succeeded" || !supported.some((s) => s.name === m.name && s.version === m.version && s.format === m.format)) continue;
    out.push({ id: d.name, name: `${d.name} (${m.name})`, verified: true, note: "Existing deployment. Foundry validates harness and tool compatibility when applying the change." });
  }
  for (const model of supported.filter((m) => m.isDefaultVersion)) {
    if (deployments.some((d) => d.name === model.name)) continue;
    const sku = ["GlobalStandard", "DataZoneStandard", "Standard"].flatMap((name) => model.skus?.filter((s) => s.name === name) ?? [])
      .find((s) => !s.deprecationDate || Date.parse(s.deprecationDate) > now);
    if (!sku) continue;
    const capacity = sku.capacity?.default ?? sku.capacity?.minimum;
    if (!capacity || !Number.isSafeInteger(capacity) || capacity < 1) continue;
    out.push({
      id: model.name, name: model.name, verified: true,
      deploy: { model: model.name, version: model.version, format: model.format, sku: sku.name, capacity },
      note: `Creates a ${model.format} ${model.name} deployment (${sku.name}, capacity ${capacity}; billed per use). Subject to quota and Foundry harness/tool compatibility. Cost is unknown without a confirmed list price.`,
    });
  }
  return [...new Map(out.map((o) => [o.id, o])).values()];
}

export async function foundryCatalog(): Promise<ModelOption[]> {
  const { rg, account } = foundryAccountScope();
  const [deployments, models] = await Promise.all([
    sh(`az cognitiveservices account deployment list -g ${rg} -n ${account} -o json`, { timeout: 90_000, maxBuffer: 20 * 1024 * 1024 }),
    sh(`az cognitiveservices account list-models -g ${rg} -n ${account} -o json`, { timeout: 90_000, maxBuffer: 20 * 1024 * 1024 }),
  ]);
  return foundryOptions(JSON.parse(deployments.stdout) as FoundryDeployment[], JSON.parse(models.stdout) as FoundryModel[]);
}
