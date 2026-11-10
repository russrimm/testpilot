import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { StreamEvent } from "./sessions.js";

const HARNESS_DIR = join(import.meta.dirname, "..", "foundry-harness");

/** azd 1.37 or later is required by the Foundry extensions; prefer the per-user install, which an older machine-wide azd can shadow. */
function azdPath() {
  if (process.env.AZD_PATH) return process.env.AZD_PATH;
  const perUser = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Programs", "Azure Dev CLI", "azd.exe");
  return existsSync(perUser) ? perUser : "azd";
}

/**
 * Chats with the Foundry managed-harness agents by calling `azd ai agent invoke` in foundry-harness/. That reuses the
 * azd sign-in and the project from the azd environment, so no extra credentials are stored. Replies arrive whole.
 */
export class FoundryRuntime {
  private started = new Set<string>();

  available() {
    return existsSync(join(HARNESS_DIR, ".azure"));
  }

  async chat(conversationId: string, agentName: string, message: string, emit: (e: StreamEvent) => void, signal: AbortSignal) {
    if (!this.available()) throw new Error("The Foundry project is not set up on this machine. Run azd provision and azd deploy in foundry-harness/ (see docs/harness.md).");
    const key = `${conversationId}:${agentName}`;
    const args = ["ai", "agent", "invoke", agentName, ...(this.started.has(key) ? [] : ["--new-session"]), message];
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        azdPath(),
        args,
        {
          cwd: HARNESS_DIR,
          env: { ...process.env, AZURE_DEV_USER_AGENT: "microsoft_foundry_skill", AZD_ALPHA_ENABLE_AGENTS_MANAGED_HARNESS: "true", AZD_SKIP_UPDATE_CHECK: "true" },
          timeout: 300_000,
          maxBuffer: 8 * 1024 * 1024,
          signal,
        },
        (err, out, errOut) => {
          if (err) reject(new Error((errOut || err.message).split("\n").filter((l) => /ERROR|error/.test(l))[0]?.trim() || err.message));
          else resolve(out);
        },
      );
    });
    this.started.add(key);
    const text = stdout
      .split(/\r?\n/)
      .filter((l) => !l.startsWith("(!)"))
      .join("\n")
      .trim();
    if (!text) throw new Error("The Foundry agent returned no text.");
    emit({ type: "delta", text });
    emit({ type: "done" });
  }

  reset(conversationId: string) {
    for (const k of [...this.started]) if (k.startsWith(`${conversationId}:`)) this.started.delete(k);
  }
}
