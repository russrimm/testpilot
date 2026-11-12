import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

/**
 * The Power Platform CLI. A `pac.cmd` launcher from another install (for example the VS Code extension) can shadow the .NET
 * tool earlier on PATH and fail with "No Microsoft.PowerApps.CLI has been installed", so the .NET tool is preferred.
 * Override with PAC_PATH.
 */
const dotnetTool = join(homedir(), ".dotnet", "tools", process.platform === "win32" ? "pac.exe" : "pac");
export const PAC = process.env.PAC_PATH || (existsSync(dotnetTool) ? dotnetTool : "pac");

const run = promisify(execFile);

export const pacSync = (...args: string[]) => execFileSync(PAC, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const BANNER = /^(Connected as|Microsoft PowerPlatform CLI|Version:|Online documentation|Feedback, Suggestions)/;

/** A short, secret-free reason for a failed pac call. pac reports errors on stdout, which execFile leaves out of its message. */
export function describePacFailure(args: string[], err: unknown): string {
  const e = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean };
  const output = `${e.stdout ?? ""}\n${e.stderr ?? ""}`
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/(Bearer\s+)\S+/gi, "$1[redacted]")
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[redacted]")
    .replace(/((?:password|secret|token|key|sig|sv)=)[^&\s]+/gi, "$1[redacted]");
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !BANNER.test(l));
  const detail = (lines.slice(-6).join(" | ") || (e.killed ? "timed out" : "no output")).slice(0, 600);
  return `pac ${args.slice(0, 2).join(" ")} failed: ${detail}`;
}

export async function pacAsync(args: string[], cwd?: string): Promise<string> {
  try {
    const { stdout } = await run(PAC, args, { encoding: "utf8", cwd, maxBuffer: 20 * 1024 * 1024, timeout: 10 * 60_000 });
    return stdout;
  } catch (e) {
    throw new Error(describePacFailure(args, e), { cause: e });
  }
}
