// Unit tests for per-turn cost arithmetic and the independent accuracy scorers. Inputs are fixed strings and numbers
// taken from real answers observed in this project; the scorers are pure, so no network is used. Run: npm test
import assert from "node:assert/strict";
import { PRICES, costFor } from "../server/cost.js";
import { agents, missionControl } from "../server/agents.js";
import { compareQuestion, compareQuestions, hasCheck, isCheckedComparePrompt, scoreAlerts, scoreCount, scoreKev, verdictFor } from "../server/compare.js";
import { deploymentsFor } from "../server/deployments.js";

const zero = { aiCredits: 0, creditsReported: true, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, ok: true };

const originals: Record<string, string> = {
  "seismicity-monitor": "How many M2+ earthquakes happened in the Permian Basin in the last 30 days? Give the total count and the largest event.",
  "zero-day-triage": "Which vulnerabilities did CISA most recently add to the Known Exploited Vulnerabilities catalog? List the 3 newest with CVE ID and date added.",
  "field-weather-advisor": "Are there any active NWS weather alerts for Midland, TX right now? Name each one, or say there are none.",
};
const followUpCoverage: Record<string, { topics: [RegExp, RegExp]; tools: string[] }> = {
  "seismicity-monitor": { topics: [/magnitude band.*M2-3.*M5\+/, /seven-day buckets.*incomplete.*truncation/], tools: ["get_recent_earthquakes"] },
  "zero-day-triage": { topics: [/same three CVEs.*remediation.*due dates/, /EPSS probabilities and percentiles.*score date/], tools: ["get_cisa_kev", "get_epss"] },
  "field-weather-advisor": { topics: [/Midland.*24-hour NWS forecast.*wind.*heat.*cold/, /forecast.*crane lift.*site procedures/], tools: ["get_hourly_forecast"] },
  "grid-market-analyst": { topics: [/N\.Y\.C\..*12 hours.*mean.*minimum.*maximum/, /actual load.*NYISO zone.*timestamps/], tools: ["get_price_history", "get_zonal_load"] },
  "renewable-forecaster": { topics: [/Phoenix.*48-hour.*wind capacity factors.*solar/, /50 MW solar.*MW.*MWh.*model assumptions/], tools: ["get_renewable_forecast"] },
  "github-triage": { topics: [/full issue details.*discussion.*reproduction.*affected versions/, /github\/copilot-sdk.*duplicate.*targeted search.*links/], tools: ["get_issue", "search_issues"] },
};

