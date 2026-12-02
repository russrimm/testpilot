// A stand-in for the msagent CLI used by the builder's offline tests. It follows the CLI's documented commands, flags, JSON field
// names (see docs/builder.md) and generated file layout closely enough to drive the builder, without signing in or reaching a
// network. It is test support, not a second implementation of the CLI.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CliRun, RunOptions, Runner } from "../server/msagent.js";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const run = (partial: Partial<CliRun>): CliRun => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, aborted: false, truncated: false, ms: 1, ...partial });
export const ok = (doc: object) => run({ stdout: JSON.stringify({ success: true, schemaVersion: 1, ...doc }) });
export const fail = (exitCode: number, errorCode: number, errorMessage: string, extra: object = {}) => run({ exitCode, stdout: JSON.stringify({ success: false, exitCode, errorCode, errorMessage, ...extra }) });

/** The value of `--name value` or `--name=value` in an argument vector. */
export const value = (args: string[], name: string) => {
  const joined = args.find((a) => a.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

interface FakeDeployment { agentId: string; deploymentId: string; deploymentName: string; deploymentType: string; homeEnvironmentId: string; environmentId: string; mcsAgentId?: string; lastDeployedTime?: string }
interface FakeProject { agentId: string; displayName: string; description: string; schemaName: string; environmentId: string; deployments: FakeDeployment[]; /** The CLI drops an agent's records when it deletes the agent, and leaves the files. */ deleted?: boolean }

const SIGNED_OUT = () => fail(3, 12002, "No active AgentHost account is signed in.", { remediation: "Run `msagent auth create` to sign in, then retry." });

export class FakeCli {
  calls: string[][] = [];
  signedIn = false;
  envId: string | undefined;
  projects = new Map<string, FakeProject>();
  /** Makes matching commands return a canned result instead of running. */
  fail: { when: (args: string[]) => boolean; result: CliRun }[] = [];
  /** While set, `auth create` waits for it (or for an abort), like a user finishing sign-in in a browser. */
  holdAuth?: Promise<void>;
  /** Makes `agent create` write its files and then fail, like a scaffold that stops half way. */
  failAfterScaffold = false;
  /** Every folder `agent create` wrote files into. */
  scaffolded: string[] = [];
  deployMs = 0;
  count = 0;

  last(...prefix: string[]) {
    return [...this.calls].reverse().find((c) => prefix.every((p, i) => c[i] === p));
  }
  callsTo(...prefix: string[]) {
    return this.calls.filter((c) => prefix.every((p, i) => c[i] === p));
  }

  run: Runner = async (args: string[], options?: RunOptions) => {
    this.calls.push(args);
    const injected = this.fail.find((f) => f.when(args));
    if (injected) return injected.result;
    const bare = args.filter((a) => a !== "--json" && a !== "--non-interactive");
    const [a, b] = bare;
    const project = value(args, "--project");
    const entry = project ? this.projects.get(resolve(project)) : undefined;

    if (a === "--version") return run({ stdout: "9.9.9-test+abc\n" });
    if (a === "auth" && b === "status") {
      return ok({ status: this.signedIn ? "signed-in" : "signed-out", signedIn: this.signedIn, account: this.signedIn ? "dev@contoso.com" : null, tenantId: this.signedIn ? "tenant-1" : null, environmentId: this.envId ?? null, environmentDisplayName: this.envId ? "Dev environment" : null, cloud: "prod" });
    }
    if (a === "auth" && b === "create") {
      options?.onLine?.("Opening your browser to sign in… Bearer abc.def.ghi", "stdout");
      if (this.holdAuth) {
        await Promise.race([this.holdAuth, new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r(), { once: true }))]);
        if (options?.signal?.aborted) return run({ exitCode: null, aborted: true });
      }
      this.signedIn = true;
      return run({ stdout: "Signed in as dev@contoso.com\n" });
    }
    if (!this.signedIn && a !== "agent" && a !== "deployment") return SIGNED_OUT();
    if (a === "env" && b === "list") {
      return ok({ status: "listed", environments: [{ environmentId: "env-1", displayName: "Dev environment", tenantId: "tenant-1", apiEndpoint: "https://api.example", isActive: this.envId === "env-1" }, { environmentId: "env-2", displayName: "Sandbox", tenantId: "tenant-1", apiEndpoint: "https://api.example", isActive: this.envId === "env-2" }] });
    }
    if (a === "env" && b === "select") {
      this.envId = bare[2];
      return ok({ status: "selected", environmentId: this.envId });
    }
    if (a === "agent" && b === "create") {
      if (!this.signedIn) return SIGNED_OUT();
      const name = value(args, "--agent-name")!;
      const instructions = value(args, "--initial-prompt")!;
      const cli = value(args, "--mcs-agent-type") === "CLI";
      const dir = resolve(project!);
      const schemaName = `con_${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      const agentId = `agent-${++this.count}`;
      mkdirSync(join(dir, ".config"), { recursive: true });
      mkdirSync(join(dir, schemaName), { recursive: true });
      writeFileSync(join(dir, ".config", "agent.config.json"), "{}");
      writeFileSync(join(dir, schemaName, "agent.sync.yaml"), "layoutVersion: 1\n");
      const createdFiles = [`${schemaName}/agent.sync.yaml`, `${schemaName}/settings.mcs.yml`];
      if (cli) {
        writeFileSync(join(dir, schemaName, "settings.mcs.yml"), `displayName: ${JSON.stringify(name)}\nschemaName: ${JSON.stringify(schemaName)}\naccessControlPolicy: GroupMembership\nauthenticationMode: Integrated\nauthenticationTrigger: Always\nconfiguration:\n  recognizer:\n    kind: CLICopilotRecognizer\n  agentSettings:\n    model:\n      series: Sonnet46\n    instructions:\n      segments:\n        - kind: StaticSegment\n          value: ${JSON.stringify(instructions)}\n  authoringModel: CliCopilot\ntemplate: cliagent-1.0.0\nlanguage: 1033\n`);
      } else {
        writeFileSync(join(dir, schemaName, "settings.mcs.yml"), `displayName: ${JSON.stringify(name)}\nschemaName: ${JSON.stringify(schemaName)}\nconfiguration:\n  recognizer:\n    kind: GenerativeAIRecognizer\ntemplate: default-2.1.0\nlanguage: 1033\n`);
        writeFileSync(join(dir, schemaName, "agent.mcs.yml"), `kind: GptComponentMetadata\ninstructions: ${JSON.stringify(instructions)}\naISettings:\n  model:\n    modelNameHint: GPT5Chat\n`);
        createdFiles.push(`${schemaName}/agent.mcs.yml`);
      }
      this.scaffolded.push(dir);
      if (this.failAfterScaffold) return fail(1, 10001, "The scaffold could not be completed.");
      this.projects.set(dir, { agentId, displayName: name, description: value(args, "--description")!, schemaName, environmentId: this.envId ?? "env-1", deployments: [] });
      return ok({ status: "agent-created", agentId, displayName: name, agentType: "MCSAgent", schemaName, tenantId: "tenant-1", environmentId: this.envId ?? "env-1", projectDirectory: dir, createdFiles, createdFrom: "scaffold", warnings: [] });
    }
    if (a === "agent" && b === "show") {
      if (!entry) return fail(2, 10008, `${project} holds no MCS project.`, { errorKind: "project-not-found" });
      if (entry.deleted) return ok({ projectDirectory: project, agents: [], deployments: [] });
      return ok({ projectDirectory: project, agents: [{ agentId: entry.agentId, displayName: entry.displayName, description: entry.description, mcsSchemaName: entry.schemaName, environmentId: entry.environmentId, agentType: "MCSAgent" }], deployments: entry.deployments });
    }
    if (a === "deployment" && b === "create") {
      if (!entry || entry.deleted) return fail(2, 10008, "no project", { errorKind: "project-not-found" });
      const d: FakeDeployment = { agentId: value(args, "--agent-id")!, deploymentId: `dep-${++this.count}`, deploymentName: value(args, "--deployment-name")!, deploymentType: value(args, "--deployment-type")!, homeEnvironmentId: entry.environmentId, environmentId: entry.environmentId };
      entry.deployments.push(d);
      writeFileSync(join(resolve(project!), ".config", "agent.config.json"), JSON.stringify({ n: this.count }));
      return ok({ status: "deployment-slot-created", agentId: d.agentId, deploymentId: d.deploymentId, deploymentName: d.deploymentName, deploymentType: d.deploymentType, targetEnvironmentId: entry.environmentId });
    }
    if (a === "agent" && b === "deploy") {
      if (!entry || entry.deleted) return fail(2, 10008, "no project", { errorKind: "project-not-found" });
      const d = entry.deployments.find((x) => x.deploymentId === value(args, "--deployment-id"));
      if (!d) return fail(2, 10020, "deployment not found");
      options?.onLine?.("Pushing components", "stderr");
      options?.onLine?.("this stdout line must not be forwarded", "stdout");
      if (this.deployMs) await sleep(this.deployMs);
      const created = !d.mcsAgentId;
      d.mcsAgentId ??= "bot-1";
      d.lastDeployedTime = "2026-12-02T00:00:00Z";
      writeFileSync(join(resolve(project!), ".config", "agent.config.json"), JSON.stringify({ n: ++this.count }));
      const published = args.includes("--publish");
      return ok({ status: "deployment-submitted", agentId: entry.agentId, deploymentId: d.deploymentId, deploymentName: d.deploymentName, action: "push", targetEnvironmentId: d.environmentId, targetMcsAgentId: d.mcsAgentId, targetAgentCreated: created, pushedComponentCount: 3, uploadedFileCount: 1, auxiliaryChangeCount: 0, deployedOn: "2026-12-02T00:00:00Z", published, publishedOn: published ? "2026-12-02T00:00:05Z" : undefined, warnings: ["Heads up. token=supersecret"] });
    }
    if (a === "agent" && b === "delete") {
      if (!entry || entry.deleted) return fail(2, 10008, "no project", { errorKind: "project-not-found" });
      // Like the real CLI: the agent's records go, the local files stay ("Local files were not touched").
      entry.deleted = true;
      entry.deployments = [];
      return ok({ status: "agent-deleted", agentId: entry.agentId, displayName: entry.displayName, warnings: [] });
    }
    if (a === "test" && b === "ask") {
      return run({ stdout: JSON.stringify({ schemaVersion: "1", activities: [{ type: "typing" }, { type: "message", text: "Hello from the agent", from: { role: "bot" } }, { type: "message", text: "echo", from: { role: "user" } }], conversationId: value(args, "--conversation-id") ?? "conv-1", conversationIdSource: "service", status: "completed", success: true, exitCode: 0, queryDelivery: "attempted", partial: false, activityCount: 3 }) });
    }
    return fail(2, 99002, `Unrecognized command or argument '${bare.join(" ")}'.`);
  };
}
