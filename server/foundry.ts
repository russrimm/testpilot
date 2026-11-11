import { exec } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { StreamEvent } from "./sessions.js";
import type { TurnRecorder } from "./telemetry.js";

const AZD_ROOT = join(import.meta.dirname, "..", "foundry-harness", ".azure");

/** A value from the azd environment under foundry-harness/ (for example AZURE_RESOURCE_GROUP), or undefined. */
export function azdEnvValue(key: string): string | undefined {
  try {
    const cfg = JSON.parse(readFileSync(join(AZD_ROOT, "config.json"), "utf8")) as { defaultEnvironment?: string };
    const env = readFileSync(join(AZD_ROOT, cfg.defaultEnvironment ?? "", ".env"), "utf8");
    return new RegExp(`^${key}="?([^"\\r\\n]+)"?`, "m").exec(env)?.[1];
  } catch {
    return undefined;
  }
}

/** The Foundry project endpoint: FOUNDRY_PROJECT_ENDPOINT, else the one in the azd environment under foundry-harness/. */
export function projectEndpoint(): string | undefined {
  if (process.env.FOUNDRY_PROJECT_ENDPOINT) return process.env.FOUNDRY_PROJECT_ENDPOINT.replace(/\/$/, "");
  return azdEnvValue("FOUNDRY_PROJECT_ENDPOINT");
}

let cachedToken: { value: string; at: number } | undefined;

/** An Entra token for Foundry from the signed-in Azure CLI (the same sign-in azd uses). Cached briefly: `az` can return a token close to expiry. */
export async function foundryToken(): Promise<string> {
  if (cachedToken && Date.now() - cachedToken.at < 10 * 60_000) return cachedToken.value;
  const value = await new Promise<string>((resolve, reject) => {
    exec("az account get-access-token --resource https://ai.azure.com --query accessToken -o tsv", { timeout: 60_000 }, (err, out, errOut) => {
      if (err || !out.trim()) reject(new Error(`Could not get an Azure token for Foundry. Run \`az login\` as the account that owns the project. ${(errOut || err?.message || "").split("\n")[0]}`));
      else resolve(out.trim());
    });
  });
  cachedToken = { value, at: Date.now() };
  return value;
}

interface OutputItem {
  type: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  action?: { commands?: string[] };
  output?: unknown;
  content?: { type: string; text?: string }[];
}

interface ResponseBody {
  status?: string;
  /** The model deployment that served the response. */
  model?: string;
  error?: { message?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: OutputItem[];
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } };
}

/**
 * Chats with the Foundry managed-harness agents through their agent endpoint (Responses API). The response carries the
 * complete tool trace and token usage, so the app can show both. Replies arrive whole. Uses the Azure CLI sign-in.
 */
export class FoundryRuntime {
  private conversations = new Map<string, string>();

  available() {
    return !!projectEndpoint();
  }

  private headers(token: string) {
    return { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Foundry-Features": "MicrosoftCopilot=V1Preview" };
  }

  async chat(conversationId: string, agentName: string, message: string, emit: (e: StreamEvent) => void, signal: AbortSignal, rec?: TurnRecorder): Promise<{ model?: string }> {
    const project = projectEndpoint();
    if (!project) throw new Error("The Foundry project is not set up on this machine. Run azd provision and azd deploy in foundry-harness/ (see docs/harness.md), or set FOUNDRY_PROJECT_ENDPOINT.");
    const token = await foundryToken();
    const base = `${project}/agents/${encodeURIComponent(agentName)}/endpoint/protocols/openai`;
    const sig = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);

    const key = `${conversationId}:${agentName}`;
    let conv = this.conversations.get(key);
    if (!conv) {
      const res = await fetch(`${base}/conversations?api-version=v1`, { method: "POST", headers: this.headers(token), body: "{}", signal: sig });
      if (!res.ok) throw new Error(`Foundry returned HTTP ${res.status} creating a conversation: ${(await res.text()).slice(0, 200)}`);
      conv = ((await res.json()) as { id: string }).id;
      this.conversations.set(key, conv);
    }

    const res = await fetch(`${base}/responses?api-version=v1`, { method: "POST", headers: this.headers(token), body: JSON.stringify({ input: message, conversation: conv }), signal: sig });
    const body = (await res.json().catch(() => ({}))) as ResponseBody;
    if (!res.ok || body.error) throw new Error(body.error?.message ?? `Foundry returned HTTP ${res.status}`);
    if (body.status && body.status !== "completed") throw new Error(`Foundry response ${body.status}${body.incomplete_details?.reason ? `: ${body.incomplete_details.reason}` : ""}`);

    const output = body.output ?? [];
    for (const item of output) {
      if (item.type === "function_call") {
        let args: unknown = item.arguments;
        try {
          args = JSON.parse(item.arguments ?? "{}");
        } catch {
          // keep the raw string
        }
        emit({ type: "tool_start", id: item.call_id ?? crypto.randomUUID(), name: item.name ?? "tool", args });
      } else if (item.type === "function_call_output") {
        const text = typeof item.output === "string" ? item.output : JSON.stringify(item.output);
        emit({ type: "tool_end", id: item.call_id ?? "", success: true, result: text.slice(0, 4000) });
      } else if (item.type === "shell_call") {
        emit({ type: "tool_start", id: item.call_id ?? crypto.randomUUID(), name: "shell", args: { commands: item.action?.commands ?? [] } });
      } else if (item.type === "shell_call_output") {
        const parts = (Array.isArray(item.output) ? item.output : []) as { stdout?: string; stderr?: string; outcome?: { exit_code?: number } }[];
        const result = parts.map((p) => [p.stdout, p.stderr].filter(Boolean).join("\n")).join("\n").slice(0, 4000);
        emit({ type: "tool_end", id: item.call_id ?? "", success: parts.every((p) => (p.outcome?.exit_code ?? 0) === 0), result });
      }
    }
    // Earlier message items are the model narrating its steps; the last one is the answer.
    const answer = [...output].reverse().find((i) => i.type === "message")?.content?.map((c) => c.text ?? "").join("") ?? "";
    if (!answer.trim()) throw new Error("The Foundry agent returned no text.");

    const u = body.usage;
    if (u && rec) {
      const cached = u.input_tokens_details?.cached_tokens ?? 0;
      rec.usage({ inputTokens: Math.max(0, (u.input_tokens ?? 0) - cached), cacheReadTokens: cached, outputTokens: u.output_tokens ?? 0 });
    }
    emit({ type: "delta", text: answer });
    emit({ type: "done" });
    return { model: body.model };
  }

  reset(conversationId: string) {
    for (const k of [...this.conversations.keys()]) if (k.startsWith(`${conversationId}:`)) this.conversations.delete(k);
  }
}
