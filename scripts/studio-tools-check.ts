// Verifies that every Copilot Studio agent (Standard and GitHub harness) can use the same tools as the SDK and Foundry versions of
// the same agent, by asking each agent to list the tools it can call. Needs the app running (npm start), the MCP server and its
// tunnel up, and a signed-in Studio session.
//   npm run studio:tools
// Copilot Studio exposes no tool inventory API, so this relies on the agent's own listing of its tool names, which names real
// function bindings (not a guess about itself) and is cross-checked by the unit tests of the YAML that produces it.
import { specialists } from "../server/agents.js";
import { dataTools } from "../server/agents.js";
import { expectedTools } from "../server/studioTools.js";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3001";
const QUESTION = "List the exact names of every tool you can call in this conversation (MCP tools, web search, knowledge search, code execution, anything). Output only a comma-separated list of names, no commentary. Do not call any tool.";
const allTyped = dataTools.map((t) => t.name);

async function ask(agentId: string, runtime: "studio" | "studio-gh"): Promise<string[]> {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId: crypto.randomUUID(), agentId, runtime, message: QUESTION }),
    signal: AbortSignal.timeout(280_000),
  });
  const text = await res.text();
  const reply = [...text.matchAll(/"type":"delta","text":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string).join("");
  if (!reply.trim()) throw new Error(`no answer: ${text.slice(0, 200)}`);
  return reply.split(/[,\s]+/).map((t) => t.replace(/^functions\./, "").trim()).filter(Boolean);
}

/** The typed tool name inside a Studio tool binding such as "Bropilot-data-tools1-get_epss". */
const typedIn = (names: string[]) => allTyped.filter((t) => names.some((n) => n === t || n.endsWith(`-${t}`)));

interface Row {
  agent: string;
  platform: string;
  ok: boolean;
  detail: string;
}
const rows: Row[] = [];

await Promise.all(
  specialists.flatMap((a) =>
    (["studio", "studio-gh"] as const).map(async (runtime) => {
      const want = expectedTools(a.id);
      const platform = runtime === "studio" ? "Standard" : "GitHub harness";
      try {
        const names = await ask(a.id, runtime);
        const typed = typedIn(names);
        const missing = want.typed.filter((t) => !typed.includes(t));
        const extra = typed.filter((t) => !want.typed.includes(t));
        const web = runtime === "studio" ? names.includes("UniversalSearchTool") : names.includes("web_search") && names.includes("browse");
        const code = runtime === "studio" ? names.includes("CodeTool") : names.includes("bash");
        const problems: string[] = [];
        if (missing.length) problems.push(`missing ${missing.join(", ")}`);
        if (!web) problems.push("no web search");
        if (want.code && !code) problems.push("no code execution");
        // Extra typed tools are a known limit on the GitHub harness (its MCP tool cannot be limited from code); on Standard they are a failure.
        const notes: string[] = [];
        if (extra.length) (runtime === "studio" ? problems : notes).push(`${extra.length} extra typed tools`);
        if (!want.code && code) notes.push(runtime === "studio-gh" ? "has bash (built in, cannot be turned off)" : "code interpreter is on but Foundry has no shell");
        rows.push({ agent: a.id, platform, ok: problems.length === 0, detail: [...problems, ...notes].join("; ") || `${typed.length} typed tools, web${want.code ? ", code" : ""}` });
      } catch (e) {
        rows.push({ agent: a.id, platform, ok: false, detail: (e as Error).message });
      }
    }),
  ),
);

rows.sort((a, b) => a.agent.localeCompare(b.agent) || a.platform.localeCompare(b.platform));
for (const r of rows) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.agent.padEnd(24)} ${r.platform.padEnd(15)} ${r.detail}`);
const failed = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length - failed}/${rows.length} agents have the expected tools`);
process.exit(failed ? 1 : 0);
