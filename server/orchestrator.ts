import { tool, type AgentDefinition } from "./types.js";

export interface ConsultResult {
  agent: string;
  answer: string;
  toolsUsed: string[];
  toolErrors: string[];
  aiCredits: number;
  seconds: number;
}

type ConsultRunner = (agentId: string, question: string) => Promise<ConsultResult | { error: string }>;
let runner: ConsultRunner | undefined;

/** The session manager registers how a specialist is actually run, so this module stays free of runtime imports. */
export const setConsultRunner = (fn: ConsultRunner) => {
  runner = fn;
};

export const MISSION_CONTROL_ID = "mission-control";

/**
 * Mission Control: a parent agent with no data tools of its own. It delegates to the specialist agents, each of which
 * runs as its own session with its own prompt and tools, then synthesizes one brief.
 */
export function makeMissionControl(specialists: AgentDefinition[]): AgentDefinition {
  const listAgents = tool(
    "list_specialists",
    "List the specialist agents you can consult, with their ids, what they cover and the live data tools each one uses.",
    {},
    [],
    () =>
      specialists.map((a) => ({ id: a.id, name: a.name, vertical: a.vertical, covers: a.description, tools: a.tools.map((t) => t.name) })),
  );

  const consultAgent = tool<{ agent_id: string; question: string }>(
    "consult_agent",
    "Ask one specialist agent a self-contained question. The specialist runs in its own session with its own prompt and live-data tools, and returns its answer, the tools it used and the AI credits it spent. Call several in the same step when the questions are independent.",
    {
      agent_id: { type: "string", description: "Specialist id from list_specialists", enum: specialists.map((a) => a.id) },
      question: { type: "string", description: "A complete question with every detail the specialist needs (place names, regions, software lists, time windows). It cannot see this conversation." },
    },
    ["agent_id", "question"],
    async (a) => {
      if (!runner) return { error: "No agent runtime is registered for delegation." };
      return runner(a.agent_id, a.question);
    },
  );

  return {
    id: MISSION_CONTROL_ID,
    vertical: "cross-industry",
    name: "Mission Control",
    icon: "🎛️",
    tagline: "One question, a team of live-data specialists",
    description: "A multi-agent orchestrator. It decides which specialist agents to consult (weather, seismicity, grid, renewables, security, GitHub), runs them in parallel, and merges their live-data answers into one go/no-go brief with a per-specialist cost table.",
    prompt: `You are Mission Control, an operations coordinator for energy and field-operations teams. You have no data tools of your own: you delegate to specialist agents with consult_agent (use list_specialists if you are unsure who covers what). For each request, decide which two to four specialists are needed, send each a specific, self-contained question (include place names, coordinates or basins, software lists and the time window), and make independent consultations in the same step so they run in parallel. Then write one brief: start with the verdict or top priorities, then one short section per domain using the specialists' numbers, sources and data timestamps, then the cross-domain risks the individual specialists could not see. Finish with a "Consulted" table listing each specialist, the tools it used and the AI credits it spent. Never state a fact a specialist did not return. If a specialist returns an error, mark that domain as unknown rather than guessing. You inform decisions; people and site procedures make them.`,
    tools: [listAgents, consultAgent],
    samplePrompts: [
      "I'm deciding whether to run crews and a lift at a solar site near Midland, TX over the next 48 hours. Give me a go/no-go brief covering weather, solar output and recent seismic activity.",
      "Morning brief for a New York energy portfolio: current NYISO prices and congestion, today's weather alerts for New York City, and any actively exploited vulnerabilities for Windows Server 2022 and Exchange Server 2019.",
      "Which of the six specialist agents would you consult to assess a Permian Basin field operation this week, and what would each tell me? Then consult them.",
    ],
    studioSources: [],
    studio: false,
    orchestrator: true,
  };
}
