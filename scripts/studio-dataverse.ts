// Dataverse helpers for attaching the TestPilot MCP tool to Copilot Studio agents. Copilot Studio's own tooling cannot add an
// MCP tool, but an agent's tool is only a component plus a connection reference. A connection reference is created here,
// bound to the connection that already exists (made once in the Studio UI), and the tool component is then pushed with pac.
// Never print access tokens or connection values.
import { execFileSync } from "node:child_process";

const exec = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });

let cached: { org: string; token: string } | undefined;
function session() {
  if (cached) return cached;
  const who = exec("pac", ["org", "who"]);
  const org = /Org URL:\s*(https:\/\/\S+?)\/?\s*$/m.exec(who)?.[1];
  if (!org) throw new Error("Could not read the environment URL from `pac org who`; select an environment with `pac auth` first.");
  const token = exec("az", ["account", "get-access-token", "--resource", org, "--query", "accessToken", "-o", "tsv"]).trim();
  cached = { org, token };
  return cached;
}

async function dv<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const { org, token } = session();
  const res = await fetch(`${org}/api/data/v9.2/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`Dataverse ${init.method ?? "GET"} ${path.split("?")[0]} failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface ConnectionRef {
  connectionreferenceid: string;
  connectionreferencelogicalname: string;
  connectionid: string | null;
  connectorid: string;
}

const SELECT = "connectionreferenceid,connectionreferencelogicalname,connectionid,connectorid";

export async function findRefs(logicalPrefix: string): Promise<ConnectionRef[]> {
  const r = await dv<{ value: ConnectionRef[] }>(`connectionreferences?$select=${SELECT}&$filter=startswith(connectionreferencelogicalname,'${logicalPrefix.replace(/'/g, "''")}')`);
  return r.value;
}

/** The already-working, bound reference of an agent that has the MCP tool, used as the template for the others. */
export async function templateRef(schema: string): Promise<ConnectionRef> {
  const ref = (await findRefs(`${schema}.`)).find((r) => r.connectionid);
  if (!ref) throw new Error(`${schema} has no bound connection reference; attach the MCP tool to it in Copilot Studio first.`);
  return ref;
}

/** Creates (or binds, if it exists unbound) the connection reference for `schema`, modeled on the template's. Returns its logical name. */
export async function ensureRef(schema: string, template: ConnectionRef, templateSchema: string): Promise<string> {
  const logical = template.connectionreferencelogicalname.replace(templateSchema, schema);
  const existing = (await findRefs(logical)).find((r) => r.connectionreferencelogicalname === logical);
  if (existing) {
    if (existing.connectionid !== template.connectionid) await dv(`connectionreferences(${existing.connectionreferenceid})`, { method: "PATCH", body: JSON.stringify({ connectionid: template.connectionid }) });
    return logical;
  }
  await dv("connectionreferences", {
    method: "POST",
    body: JSON.stringify({ connectionreferencelogicalname: logical, connectionreferencedisplayname: logical, connectorid: template.connectorid, connectionid: template.connectionid }),
  });
  return logical;
}
