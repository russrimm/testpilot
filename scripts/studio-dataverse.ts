// Dataverse helpers for attaching the TestPilot MCP tool to Copilot Studio agents. Copilot Studio's own tooling cannot add an
// MCP tool, but an agent's tool is only a component plus a connection reference. A connection reference is created here,
// bound to the connection that already exists (made once in the Studio UI), and the tool component is then pushed with pac.
// Never print access tokens or connection values.
import { dv } from "../server/dataverse.js";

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
