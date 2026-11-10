import { hooks } from "./hooks.js";

const USER_AGENT = "testpilot-agent-showcase/1.0 (demo app)";

export class SourceError extends Error {}

/** GET with a timeout. Throws SourceError with a message safe to show to the model/user. */
export async function getText(url: string, init: { headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<string> {
  const host = new URL(url).host;
  const t0 = performance.now();
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...init.headers },
    signal: AbortSignal.timeout(init.timeoutMs ?? 20_000),
  }).catch((e: Error) => {
    hooks.upstream?.({ host, ms: Math.round(performance.now() - t0), status: "error" });
    throw new SourceError(`Request to ${host} failed: ${e.message}`);
  });
  hooks.upstream?.({ host, ms: Math.round(performance.now() - t0), status: res.status });
  if (!res.ok) throw new SourceError(`${host} returned HTTP ${res.status}`);
  return res.text();
}

export async function getJson<T = any>(url: string, init: { headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<T> {
  return JSON.parse(await getText(url, { ...init, headers: { Accept: "application/json", ...init.headers } })) as T;
}

/** Wraps a tool body so failures come back as data the agent can report instead of aborting the turn. */
export async function safely<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Minimal CSV parser for the quoted, comma-separated files NYISO publishes. */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.trim().split(/\r?\n/);
  const split = (line: string) => [...line.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].slice(0, -1).map((m) => m[2] ?? m[1]);
  const header = split(lines[0]);
  return lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [header[i], v])));
}
