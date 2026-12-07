// Generates docs/agents.md: each agent's prompt hierarchy (platform > parent > original > tools > deployment > user)
// and its deployments, straight from the code that builds and deploys them so the docs cannot drift.
//   npm run docs
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIVE_DATA_RULES, agents, missionControl, specialists, systemMessageFor } from "../server/agents.js";
import { studioInstructionsFor, studioRuntimeLayer } from "../server/prompts.js";
import { STUDIO_PREFIX, studioDisplayName, studioSchemaName } from "../server/studioNames.js";
import type { AgentDefinition, Vertical } from "../server/types.js";

const VERTICAL: Record<Vertical, string> = { "cross-industry": "Cross-industry", "oil-gas": "Oil & Gas", energy: "Energy & Utilities" };

/** Published Copilot IDs, if `pac` is signed in to the target environment. Absent IDs are simply omitted. */
function deployedIds(): Map<string, string> {
  const ids = new Map<string, string>();
  try {
    const out = execFileSync("pac", ["copilot", "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^(.*?)\s+([0-9a-f]{8}-[0-9a-f-]{27})\s+(\w+)/i);
      if (m) ids.set(m[1].trim(), m[2]);
    }
  } catch {
    // pac unavailable or not authenticated
  }
  return ids;
}

const cell = (s: string | undefined) => (s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const fence = (text: string) => "```text\n" + text + "\n```";
const params = (t: AgentDefinition["tools"][number]) => {
  const props = (t.parameters as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
  const required = new Set((t.parameters as { required?: string[] } | undefined)?.required ?? []);
  const names = Object.keys(props).map((p) => (required.has(p) ? p : `${p}?`));
  return names.length ? names.join(", ") : "none";
};

function agentSection(a: AgentDefinition, ids: Map<string, string>, n: number): string {
  const display = studioDisplayName(a.name);
  const schema = studioSchemaName(a.name);
  const sdkPrompt = systemMessageFor(a);
  const studioPrompt = studioInstructionsFor(a);
  const id = ids.get(display);

  return `## ${n}. ${a.icon} ${a.name}

**${VERTICAL[a.vertical]}** · id \`${a.id}\` · ${a.tagline}

${a.description}

### Prompt hierarchy

Parents sit above children and are inherited by everything beneath them.

\`\`\`text
L0  Platform prompt .............. managed by the runtime (not editable here)
 └─ L1  Parent prompt ............ shared by all ${agents.length} agents  (LIVE_DATA_RULES, server/agents.ts)
     └─ L2  Original prompt ...... this agent only                (prompt, server/agents.ts)
         ├─ L3  Tools ............ ${a.tools.map((t) => t.name).join(", ")}
         ├─ L4  Deployment layer . SDK: tool permissions + sandbox | Studio: runtime layer + web sources
         └─ L5  User prompt ...... what the person asks, per conversation
\`\`\`

\`\`\`mermaid
flowchart TD
  L0["L0 Platform prompt<br/>(Copilot runtime / Copilot Studio orchestrator)"]
  L1["L1 Parent prompt<br/>LIVE_DATA_RULES (shared)"]
  L2["L2 Original prompt<br/>${a.name.replace(/&/g, "and")}"]
  L3["L3 Tools<br/>${a.tools.length} live data tool${a.tools.length === 1 ? "" : "s"}"]
  SDK["Deployment A: Copilot SDK session<br/>typed tools, live APIs"]
  STU["Deployment B: Copilot Studio agent<br/>${schema}"]
  L5["L5 User prompt"]
  L0 --> L1 --> L2 --> L3
  L3 --> SDK
  L2 --> STU
  SDK --> L5
  STU --> L5
\`\`\`

### L1 · Parent prompt (inherited, shared)

${fence(LIVE_DATA_RULES)}

### L2 · Original prompt (this agent)

${fence(a.prompt)}

**Composed system message (SDK runtime)** is the original prompt followed by the parent prompt, appended after the
platform's own prompt (\`systemMessage.mode = "append"\`). ${sdkPrompt.length.toLocaleString()} characters.

### L3 · Tools

| Tool | Parameters (\`?\` = optional) | Purpose |
|---|---|---|
${a.tools.map((t) => `| \`${t.name}\` | ${cell(params(t))} | ${cell(t.description)} |`).join("\n")}

### L4 · Deployments

| | A. Copilot SDK runtime | B. Copilot Studio agent |
|---|---|---|
| **Where it runs** | Copilot session created per conversation by \`server/sessions.ts\` | Published agent in the Power Platform environment |
| **Identity** | session id (per chat) | \`${display}\` · schema \`${schema}\` · solution \`${schema}\`${id ? ` · Copilot ID \`${id}\`` : ""} |
| **Prompt** | L2 + L1 (${sdkPrompt.length.toLocaleString()} chars) | L2 + L1 + Studio runtime layer (${studioPrompt.length.toLocaleString()} chars) |
| **Live data** | typed tools call the APIs directly | built-in web search over the sources below |
| **Guardrails** | \`availableTools: ["custom:*"]\`; permission handler rejects shell, file and URL access; temp working dir | web browsing only; no connectors, no knowledge uploads |
| **Deployed by** | \`npm start\` | \`npm run studio:deploy\` (workspace \`copilot-studio/${a.id}/\`, publisher prefix \`${STUDIO_PREFIX}\`) |
| **Trace** | tool calls and results shown in the UI | whole-message replies only |

**Copilot Studio runtime layer** (added only in deployment B, after L1/L2):

${fence(studioRuntimeLayer(a))}

<details>
<summary>Full instructions deployed to Copilot Studio</summary>

${fence(studioInstructionsFor(a))}

</details>

### L5 · User prompts (conversation starters)

${a.samplePrompts.map((p) => `- ${p}`).join("\n")}
`;
}

