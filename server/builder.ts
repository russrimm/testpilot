import type { IncomingHttpHeaders } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { specialists } from "./agents.js";
import { type AgentFileInfo, type AgentFlavor, readAgentFile, writeInstructions } from "./agentYaml.js";
import { DESCRIPTION_LIMIT, INSTRUCTION_LIMIT, NAME_LIMIT, QUERY_LIMIT, descriptionProblem, hasControl, instructionProblem, nameProblem, queryProblem } from "./builderRules.js";
import { studioGhInstructionsFor } from "./harness.js";
import { type MigrationAssessment, type MigrationRecord, assessStandardAgent } from "./migration.js";
import { ApiError, MsagentNotFoundError, failureFrom, findMsagent, lowerFirst, parseJson, redact, runJson, runMsagent, type Launcher, type Runner } from "./msagent.js";
import { studioInstructionsFor } from "./prompts.js";

/**
 * Copilot Studio agent builder. It drives the msagent CLI (Microsoft.Agents.Hosting.Cli, preview) so an agent can be created as
 * local files, edited, deployed as a draft, published and tested without leaving the app. Nothing here talks to Copilot Studio
 * directly: every cloud effect is a CLI command run as the signed-in operator, and every command that changes the cloud is an
 * explicit, separately confirmed request.
 */

export const INSTALL_COMMAND = "dotnet tool install --global Microsoft.Agents.Hosting.Cli --prerelease";
export const UPDATE_COMMAND = "dotnet tool update --global Microsoft.Agents.Hosting.Cli --prerelease";

const DEFAULT_DEPLOYMENT = "develop";

const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const DEPLOYMENT_NAME_RE = /^[A-Za-z0-9_-]{4,42}$/;
const REF_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ENV_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONVERSATION_RE = /^[A-Za-z0-9._:|=@-]{1,256}$/;
const VIEWABLE = new Set([".yml", ".yaml", ".md", ".json", ".txt"]);
const HIDDEN_DIRS = new Set([".mcs", ".config", ".git", "node_modules"]);
/** Generated state is hidden whatever the spelling: Windows and macOS file systems ignore case. */
const isHidden = (name: string) => HIDDEN_DIRS.has(name.toLowerCase());

export interface DeploymentInfo {
  id: string;
  name: string;
  type: string;
  environmentId?: string;
  /** The Copilot Studio agent this deployment targets; absent until the first deploy. */
  mcsAgentId?: string;
  lastDeployedOn?: string;
}

export interface DeployResult {
  deployment: string;
  environmentId?: string;
  action?: string;
  mcsAgentId?: string;
  created: boolean;
  pushed: number;
  files: number;
  published: boolean;
  publishedOn?: string;
  deployedOn?: string;
  warnings: string[];
}

export interface DeployRecord {
  at: string;
  deployment: string;
  published: boolean;
  warnings: string[];
}

export interface ProjectSummary {
  id: string;
  name?: string;
  description?: string;
  schemaName?: string;
  flavor?: AgentFlavor;
  agentId?: string;
  environmentId?: string;
  deployments: DeploymentInfo[];
  lastDeploy?: DeployRecord;
  /** Set on an agent created by upgrading a Standard harness agent. */
  migratedFrom?: { id: string; name: string; at: string };
  /** Why the CLI could not read this project, when it could not. */
  error?: string;
  /** True when the folder is a valid project whose agent records were removed (for example after the agent was deleted). */
  orphaned?: boolean;
}

export interface FileInfo {
  path: string;
  size: number;
}

export interface ProjectDetail extends ProjectSummary {
  dir: string;
  files: FileInfo[];
  instructions?: AgentFileInfo & { file: string };
  model?: string;
  warnings?: string[];
  /** The report of the upgrade that created this agent. */
  migration?: MigrationRecord;
}

export interface MigrationResult extends ProjectDetail {
  migration: MigrationRecord;
}

export interface MigrateInput {
  name?: string;
  description?: string;
  instructions?: string;
  /** Required when the agent uses a feature the Copilot harness cannot replace. */
  acceptBlockers?: boolean;
}

export interface EnvironmentInfo {
  id: string;
  name: string;
  tenantId?: string;
  active: boolean;
}

export interface SignInState {
  running: boolean;
  startedAt?: number;
  finishedAt?: number;
  ok?: boolean;
  error?: string;
  lines: string[];
}

export interface BuilderStatus {
  cli: { installed: boolean; version?: string; path?: string; source?: string; error?: string };
  auth: { state: "signed-in" | "signed-out" | "stale" | "unknown"; account?: string; tenantId?: string; cloud?: string; error?: string };
  environment: { id: string; name?: string } | null;
  signIn: SignInState;
  workspace: { root: string };
  install: { command: string; update: string };
  checkedAt: string;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  /** What the template does not include, shown beside the picker. */
  note?: string;
  instructions: Record<AgentFlavor, string>;
}

export interface TestResult {
  conversationId?: string;
  messages: string[];
  status: string;
  success: boolean;
  queryDelivery?: string;
  partial: boolean;
  error?: string;
  remediation?: string;
  activityCount: number;
  raw: unknown[];
  rawTruncated: boolean;
}

export interface RemoveResult {
  cloudDeleted: boolean;
  filesRemoved: boolean;
  warnings: string[];
}

export interface CreateInput {
  name: string;
  description: string;
  instructions: string;
  flavor: AgentFlavor;
  template?: string;
}

