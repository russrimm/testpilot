import { isDeepStrictEqual } from "node:util";
import { basename } from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";

/**
 * Reads and edits the instructions in a Copilot Studio agent workspace written by the msagent CLI.
 *
 * Two layouts exist. GitHub Copilot harness agents ("cli") keep them in settings.mcs.yml under
 * configuration.agentSettings.instructions.segments; Standard agents ("classic") keep them in agent.mcs.yml as `instructions`.
 */

export type AgentFlavor = "cli" | "classic";

export interface AgentFileInfo {
  flavor: AgentFlavor;
  /** The instruction text (several segments are joined by a blank line). */
  text: string;
  /** False when the file is not in a shape this editor can change without guessing. */
  editable: boolean;
  reason?: string;
  /** The model series (GitHub Copilot harness) or model hint (Standard) the file configures. */
  model?: string;
}

const CLI_SEGMENTS = ["configuration", "agentSettings", "instructions", "segments"] as const;
const stripBom = (s: string) => s.replace(/^\uFEFF/, "");
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** What the workspace file holds, or undefined when it is not an agent definition file this module understands. */
export function readAgentFile(file: string, source: string): AgentFileInfo | undefined {
  const name = basename(file).toLowerCase();
  if (name !== "settings.mcs.yml" && name !== "agent.mcs.yml") return undefined;
  const doc = parseDocument(stripBom(source));
  if (doc.errors.length) return undefined;

  if (name === "settings.mcs.yml") {
    const segments = doc.getIn([...CLI_SEGMENTS], true);
    if (!isSeq(segments)) return undefined;
    const parts = segments.items.map((item) => (isMap(item) ? { kind: item.get("kind"), value: item.get("value") } : undefined));
    const values = parts.flatMap((p) => (typeof p?.value === "string" ? [p.value] : []));
    const single = parts.length === 1 && parts[0]?.kind === "StaticSegment" && values.length === 1;
    return {
      flavor: "cli",
      text: values.join("\n\n").replace(/\s+$/, ""),
      editable: single,
      reason: single ? undefined : "These instructions are made of several segments or a segment type this editor does not change. Edit settings.mcs.yml directly.",
      model: text(doc.getIn(["configuration", "agentSettings", "model", "series"])),
    };
  }

  const instructions = doc.get("instructions");
  if (typeof instructions !== "string") return undefined;
  return { flavor: "classic", text: instructions.replace(/\s+$/, ""), editable: true, model: text(doc.getIn(["aISettings", "model", "modelNameHint"])) };
}

/**
 * The file's text with its instructions replaced. Only the instruction value changes: the result is parsed again and compared with
 * the original document, and anything else that differs aborts the edit, so a surprise in the file can never be written back.
 */
export function writeInstructions(file: string, source: string, next: string): string {
  const info = readAgentFile(file, source);
  if (!info) throw new Error(`${basename(file)} does not hold instructions this editor understands.`);
  if (!info.editable) throw new Error(info.reason ?? "These instructions cannot be edited here.");

  const bom = source.startsWith("\uFEFF");
  const body = stripBom(source);
  const crlf = body.includes("\r\n") && !/(^|[^\r])\n/.test(body);
  const path: (string | number)[] = info.flavor === "cli" ? [...CLI_SEGMENTS, 0, "value"] : ["instructions"];

  const doc = parseDocument(body);
  const expected = structuredClone(doc.toJS()) as Record<string, unknown>;
  let cursor: any = expected;
  for (const key of path.slice(0, -1)) cursor = cursor[key];
  cursor[path[path.length - 1]] = next;

  doc.setIn(path, next);
  // lineWidth 0 keeps long instructions on one logical line instead of folding them.
  const out = doc.toString({ lineWidth: 0 });
  const check = parseDocument(out);
  if (check.errors.length || !isDeepStrictEqual(check.toJS(), expected)) throw new Error("The edited file did not round-trip cleanly, so nothing was written. Edit the file directly instead.");
  return (bom ? "\uFEFF" : "") + (crlf ? out.replace(/\n/g, "\r\n") : out);
}
