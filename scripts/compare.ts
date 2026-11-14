// Benchmarks every deployment of the three agents that have an independent source check, using the same endpoint as the
// Compare tab. Writes docs/compare-results.md and docs/compare-results.json.
//   npm start                      (another terminal; sign in to Copilot Studio in the app first)
//   npm run compare -- --runs 3    (default 3 runs per agent; each run asks all platforms at the same moment)
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3001";
const runs = Number(process.argv[process.argv.indexOf("--runs") + 1]) || 3;
const AGENTS = ["seismicity-monitor", "zero-day-triage", "field-weather-advisor"];
const LABEL: Record<string, string> = { sdk: "Copilot SDK Agent", studio: "Standard Harness Agent", "studio-gh": "Microsoft Copilot Harness Agent", foundry: "Microsoft Foundry Agent" };

interface Row { agent: string; runtime: string; verdict: string; note: string; totalMs: number; steps: number; usd: number | null; basis: string; units: string; error?: string }
const rows: Row[] = [];

for (const agent of AGENTS) {
  for (let i = 1; i <= runs; i++) {
    console.log(`${agent} run ${i}/${runs}`);
    const res = await fetch(`${base}/api/compare/run`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId: agent }) });
    const text = await res.text();
    for (const chunk of text.split("\n\n")) {
      if (!chunk.startsWith("data: ")) continue;
      const m = JSON.parse(chunk.slice(6));
      if (!m.result) continue;
      const r = m.result;
      rows.push({ agent, runtime: m.runtime, verdict: r.verdict.status, note: r.verdict.note, totalMs: r.stats.totalMs, steps: r.stats.steps, usd: r.stats.cost.usd, basis: r.stats.cost.basis, units: r.stats.cost.units, error: r.error });
    }
  }
}

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
const usd = (n: number | null | undefined) => (n === null || n === undefined || Number.isNaN(n) ? "unknown" : `$${n.toFixed(4)}`);
const stamp = new Date().toISOString();

const sections = AGENTS.map((agent) => {
  const body = Object.keys(LABEL).map((rt) => {
    const rs = rows.filter((r) => r.agent === agent && r.runtime === rt);
    if (!rs.length) return `| ${LABEL[rt]} | not deployed | | | | |`;
    const count = (v: string) => rs.filter((r) => r.verdict === v).length;
    const costs = rs.map((r) => r.usd).filter((n): n is number => n !== null);
    const basis = [...new Set(rs.map((r) => r.basis))].join("/");
    return `| ${LABEL[rt]} | ${count("correct")} correct, ${count("partial")} partial, ${count("wrong")} wrong, ${count("declined")} declined${rs.some((r) => r.error) ? `, ${rs.filter((r) => r.error).length} errored` : ""} | ${(median(rs.map((r) => r.totalMs)) / 1000).toFixed(1)} s | ${median(rs.map((r) => r.steps))} | ${costs.length ? usd(median(costs)) : "unknown"} (${basis}) | ${costs.length ? `$${(median(costs) * 1000).toFixed(2)}` : "unknown"} |`;
  });
  return `### ${agent}\n\n| Platform | Accuracy over ${runs} runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |\n|---|---|---|---|---|---|\n${body.join("\n")}`;
});

const md = `# Platform comparison results

Generated ${stamp} by \`npm run compare\`: each agent was asked its complete default prompt (original question plus two agent-specific questions) ${runs} times, every deployment at the same moment. Only the original source check (USGS count, CISA KEV IDs or NWS alert names) was scored by \`server/compare.ts\`; the added questions were not independently validated. The checks are heuristic; read the per-run notes in \`compare-results.json\`.

Cost basis: **measured** = reported by the service; **calculated** = reported tokens x published price; **estimated** = rate card applied to something the service does not report; **unknown** = no usage reported. Only the Copilot SDK figure is the service's own measurement.

${sections.join("\n\n")}
`;
writeFileSync(join(import.meta.dirname, "..", "docs", "compare-results.md"), md);
writeFileSync(join(import.meta.dirname, "..", "docs", "compare-results.json"), JSON.stringify({ generatedAt: stamp, runs, rows }, null, 2));
console.log(md);