const ids = deployedIds();

function orchestratorSection(a: AgentDefinition, n: number): string {
  const sdkPrompt = systemMessageFor(a);
  return `## ${n}. ${a.icon} ${a.name} (orchestrator)

**${VERTICAL[a.vertical]}** · id \`${a.id}\` · ${a.tagline}

${a.description}

This is the **agentic deployment**: a parent agent that deploys other agents. It owns no data tools. Each \`consult_agent\`
call starts the named specialist as its **own Copilot SDK session**, with that specialist's own L2 prompt, the shared L1
parent prompt and its own live-data tools. The specialist's answer, tool list and AI-credit cost come back to Mission
Control, which writes the combined brief.

### Delegation hierarchy (runtime)

\`\`\`text
L0  Platform prompt ................ managed by the runtime
 └─ L1  Parent prompt .............. LIVE_DATA_RULES (shared by all ${agents.length} agents)
     └─ L2  Original prompt ........ ${a.name} (this section)
         ├─ L3  Tools .............. ${a.tools.map((t) => t.name).join(", ")}
         └─ consult_agent starts, in parallel (max 3 at once, 2 minute limit each, no nested delegation):
${specialists.map((s, i) => `             ${i === specialists.length - 1 ? "└─" : "├─"} ${s.name} (${s.id}): its L2 prompt + L1 + tools [${s.tools.map((t) => t.name).join(", ")}]`).join("\n")}
\`\`\`

\`\`\`mermaid
flowchart TD
  L1["L1 Parent prompt<br/>LIVE_DATA_RULES"]
  MC["L2 ${a.icon} ${a.name}<br/>orchestrator: list_specialists, consult_agent"]
  L1 --> MC
${specialists.map((s, i) => `  MC -->|consult_agent| S${i}["L2 ${s.icon} ${s.name.replace(/&/g, "and")}<br/>own session, own tools"]`).join("\n")}
  U["L5 User prompt"] --> MC
\`\`\`

### How delegation is recorded

Every delegated session is a normal turn in monitoring, tagged **via Mission Control**, so the **Monitoring** tab and
\`/metrics\` attribute tokens and AI credits to the specialist that spent them. A brief's total cost is the Mission Control
turn plus its delegated turns; the "Consulted" table in the answer lists the specialists' credits.

### L1 · Parent prompt (inherited, shared)

${fence(LIVE_DATA_RULES)}

### L2 · Original prompt (this agent)

${fence(a.prompt)}

**Composed system message (SDK runtime)** is the original prompt followed by the parent prompt: ${sdkPrompt.length.toLocaleString()} characters.

### L3 · Tools

| Tool | Parameters (\`?\` = optional) | Purpose |
|---|---|---|
${a.tools.map((t) => `| \`${t.name}\` | ${cell(params(t))} | ${cell(t.description)} |`).join("\n")}

### L4 · Deployment

