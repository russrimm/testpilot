import { exec } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PublicClientApplication, type AccountInfo, type ICachePlugin, type TokenCacheContext } from "@azure/msal-node";
import { ConnectionSettings, CopilotStudioClient, ScopeHelper } from "@microsoft/agents-copilotstudio-client";
import { Activity } from "@microsoft/agents-activity";
import { getAgent } from "./agents.js";
import { studioSchemaName } from "./studioNames.js";
import type { StreamEvent } from "./sessions.js";

const cacheFile = join(process.cwd(), ".msal-cache.json");
const cachePlugin: ICachePlugin = {
  async beforeCacheAccess(ctx: TokenCacheContext) {
    if (existsSync(cacheFile)) ctx.tokenCache.deserialize(readFileSync(cacheFile, "utf8"));
  },
  async afterCacheAccess(ctx: TokenCacheContext) {
    if (ctx.cacheHasChanged) writeFileSync(cacheFile, ctx.tokenCache.serialize());
  },
};

interface StudioConfig {
  environmentId: string;
  tenantId: string;
  clientId: string;
}

function readConfig(env: NodeJS.ProcessEnv = process.env): StudioConfig | null {
  const { STUDIO_ENVIRONMENT_ID: environmentId, STUDIO_TENANT_ID: tenantId, STUDIO_CLIENT_ID: clientId } = env;
  return environmentId && tenantId && clientId ? { environmentId, tenantId, clientId } : null;
}

interface StudioConversation {
  client: CopilotStudioClient;
  agentId: string;
  conversationId?: string;
  busy: boolean;
}

const CONNECTION_NOTE =
  "This agent's tool connection is waiting for an end user to sign in (Studio asked to \"Connect your account\"), and this app calls the agent without an interactive sign-in. In Copilot Studio, open the tool's settings and switch it to maker-provided credentials, then republish.";

/** True when the activity is a Studio card asking the end user to connect a tool's account. */
function needsConnection(a: Activity): boolean {
  return (a.attachments ?? []).some((x) => /connect your account|sign in/i.test(JSON.stringify(x.content ?? "")));
}

export class StudioRuntime {
  private pca?: PublicClientApplication;
  private conversations = new Map<string, StudioConversation>();

  private get config() {
    return readConfig();
  }

  private app(config: StudioConfig) {
    this.pca ??= new PublicClientApplication({
      auth: { clientId: config.clientId, authority: `https://login.microsoftonline.com/${config.tenantId}` },
      cache: { cachePlugin },
    });
    return this.pca;
  }

  private scopes(config: StudioConfig) {
    const settings = new ConnectionSettings({ environmentId: config.environmentId, schemaName: "x" });
    return [ScopeHelper.getScopeFromSettings(settings)];
  }

  private async account(config: StudioConfig): Promise<AccountInfo | undefined> {
    return (await this.app(config).getTokenCache().getAllAccounts())[0];
  }

  private pending?: Promise<void>;
  private lastError?: string;

  async status() {
    const config = this.config;
    if (!config) return { configured: false, signedIn: false, signingIn: false };
    const account = await this.account(config);
    return { configured: true, signedIn: !!account, user: account?.username, signingIn: !!this.pending, error: this.lastError };
  }

  /**
   * Starts an interactive sign-in through the system browser (loopback redirect) and returns immediately; callers poll
   * status(). Running it in the background keeps the HTTP request short, so a slow or abandoned sign-in cannot break it.
   */
  startLogin() {
    const config = this.config;
    if (!config) throw new Error("Copilot Studio is not configured. Set STUDIO_ENVIRONMENT_ID, STUDIO_TENANT_ID and STUDIO_CLIENT_ID.");
    if (this.pending) return;
    this.lastError = undefined;
    const attempt = this.app(config).acquireTokenInteractive({
      scopes: this.scopes(config),
      openBrowser: async (url) => void exec(`start "" "${url}"`),
    });
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Sign-in timed out after 3 minutes. Try again.")), 180_000).unref());
    this.pending = Promise.race([attempt, timeout])
      .then(() => undefined)
      .catch((e: Error) => {
        this.lastError = e.message;
      })
      .finally(() => {
        this.pending = undefined;
      });
  }

  private async token(config: StudioConfig) {
    const account = await this.account(config);
    if (!account) throw new Error("Not signed in to Copilot Studio. Use the Sign in button first.");
    const result = await this.app(config).acquireTokenSilent({ account, scopes: this.scopes(config) });
    return result.accessToken;
  }

  async chat(conversationId: string, agentId: string, message: string, emit: (e: StreamEvent) => void, signal: AbortSignal) {
    const config = this.config;
    if (!config) throw new Error("Copilot Studio is not configured.");
    const agent = getAgent(agentId);
    if (!agent) throw new Error(`Unknown agent: ${agentId}`);
    if (agent.studio === false) throw new Error(`${agent.name} has no Copilot Studio deployment. It orchestrates the other agents in the Copilot SDK runtime.`);
    await this.chatBySchema(conversationId, agentId, studioSchemaName(agent.name), message, emit, signal);
  }

  /** Chats with any published Copilot Studio agent by schema name, including modern (GitHub Copilot harness) agents. */
  async chatBySchema(conversationId: string, agentId: string, schemaName: string, message: string, emit: (e: StreamEvent) => void, signal: AbortSignal) {
    const config = this.config;
    if (!config) throw new Error("Copilot Studio is not configured.");

    let convo = this.conversations.get(conversationId);
    if (convo && convo.agentId !== agentId) convo = undefined;
    if (convo?.busy) throw new Error("This conversation is still processing a previous message.");
    const token = await this.token(config);
    // The token is short-lived, so the client is rebuilt each turn while the conversation id is retained.
    const settings = new ConnectionSettings({ environmentId: config.environmentId, schemaName });
    const client = new CopilotStudioClient(settings, token);
    if (!convo) {
      convo = { client, agentId, busy: false };
      this.conversations.set(conversationId, convo);
      for await (const a of client.startConversationStreaming(true)) {
        convo.conversationId ??= a.conversation?.id;
      }
    }
    convo.client = client;
    convo.busy = true;
    try {
      const activity = Activity.fromObject({ type: "message", text: message });
      let first = true;
      for await (const a of client.sendActivityStreaming(activity, convo.conversationId)) {
        if (signal.aborted) break;
        convo.conversationId ??= a.conversation?.id;
        if (process.env.STUDIO_DEBUG) console.log(`[studio:${schemaName}] activity type=${a.type} text=${a.text ? a.text.length + " chars" : "none"} cards=${(a.attachments ?? []).map((x) => x.contentType).join(",") || "none"}`);
        if (a.type === "message" && a.text) {
          emit({ type: "delta", text: (first ? "" : "\n\n") + a.text });
          first = false;
        } else if (a.type === "message" && needsConnection(a)) {
          emit({ type: "delta", text: (first ? "" : "\n\n") + CONNECTION_NOTE });
          first = false;
        }
      }
      emit({ type: "done" });
    } finally {
      convo.busy = false;
    }
  }

  reset(conversationId: string) {
    this.conversations.delete(conversationId);
  }
}
