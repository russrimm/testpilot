import { exec } from "node:child_process";
import { pacAsync } from "./pac.js";
import { studioEnvironment } from "./modelCatalogs.js";

// Dataverse access for the Copilot Studio environment, using the signed-in Azure CLI and Power Platform CLI. Never log tokens.

let orgCache: string | undefined;
let tokenCache: { value: string; at: number } | undefined;

/** DATAVERSE_URL, then STUDIO_ENVIRONMENT_ID, else the PAC profile's active organization. */
export async function orgUrl(): Promise<string> {
  if (orgCache) return orgCache;
  orgCache = await resolveOrgUrl();
  return orgCache;
}

export async function resolveOrgUrl(env: NodeJS.ProcessEnv = process.env, pac = pacAsync, readEnvironment = studioEnvironment): Promise<string> {
  let url = env.DATAVERSE_URL?.replace(/\/$/, "");
  if (env.DATAVERSE_URL === undefined) {
    const environment = env.STUDIO_ENVIRONMENT_ID;
    try {
      if (environment !== undefined) {
        const metadata = await readEnvironment(environment);
        url = metadata.properties.linkedEnvironmentMetadata?.instanceUrl?.replace(/\/$/, "");
      } else {
        url = /Org URL:\s*(https:\/\/\S+?)\/?\s*$/m.exec(await pac(["org", "who"]))?.[1];
      }
    } catch (e) {
      const guidance = environment !== undefined
        ? "Check Azure CLI sign-in and STUDIO_ENVIRONMENT_ID, or set DATAVERSE_URL to the intended environment's HTTPS URL."
        : "Set STUDIO_ENVIRONMENT_ID or DATAVERSE_URL, or explicitly select an environment with `pac env select`.";
      throw new Error(`${e instanceof Error ? e.message : String(e)} ${guidance}`, { cause: e });
    }
  }
  if (!url || !/^https:\/\/[\w.-]+$/.test(url)) throw new Error("Could not determine a valid Dataverse URL. Set DATAVERSE_URL to the intended environment's HTTPS URL, or check STUDIO_ENVIRONMENT_ID and its linked Dataverse organization.");
  return url;
}

async function token(org: string, fresh = false): Promise<string> {
  // `az` can return a token that is close to expiry, so keep it only briefly.
  if (!fresh && tokenCache && Date.now() - tokenCache.at < 10 * 60_000) return tokenCache.value;
  const value = await new Promise<string>((resolve, reject) => {
    exec(`az account get-access-token --resource ${org} --query accessToken -o tsv`, { timeout: 60_000 }, (err, out, errOut) => {
      if (err || !out.trim()) reject(new Error(`Could not get an Azure token for Dataverse. Run \`az login\` as the account that owns the environment. ${(errOut || err?.message || "").split("\n")[0]}`));
      else resolve(out.trim());
    });
  });
  tokenCache = { value, at: Date.now() };
  return value;
}

export async function dv<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const org = await orgUrl();
  const send = async (fresh: boolean) =>
    fetch(`${org}/api/data/v9.2/${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${await token(org, fresh)}`, Accept: "application/json", "Content-Type": "application/json", ...(init.headers ?? {}) },
      signal: init.signal ?? AbortSignal.timeout(60_000),
    });
  let res = await send(false);
  if (res.status === 401) res = await send(true);
  if (!res.ok) throw new Error(`Dataverse ${init.method ?? "GET"} ${path.split("?")[0]} failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}
