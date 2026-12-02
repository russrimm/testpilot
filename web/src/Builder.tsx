import { useCallback, useEffect, useRef, useState } from "react";
import { RUNTIME_LABEL } from "./api";
import { Markdown } from "./Markdown";
import { DESCRIPTION_LIMIT, INSTRUCTION_LIMIT, NAME_LIMIT, QUERY_LIMIT, descriptionProblem, instructionProblem, nameProblem, queryProblem } from "../../server/builderRules";
import type { AgentFlavor } from "../../server/agentYaml";
import type { BuilderStatus, DeploymentInfo, DeployResult, EnvironmentInfo, MigrationResult, ProjectDetail, ProjectSummary, RemoveResult, Template, TestResult } from "../../server/builder";
import type { MigrationAssessment, MigrationItem, MigrationRecord } from "../../server/migration";

const CLI_REPO = "https://github.com/microsoft/AgentHosting.Cli";
const CLI_DOCS = "https://learn.microsoft.com/microsoft-365/copilot-managed-runtime/developer/agents/cli/?view=o365-worldwide";

// ------------------------------------------------------------------------------------------------------------------ API

interface Failure {
  message: string;
  remediation?: string;
  code?: string;
}

class ApiFailure extends Error {
  constructor(message: string, readonly remediation?: string, readonly code?: string) {
    super(message);
  }
}

const failure = (e: unknown): Failure => (e instanceof ApiFailure ? { message: e.message, remediation: e.remediation, code: e.code } : { message: (e as Error).message });
const UNREACHABLE = "Cannot reach the TestPilot server. Make sure `npm start` is running, then try again.";

async function request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(`/api/builder${path}`, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiFailure(UNREACHABLE);
  }
}

async function api<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  const res = await request(method, path, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiFailure(data.error ?? `Request failed (${res.status})`, data.remediation, data.code);
  return data as T;
}

type DeployEvent = { type: "log"; text: string } | { type: "done"; result: DeployResult } | { type: "error"; message: string; remediation?: string };

/** Starts a deploy and yields its progress events. Errors found before the stream opens (unknown project, busy) arrive as a thrown failure. */
async function* deployStream(id: string, body: object, signal: AbortSignal): AsyncGenerator<DeployEvent> {
  const res = await request("POST", `/projects/${encodeURIComponent(id)}/deploy`, body, signal);
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiFailure(data.error ?? `Request failed (${res.status})`, data.remediation, data.code);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (chunk.startsWith("data: ")) yield JSON.parse(chunk.slice(6)) as DeployEvent;
    }
  }
}

// ------------------------------------------------------------------------------------------------------------ helpers

type AgentState = "error" | "orphan" | "new" | "draft" | "published" | "deployed";

function stateOf(p: ProjectSummary): AgentState {
  if (p.orphaned) return "orphan";
  if (p.error) return "error";
  if (!p.deployments.some((d) => d.mcsAgentId)) return "new";
  if (p.lastDeploy) return p.lastDeploy.published ? "published" : "draft";
  return "deployed";
}

const STATE_LABEL: Record<AgentState, string> = { error: "Cannot read", orphan: "No registered agent", new: "Not deployed", draft: "Draft in Copilot Studio", published: "Published", deployed: "Deployed" };

const FLAVORS: Record<AgentFlavor, { tag: "studio-gh" | "studio"; label: string; hint: string }> = {
  cli: { tag: "studio-gh", label: RUNTIME_LABEL["studio-gh"], hint: "The GitHub Copilot harness. This is the CLI's default and the modern Copilot Studio agent type." },
  classic: { tag: "studio", label: RUNTIME_LABEL.studio, hint: "A standard Copilot Studio agent with topics and generative answers." },
};

const when = (iso?: string) => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString() : undefined);
const num = (n: number) => n.toLocaleString("en-US");

function FlavorTag({ flavor }: { flavor?: AgentFlavor }) {
  if (!flavor) return null;
  return <span className={`runtime-tag ${FLAVORS[flavor].tag} on`}>{FLAVORS[flavor].label}</span>;
}