const tests: [string, () => void | Promise<void>][] = [
  ["structured questions preserve full original instructions and run-all ordering without punctuation parsing", () => {
    for (const agent of agents.filter((a) => deploymentsFor(a).length > 1)) {
      const questions = compareQuestions(agent);
      assert.equal(questions.length, 3, agent.id);
      assert.equal(questions[0], originals[agent.id] ?? agent.samplePrompts[0]);
      assert.equal(questions.join("\n\n"), compareQuestion(agent));
    }
    assert.deepEqual(compareQuestions({ id: "future-agent", samplePrompts: ["First sentence? Keep these instructions.\nAnother line?"] }),
      ["First sentence? Keep these instructions.\nAnother line?"]);
  }],
  ["only the unchanged original or full default prompt is eligible for its source check", () => {
    for (const agent of agents.filter((a) => deploymentsFor(a).length > 1)) {
      const questions = compareQuestions(agent);
      assert.equal(isCheckedComparePrompt(agent, questions[0]), hasCheck(agent.id));
      assert.equal(isCheckedComparePrompt(agent, compareQuestion(agent)), hasCheck(agent.id));
      for (const question of questions.slice(1)) assert.equal(isCheckedComparePrompt(agent, question), false);
      assert.equal(isCheckedComparePrompt(agent, `${questions[0]} Edited instructions.`), false);
      assert.equal(isCheckedComparePrompt(agent, [questions[0], "Edited follow-up"].join("\n\n")), false);
    }
  }],
  ["every Compare candidate retains the original prompt and appends exactly two globally unique questions", () => {
    const candidates = agents.filter((a) => deploymentsFor(a).length > 1);
    assert.deepEqual(candidates.map((a) => a.id).sort(), Object.keys(followUpCoverage).sort());
    const allQuestions = new Set<string>();
    for (const agent of candidates) {
      const original = originals[agent.id] ?? agent.samplePrompts[0];
      const prompt = compareQuestion(agent);
      assert.ok(prompt.startsWith(`${original}\n\n`), agent.id);
      const added = prompt.slice(original.length + 2).split("\n\n");
      assert.equal(added.length, 2, agent.id);
      for (const question of added) {
        assert.equal(question.match(/\?/g)?.length, 1, question);
        assert.ok(question.endsWith("?"), question);
        assert.ok(!original.includes(question), question);
        assert.ok(!agents.some((a) => a.samplePrompts.includes(question)), question);
        assert.ok(!allQuestions.has(question), question);
        allQuestions.add(question);
      }
      assert.equal(compareQuestion(agent), prompt, "Repeated default resolution must be stable");
    }
  }],
  ["added questions exercise each agent's own domain and available tools", () => {
    for (const agent of agents.filter((a) => deploymentsFor(a).length > 1)) {
      const coverage = followUpCoverage[agent.id];
      const added = compareQuestion(agent).split("\n\n").slice(1);
      coverage.topics.forEach((topic, i) => assert.match(added[i], topic, agent.id));
      for (const name of coverage.tools) assert.ok(agent.tools.some((t) => t.name === name), `${agent.id}: ${name}`);
    }
  }],
  ["Mission Control is SDK-only; non-Compare agents preserve their sample prompt fallback", () => {
    assert.deepEqual(deploymentsFor(missionControl).map((d) => d.runtime), ["sdk"]);
    assert.equal(compareQuestion(missionControl), missionControl.samplePrompts[0]);
    assert.equal(compareQuestion({ id: "future-agent", samplePrompts: ["Original sample?"] }), "Original sample?");
    assert.equal(hasCheck(missionControl.id), false);
  }],
  ["default verdicts preserve the original source checks and disclose unvalidated follow-ups", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("/count?")) return new Response("162");
      if (url.includes("earthquake.usgs.gov")) return Response.json({ features: [{ properties: { mag: 4, place: "Permian Basin" } }] });
      if (url.includes("cisa.gov")) return Response.json({
        count: 3, catalogVersion: "fixture",
        vulnerabilities: ["CVE-2026-10001", "CVE-2026-10002", "CVE-2026-10003"].map((cveID) => ({ cveID, dateAdded: "2026-11-13", vendorProject: "Fixture" })),
      });
      if (url.includes("api.weather.gov")) return Response.json({ features: [] });
      throw new Error(`Unexpected source request: ${url}`);
    };
    try {
      const answers: Record<string, string> = {
        "seismicity-monitor": "162 earthquakes. Magnitude bands and weekly trend were not retrieved.",
        "zero-day-triage": "CVE-2026-10001, CVE-2026-10002, CVE-2026-10003. Remediation deadlines and EPSS were not retrieved.",
        "field-weather-advisor": "No active NWS alerts for Midland, TX. Hourly forecast and lift window were not retrieved.",
      };
      for (const [id, answer] of Object.entries(answers)) {
        assert.equal(hasCheck(id), true);
        const verdict = await verdictFor(id, answer);
        assert.equal(verdict.status, "correct", id);
        assert.match(verdict.note, /Only the original source check.*additional questions are not independently validated/);
        assert.ok(verdict.truth, id);
      }
      assert.equal((await verdictFor("github-triage", "An issue summary")).status, "unchecked");
      assert.equal((await verdictFor("seismicity-monitor", "")).status, "wrong");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }],
  ["SDK cost is measured credits at $0.01", () => {
    const c = costFor("sdk", { ...zero, aiCredits: 3.12 });
    assert.equal(c.basis, "measured");
    assert.equal(c.usd, 0.0312);
  }],
  ["orchestrator cost says it excludes delegated specialists", () => {
    assert.match(costFor("sdk", { ...zero, aiCredits: 3.7 }, { orchestrator: true }).detail, /Excludes the specialist sessions/);
  }],
  ["Foundry cost is calculated from tokens and the list price", () => {
    const c = costFor("foundry", { ...zero, inputTokens: 10_221, cacheReadTokens: 17_408, outputTokens: 984 }, { model: "gpt-5.4-mini" });
    assert.equal(c.basis, "calculated");
    const p = PRICES.foundryModels["gpt-5.4-mini"];
    const expected = (10_221 * p.inputPerM + 17_408 * p.cachedInputPerM + 984 * p.outputPerM) / 1e6;
    assert.equal(c.usd, Math.round(expected * 1e4) / 1e4);
    assert.equal(c.usd, 0.0134);
    assert.match(c.units, /27,629 in \(17,408 cached\) \/ 984 out/);
  }],
  ["Foundry cost follows the serving model: dated names match, models without a confirmed price show no dollars", () => {
    const u = { ...zero, inputTokens: 1000, outputTokens: 100 };
    assert.equal(costFor("foundry", u, { model: "gpt-5.4-mini-2026-03-17" }).usd, costFor("foundry", u, { model: "gpt-5.4-mini" }).usd);
    const other = costFor("foundry", u, { model: "gpt-6-luna" });
    assert.equal(other.usd, null);
    assert.equal(other.basis, "unknown");
    assert.match(other.detail, /gpt-6-luna/);
  }],
  ["Foundry default without a confirmed price does not use the previous model's rates", () => {
    const c = costFor("foundry", { ...zero, inputTokens: 1000, outputTokens: 100 });
    assert.equal(c.usd, null);
    assert.equal(c.basis, "unknown");
    assert.match(c.detail, /gpt-5\.6-sol/);
  }],
  ["Foundry with no usage reports unknown, not zero", () => {
    assert.equal(costFor("foundry", zero).usd, null);
  }],
  ["Standard Studio is an estimate from the rate card, zero on failure", () => {
    assert.deepEqual([costFor("studio", zero).usd, costFor("studio", zero).basis], [0.02, "estimated"]);
    assert.equal(costFor("studio", { ...zero, ok: false }).usd, 0);
  }],
  ["Copilot harness cost is unknown", () => {
    const c = costFor("studio-gh", zero);
    assert.equal(c.usd, null);
    assert.equal(c.basis, "unknown");
  }],
  ["count: exact and near answers are correct, the standard agent's 38 is wrong", () => {
    assert.equal(scoreCount("**162 total** from the USGS catalog", 162).status, "correct");
    assert.equal(scoreCount("There were 160 earthquakes", 162).status, "correct");
    assert.equal(scoreCount("The search found 38 earthquakes in the last 30 days.", 158).status, "wrong");
  }],
  ["count: declining with coordinates in the text is declined, not wrong", () => {
    const text = "I was unable to retrieve a verified count. Use the bounding box 29N-36N, 106W-99W: https://earthquake.usgs.gov/fdsnws/event/1/count?minmagnitude=2&starttime=2026-10-11";
    assert.equal(scoreCount(text, 162).status, "declined");
  }],
  ["KEV: three newest IDs correct, mix partial, unrelated wrong, none declined", () => {
    const newest = ["CVE-2026-102895", "CVE-2026-123158", "CVE-2026-116779", "CVE-2026-123218", "CVE-2026-19868"];
    assert.equal(scoreKev("CVE-2026-123218, CVE-2026-116779 and CVE-2026-123158", newest).status, "correct");
    assert.equal(scoreKev("CVE-2026-123218, CVE-2020-0001, CVE-2021-1234", newest).status, "partial");
    assert.equal(scoreKev("CVE-2020-0001 CVE-2021-1234 CVE-2022-9999", newest).status, "wrong");
    assert.equal(scoreKev("I could not find the catalog entries.", newest).status, "declined");
  }],
  ["Unicode hyphens (non-breaking, en dash) in CVE IDs still count", () => {
    const newest = ["CVE-2026-102895", "CVE-2026-123158", "CVE-2026-116779"];
    assert.equal(scoreKev("CVE\u20112026\u2011102895, CVE\u20132026\u2013123158 and CVE\u20102026\u2010116779", newest).status, "correct");
  }],
  ["alerts: none-correct, stale advisory claim wrong, expired mention fine", () => {
    assert.equal(scoreAlerts("No active NWS alerts for Midland, TX right now.", []).status, "correct");
    assert.equal(scoreAlerts("There is an active Dense Fog Advisory for Midland through 10 AM CST.", []).status, "wrong");
    assert.equal(scoreAlerts("No active alerts. The earlier Dense Fog Advisory expired at 10 AM.", []).status, "correct");
    assert.equal(scoreAlerts("Conditions look calm.", []).status, "partial");
  }],
  ["alerts: active event must be named", () => {
    assert.equal(scoreAlerts("A Red Flag Warning is in effect.", ["Red Flag Warning"]).status, "correct");
    assert.equal(scoreAlerts("No alerts.", ["Red Flag Warning"]).status, "wrong");
  }],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${(e as Error).message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
