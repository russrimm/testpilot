import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, extname, join } from "node:path";

/**
 * Thin, shell-free wrapper around the Copilot Studio CLI (`msagent`, package Microsoft.Agents.Hosting.Cli, preview).
 * Everything is passed as an argument vector, never through a shell, so user-supplied text cannot become a command.
 */

export interface CliRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** True when output exceeded the capture limit and the process was stopped. */
  truncated: boolean;
  ms: number;
}

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Called with each complete output line as it arrives (already redacted). */
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
}

export type Runner = (args: string[], options?: RunOptions) => Promise<CliRun>;

export interface Launcher {
  path: string;
  source: "MSAGENT_PATH" | "dotnet tools" | "PATH";
}

export class MsagentNotFoundError extends Error {
  constructor() {
    super("The msagent CLI was not found. Install it with `dotnet tool install --global Microsoft.Agents.Hosting.Cli --prerelease`, or set MSAGENT_PATH to its full path.");
    this.name = "MsagentNotFoundError";
  }
}

const WIN = process.platform === "win32";
const MAX_CAPTURE = 8 * 1024 * 1024;
const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * The real executable behind a .NET tool launcher. On Windows the tool shim for this CLI is a .cmd script, which Node refuses
 * to start without a shell; reading the shim avoids running anything through cmd.exe. Returns undefined when it cannot be read.
 */
export function resolveShim(file: string): string | undefined {
  if (!WIN || ![".cmd", ".bat"].includes(extname(file).toLowerCase())) return file;
  try {
    const match = /"%~dp0([^"]+\.exe)"/i.exec(readFileSync(file, "utf8"));
    const target = match && join(dirname(file), match[1]);
    return target && existsSync(target) ? target : undefined;
  } catch {
    return undefined;
  }
}

/** Finds msagent: MSAGENT_PATH, then the default .NET global tools folder, then PATH. */
export function findMsagent(env: NodeJS.ProcessEnv = process.env): Launcher | undefined {
  const names = WIN ? ["msagent.exe", "msagent.cmd"] : ["msagent"];
  const candidates: Launcher[] = [];
  if (env.MSAGENT_PATH) candidates.push({ path: env.MSAGENT_PATH, source: "MSAGENT_PATH" });
  const toolsDir = join(env.DOTNET_CLI_HOME || homedir(), ".dotnet", "tools");
  for (const name of names) candidates.push({ path: join(toolsDir, name), source: "dotnet tools" });
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) for (const name of names) candidates.push({ path: join(dir, name), source: "PATH" });

  for (const c of candidates) {
    if (!isFile(c.path)) continue;
    const exe = resolveShim(c.path);
    if (exe) return { path: exe, source: c.source };
  }
  return undefined;
}

/** Removes credential-shaped text and terminal escapes from CLI output before it is stored or shown. */
export function redact(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
      .replace(/(Bearer\s+)\S+/gi, "$1[redacted]")
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[redacted]")
      .replace(/((?:password|secret|token|key|sig|sv)=)[^&\s]+/gi, "$1[redacted]")
  );
}

/** The child's environment: the server's, minus credentials this app holds for other purposes. */
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, AH_CLI_SKIP_UPDATE_CHECK: "true", NO_COLOR: "1", DOTNET_NOLOGO: "1" };
  for (const secret of ["GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GITHUB_TOKEN", "MCP_API_KEY"]) delete env[secret];
  return env;
}

export const runMsagent: Runner = (args, options = {}) => {
  const launcher = findMsagent();
  if (!launcher) return Promise.reject(new MsagentNotFoundError());
  return new Promise((resolve) => {
    const started = Date.now();
    const out = { stdout: "", stderr: "" };
    const partial = { stdout: "", stderr: "" };
    let timedOut = false;
    let aborted = false;
    let truncated = false;
    let settled = false;

    const child = spawn(launcher.path, args, { cwd: options.cwd, env: childEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      for (const stream of ["stdout", "stderr"] as const) if (partial[stream].trim()) options.onLine?.(redact(partial[stream]), stream);
      resolve({ exitCode, stdout: out.stdout, stderr: out.stderr, timedOut, aborted, truncated, ms: Date.now() - started });
    };
    const onAbort = () => {
      aborted = true;
      child.kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs ?? 60_000);
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });

    const collect = (stream: "stdout" | "stderr") => (chunk: string) => {
      if (out[stream].length + chunk.length > MAX_CAPTURE) {
        truncated = true;
        child.kill();
        return;
      }
      out[stream] += chunk;
      if (!options.onLine) return;
      const lines = (partial[stream] + chunk).split(/\r?\n/);
      partial[stream] = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) options.onLine(redact(line), stream);
    };
    child.stdout.setEncoding("utf8").on("data", collect("stdout"));
    child.stderr.setEncoding("utf8").on("data", collect("stderr"));
    child.on("error", (e) => {
      out.stderr += e.message;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
};

/** A copy of a JSON object whose keys start in lower case, so output reads the same whether the CLI serializes camelCase or PascalCase. */
export const lowerFirst = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.charAt(0).toLowerCase() + k.slice(1), v]));

/** The JSON document a command printed under `--json`, or undefined when stdout holds none. */
export function parseJson(stdout: string): Record<string, unknown> | undefined {
  const text = stdout.replace(/^\uFEFF/, "").trim();
  for (const candidate of [text, text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)]) {
    if (!candidate.startsWith("{")) continue;
    try {
      const value = JSON.parse(candidate) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) return lowerFirst(value as Record<string, unknown>);
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

/** An actionable, secret-free error carrying an HTTP status for the route layer. Raised for failed CLI runs and rejected requests alike. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail: { exitCode?: number | null; errorCode?: number; errorKind?: string; remediation?: string } = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** Turns a failed run into an ApiError: the CLI's own message and remediation when it printed them, otherwise the output tail. */
export function failureFrom(run: CliRun, doc: Record<string, unknown> | undefined, label: string): ApiError {
  if (run.timedOut) return new ApiError(`${label} timed out. The CLI may still be working; check the project state before retrying.`, 504, { exitCode: run.exitCode });
  if (run.truncated) return new ApiError(`${label} produced more output than the app keeps, so it was stopped.`, 502, { exitCode: run.exitCode });
  if (run.aborted) return new ApiError(`${label} was canceled.`, 499, { exitCode: run.exitCode });
  const message = str(doc?.errorMessage);
  const tail = redact(`${run.stderr}\n${run.stdout}`).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-4).join(" | ");
  // 3 = sign-in or interaction required, 2 = invalid usage, configuration or context, 1 = the operation failed.
  const status = run.exitCode === 3 ? 401 : run.exitCode === 2 ? 422 : 502;
  const remediation = str(doc?.remediation);
  return new ApiError(redact(message ?? (tail.slice(0, 500) || `${label} failed (exit ${run.exitCode ?? "none"}).`)), status, {
    exitCode: run.exitCode,
    errorCode: typeof doc?.errorCode === "number" ? doc.errorCode : undefined,
    errorKind: str(doc?.errorKind),
    remediation: remediation && redact(remediation),
  });
}

/** Runs a command that prints one JSON envelope and returns it, or throws an ApiError when the command failed. */
export async function runJson(run: Runner, args: string[], label: string, options?: RunOptions): Promise<Record<string, unknown>> {
  const result = await run([...args, "--json"], options);
  const doc = parseJson(result.stdout);
  if (result.exitCode !== 0 || !doc || doc.success === false) throw failureFrom(result, doc, label);
  return doc;
}