| | Copilot SDK runtime | Copilot Studio |
|---|---|---|
| **Where it runs** | Copilot session created per conversation by \`server/sessions.ts\`; specialists are started by \`ConversationManager.consult()\` | **Not deployed.** Copilot Studio agents cannot call this app's other agents |
| **Orchestration** | \`server/orchestrator.ts\` (\`list_specialists\`, \`consult_agent\`) | n/a |
| **Guardrails** | \`availableTools: ["custom:*"]\`; shell, file and URL access rejected; specialists cannot delegate again | n/a |

**Why not Microsoft Agent Framework?** Agent Framework supports Python and .NET only, not TypeScript, so this orchestrator
uses the Copilot SDK's custom tools. The pattern maps directly: \`consult_agent\` is an agent-as-tool call (Agent Framework's
\`as_tool()\` or a handoff/concurrent orchestration), and the specialist sessions are the participating agents.

### L5 · User prompts (conversation starters)

${a.samplePrompts.map((p) => `- ${p}`).join("\n")}
`;
}
const doc = `# Agents: prompt hierarchy and deployments

> Generated by \`npm run docs\` from \`server/agents.ts\`, \`server/prompts.ts\` and \`server/studioNames.ts\`. Do not edit by hand.

Each agent is built from stacked prompt layers and shipped to two runtimes. Layers higher up are **parents**: every
child inherits them and cannot remove them. The **original prompt** is the only layer written per agent.

![Agents tab with the Copilot SDK filter on and Induced Seismicity Monitor selected, showing its tools, current model, and suggested questions.](app/agent-chat.png)

*Each gallery card is one deployed agent. The header lists the tools that agent can call, and the model row shows which model it uses.*

The ${specialists.length} specialists each ship to both runtimes. **${missionControl.name}** is the agentic layer on top: it ships to the
Copilot SDK runtime only and, at run time, starts the specialists as its own child agents (see its section and the dotted
edges in the diagram).

| Layer | What it is | Scope | Where it lives |
|---|---|---|---|
| L0 Platform | The runtime's own system prompt | every session | managed by GitHub Copilot (SDK) or Copilot Studio |
| L1 Parent | Live-data and citation rules | all ${agents.length} agents, both runtimes | \`LIVE_DATA_RULES\` in \`server/agents.ts\` |
| L2 Original | The agent's role and method | one agent | \`prompt\` in \`server/agents.ts\` |
| L3 Tools | Live API capabilities the prompt refers to | one agent | \`server/sources/*.ts\` |
| L4 Deployment | Runtime-specific adaptation and guardrails | per runtime | \`server/sessions.ts\`, \`server/prompts.ts\` |
| L5 User | What the person asks | one conversation | the chat UI |

\`\`\`mermaid
flowchart TD
  L0["L0 Platform prompt<br/>managed by the runtime"]
  L1["L1 Parent prompt<br/>LIVE_DATA_RULES, shared by all agents"]
  L0 --> L1
${specialists.map((a, i) => `  L1 --> A${i}["L2 ${a.icon} ${a.name.replace(/&/g, "and")}<br/>${VERTICAL[a.vertical]}"]`).join("\n")}
${specialists.map((_, i) => `  A${i} --> S${i}["SDK session"]\n  A${i} --> C${i}["Studio agent"]`).join("\n")}
  L1 --> MC["L2 ${missionControl.icon} ${missionControl.name}<br/>orchestrator, SDK only"]
${specialists.map((_, i) => `  MC -.->|consult_agent| A${i}`).join("\n")}
\`\`\`

## Deployments at a glance

| Agent | Vertical | A. SDK runtime tools | B. Copilot Studio schema name | Copilot ID |
|---|---|---|---|---|
${agents.map((a) => `| [${a.icon} ${a.name}](#${agents.indexOf(a) + 1}--${a.name.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/ /g, "-")}${a.orchestrator ? "-orchestrator" : ""}) | ${VERTICAL[a.vertical]} | ${a.tools.map((t) => `\`${t.name}\``).join(", ")} | ${a.studio === false ? "none (SDK only)" : `\`${studioSchemaName(a.name)}\``} | ${a.studio === false ? "n/a" : ids.get(studioDisplayName(a.name)) ? `\`${ids.get(studioDisplayName(a.name))}\`` : "n/a"} |`).join("\n")}

**Composition order.** The inheritance above is about authority; the text order inside the composed prompt is
*original prompt, then parent prompt* (and in Studio, then the runtime layer). The SDK appends this after the platform
prompt, so the platform prompt always comes first.

${[...specialists.map((a, i) => agentSection(a, ids, i + 1)), orchestratorSection(missionControl, specialists.length + 1)].join("\n---\n\n")}`;

const out = join(import.meta.dirname, "..", "docs");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "agents.md"), doc);
console.log(`wrote docs/agents.md (${doc.length.toLocaleString()} chars, ${agents.length} agents, ${specialists.filter((a) => ids.has(studioDisplayName(a.name))).length} Studio IDs resolved)`);