function ErrorNote({ failure: f }: { failure: Failure | null }) {
  if (!f) return null;
  return (
    <p className="model-note bad" role="alert">
      ⚠ {f.message}
      {f.remediation && <> <span className="muted">{f.remediation}</span></>}
    </p>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="new-chat"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

// ----------------------------------------------------------------------------------------------------------- Builder

export function Builder({ hidden }: { hidden: boolean }) {
  const [status, setStatus] = useState<BuilderStatus | null>(null);
  const [statusError, setStatusError] = useState<Failure | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [projectsError, setProjectsError] = useState<Failure | null>(null);
  const [envs, setEnvs] = useState<EnvironmentInfo[] | null>(null);
  const [envError, setEnvError] = useState<Failure | null>(null);
  const [selected, setSelected] = useState("new");

  const refreshStatus = useCallback(async (force = false) => {
    try {
      const next = await api<BuilderStatus>("GET", `/status${force ? "?refresh=1" : ""}`);
      setStatus(next);
      setStatusError(null);
      return next;
    } catch (e) {
      setStatusError(failure(e));
      return null;
    }
  }, []);
  const refreshProjects = useCallback(async () => {
    try {
      setProjects((await api<{ projects: ProjectSummary[] }>("GET", "/projects")).projects);
      setProjectsError(null);
    } catch (e) {
      setProjects((p) => p ?? []);
      setProjectsError(failure(e));
    }
  }, []);
  const refreshEnvs = useCallback(async (force = false) => {
    try {
      setEnvs((await api<{ environments: EnvironmentInfo[] }>("GET", `/environments${force ? "?refresh=1" : ""}`)).environments);
      setEnvError(null);
    } catch (e) {
      setEnvs([]);
      setEnvError(failure(e));
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    void refreshProjects();
    api<{ templates: Template[] }>("GET", "/templates").then((r) => setTemplates(r.templates)).catch(() => {});
  }, [refreshStatus, refreshProjects]);

  // Sign-in happens in the CLI's own browser or broker window, so follow it until it ends.
  const signingIn = status?.signIn.running ?? false;
  useEffect(() => {
    if (!signingIn) return;
    const id = setInterval(() => void refreshStatus(), 2000);
    return () => clearInterval(id);
  }, [signingIn, refreshStatus]);
  const wasSigningIn = useRef(false);
  useEffect(() => {
    if (wasSigningIn.current && !signingIn) void refreshProjects();
    wasSigningIn.current = signingIn;
  }, [signingIn, refreshProjects]);

  const signedIn = status?.auth.state === "signed-in";
  useEffect(() => {
    if (signedIn) void refreshEnvs();
    else setEnvs(null);
  }, [signedIn, refreshEnvs]);

  const envName = (id?: string) => {
    if (!id) return "its environment";
    const known = envs?.find((e) => e.id === id)?.name ?? (status?.environment?.id === id ? status.environment.name : undefined);
    return known ? `${known} (${id})` : id;
  };

  const ready = signedIn && !!status?.environment;

  return (
    <section className="builder" hidden={hidden} aria-labelledby="builder-title">
      <div className="b-body">
        <div className="b-head">
          <h2 id="builder-title">Build Copilot Studio agents <span className="b-preview">preview</span></h2>
          <p>
            Create an agent as local files, edit its instructions, upload it to Copilot Studio as a draft, publish it when you are ready, and test it, all through Microsoft's{" "}
            <a href={CLI_REPO} target="_blank" rel="noopener noreferrer"><code>msagent</code> CLI</a>. Nothing leaves this computer until you deploy, and publishing and deleting always ask first.
          </p>
        </div>

        <SetupPanel
          status={status}
          statusError={statusError}
          envs={envs}
          envError={envError}
          onRefresh={async (force) => {
            const next = await refreshStatus(force);
            if (force && next?.auth.state === "signed-in") await refreshEnvs(true);
          }}
          onEnvironmentChanged={async () => {
            await refreshStatus(true);
            await refreshEnvs(true);
          }}
        />

        <div className="b-grid">
          <aside className="panel b-list" aria-label="Your agents">
            <div className="b-list-head">
              <h3>Your agents</h3>
              <button type="button" className={selected === "new" ? "apply" : "new-chat"} onClick={() => setSelected("new")}>New agent</button>
            </div>
            {projectsError && <ErrorNote failure={projectsError} />}
            {projects === null ? <p className="muted">Loading…</p> : projects.length === 0 && !projectsError ? <p className="muted small">No agents yet. Create one to get started. Projects are saved in <code>{status?.workspace.root ?? "data/builder"}</code>.</p> : (
              <ul className="b-items">
                {projects.map((p) => {
                  const state = stateOf(p);
                  return (
                    <li key={p.id}>
                      <button type="button" className={`b-item ${selected === p.id ? "selected" : ""}`} aria-pressed={selected === p.id} onClick={() => setSelected(p.id)}>
                        <strong>{p.name ?? p.id}</strong>
                        <span className={`b-state ${state}`}>{STATE_LABEL[state]}</span>
                        {p.flavor && <FlavorTag flavor={p.flavor} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          <div className="b-main">
            {selected === "new" ? (
              templates.length > 0 ? (
                <NewAgent
                  templates={templates}
                  ready={ready}
                  needs={!signedIn ? "Sign in first (step 2)." : !status?.environment ? "Select an environment first (step 3)." : ""}
                  onCreated={async (d) => {
                    await refreshProjects();
                    setSelected(d.id);
                  }}
                />
              ) : <p className="muted">Loading templates…</p>
            ) : (
              <ProjectView
                key={selected}
                id={selected}
                signedIn={signedIn}
                ready={ready}
                envName={envName}
                onChanged={() => void refreshProjects()}
                onMigrated={async (id) => {
                  await refreshProjects();
                  setSelected(id);
                }}
                onRemoved={async () => {
                  setSelected("new");
                  await refreshProjects();
                }}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

// ----------------------------------------------------------------------------------------------------------- setup

function SetupPanel({ status, statusError, envs, envError, onRefresh, onEnvironmentChanged }: {
  status: BuilderStatus | null;
  statusError: Failure | null;
  envs: EnvironmentInfo[] | null;
  envError: Failure | null;
  onRefresh: (force: boolean) => Promise<void>;
  onEnvironmentChanged: () => Promise<void>;
}) {
  const [deviceCode, setDeviceCode] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<Failure | null>(null);
  const [choice, setChoice] = useState("");

  const signIn = status?.signIn;
  const cliOk = !!status?.cli.installed && !status.cli.error;
  const signedIn = status?.auth.state === "signed-in";
  const active = status?.environment ?? null;
  useEffect(() => {
    setChoice(active?.id ?? "");
  }, [active?.id]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="b-steps" aria-label="Setup">
      <div className={`b-step ${cliOk ? "ok" : "todo"}`}>
        <h3><span className="b-num">1</span> msagent CLI <span className={`pill ${cliOk ? "ok" : "bad"}`}>{!status ? "checking…" : cliOk ? "ready" : "not ready"}</span></h3>
        {statusError && <ErrorNote failure={statusError} />}
        {cliOk && status && <p className="muted small">Version <code>{status.cli.version}</code> found via {status.cli.source}.</p>}
        {status && !status.cli.installed && (
          <>
            <p className="small">The builder runs Microsoft's preview CLI on this computer. Install it with the .NET 10 SDK, then check again:</p>
            <div className="b-code"><pre>{status.install.command}</pre><CopyButton text={status.install.command} /></div>
            <p className="muted small">Installed somewhere else? Set <code>MSAGENT_PATH</code> to its full path in <code>.env</code> and restart the server.</p>
          </>
        )}
        {status?.cli.installed && status.cli.error && <ErrorNote failure={{ message: status.cli.error, remediation: `Update with: ${status.install.update}` }} />}
        <div className="b-actions"><button type="button" className="new-chat" disabled={!!busy} onClick={() => void run("check", () => onRefresh(true))}>{busy === "check" ? "Checking…" : "Check again"}</button></div>
      </div>

      <div className={`b-step ${signedIn ? "ok" : cliOk ? "todo" : ""}`}>
        <h3><span className="b-num">2</span> Account <span className={`pill ${signedIn ? "ok" : "bad"}`}>{signedIn ? "signed in" : status?.auth.state === "stale" ? "expired" : "signed out"}</span></h3>
        {signIn?.running ? (
          <>
            <p className="small">Finish signing in in the window the CLI opened. This page updates when you are done.</p>
            {signIn.lines.length > 0 && <pre className="b-log" aria-live="polite">{signIn.lines.join("\n")}</pre>}
            <div className="b-actions"><button type="button" className="new-chat" onClick={() => void run("cancel", async () => void (await api("POST", "/signin/cancel", {})))}>Cancel sign-in</button></div>
          </>
        ) : (
          <>
            {signedIn ? (
              <p className="small"><strong>{status?.auth.account ?? "Signed in"}</strong><br /><span className="muted">Tenant {status?.auth.tenantId ?? "unknown"} · cloud {status?.auth.cloud ?? "unknown"}</span></p>
            ) : (
              <p className="small">Sign in with the work or school account that can create agents in Copilot Studio. The CLI stores the credential; this app never sees it.</p>
            )}
            {signIn?.error && <ErrorNote failure={{ message: signIn.error }} />}
            {status?.auth.error && !signedIn && <ErrorNote failure={{ message: status.auth.error }} />}
            <div className="b-actions">
              <button type="button" className={signedIn ? "new-chat" : "apply"} disabled={!cliOk || !!busy} onClick={() => void run("signin", async () => { await api("POST", "/signin", { deviceCode }); await onRefresh(true); })}>{signedIn ? "Sign in with another account" : "Sign in"}</button>
              <label className="b-check"><input type="checkbox" checked={deviceCode} onChange={(e) => setDeviceCode(e.target.checked)} /> Use a device code instead of a browser</label>
            </div>
          </>
        )}
      </div>

      <div className={`b-step ${active ? "ok" : signedIn ? "todo" : ""}`}>
        <h3><span className="b-num">3</span> Environment <span className={`pill ${active ? "ok" : "bad"}`}>{active ? "selected" : "none"}</span></h3>
        {!signedIn ? <p className="muted small">Sign in first.</p> : (
          <>
            <p className="small">New agents are created here. Use a development or sandbox environment, not production.{active && <><br /><span className="muted">Active: {active.name ?? active.id}</span></>}</p>
            <ErrorNote failure={envError} />
            <div className="b-actions">
              <select aria-label="Environment" value={choice} onChange={(e) => setChoice(e.target.value)} disabled={!!busy || envs === null}>
                <option value="">{envs === null ? "Loading…" : "Choose an environment…"}</option>
                {envs?.map((e) => <option key={e.id} value={e.id}>{e.name}{e.active ? " (active)" : ""}</option>)}
              </select>
              <button type="button" className="apply" disabled={!choice || choice === active?.id || !!busy} onClick={() => void run("env", async () => { await api("POST", "/environments/select", { environmentId: choice }); await onEnvironmentChanged(); })}>{busy === "env" ? "Selecting…" : "Use this environment"}</button>
            </div>
          </>
        )}
        <ErrorNote failure={error} />
      </div>

      <details className="b-about">
        <summary>About the msagent CLI</summary>
        <ul>
          <li>Preview software from Microsoft (<a href={CLI_REPO} target="_blank" rel="noopener noreferrer">source</a>, <a href={CLI_DOCS} target="_blank" rel="noopener noreferrer">documentation</a>). Commands and output can change between versions.</li>
          <li>Editing is local, but deploying, publishing, testing and deleting use Copilot Studio in the selected environment and can use Copilot Credits.</li>
          <li>The CLI keeps its own sign-in and sends command telemetry to Microsoft unless you turn it off: run <code>msagent telemetry status</code> or <code>msagent telemetry disable</code>.</li>
          <li>Agent projects are plain files on this computer: <code>{status?.workspace.root}</code>.</li>
        </ul>
      </details>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------------- new agent

function NewAgent({ templates, ready, needs, onCreated }: { templates: Template[]; ready: boolean; needs: string; onCreated: (d: ProjectDetail) => Promise<void> }) {
  const [templateId, setTemplateId] = useState("blank");
  const [flavor, setFlavor] = useState<AgentFlavor>("cli");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState(() => templates[0].instructions.cli);
  const edited = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);

  const template = templates.find((t) => t.id === templateId) ?? templates[0];
  const problems = { name: nameProblem(name), description: descriptionProblem(description), instructions: instructionProblem(instructions) };
  const invalid = Object.values(problems).some(Boolean);

  const chooseTemplate = (id: string) => {
    const t = templates.find((x) => x.id === id) ?? templates[0];
    setTemplateId(t.id);
    setName(t.id === "blank" ? "" : t.name);
    setDescription(t.id === "blank" ? "" : t.description);
    setInstructions(t.instructions[flavor]);
    edited.current = false;
  };
  const chooseFlavor = (f: AgentFlavor) => {
    setFlavor(f);
    if (!edited.current) setInstructions(template.instructions[f]);
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const detail = await api<ProjectDetail>("POST", "/projects", { name: name.trim(), description: description.trim(), instructions, flavor, template: templateId });
      await onCreated(detail);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel b-new">
      <h3>New agent</h3>
      <div className="b-field">
        <label htmlFor="b-template">Start from</label>
        <select id="b-template" value={templateId} onChange={(e) => chooseTemplate(e.target.value)} disabled={busy}>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <p className="muted small">{template.id === "blank" ? template.description : `${template.description} ${template.note ?? ""}`}</p>
      </div>

      <fieldset className="b-field" disabled={busy}>
        <legend>Agent type</legend>
        {(Object.keys(FLAVORS) as AgentFlavor[]).map((f) => (
          <label key={f} className="b-radio"><input type="radio" name="b-flavor" checked={flavor === f} onChange={() => chooseFlavor(f)} /> <span className={`runtime-tag ${FLAVORS[f].tag} on`}>{FLAVORS[f].label}</span> <span className="muted small">{FLAVORS[f].hint}</span></label>
        ))}
      </fieldset>

      <div className="b-field">
        <label htmlFor="b-name">Name <span className="muted small">{name.trim().length}/{NAME_LIMIT}</span></label>
        <input id="b-name" type="text" value={name} maxLength={NAME_LIMIT + 20} onChange={(e) => setName(e.target.value)} disabled={busy} aria-invalid={!!name && !!problems.name} />
        {name && problems.name && <p className="model-note bad">{problems.name}</p>}
      </div>
      <div className="b-field">
        <label htmlFor="b-description">Description <span className="muted small">{num(description.trim().length)}/{num(DESCRIPTION_LIMIT)}</span></label>
        <textarea id="b-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} aria-invalid={!!description && !!problems.description} />
        {description && problems.description && <p className="model-note bad">{problems.description}</p>}
      </div>
      <div className="b-field">
        <label htmlFor="b-instructions">Instructions <span className="muted small">{num(instructions.length)}/{num(INSTRUCTION_LIMIT)}</span></label>
        <textarea id="b-instructions" className="b-instr" rows={10} value={instructions} onChange={(e) => { edited.current = true; setInstructions(e.target.value); }} disabled={busy} aria-invalid={!!problems.instructions} />
        {problems.instructions && <p className="model-note bad">{problems.instructions}</p>}
      </div>

      <div className="b-actions">
        <button type="button" className="apply" disabled={busy || invalid || !ready} onClick={() => void create()}>{busy ? "Creating…" : "Create local agent project"}</button>
        <span className="muted small">{needs || "Creates files on this computer only. Nothing is uploaded until you deploy."}</span>
      </div>
      <ErrorNote failure={error} />
    </div>
  );
}

// ----------------------------------------------------------------------------------------------------- project view

function ProjectView({ id, signedIn, ready, envName, onChanged, onMigrated, onRemoved }: {
  id: string;
  signedIn: boolean;
  ready: boolean;
  envName: (id?: string) => string;
  onChanged: () => void;
  onMigrated: (id: string) => Promise<void>;
  onRemoved: () => Promise<void>;
}) {
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [busy, setBusy] = useState("");
  const [chosen, setChosen] = useState("");

  const load = useCallback(async () => {
    try {
      setDetail(await api<ProjectDetail>("GET", `/projects/${encodeURIComponent(id)}`));
      setError(null);
    } catch (e) {
      setError(failure(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const changed = () => {
    void load();
    onChanged();
  };

  if (error && !detail) return <div className="panel"><ErrorNote failure={error} /></div>;
  if (!detail) return <div className="panel"><p className="muted">Loading…</p></div>;

  const state = stateOf(detail);
  // A project set up with the CLI can hold several deployments (the CLI lists them in promotion order, dev first). The first is
  // the default; any other is an explicit choice, and the deploy confirmation names its environment.
  const deps = detail.deployments;
  const target = deps.find((d) => d.name === chosen) ?? deps[0];
  const deployed = !!target?.mcsAgentId;
  const studioUrl = target?.mcsAgentId && target.environmentId ? `https://copilotstudio.microsoft.com/environments/${encodeURIComponent(target.environmentId)}/bots/${encodeURIComponent(target.mcsAgentId)}/overview` : undefined;

  return (
    <div className="b-project">
      <div className="panel b-summary">
        <div className="head-row">
          <h2>{detail.name ?? detail.id} <FlavorTag flavor={detail.flavor} /></h2>
          <span className={`b-state ${state}`}>{STATE_LABEL[state]}</span>
        </div>
        {detail.description && <p className="muted">{detail.description}</p>}
        {detail.migratedFrom && <p className="small muted">Upgraded from <strong>{detail.migratedFrom.name}</strong> on {when(detail.migratedFrom.at)}. The original was not changed.</p>}
        {detail.error && <ErrorNote failure={{ message: detail.error, remediation: detail.orphaned ? "Remove the folder below, or register the files again with `msagent agent init`." : "The CLI could not read this project's records. Check the folder, or remove it below." }} />}
        <dl className="b-facts">
          <dt>Folder</dt><dd><code>{detail.dir}</code> <CopyButton text={detail.dir} /></dd>
          {detail.schemaName && <><dt>Schema name</dt><dd><code>{detail.schemaName}</code></dd></>}
          {detail.model && <><dt>Model</dt><dd>{detail.model} <span className="muted small">(from the project files)</span></dd></>}
          <dt>Deployment</dt>
          <dd>
            {deps.length > 1 && <><select aria-label="Deployment" value={target?.name} onChange={(e) => setChosen(e.target.value)} disabled={!!busy}>{deps.map((d) => <option key={d.id} value={d.name}>{d.name} ({d.type})</option>)}</select>{" "}</>}
            {target ? <>{target.name} ({target.type}) to {envName(target.environmentId)}{target.lastDeployedOn && <span className="muted small"> · last deployed {when(target.lastDeployedOn)}</span>}</> : <span className="muted">none yet; one is created when you deploy</span>}
            {studioUrl && <> · <a href={studioUrl} target="_blank" rel="noopener noreferrer">Open in Copilot Studio ↗</a></>}
          </dd>
        </dl>
        {detail.warnings?.map((w) => <p key={w} className="model-note warn">⚠ {w}</p>)}
        {busy && <p className="model-note" role="status">⏳ {busy}</p>}
      </div>

      <DeployPanel detail={detail} target={target} signedIn={signedIn} envName={envName} busy={busy} setBusy={setBusy} onChanged={changed} />
      <InstructionsEditor detail={detail} busy={busy} setBusy={setBusy} onSaved={(d) => { setDetail(d); onChanged(); }} />
      {detail.flavor === "classic" && !detail.error && <MigratePanel detail={detail} ready={ready} busy={busy} setBusy={setBusy} onMigrated={onMigrated} />}
      {detail.migration && <MigrationReport migration={detail.migration} />}
      <TestPanel detail={detail} target={target} deployed={deployed} signedIn={signedIn} envName={envName} busy={busy} setBusy={setBusy} />
      <FilesPanel detail={detail} />
      <RemovePanel detail={detail} target={target} deployed={deployed} signedIn={signedIn} envName={envName} busy={busy} setBusy={setBusy} onChanged={changed} onRemoved={onRemoved} />
    </div>
  );
}

type Busy = { busy: string; setBusy: (label: string) => void };

function DeployPanel({ detail, target, signedIn, envName, busy, setBusy, onChanged }: Busy & { detail: ProjectDetail; target?: DeploymentInfo; signedIn: boolean; envName: (id?: string) => string; onChanged: () => void }) {
  const [stage, setStage] = useState<"idle" | "draft" | "publish" | "running" | "done" | "error">("idle");
  const [log, setLog] = useState<string[]>([]);
  const [result, setResult] = useState<DeployResult | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => abort.current?.abort();
  }, []);

  const where = envName(target?.environmentId ?? detail.environmentId);
  const disabled = !signedIn || !!busy || !!detail.error || !detail.agentId;

  const run = async (publish: boolean) => {
    setStage("running");
    setLog([]);
    setResult(null);
    setError(null);
    setBusy(publish ? "Uploading and publishing. This can take a minute or two…" : "Uploading a draft. This can take a minute or two…");
    const ac = new AbortController();
    abort.current = ac;
    let finished = false;
    try {
      for await (const ev of deployStream(detail.id, { publish, confirmPublish: publish, deployment: target?.name }, ac.signal)) {
        if (ev.type === "log") setLog((l) => [...l, ev.text]);
        else if (ev.type === "done") {
          finished = true;
          setResult(ev.result);
          setStage("done");
        } else {
          finished = true;
          setError({ message: ev.message, remediation: ev.remediation });
          setStage("error");
        }
      }
      if (!finished) throw new Error("The connection ended before the deploy was confirmed. Check the agent's state in Copilot Studio before retrying.");
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setError(failure(e));
        setStage("error");
      }
    } finally {
      setBusy("");
      onChanged();
    }
  };

  return (
    <div className="panel">
      <h3>Deploy</h3>
      <p className="muted small">Uploading sends these local files to Copilot Studio. A draft is not available to users until you publish it.</p>
      {stage === "idle" || stage === "done" || stage === "error" ? (
        <div className="b-actions">
          <button type="button" className="apply" disabled={disabled} onClick={() => setStage("draft")}>Deploy draft</button>
          <button type="button" className="new-chat" disabled={disabled} onClick={() => setStage("publish")}>Deploy and publish…</button>
          {!signedIn && <span className="muted small">Sign in to deploy.</span>}
        </div>
      ) : null}
      {stage === "draft" && (
        <div className="model-review">
          <p><strong>Upload {detail.name ?? detail.id} as a draft to {where}?</strong></p>
          <p className="small">This creates or updates the agent in Copilot Studio. It is not published. If someone changed the agent in Copilot Studio since the last sync, the CLI stops instead of overwriting it.</p>
          <button type="button" className="apply" onClick={() => void run(false)}>Upload draft</button>{" "}
          <button type="button" className="new-chat" onClick={() => setStage("idle")}>Cancel</button>
        </div>
      )}
      {stage === "publish" && (
        <div className="model-review">
          <p><strong>Upload and publish {detail.name ?? detail.id} in {where}?</strong></p>
          <p className="small">Publishing makes the agent live for everyone who has access to it there. Review the instructions first. Publishing again after edits replaces the live version.</p>
          <button type="button" className="apply" onClick={() => void run(true)}>Upload and publish</button>{" "}
          <button type="button" className="new-chat" onClick={() => setStage("idle")}>Cancel</button>
        </div>
      )}
      {(stage === "running" || log.length > 0) && <ul className="model-log">{log.map((l, i) => <li key={i}>{l}</li>)}{stage === "running" && <li>Working…</li>}</ul>}
      {stage === "done" && result && (
        <div className="model-note ok" role="status">
          <p>✓ {result.published ? "Published" : "Draft uploaded"} to <strong>{result.deployment}</strong>{result.environmentId && <> in {envName(result.environmentId)}</>}.</p>
          <p className="muted small">
            {result.created ? "A new agent was created. " : ""}{num(result.pushed)} component change{result.pushed === 1 ? "" : "s"}{result.files > 0 ? `, ${num(result.files)} file${result.files === 1 ? "" : "s"} uploaded` : ""}
            {result.action ? ` · ${result.action}` : ""}{when(result.publishedOn ?? result.deployedOn) ? ` · ${when(result.publishedOn ?? result.deployedOn)}` : ""}
            {!result.published && " · not published yet"}
          </p>
          {result.warnings.map((w) => <p key={w} className="model-note warn">⚠ {w}</p>)}
        </div>
      )}
      {stage === "error" && <ErrorNote failure={error} />}
    </div>
  );
}

function InstructionsEditor({ detail, busy, setBusy, onSaved }: Busy & { detail: ProjectDetail; onSaved: (d: ProjectDetail) => void }) {
  const inst = detail.instructions;
  const [text, setText] = useState(inst?.text ?? "");
  const [error, setError] = useState<Failure | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setText(inst?.text ?? "");
  }, [inst?.text]);

  if (!inst) {
    return <div className="panel"><h3>Instructions</h3><p className="muted small">This project has no instructions file this editor understands. Edit the files in the folder above.</p></div>;
  }
  const problem = instructionProblem(text);
  const dirty = text !== inst.text;

  const save = async () => {
    setBusy("Saving instructions…");
    setError(null);
    setSaved(false);
    try {
      onSaved(await api<ProjectDetail>("PUT", `/projects/${encodeURIComponent(detail.id)}/instructions`, { instructions: text }));
      setSaved(true);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="panel">
      <h3>Instructions <span className="muted small">{inst.file}</span></h3>
      <textarea className="b-instr" rows={12} value={text} readOnly={!inst.editable} aria-label="Agent instructions" onChange={(e) => { setText(e.target.value); setSaved(false); }} />
      <div className="b-actions">
        <span className="muted small">{num(text.length)}/{num(INSTRUCTION_LIMIT)}</span>
        {inst.editable ? (
          <>
            <button type="button" className="apply" disabled={!dirty || !!problem || !!busy} onClick={() => void save()}>Save instructions</button>
            <button type="button" className="new-chat" disabled={!dirty || !!busy} onClick={() => setText(inst.text)}>Revert</button>
          </>
        ) : null}
        {saved && <span className="model-note ok">✓ Saved locally. Deploy to upload it.</span>}
      </div>
      {inst.editable && dirty && problem && <p className="model-note bad">{problem}</p>}
      {!inst.editable && <p className="model-note warn">{inst.reason}</p>}
      <p className="muted small">Saving changes the local file only. Deploy to upload it.</p>
      <ErrorNote failure={error} />
    </div>
  );
}

const MIGRATION_ICON: Record<MigrationItem["status"], string> = { migrated: "✓", attention: "⚠", skipped: "—" };
const MIGRATION_LABEL: Record<MigrationItem["status"], string> = { migrated: "Carried over", attention: "Needs attention", skipped: "Not migrated" };

function MigrationItems({ items }: { items: MigrationItem[] }) {
  return (
    <ul className="b-mig-items">
      {items.map((i) => (
        <li key={i.area} className={`b-mig ${i.status}`}>
          <strong><span aria-hidden="true">{MIGRATION_ICON[i.status]}</span> {i.area}</strong> <span className="b-mig-tag">{MIGRATION_LABEL[i.status]}</span>
          <p className="small">{i.detail}</p>
          {i.entries && <ul className="small b-mig-entries">{i.entries.map((e) => <li key={e}>{e}</li>)}</ul>}
        </li>
      ))}
    </ul>
  );
}

function MigratePanel({ detail, ready, busy, setBusy, onMigrated }: Busy & { detail: ProjectDetail; ready: boolean; onMigrated: (id: string) => Promise<void> }) {
  const [plan, setPlan] = useState<MigrationAssessment | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState<Failure | null>(null);

  const assess = async () => {
    setBusy("Reading the project files…");
    setError(null);
    try {
      const p = await api<MigrationAssessment>("GET", `/projects/${encodeURIComponent(detail.id)}/migration`);
      setPlan(p);
      setName(p.suggestedName);
      setDescription(p.description || `Upgraded from the Standard agent ${p.sourceName}.`);
      setInstructions(p.instructions);
      setAccept(false);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy("");
    }
  };

  const problems = { name: nameProblem(name), description: descriptionProblem(description), instructions: instructionProblem(instructions) };
  const invalid = Object.values(problems).some(Boolean);
  const blocked = !!plan?.blockers.length && !accept;

  const migrate = async () => {
    setBusy("Creating the upgraded copy…");
    setError(null);
    try {
      const created = await api<MigrationResult>("POST", `/projects/${encodeURIComponent(detail.id)}/migrate`, { name: name.trim(), description: description.trim(), instructions, acceptBlockers: accept });
      await onMigrated(created.id);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="panel">
      <h3>Upgrade to the Microsoft Copilot harness</h3>
      <p className="muted small">
        Creates a <strong>copy</strong> of this Standard agent on the Copilot harness, where you define the outcome and the agent decides how to reach it. The original is not changed.
        Migrate only when it brings a clear benefit, such as better task quality, long-running tasks or a specific model.{" "}
        <a href="https://learn.microsoft.com/microsoft-copilot-studio/guidance/migrate-harness" target="_blank" rel="noopener noreferrer">Migration guidance ↗</a>
      </p>
      {!plan ? (
        <div className="b-actions">
          <button type="button" className="new-chat" disabled={!!busy} onClick={() => void assess()}>Assess upgrade</button>
        </div>
      ) : (
        <>
          {plan.blockers.map((b) => <p key={b} className="model-note bad" role="alert">⚠ {b}</p>)}
          <details open>
            <summary>What carries over ({plan.items.length})</summary>
            <MigrationItems items={plan.items} />
          </details>
          <details>
            <summary>Checklist before you migrate</summary>
            <ul className="small b-mig-entries">{plan.checklist.map((c) => <li key={c}>{c}</li>)}</ul>
          </details>
          <details>
            <summary>When not to migrate</summary>
            <ul className="small b-mig-entries">{plan.whenNotToMigrate.map((c) => <li key={c}>{c}</li>)}</ul>
          </details>

          <h4>New agent</h4>
          <div className="b-field">
            <label htmlFor="b-mig-name">Name <span className="muted small">{name.trim().length}/{NAME_LIMIT}</span></label>
            <input id="b-mig-name" type="text" value={name} maxLength={NAME_LIMIT + 20} onChange={(e) => setName(e.target.value)} disabled={!!busy} aria-invalid={!!problems.name} />
            {problems.name && <p className="model-note bad">{problems.name}</p>}
          </div>
          <div className="b-field">
            <label htmlFor="b-mig-description">Description <span className="muted small">{num(description.trim().length)}/{num(DESCRIPTION_LIMIT)}</span></label>
            <textarea id="b-mig-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} disabled={!!busy} aria-invalid={!!problems.description} />
            {problems.description && <p className="model-note bad">{problems.description}</p>}
          </div>
          <div className="b-field">
            <label htmlFor="b-mig-instructions">Instructions <span className="muted small">{num(instructions.length)}/{num(INSTRUCTION_LIMIT)}</span></label>
            <textarea id="b-mig-instructions" className="b-instr" rows={8} value={instructions} onChange={(e) => setInstructions(e.target.value)} disabled={!!busy} aria-invalid={!!problems.instructions} />
            {problems.instructions && <p className="model-note bad">{problems.instructions}</p>}
          </div>
          {plan.blockers.length > 0 && (
            <label className="b-check"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> I understand the features above have no Copilot harness replacement, and I still want the copy.</label>
          )}
          <div className="b-actions">
            <button type="button" className="apply" disabled={!!busy || !ready || invalid || blocked} onClick={() => void migrate()}>Create upgraded copy</button>
            <button type="button" className="new-chat" disabled={!!busy} onClick={() => setPlan(null)}>Cancel</button>
            <span className="muted small">{ready ? "Creates files on this computer only. Nothing is uploaded until you deploy. Copilot harness agents use Copilot Credits." : "Sign in and select an environment first."}</span>
          </div>
        </>
      )}
      <ErrorNote failure={error} />
    </div>
  );
}

function MigrationReport({ migration }: { migration: MigrationRecord }) {
  const open = migration.items.filter((i) => i.status !== "migrated").length;
  return (
    <details className="panel" open>
      <summary><h3>Upgrade report <span className="muted small">from {migration.sourceName}, {when(migration.at)}</span></h3></summary>
      <p className="muted small">{open > 0 ? `${open} area${open === 1 ? "" : "s"} still need${open === 1 ? "s" : ""} your attention before this agent matches the original.` : "Everything this app could carry over was carried over."} The original agent was not changed, so it can keep running while you evaluate the copy.</p>
      {migration.blockersAccepted && migration.blockers.map((b) => <p key={b} className="model-note warn">⚠ {b}</p>)}
      <MigrationItems items={migration.items} />
      {migration.starterPrompts.length > 0 && (
        <details>
          <summary>Suggested prompts to add in Copilot Studio ({migration.starterPrompts.length})</summary>
          <ul className="small b-mig-entries">{migration.starterPrompts.map((p) => <li key={p.text}>{p.title ? <strong>{p.title}: </strong> : null}{p.text}</li>)}</ul>
        </details>
      )}
    </details>
  );
}

function TestPanel({ detail, target, deployed, signedIn, envName, busy, setBusy }: Busy & { detail: ProjectDetail; target?: DeploymentInfo; deployed: boolean; signedIn: boolean; envName: (id?: string) => string }) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<{ role: "user" | "agent"; text: string }[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [last, setLast] = useState<TestResult | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [messages]);

  const problem = input ? queryProblem(input) : undefined;
  const draft = detail.lastDeploy && !detail.lastDeploy.published;

  const send = async () => {
    const text = input.trim();
    if (!text || queryProblem(text) || busy) return;
    setInput("");
    setError(null);
    setMessages((m) => [...m, { role: "user", text }]);
    setBusy("Waiting for the agent. Test requests can take up to two minutes…");
    try {
      const r = await api<TestResult>("POST", `/projects/${encodeURIComponent(detail.id)}/test`, { query: text, conversationId, deployment: target?.name });
      setLast(r);
      if (r.conversationId) setConversationId(r.conversationId);
      setMessages((m) => [...m, ...r.messages.map((t) => ({ role: "agent" as const, text: t }))]);
      if (!r.success) setError({ message: r.error ?? `The test ended with status ${r.status}.`, remediation: r.remediation });
      else if (r.messages.length === 0) setError({ message: "The agent finished without a text reply." });
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="panel">
      <h3>Test</h3>
      <p className="muted small">Sends a real message to the published agent in {envName(target?.environmentId ?? detail.environmentId)}. It can use Copilot Credits and run the agent's actions.</p>
      {!deployed && <p className="model-note warn">Deploy and publish the agent first.</p>}
      {deployed && draft && <p className="model-note warn">This agent was last uploaded as a draft. Testing talks to the published version, so publish first if it is not live yet.</p>}
      {messages.length > 0 && (
        <div className="b-chat" aria-live="polite">
          {messages.map((m, i) => <div key={i} className={`msg ${m.role === "user" ? "user" : "assistant"}`}>{m.role === "user" ? <p>{m.text}</p> : <Markdown text={m.text} />}</div>)}
          <div ref={endRef} />
        </div>
      )}
      <div className="b-send">
        <input type="text" value={input} placeholder="Message the agent…" aria-label="Message the agent" disabled={!deployed || !signedIn || !!busy} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} />
        <button type="button" className="apply" disabled={!deployed || !signedIn || !!busy || !input.trim() || !!problem} onClick={() => void send()}>Send</button>
        <button type="button" className="new-chat" disabled={!!busy || messages.length === 0} onClick={() => { setMessages([]); setConversationId(undefined); setLast(null); setError(null); }}>New conversation</button>
      </div>
      {problem && <p className="model-note bad">{problem} ({num(QUERY_LIMIT)} characters at most)</p>}
      <ErrorNote failure={error} />
      {last && last.raw.length > 0 && <details className="b-raw"><summary>Debug: raw activities ({last.activityCount})</summary><pre>{JSON.stringify(last.raw, null, 2)}</pre></details>}
      {last?.rawTruncated && <p className="muted small">The raw activity log was too large to keep.</p>}
    </div>
  );
}

function FilesPanel({ detail }: { detail: ProjectDetail }) {
  const [open, setOpen] = useState<{ path: string; content: string; truncated: boolean } | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const view = async (path: string) => {
    setError(null);
    try {
      setOpen(await api("GET", `/projects/${encodeURIComponent(detail.id)}/file?path=${encodeURIComponent(path)}`));
    } catch (e) {
      setError(failure(e));
    }
  };
  const viewable = (p: string) => /\.(ya?ml|md|json|txt)$/i.test(p);
  return (
    <details className="panel b-files">
      <summary><h3>Files ({detail.files.length})</h3></summary>
      <p className="muted small">The generated definition files. Edit them in your editor if you need more than the instructions; use Deploy to upload your changes.</p>
      <ul className="b-file-list">
        {detail.files.map((f) => (
          <li key={f.path}>
            {viewable(f.path) ? <button type="button" className="b-link" onClick={() => void view(f.path)}>{f.path}</button> : <span>{f.path}</span>}
            <span className="muted small"> {num(f.size)} bytes</span>
          </li>
        ))}
      </ul>
      <ErrorNote failure={error} />
      {open && (
        <div className="b-viewer">
          <div className="head-row"><strong>{open.path}</strong><button type="button" className="new-chat" onClick={() => setOpen(null)}>Close</button></div>
          <pre>{open.content}{open.truncated ? "\n… (truncated)" : ""}</pre>
        </div>
      )}
    </details>
  );
}

function RemovePanel({ detail, target, deployed, signedIn, envName, busy, setBusy, onChanged, onRemoved }: Busy & { detail: ProjectDetail; target?: DeploymentInfo; deployed: boolean; signedIn: boolean; envName: (id?: string) => string; onChanged: () => void; onRemoved: () => Promise<void> }) {
  const [cloud, setCloud] = useState(false);
  const [files, setFiles] = useState(true);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<Failure | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  // A folder whose agent records were removed has no name; it is confirmed by its folder name instead.
  const name = detail.name ?? detail.id;
  const several = detail.deployments.length > 1;
  const matches = confirm.trim() === name;

  const remove = async () => {
    setBusy("Removing…");
    setError(null);
    setNotes([]);
    try {
      const r = await api<RemoveResult>("POST", `/projects/${encodeURIComponent(detail.id)}/delete`, { confirmName: confirm.trim(), cloud, files });
      if (files && r.filesRemoved) {
        await onRemoved();
      } else {
        // The folder is still there (kept on purpose, or locked after the cloud agent was already deleted): stay on it, show what
        // happened, and let it be removed or retried. It now reloads as an orphaned project.
        setNotes(r.warnings);
        setCloud(false);
        setConfirm("");
        onChanged();
      }
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <details className="panel b-danger">
      <summary><h3>Remove this agent</h3></summary>
      <label className="b-check"><input type="checkbox" checked={cloud} disabled={!deployed || !signedIn || several} onChange={(e) => setCloud(e.target.checked)} /> Delete the agent in Copilot Studio ({envName(target?.environmentId ?? detail.environmentId)}){!deployed && <span className="muted small"> (it was never deployed)</span>}{several && <span className="muted small"> (several deployments: delete the cloud copy with the msagent CLI)</span>}</label>
      <label className="b-check"><input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} /> Delete the local project files</label>
      {cloud && <p className="model-note warn">Deleting the cloud agent cannot be undone. Flows and connections it used are left in place. The CLI also removes this project's agent records, so keep the files only if you plan to register them again with <code>msagent agent init</code>.</p>}
      {!cloud && deployed && files && <p className="model-note warn">The deployed agent stays in Copilot Studio; only the local files are removed.</p>}
      <div className="b-field">
        <label htmlFor="b-confirm">Type <strong>{name}</strong> to confirm</label>
        <input id="b-confirm" type="text" value={confirm} onChange={(e) => setConfirm(e.target.value)} disabled={!!busy} />
      </div>
      <div className="b-actions">
        <button type="button" className="apply danger" disabled={!matches || (!cloud && !files) || !!busy} onClick={() => void remove()}>Remove</button>
      </div>
      {notes.map((n) => <p key={n} className="model-note warn" role="status">⚠ {n}</p>)}
      <ErrorNote failure={error} />
    </details>
  );
}
