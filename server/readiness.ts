import type { FastifyInstance } from "fastify";
import type { RuntimeKind } from "./deployments.js";

export interface ReadinessSources {
  sdk: () => Promise<{ isAuthenticated: boolean; login?: string }>;
  studio: () => Promise<{ configured: boolean; signedIn: boolean; user?: string }>;
  environment: () => string | undefined;
  project: () => string | undefined;
}

export interface ReadinessResponse {
  checkedAt: string;
  platforms: {
    runtime: RuntimeKind;
    state: "not-configured" | "sign-in-required" | "configured-unverified" | "authenticated";
    guidance: string;
    limitation: string;
    evidence: string;
    account?: string;
    target?: string;
  }[];
}

export function registerReadinessRoutes(app: FastifyInstance, sources: ReadinessSources) {
  app.get("/api/status", async () => {
    try {
      const auth = await sources.sdk();
      return { ok: auth.isAuthenticated === true, auth: { isAuthenticated: auth.isAuthenticated === true, login: auth.login } };
    } catch {
      app.log.warn("Could not read Copilot authentication status.");
      return { ok: false, error: "Could not read Copilot authentication status. Recheck platform readiness." };
    }
  });
  app.get("/api/readiness", async (): Promise<ReadinessResponse> => {
    const [sdk, studio] = await Promise.allSettled([sources.sdk(), sources.studio()]);
    if (sdk.status === "rejected") app.log.warn("SDK readiness status read failed.");
    if (studio.status === "rejected") app.log.warn("Studio readiness status read failed.");
    const environment = sources.environment();
    const project = sources.project();
    const studioState: ReadinessResponse["platforms"][number]["state"] = studio.status === "rejected" ? "configured-unverified"
      : !studio.value.configured ? "not-configured" : !studio.value.signedIn ? "sign-in-required" : "configured-unverified";
    return {
      checkedAt: new Date().toISOString(),
      platforms: [
        {
          runtime: "sdk",
          state: sdk.status === "rejected" ? "configured-unverified" : sdk.value.isAuthenticated ? "authenticated" : "sign-in-required",
          account: sdk.status === "fulfilled" ? sdk.value.login : undefined,
          target: "Local Copilot SDK runtime",
          evidence: sdk.status === "rejected" ? "Status read failed." : sdk.value.isAuthenticated ? "SDK reports authenticated." : "SDK reports signed out.",
          guidance: "Start here: use an entitled GitHub account with gh auth login or configure GH_TOKEN on the server, then Recheck. Select an SDK card and inspect its tools before sending a prompt.",
          limitation: "Authentication does not verify model entitlement, chat permissions, tool access, or quota. No agent prompt was sent.",
        },
        ...(["studio", "studio-gh"] as const).map((runtime) => ({
          runtime, state: studioState,
          account: studio.status === "fulfilled" ? studio.value.user : undefined,
          target: environment,
          evidence: studio.status === "rejected" ? "Status read failed." : !studio.value.configured ? "Studio connection settings are incomplete."
            : studio.value.signedIn ? "A cached Studio account is present; its access token was not validated." : "No cached Studio account.",
          guidance: "Set STUDIO_ENVIRONMENT_ID, STUDIO_TENANT_ID and STUDIO_CLIENT_ID on the server. Select a Studio card to sign in. Check its published schema and MCP connection in Copilot Studio.",
          limitation: "Deployment, chat permissions and MCP tool credentials are unverified. Model reads use separate credentials and do not prove chat access.",
        })),
        {
          runtime: "foundry",
          state: project ? "configured-unverified" : "not-configured",
          target: safeProjectTarget(project),
          evidence: project ? "A project endpoint is configured; Azure authentication was not checked." : "No Foundry project endpoint is configured.",
          guidance: "Set FOUNDRY_PROJECT_ENDPOINT or use the existing foundry-harness azd environment. Verify the intended Azure CLI account and project access outside this checklist; check that the named agent is deployed.",
          limitation: "Authentication, deployment and chat access are unverified. Reading model settings or a catalog does not prove invocation permissions.",
        },
      ],
    };
  });
}

function safeProjectTarget(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    return `${url.origin}${url.pathname}`;
  } catch { return undefined; }
}
