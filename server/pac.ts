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

export async function pacAsync(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await run(PAC, args, { encoding: "utf8", cwd, maxBuffer: 20 * 1024 * 1024, timeout: 10 * 60_000 });
  return stdout;
}
