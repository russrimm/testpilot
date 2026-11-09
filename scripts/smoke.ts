// Usage: start the server (`npm start`), then `npm run smoke`.
// Chats with every agent over the Copilot SDK runtime and checks that live-data tools were called and
// that no tool returned an error. Each case needs an authenticated Copilot environment and internet access.
const base = process.env.BASE_URL ?? "http://127.0.0.1:3001";
export {};

const cases = [
  { agentId: "github-triage", message: "Triage the 10 newest open issues in github/copilot-sdk. Group by theme.", expectTool: "list_issues" },
  { agentId: "field-weather-advisor", message: "Any weather alerts or hazards for operations near Midland, TX in the next 24 hours?", expectTool: "get_hourly_forecast" },
  { agentId: "seismicity-monitor", message: "Summarize the last 30 days of M2+ earthquakes in the Permian Basin.", expectTool: "get_recent_earthquakes" },
  { agentId: "grid-market-analyst", message: "Which NYISO zones have the highest prices right now, and is congestion the reason?", expectTool: "get_latest_prices" },
  { agentId: "renewable-forecaster", message: "Forecast solar output for Phoenix, AZ over the next 48 hours.", expectTool: "get_renewable_forecast" },
];

const agents = (await (await fetch(`${base}/api/agents`)).json()) as { id: string }[];
console.log(`agents: ${agents.length}`);
if (agents.length !== 5) throw new Error("expected exactly 5 agents");

let failed = false;
for (const c of cases) {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId: crypto.randomUUID(), ...c }),
  });
  const text = await res.text();
  const events = text.split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
  const tools = events.filter((e) => e.type === "tool_start").map((e) => e.name);
  const toolResults = events.filter((e) => e.type === "tool_end");
  const toolErrors = toolResults.filter((e) => !e.success || /^\{"error"/.test(e.result)).map((e) => e.result.slice(0, 120));
  const reply = events.filter((e) => e.type === "delta").map((e) => e.text).join("");
  const errors = events.filter((e) => e.type === "error").map((e) => e.message);
  const ok = tools.includes(c.expectTool) && toolErrors.length === 0 && reply.length > 80 && events.at(-1)?.type === "done" && errors.length === 0;
  console.log(`${ok ? "PASS" : "FAIL"} ${c.agentId} tools=[${tools.join(",")}] replyChars=${reply.length}`, [...errors, ...toolErrors]);
  if (!ok) failed = true;
}
process.exit(failed ? 1 : 0);