interface Sidecar {
  version: 1;
  flavor?: AgentFlavor;
  template?: string;
  createdAt?: string;
  lastDeploy?: DeployRecord;
  migration?: MigrationRecord;
}

const bad = (message: string, status = 400) => new ApiError(message, status);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? lowerFirst(v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Throws a 400 carrying the rule's reason when a field is rejected; otherwise returns the value to use. */
function accept(problem: string | undefined, value: string): string {
  if (problem) throw bad(problem);
  return value;
}
export const validateName = (value: string) => accept(nameProblem(value), value.trim());
export const validateDescription = (value: string) => accept(descriptionProblem(value), value.trim());
export const validateInstructions = (value: string) => accept(instructionProblem(value), value);

/** A folder name for a new agent: lowercase letters, digits and dashes derived from its name. */
export function slugFor(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "agent";
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * Why a request must not reach the builder, or undefined when it may. The builder runs a local CLI as the signed-in operator,
 * so it only answers requests addressed to localhost (blocks DNS rebinding) that a page of this app made. A browser marks every
 * request with Sec-Fetch-Site; anything but same-origin (or a direct navigation) is another page, including one on a different
 * localhost port. Clients that send no such header (curl, tests) are not a cross-site risk and are allowed.
 */
export function requestProblem(headers: IncomingHttpHeaders): string | undefined {
  if (!LOOPBACK.test(headers.host ?? "")) return "The builder only answers requests addressed to localhost.";
  const site = headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return "Requests from other pages are not allowed.";
  if (headers.origin !== undefined) {
    try {
      const origin = new URL(headers.origin);
      if (!["http:", "https:"].includes(origin.protocol) || !LOOPBACK.test(origin.host)) return "Requests from other sites are not allowed.";
    } catch {
      return "Requests from other sites are not allowed.";
    }
  }
  return undefined;
}

/**
 * Writes must send JSON. A page on another origin cannot send a JSON body without a preflight request, and this server never
 * answers preflights, so a "simple" cross-origin POST (text/plain, form data, no body) can never trigger an action.
 */
export function contentTypeProblem(method: string, headers: IncomingHttpHeaders): string | undefined {
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) return undefined;
  return /^application\/json\b/i.test(headers["content-type"] ?? "") ? undefined : "Send the request body as JSON (Content-Type: application/json).";
}

const STARTER_INSTRUCTIONS =
  "You are a helpful assistant. Answer clearly and concisely, ask one clarifying question when a request is ambiguous, and say plainly when you do not know something instead of guessing.";

/** Starting points: a blank agent, or one of this app's specialists (instructions only; its live-data tools are not attached). */
export function builderTemplates(): Template[] {
  return [
    { id: "blank", name: "Blank agent", description: "Write your own instructions.", instructions: { cli: STARTER_INSTRUCTIONS, classic: STARTER_INSTRUCTIONS } },
    ...specialists.map((a) => ({
      id: a.id,
      name: a.name,
      description: a.description,
      note: "Instructions only: this app's live-data tools are not attached to a new agent, so it relies on web search or knowledge sources.",
      instructions: { cli: studioGhInstructionsFor(a.id), classic: studioInstructionsFor(a) } satisfies Record<AgentFlavor, string>,
    })),
  ];
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export interface BuilderOptions {
  /** Where agent projects live; each is one folder. */
  root: string;
  run?: Runner;
  locate?: () => Launcher | undefined;
  /** Deletes a project folder. Replaceable so tests can simulate a locked folder. */
  removeTree?: (path: string) => Promise<void>;
}

export class BuilderService {
  readonly root: string;
  private readonly run: Runner;
  private readonly locate: () => Launcher | undefined;
  // Windows reports EBUSY or EPERM while an editor or a scanner still holds a file, so retry briefly.
  private readonly removeTree: (path: string) => Promise<void>;
  private readonly busy = new Map<string, string>();
  private readonly summaries = new Map<string, { stamp: string; value: ProjectSummary }>();
  private version?: string;
  private statusCache?: { at: number; value: BuilderStatus };
  private statusInflight?: Promise<BuilderStatus>;
  private envCache?: { at: number; value: EnvironmentInfo[] };
  private signInState: SignInState = { running: false, lines: [] };
  private signInAbort?: AbortController;

  constructor(options: BuilderOptions) {
    this.root = resolve(options.root);
    this.run = options.run ?? runMsagent;
    this.locate = options.locate ?? (() => findMsagent());
    this.removeTree = options.removeTree ?? ((path) => rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }));
  }

  dispose() {
    this.signInAbort?.abort();
  }

  // ---------------------------------------------------------------- setup

  signInSnapshot(): SignInState {
    return { ...this.signInState, lines: [...this.signInState.lines] };
  }

  private invalidate() {
    this.statusCache = undefined;
    this.envCache = undefined;
  }

  async status(force = false): Promise<BuilderStatus> {
    const fresh = this.statusCache && Date.now() - this.statusCache.at < 15_000;
    if ((!force && fresh) || this.signInState.running) {
      if (this.statusCache) return { ...this.statusCache.value, signIn: this.signInSnapshot() };
    }
    this.statusInflight ??= this.readStatus().finally(() => (this.statusInflight = undefined));
    return this.statusInflight;
  }

  private async readStatus(): Promise<BuilderStatus> {
    const base = {
      signIn: this.signInSnapshot(),
      workspace: { root: this.root },
      install: { command: INSTALL_COMMAND, update: UPDATE_COMMAND },
      checkedAt: new Date().toISOString(),
    };
    const launcher = this.locate();
    if (!launcher) {
      return { ...base, cli: { installed: false, error: new MsagentNotFoundError().message }, auth: { state: "unknown" }, environment: null };
    }

    const cli: BuilderStatus["cli"] = { installed: true, path: launcher.path, source: launcher.source };
    const [version, auth] = await Promise.all([this.readVersion(), this.readAuth()]);
    if (version.error) cli.error = version.error;
    else cli.version = version.value;

    const value: BuilderStatus = {
      ...base,
      cli,
      auth: auth.auth,
      environment: auth.environment,
    };
    this.statusCache = { at: Date.now(), value };
    return value;
  }

  private async readVersion(): Promise<{ value?: string; error?: string }> {
    if (this.version) return { value: this.version };
    try {
      const result = await this.run(["--version"], { timeoutMs: 30_000 });
      const line = redact(result.stdout).split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (result.exitCode !== 0 || !line) throw failureFrom(result, undefined, "msagent --version");
      this.version = line;
      return { value: line };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  private async readAuth(): Promise<{ auth: BuilderStatus["auth"]; environment: BuilderStatus["environment"] }> {
    try {
      const doc = await runJson(this.run, ["auth", "status", "--non-interactive"], "msagent auth status", { timeoutMs: 45_000 });
      const state = doc.status === "signed-in" || doc.status === "signed-out" || doc.status === "stale" ? doc.status : "unknown";
      const envId = s(doc.environmentId);
      return {
        auth: { state, account: s(doc.account), tenantId: s(doc.tenantId), cloud: s(doc.cloud) },
        environment: envId ? { id: envId, name: s(doc.environmentDisplayName) } : null,
      };
    } catch (e) {
      return { auth: { state: "unknown", error: (e as Error).message }, environment: null };
    }
  }

  /** Starts an interactive sign-in (the CLI opens the browser or broker) and returns at once; callers poll status(). */
  startSignIn(options: { deviceCode?: boolean; profileName?: string } = {}): SignInState {
    if (this.signInState.running) return this.signInSnapshot();
    const name = options.profileName?.trim();
    if (name && (name.length > 30 || hasControl(name, false))) throw bad("Profile names are 1 to 30 characters without control characters.");
    const args = ["auth", "create", ...(name ? [`--name=${name}`] : []), ...(options.deviceCode ? ["--deviceCode"] : [])];
    const ac = new AbortController();
    this.signInAbort = ac;
    this.signInState = { running: true, startedAt: Date.now(), lines: [] };
    const state = this.signInState;
    void this.run(args, {
      timeoutMs: 5 * 60_000,
      signal: ac.signal,
      onLine: (line) => {
        state.lines.push(redact(line).slice(0, 300));
        if (state.lines.length > 40) state.lines.shift();
      },
    })
      .then((result) => {
        state.ok = result.exitCode === 0 && !result.timedOut && !result.aborted;
        if (!state.ok) state.error = result.timedOut ? "Sign-in timed out after 5 minutes. Try again." : result.aborted ? "Sign-in was canceled." : failureFrom(result, parseJson(result.stdout), "Sign-in").message;
      })
      .catch((e: Error) => {
        state.ok = false;
        state.error = e.message;
      })
      .finally(() => {
        state.running = false;
        state.finishedAt = Date.now();
        this.signInAbort = undefined;
        this.invalidate();
      });
    return this.signInSnapshot();
  }

  cancelSignIn() {
    this.signInAbort?.abort();
  }

  async environments(force = false): Promise<EnvironmentInfo[]> {
    if (!force && this.envCache && Date.now() - this.envCache.at < 30_000) return this.envCache.value;
    const doc = await runJson(this.run, ["env", "list", "--non-interactive"], "msagent env list", { timeoutMs: 60_000 });
    const value = arr(doc.environments)
      .map(obj)
      .flatMap((e) => {
        const id = s(e.environmentId);
        return id ? [{ id, name: s(e.displayName) ?? id, tenantId: s(e.tenantId), active: e.isActive === true }] : [];
      });
    this.envCache = { at: Date.now(), value };
    return value;
  }

  async selectEnvironment(id: string) {
    if (!ENV_ID_RE.test(id)) throw bad("That is not a valid environment ID.");
    await runJson(this.run, ["env", "select", id, "--non-interactive"], "msagent env select", { timeoutMs: 60_000 });
    this.invalidate();
  }

  // ------------------------------------------------------------- projects

  private dirOf(id: string): string {
    if (!ID_RE.test(id)) throw bad("Unknown agent project.", 404);
    const dir = resolve(this.root, id);
    if (relative(this.root, dir).startsWith("..") || !existsSync(join(dir, ".config", "agent.config.json"))) throw bad("Unknown agent project.", 404);
    return dir;
  }

  private statePath(id: string) {
    return join(this.root, ".state", `${id}.json`);
  }

  private async readSidecar(id: string): Promise<Sidecar> {
    try {
      return { version: 1, ...(JSON.parse(await readFile(this.statePath(id), "utf8")) as Partial<Sidecar>) };
    } catch {
      return { version: 1 };
    }
  }

  private async writeSidecar(id: string, patch: Partial<Sidecar>) {
    const next = { ...(await this.readSidecar(id)), ...patch };
    await mkdir(join(this.root, ".state"), { recursive: true });
    await writeFile(this.statePath(id), JSON.stringify(next, null, 2));
  }

  private async stamp(id: string, dir: string): Promise<string> {
    const mtime = async (p: string) => {
      try {
        return (await stat(p)).mtimeMs;
      } catch {
        return 0;
      }
    };
    return `${await mtime(join(dir, ".config", "agent.config.json"))}:${await mtime(this.statePath(id))}`;
  }

  /** One agent project as the CLI reports it from its local records (no network and no sign-in needed). */
  private async summarize(id: string): Promise<ProjectSummary> {
    const dir = this.dirOf(id);
    const stamp = await this.stamp(id, dir);
    const cached = this.summaries.get(id);
    if (cached?.stamp === stamp) return cached.value;
    try {
      const doc = await runJson(this.run, ["agent", "show", "--project", dir, "--non-interactive"], "msagent agent show", { cwd: dir, timeoutMs: 30_000 });
      const agent = obj(arr(doc.agents)[0]);
      const agentId = s(agent.agentId);
      // The CLI removes an agent's records when the agent is deleted but leaves the files. Report that plainly instead of
      // showing a project that can never be deployed and has no name to confirm a removal with.
      if (!agentId) {
        return { id, deployments: [], orphaned: true, error: "No agent is registered in this folder. Its records were removed, for example after the agent was deleted in Copilot Studio. The files are still here." };
      }
      const sidecar = await this.readSidecar(id);
      const deployments: DeploymentInfo[] = arr(doc.deployments)
        .map(obj)
        .filter((d) => !agentId || !s(d.agentId) || d.agentId === agentId)
        .flatMap((d) => {
          const depId = s(d.deploymentId);
          const name = s(d.deploymentName);
          if (!depId || !name) return [];
          return [{ id: depId, name, type: s(d.deploymentType) ?? "dev", environmentId: s(d.environmentId) ?? s(d.homeEnvironmentId), mcsAgentId: s(d.mcsAgentId), lastDeployedOn: s(d.lastDeployedTime) }];
        });
      const value: ProjectSummary = {
        id,
        name: s(agent.displayName),
        description: s(agent.description),
        schemaName: s(agent.mcsSchemaName),
        flavor: sidecar.flavor,
        agentId,
        environmentId: s(agent.environmentId),
        deployments,
        lastDeploy: sidecar.lastDeploy,
        migratedFrom: sidecar.migration && { id: sidecar.migration.sourceId, name: sidecar.migration.sourceName, at: sidecar.migration.at },
      };
      this.summaries.set(id, { stamp, value });
      return value;
    } catch (e) {
      if (e instanceof MsagentNotFoundError) throw e;
      return { id, deployments: [], error: (e as Error).message };
    }
  }

  async list(): Promise<ProjectSummary[]> {
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    const names = entries.filter((e) => e.isDirectory() && ID_RE.test(e.name) && existsSync(join(this.root, e.name, ".config", "agent.config.json"))).map((e) => e.name);
    return mapLimit(names.sort(), 3, (id) => this.summarize(id));
  }

  private async walk(dir: string): Promise<FileInfo[]> {
    const out: FileInfo[] = [];
    const visit = async (current: string, depth: number) => {
      if (depth > 4 || out.length >= 300) return;
      for (const e of await readdir(current, { withFileTypes: true })) {
        if (isHidden(e.name)) continue;
        const full = join(current, e.name);
        if (e.isDirectory()) await visit(full, depth + 1);
        else if (e.isFile()) out.push({ path: relative(dir, full).split(sep).join("/"), size: (await stat(full)).size });
      }
    };
    await visit(dir, 0);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  private async findInstructions(dir: string, files: FileInfo[]): Promise<ProjectDetail["instructions"]> {
    const found: NonNullable<ProjectDetail["instructions"]>[] = [];
    for (const f of files) {
      if (!/(^|\/)(settings|agent)\.mcs\.yml$/i.test(f.path) || f.size > 512_000) continue;
      const info = readAgentFile(f.path, await readFile(join(dir, ...f.path.split("/")), "utf8"));
      if (info) found.push({ ...info, file: f.path });
    }
    if (found.length <= 1) return found[0];
    const first = found.sort((a, b) => a.file.split("/").length - b.file.split("/").length)[0];
    return { ...first, editable: false, reason: `This project holds ${found.length} agent definitions. Edit ${first.file} and the others directly.` };
  }

  async detail(id: string): Promise<ProjectDetail> {
    const summary = await this.summarize(id);
    const dir = this.dirOf(id);
    const files = await this.walk(dir);
    const instructions = await this.findInstructions(dir, files);
    return { ...summary, flavor: summary.flavor ?? instructions?.flavor, dir, files, instructions, model: instructions?.model, migration: (await this.readSidecar(id)).migration };
  }

  private async exclusive<T>(id: string, label: string, fn: () => Promise<T>): Promise<T> {
    const current = this.busy.get(id);
    if (current) throw bad(`This agent is busy (${current}). Wait for it to finish.`, 409);
    this.busy.set(id, label);
    try {
      return await fn();
    } finally {
      this.busy.delete(id);
    }
  }

  /** Throws the HTTP error a deploy would hit (unknown project, busy) so a route can answer before it opens a stream. */
  assertIdle(id: string) {
    this.dirOf(id);
    const current = this.busy.get(id);
    if (current) throw bad(`This agent is busy (${current}). Wait for it to finish.`, 409);
  }

  async create(input: CreateInput): Promise<ProjectDetail> {
    return this.createProject(input, {});
  }

  private async createProject(input: CreateInput, extra: Partial<Sidecar>): Promise<ProjectDetail> {
    const name = validateName(input.name);
    const description = validateDescription(input.description);
    const instructions = validateInstructions(input.instructions);
    if (input.flavor !== "cli" && input.flavor !== "classic") throw bad("Choose an agent type.");
    if (input.template && !builderTemplates().some((t) => t.id === input.template)) throw bad("Unknown template.");

    await mkdir(this.root, { recursive: true });
    const base = slugFor(name);
    let id = base;
    for (let n = 2; existsSync(join(this.root, id)); n++) id = `${base.slice(0, 36)}-${n}`;
    const dir = join(this.root, id);

    return this.exclusive(id, "creating", async () => {
      let created: Record<string, unknown>;
      try {
        // The `=` form keeps free text from ever being read as a separate option, whatever it starts with.
        created = await runJson(
          this.run,
          ["agent", "create", "--agent-type", "MCSAgent", "--mcs-agent-type", input.flavor === "cli" ? "CLI" : "Classic", `--agent-name=${name}`, `--description=${description}`, `--initial-prompt=${instructions}`, "--project", dir, "--non-interactive"],
          "msagent agent create",
          { cwd: this.root, timeoutMs: 120_000 },
        );
      } catch (e) {
        // The folder is new and ours; a failed scaffold must not leave a half-registered project behind.
        await rm(dir, { recursive: true, force: true });
        throw e;
      }
      await this.writeSidecar(id, { flavor: input.flavor, template: input.template, createdAt: new Date().toISOString(), ...extra });
      const warnings = arr(created.warnings).filter((w): w is string => typeof w === "string").map(redact);
      const agentId = s(created.agentId);
      if (agentId) {
        try {
          await this.createDeployment(dir, agentId, DEFAULT_DEPLOYMENT);
        } catch (e) {
          warnings.push(`The local deployment record "${DEFAULT_DEPLOYMENT}" was not created (${(e as Error).message}). Deploying will try again.`);
        }
      }
      this.summaries.delete(id);
      return { ...(await this.detail(id)), warnings };
    });
  }

  /** A deployment record is local until the first deploy: it names a target, it does not create anything in Copilot Studio. */
  private async createDeployment(dir: string, agentId: string, name: string) {
    if (!DEPLOYMENT_NAME_RE.test(name) || !REF_RE.test(agentId)) throw bad("Invalid deployment name or agent ID.");
    await runJson(this.run, ["deployment", "create", "--project", dir, "--agent-id", agentId, "--deployment-type", "dev", "--deployment-name", name, "--non-interactive"], "msagent deployment create", { cwd: dir, timeoutMs: 60_000 });
  }

  async readFileIn(id: string, path: string): Promise<{ path: string; content: string; truncated: boolean }> {
    const dir = this.dirOf(id);
    const parts = path.split(/[\\/]/);
    if (!path || path.length > 300 || path.includes("\0") || isAbsolute(path) || parts.some((p) => !p || p === "." || p === "..")) throw bad("Invalid file path.");
    if (parts.some(isHidden)) throw bad("That folder holds generated state and is not shown.", 403);
    if (!VIEWABLE.has(extname(path).toLowerCase())) throw bad("Only text definition files can be viewed.", 415);
    const full = resolve(dir, ...parts);
    let real: string;
    try {
      real = await realpath(full);
    } catch {
      throw bad("File not found.", 404);
    }
    const realDir = await realpath(dir);
    if (!real.startsWith(realDir + sep)) throw bad("Invalid file path.");
    // Checked again on the resolved path, so a link or an unusual spelling cannot reach generated state.
    if (relative(realDir, real).split(sep).some(isHidden)) throw bad("That folder holds generated state and is not shown.", 403);
    const info = await stat(real);
    if (!info.isFile()) throw bad("File not found.", 404);
    const text = await readFile(real, "utf8");
    const limit = 200_000;
    return { path: parts.join("/"), content: text.slice(0, limit), truncated: text.length > limit };
  }

  async saveInstructions(id: string, text: string): Promise<ProjectDetail> {
    validateInstructions(text);
    return this.exclusive(id, "saving instructions", async () => {
      const current = await this.detail(id);
      const target = current.instructions;
      if (!target) throw bad("This project has no instructions file the editor understands.", 409);
      if (!target.editable) throw bad(target.reason ?? "These instructions cannot be edited here.", 409);
      const file = join(this.dirOf(id), ...target.file.split("/"));
      const next = writeInstructions(target.file, await readFile(file, "utf8"), text);
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, next);
      await rename(temp, file);
      this.summaries.delete(id);
      return this.detail(id);
    });
  }

  private async sourceFiles(dir: string): Promise<{ path: string; text: string }[]> {
    const files = (await this.walk(dir)).filter((f) => /\.mcs\.ya?ml$/i.test(f.path) && f.size <= 512_000);
    return Promise.all(files.map(async (f) => ({ path: f.path, text: await readFile(join(dir, ...f.path.split("/")), "utf8") })));
  }

  private async standardSource(id: string): Promise<{ detail: ProjectDetail; assessment: MigrationAssessment }> {
    const detail = await this.detail(id);
    if (detail.error || !detail.name) throw bad(detail.error ?? "This project has no registered agent to upgrade.", 409);
    if (detail.flavor !== "classic") throw bad("Only Standard harness agents can be upgraded to the Microsoft Copilot harness.", 409);
    const assessment = assessStandardAgent({ name: detail.name, description: detail.description, files: await this.sourceFiles(detail.dir) });
    return { detail, assessment };
  }

  /** What an upgrade to the Microsoft Copilot harness would carry over, and what needs rebuilding. Reads local files only. */
  async assessMigration(id: string): Promise<MigrationAssessment> {
    return (await this.standardSource(id)).assessment;
  }

  /**
   * Creates an upgraded COPY of a Standard harness agent as a new local Copilot harness project. The source is never changed.
   * Instructions and the description carry over; everything else is reported (and saved with the new project) for the maker to
   * rebuild. Like any new project it is local only until it is deployed.
   */
  async migrate(id: string, input: MigrateInput): Promise<MigrationResult> {
    return this.exclusive(id, "upgrading", async () => {
      const { detail, assessment } = await this.standardSource(id);
      if (assessment.blockers.length && input.acceptBlockers !== true) {
        throw bad(`This agent uses features the Copilot harness cannot replace yet. Review them and confirm to upgrade anyway. ${assessment.blockers.join(" ")}`, 409);
      }
      const instructions = input.instructions ?? assessment.instructions;
      const edited = instructions !== assessment.instructions;
      const record: MigrationRecord = {
        sourceId: id,
        sourceName: detail.name!,
        at: new Date().toISOString(),
        blockersAccepted: assessment.blockers.length > 0,
        blockers: assessment.blockers,
        starterPrompts: assessment.starterPrompts,
        items: assessment.items.map((i) => (i.area === "Instructions" && edited ? { ...i, status: "migrated", detail: "Carried over with your edits." } : i)),
      };
      const created = await this.createProject(
        {
          name: input.name ?? assessment.suggestedName,
          description: input.description ?? (assessment.description || `Upgraded from the Standard agent ${detail.name}.`),
          instructions,
          flavor: "cli",
        },
        { migration: record },
      );
      return { ...created, migration: record };
    });
  }

  private pick(summary: ProjectSummary, wanted?: string): DeploymentInfo {
    if (wanted !== undefined && !DEPLOYMENT_NAME_RE.test(wanted)) throw bad("Invalid deployment name.");
    const match = wanted ? summary.deployments.find((d) => d.name === wanted) : summary.deployments.length === 1 ? summary.deployments[0] : undefined;
    if (!match) throw bad(wanted ? `This agent has no deployment named ${wanted}.` : "Choose which deployment to use.", 409);
    if (!REF_RE.test(match.id)) throw bad("The deployment record has an unexpected ID.", 409);
    return match;
  }

  /**
   * Uploads the project to its deployment as a draft, and publishes only when the caller confirmed it. Never overwrites
   * changes made in Copilot Studio (no --overwrite): the CLI refuses on drift and says why.
   */
  async deploy(id: string, input: { deployment?: string; publish?: boolean; confirmPublish?: boolean }, log: (line: string) => void = () => {}): Promise<DeployResult> {
    const publish = input.publish === true;
    if (publish && input.confirmPublish !== true) throw bad("Publishing makes the agent available to its users and needs explicit confirmation.");
    return this.exclusive(id, publish ? "publishing" : "deploying", async () => {
      const dir = this.dirOf(id);
      let summary = await this.summarize(id);
      if (summary.error) throw bad(summary.error, 409);
      const agentId = summary.agentId;
      if (!agentId || !REF_RE.test(agentId)) throw bad("This project has no registered agent.", 409);
      if (!summary.deployments.length) {
        log(`Creating the local deployment record "${DEFAULT_DEPLOYMENT}"…`);
        await this.createDeployment(dir, agentId, DEFAULT_DEPLOYMENT);
        this.summaries.delete(id);
        summary = await this.summarize(id);
      }
      const target = this.pick(summary, input.deployment);
      log(publish ? `Uploading ${summary.name ?? id} to ${target.name} and publishing it…` : `Uploading ${summary.name ?? id} to ${target.name} as a draft…`);

      const doc = await runJson(
        this.run,
        ["agent", "deploy", "--project", dir, "--agent-id", agentId, "--deployment-id", target.id, ...(publish ? ["--publish"] : []), "--non-interactive"],
        "msagent agent deploy",
        { cwd: dir, timeoutMs: 10 * 60_000, onLine: (line, stream) => stream === "stderr" && log(redact(line)) },
      );
      const result: DeployResult = {
        deployment: target.name,
        environmentId: s(doc.targetEnvironmentId),
        action: s(doc.action),
        mcsAgentId: s(doc.targetMcsAgentId),
        created: doc.targetAgentCreated === true,
        pushed: (typeof doc.pushedComponentCount === "number" ? doc.pushedComponentCount : 0) + (typeof doc.auxiliaryChangeCount === "number" ? doc.auxiliaryChangeCount : 0),
        files: typeof doc.uploadedFileCount === "number" ? doc.uploadedFileCount : 0,
        published: doc.published === true,
        publishedOn: s(doc.publishedOn),
        deployedOn: s(doc.deployedOn),
        warnings: arr(doc.warnings).filter((w): w is string => typeof w === "string").map(redact),
      };
      await this.writeSidecar(id, { lastDeploy: { at: new Date().toISOString(), deployment: target.name, published: result.published, warnings: result.warnings } });
      this.summaries.delete(id);
      return result;
    });
  }

  /** Sends one message to the published agent. This is a live request: it can consume Copilot Credits and run the agent's actions. */
  async test(id: string, input: { query: string; conversationId?: string; deployment?: string }): Promise<TestResult> {
    const query = input.query;
    accept(queryProblem(query), query);
    if (input.conversationId !== undefined && !CONVERSATION_RE.test(input.conversationId)) throw bad("Invalid conversation ID.");

    return this.exclusive(id, "testing", async () => {
      const dir = this.dirOf(id);
      const summary = await this.summarize(id);
      if (!summary.agentId || !REF_RE.test(summary.agentId)) throw bad("This project has no registered agent.", 409);
      const target = this.pick(summary, input.deployment);
      if (!target.mcsAgentId) throw bad("Deploy and publish this agent before testing it.", 409);

      const result = await this.run(
        ["test", "ask", "--project", dir, "--agent-id", summary.agentId, "--deployment-id", target.id, `--query=${query}`, ...(input.conversationId ? [`--conversation-id=${input.conversationId}`] : []), "--json", "--non-interactive"],
        { cwd: dir, timeoutMs: 150_000 },
      );
      const doc = parseJson(result.stdout);
      if (!doc || result.timedOut || result.truncated) throw failureFrom(result, doc, "msagent test ask");
      const activities = arr(doc.activities);
      const messages = activities.map(obj).flatMap((a) => (a.type === "message" && s(a.text) && obj(a.from).role !== "user" ? [redact(a.text as string)] : []));
      const raw = JSON.stringify(activities).length > 200_000 ? [] : activities;
      return {
        conversationId: s(doc.conversationId),
        messages,
        status: s(doc.status) ?? "unknown",
        success: doc.success === true,
        queryDelivery: s(doc.queryDelivery),
        partial: doc.partial === true,
        error: s(doc.errorMessage) && redact(s(doc.errorMessage)!),
        remediation: s(doc.remediation) && redact(s(doc.remediation)!),
        activityCount: activities.length,
        raw,
        rawTruncated: raw.length === 0 && activities.length > 0,
      };
    });
  }

  /**
   * Removes the agent from Copilot Studio (cloud), its local files, or both. The caller must type the agent's name (the folder's
   * ID when the project no longer has a registered agent). Deleting the cloud agent needs a deployed agent to delete, and never
   * uses --all-resources, so connectors and flows other agents may share are left alone. The CLI also drops the project's local
   * records, which is why a folder whose cloud copy was deleted can be left with no agent (shown as orphaned) until removed.
   */
  async remove(id: string, input: { confirmName: string; cloud?: boolean; files?: boolean }): Promise<RemoveResult> {
    if (!input.cloud && !input.files) throw bad("Choose what to remove.");
    return this.exclusive(id, "removing", async () => {
      const dir = this.dirOf(id);
      const summary = await this.summarize(id);
      if (input.confirmName.trim() !== (summary.name ?? id)) throw bad(summary.name ? "Type the agent's name exactly to confirm." : "Type the folder name exactly to confirm.");
      const warnings: string[] = [];
      let cloudDeleted = false;
      if (input.cloud) {
        const agentId = summary.agentId;
        if (!agentId || !REF_RE.test(agentId)) throw bad("This project has no registered agent.", 409);
        if (summary.deployments.length > 1) throw bad("This agent has several deployments. Use the msagent CLI to choose which cloud copy to delete.", 409);
        const target = summary.deployments[0];
        // Without a deployed agent the CLI would look the cloud copy up by schema name, which can match an unrelated agent.
        if (!target?.mcsAgentId || !REF_RE.test(target.id)) throw bad("This agent was never deployed, so there is nothing to delete in Copilot Studio.", 409);
        const doc = await runJson(this.run, ["agent", "delete", "--project", dir, "--agent-id", agentId, "--deployment-id", target.id, "--non-interactive"], "msagent agent delete", { cwd: dir, timeoutMs: 5 * 60_000 });
        if (doc.status !== "agent-deleted") throw bad(`The agent was not deleted (${s(doc.status) ?? "unknown status"}).`, 409);
        cloudDeleted = true;
        warnings.push(...arr(doc.warnings).filter((w): w is string => typeof w === "string").map(redact));
      }
      let filesRemoved = false;
      if (input.files) {
        if (relative(this.root, dir).startsWith("..") || resolve(dir) === this.root) throw bad("Refusing to remove files outside the builder folder.");
        try {
          await this.removeTree(dir);
          await rm(this.statePath(id), { force: true });
          filesRemoved = true;
        } catch (e) {
          const reason = `The local folder could not be removed (${redact((e as Error).message)}). Close anything that is using it, then remove it again.`;
          // After a cloud deletion the outcome is already partly done: report it rather than failing the whole request.
          if (!cloudDeleted) throw new ApiError(reason, 500);
          warnings.push(`The agent was deleted in Copilot Studio. ${reason}`);
        }
      }
      this.summaries.delete(id);
      return { cloudDeleted, filesRemoved, warnings };
    });
  }
}

// ------------------------------------------------------------------ HTTP

const body = (req: FastifyRequest): Record<string, unknown> => obj(req.body);

function text(b: Record<string, unknown>, key: string, required = true): string {
  const v = b[key];
  if (v === undefined && !required) return "";
  if (typeof v !== "string") throw bad(`${key} is required.`);
  return v;
}

const optionalText = (b: Record<string, unknown>, key: string) => (b[key] === undefined || b[key] === null || b[key] === "" ? undefined : text(b, key));

function send(reply: FastifyReply, error: unknown, log: FastifyRequest["log"]) {
  if (error instanceof ApiError) {
    const { remediation, errorKind, errorCode } = error.detail;
    return reply.code(error.status).send({ error: error.message, ...(remediation && { remediation }), ...(errorKind && { errorKind }), ...(errorCode && { errorCode }), ...(error.status === 401 && { code: "sign-in-required" }) });
  }
  if (error instanceof MsagentNotFoundError) return reply.code(424).send({ error: error.message, code: "cli-missing" });
  log.error(error);
  return reply.code(500).send({ error: "The builder hit an unexpected error. Check the server log." });
}

/** Registers the builder API under /api/builder. Every route is guarded against requests from other sites. */
export async function registerBuilderRoutes(app: FastifyInstance, service: BuilderService) {
  await app.register(
    async (scope) => {
      scope.addHook("onRequest", async (req, reply) => {
        const problem = requestProblem(req.headers);
        if (problem) return reply.code(403).send({ error: problem });
        const type = contentTypeProblem(req.method, req.headers);
        if (type) return reply.code(415).send({ error: type });
      });

      const handle =
        <R extends FastifyRequest>(fn: (req: R, reply: FastifyReply) => Promise<unknown>) =>
        async (req: R, reply: FastifyReply) => {
          try {
            return await fn(req, reply);
          } catch (e) {
            return send(reply, e, req.log);
          }
        };

      scope.get("/status", handle(async (req) => service.status((req.query as { refresh?: string }).refresh === "1")));
      scope.post("/signin", handle(async (req) => service.startSignIn({ deviceCode: body(req).deviceCode === true, profileName: optionalText(body(req), "profileName") })));
      scope.post("/signin/cancel", handle(async () => (service.cancelSignIn(), service.signInSnapshot())));
      scope.get("/environments", handle(async (req) => ({ environments: await service.environments((req.query as { refresh?: string }).refresh === "1") })));
      scope.post("/environments/select", handle(async (req) => (await service.selectEnvironment(text(body(req), "environmentId")), service.status(true))));
      scope.get("/templates", handle(async () => ({ templates: builderTemplates(), limits: { name: NAME_LIMIT, description: DESCRIPTION_LIMIT, instructions: INSTRUCTION_LIMIT, query: QUERY_LIMIT } })));

      scope.get("/projects", handle(async () => ({ projects: await service.list() })));
      scope.post("/projects", handle(async (req, reply) => {
        const b = body(req);
        const flavor = b.flavor === "classic" ? "classic" : b.flavor === "cli" ? "cli" : undefined;
        if (!flavor) throw bad("Choose an agent type.");
        return reply.code(201).send(await service.create({ name: text(b, "name"), description: text(b, "description"), instructions: text(b, "instructions"), flavor, template: optionalText(b, "template") }));
      }));
      scope.get("/projects/:id", handle(async (req) => service.detail((req.params as { id: string }).id)));
      scope.get("/projects/:id/migration", handle(async (req) => service.assessMigration((req.params as { id: string }).id)));
      scope.post("/projects/:id/migrate", handle(async (req, reply) => {
        const b = body(req);
        return reply.code(201).send(await service.migrate((req.params as { id: string }).id, { name: optionalText(b, "name"), description: optionalText(b, "description"), instructions: optionalText(b, "instructions"), acceptBlockers: b.acceptBlockers === true }));
      }));
      scope.get("/projects/:id/file", handle(async (req) => service.readFileIn((req.params as { id: string }).id, String((req.query as { path?: string }).path ?? ""))));
      scope.put("/projects/:id/instructions", handle(async (req) => service.saveInstructions((req.params as { id: string }).id, text(body(req), "instructions"))));
      scope.post("/projects/:id/test", handle(async (req) => service.test((req.params as { id: string }).id, { query: text(body(req), "query"), conversationId: optionalText(body(req), "conversationId"), deployment: optionalText(body(req), "deployment") })));
      scope.post("/projects/:id/delete", handle(async (req) => {
        const b = body(req);
        return service.remove((req.params as { id: string }).id, { confirmName: text(b, "confirmName"), cloud: b.cloud === true, files: b.files === true });
      }));

      // Deploy streams CLI progress as server-sent events. Closing the page does not cancel it: stopping a deploy half way can leave
      // the cloud copy partly updated, so it always runs to completion and the project's state shows the outcome.
      scope.post("/projects/:id/deploy", handle(async (req, reply) => {
        const id = (req.params as { id: string }).id;
        const b = body(req);
        const input = { deployment: optionalText(b, "deployment"), publish: b.publish === true, confirmPublish: b.confirmPublish === true };
        if (input.publish && !input.confirmPublish) throw bad("Publishing makes the agent available to its users and needs explicit confirmation.");
        service.assertIdle(id);
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        const write = (data: unknown) => {
          if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(data)}\n\n`);
        };
        try {
          write({ type: "done", result: await service.deploy(id, input, (line) => write({ type: "log", text: line })) });
        } catch (e) {
          const detail = e instanceof ApiError ? e.detail : {};
          write({ type: "error", message: e instanceof MsagentNotFoundError || e instanceof ApiError ? e.message : "The deploy failed unexpectedly. Check the server log.", remediation: detail.remediation });
          if (!(e instanceof ApiError || e instanceof MsagentNotFoundError)) req.log.error(e);
        }
        res.end();
      }));
    },
    { prefix: "/api/builder" },
  );
}
