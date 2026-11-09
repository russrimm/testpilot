// Generates Copilot Studio agent workspaces from the showcase agent definitions and (optionally) deploys them.
//   npx tsx scripts/studio.ts                      -> generate workspaces in copilot-studio/
//   npx tsx scripts/studio.ts --deploy             -> generate, then pack + import solution + publish
//   npx tsx scripts/studio.ts --deploy --only github-triage
//   npx tsx scripts/studio.ts --delete             -> delete the deployed agents and their solutions
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agents } from "../server/agents.js";
import { studioInstructionsFor } from "../server/prompts.js";
import { STUDIO_PREFIX as PREFIX, studioDisplayName as displayName, studioSchemaName as schemaName } from "../server/studioNames.js";

const MAX_INSTRUCTIONS = 8000;
const root = join(import.meta.dirname, "..", "copilot-studio");

const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : null;
const selected = agents.filter((a) => a.studio !== false && (!only || only.includes(a.id)));

const pac = (...a: string[]) => execFileSync("pac", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function instructions(id: string): string {
  return studioInstructionsFor(agents.find((a) => a.id === id)!);
}

function agentYaml(id: string): string {
  const agent = agents.find((a) => a.id === id)!;
  const text = instructions(id);
  if (text.length > MAX_INSTRUCTIONS) throw new Error(`${id}: instructions are ${text.length} chars (limit ${MAX_INSTRUCTIONS})`);
  // Copilot Studio parses {...} in instructions as Power Fx.
  if (/[{}]/.test(text)) throw new Error(`${id}: instructions contain braces, which Copilot Studio parses as Power Fx`);
  const starters = agent.samplePrompts.slice(0, 6).map((p, i) => {
    const title = p.replace(/[^\w\s]/g, "").split(/\s+/).slice(0, 4).join(" ") || `Example ${i + 1}`;
    return `  - title: ${JSON.stringify(title)}\n    text: ${JSON.stringify(p)}`;
  });
  return [
    "mcs.metadata:",
    `  componentName: ${displayName(agent.name)}`,
    "kind: GptComponentMetadata",
    "instructions: |",
    ...text.split("\n").map((l) => (l ? `  ${l}` : "")),
    "conversationStarters:",
    ...starters,
    "gptCapabilities:",
    "  webBrowsing: true",
    "",
    "aISettings:",
    "  model:",
    "    modelNameHint: GPT5Chat",
    "",
  ].join("\n");
}

mkdirSync(root, { recursive: true });

if (args.includes("--delete")) {
  for (const a of selected) {
    console.log(`delete ${schemaName(a.name)}`);
    console.log(pac("copilot", "delete", "--bot", schemaName(a.name), "--confirm").trim().split("\n").slice(-1)[0]);
    console.log(pac("solution", "delete", "--solution-name", schemaName(a.name)).trim().split("\n").slice(-1)[0]);
  }
  process.exit(0);
}

for (const a of selected) {
  const dir = join(root, a.id);
  if (!existsSync(join(dir, "settings.mcs.yml"))) {
    pac("copilot", "init", "--name", displayName(a.name), "--publisher-prefix", PREFIX, "--instructions", "placeholder", "--project-dir", dir);
  }
  writeFileSync(join(dir, "agent.mcs.yml"), agentYaml(a.id));
  const settings = readFileSync(join(dir, "settings.mcs.yml"), "utf8");
  if (!settings.includes(`schemaName: ${schemaName(a.name)}`)) throw new Error(`${a.id}: unexpected schema name in settings.mcs.yml`);
  console.log(`generated ${a.id} (${instructions(a.id).length} chars of instructions)`);
}

if (args.includes("--deploy")) {
  const dist = join(root, "dist");
  mkdirSync(dist, { recursive: true });
  const failures: string[] = [];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  for (const a of selected) {
    const dir = join(root, a.id);
    const zip = join(dist, `${schemaName(a.name)}.zip`);
    console.log(`\n== deploying ${a.name}`);
    try {
      pac("copilot", "pack", "--publisher-prefix", PREFIX, "--project-dir", dir, "--solution-name", schemaName(a.name), "--output-path", dist);
      pac("solution", "import", "--path", zip, "--publish-changes", "--force-overwrite");
      // A freshly imported agent needs time to provision before it can be published.
      let published = false;
      for (let attempt = 1; attempt <= 6 && !published; attempt++) {
        await sleep(attempt === 1 ? 20_000 : 15_000);
        try {
          const out = pac("copilot", "publish", "--bot", schemaName(a.name));
          published = /Published successfully/i.test(out);
          console.log(out.trim().split("\n").slice(-1)[0]);
        } catch {
          console.log(`publish attempt ${attempt} failed, retrying`);
        }
      }
      if (!published) failures.push(a.id);
    } catch (e) {
      console.log(`ERROR ${a.id}: ${(e as Error).message.split("\n")[0]}`);
      failures.push(a.id);
    }
  }
  console.log(failures.length ? `\nFAILED: ${failures.join(", ")}` : "\nAll agents published.");
  process.exit(failures.length ? 1 : 0);
}
