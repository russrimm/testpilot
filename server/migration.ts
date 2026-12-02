import { basename } from "node:path";
import { parseDocument } from "yaml";
import { NAME_LIMIT, instructionProblem } from "./builderRules.js";

/**
 * Plans the move of a Standard harness agent project to the Microsoft Copilot harness, following Microsoft's guidance
 * (https://learn.microsoft.com/microsoft-copilot-studio/guidance/migrate-harness). The move is an upgraded COPY: instructions
 * and the description carry over, and everything else is inventoried by purpose so the maker can rebuild it as skills, tools or
 * workflows. Pure functions over the project's definition files; nothing here touches the disk or the network.
 */

export type MigrationStatus = "migrated" | "attention" | "skipped";

export interface MigrationItem {
  area: string;
  status: MigrationStatus;
  detail: string;
  /** Names of the components the item refers to. */
  entries?: string[];
}

export interface StarterPrompt {
  title?: string;
  text: string;
}

export interface MigrationInventory {
  customTopics: number;
  systemTopics: number;
  tools: number;
  knowledgeSources: number;
  childAgents: number;
  adaptiveCardTopics: number;
  powerFxExpressions: number;
  interceptors: number;
  starterPrompts: number;
  groundedOnly: boolean;
}

export interface MigrationAssessment {
  sourceName: string;
  /** The instructions the new agent starts with; the maker can edit them before creating it. */
  instructions: string;
  instructionProblem?: string;
  description: string;
  suggestedName: string;
  starterPrompts: StarterPrompt[];
  inventory: MigrationInventory;
  /** Features with no Copilot harness replacement that this agent uses. Migration needs an explicit acknowledgment. */
  blockers: string[];
  items: MigrationItem[];
  checklist: string[];
  whenNotToMigrate: string[];
}

export interface MigrationRecord {
  sourceId: string;
  sourceName: string;
  at: string;
  blockersAccepted: boolean;
  blockers: string[];
  items: MigrationItem[];
  starterPrompts: StarterPrompt[];
}

export interface SourceFile {
  path: string;
  text: string;
}

export const MIGRATION_CHECKLIST = [
  "Components that don't migrate automatically: rebuild or reconfigure what the report marks as needing attention or skipped.",
  "Knowledge sources: reconnect or replace them. Azure AI Search is not supported as a knowledge source; use Foundry IQ as a tool or a connector action instead.",
  "Power Fx dependencies: move deterministic formulas into code in the agent sandbox, a tool, or a skill.",
  "Child and connected agents: review how they map to skills, tools and workflows in the new architecture.",
  "Authentication and permissions: verify who can reach the agent and the tools and data it uses.",
  "Channel compatibility: confirm the channels you publish to are supported by the Copilot harness.",
  "ALM and deployment pipelines: plan how the new agent moves through development, test and production.",
  "Regression testing: run your existing business scenarios, and compare results with the Standard agent scenario by scenario.",
  "Coexistence: the original stays untouched, so both can run in parallel during the transition.",
  "Rollback: keep the original published until the new agent meets your evaluation criteria.",
  "Consumption: Copilot harness agents use usage-based billing (Copilot Credits) for building, testing, evaluating and running.",
];

export const WHEN_NOT_TO_MIGRATE = [
  "Tasks are short, clearly scoped and structured, and consistency matters more than autonomous planning.",
  "The agent needs a predefined conversation sequence and deterministic handoff, such as an HR intake and routing bot.",
  "Core interactions rely on Adaptive Cards (structured input forms, approval cards), which have no Copilot harness equivalent yet.",
  "The agent serves a high volume of interactions and fast responses matter more than deeper reasoning.",
];

const SUFFIX = " (Upgraded)";

/** The name Copilot Studio gives an upgraded copy, shortened to fit the name limit. */
export function upgradedName(name: string): string {
  const base = name.trim();
  if (base.length + SUFFIX.length <= NAME_LIMIT) return `${base}${SUFFIX}`;
  return `${base.slice(0, NAME_LIMIT - SUFFIX.length).trimEnd()}${SUFFIX}`;
}

// Topics every new agent starts with. They configure the conversation frame, so they are not worth rebuilding one for one.
const DEFAULT_TOPICS = new Set(["greeting", "goodbye", "thankyou", "startover", "escalate", "resetconversation", "endofconversation", "conversationstart", "fallback", "multipletopicsmatched", "onerror", "signin", "search"]);
// Triggers that intercept messages or responses. The Copilot harness has no replacement for them.
const INTERCEPTORS = new Set(["OnActivity", "OnGeneratedResponse", "OnOutgoingMessage"]);

type Doc = Record<string, any>;
const rec = (v: unknown): Doc => (v && typeof v === "object" && !Array.isArray(v) ? (v as Doc) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function parse(text: string): Doc {
  const doc = parseDocument(text.replace(/^\uFEFF/, ""));
  return doc.errors.length ? {} : rec(doc.toJS());
}

const nameOf = (file: SourceFile, doc: Doc) => str(rec(doc["mcs.metadata"]).componentName) ?? str(doc.modelDisplayName) ?? basename(file.path).replace(/\.mcs\.ya?ml$/i, "");
const stem = (file: SourceFile) => basename(file.path).replace(/\.mcs\.ya?ml$/i, "").replace(/^topic\./i, "").toLowerCase();

/** Counts the lines that hold a Power Fx expression (a value that starts with "="). */
const powerFxLines = (text: string) => text.split(/\r?\n/).filter((l) => /(^|\s|-)[\w.-]+:\s*=\S/.test(l)).length;

function starters(agent: Doc): StarterPrompt[] {
  const raw = Array.isArray(agent.conversationStarters) ? agent.conversationStarters : [];
  return raw.flatMap((s: unknown) => {
    const text = str(rec(s).text);
    return text ? [{ title: str(rec(s).title), text }] : [];
  });
}

const list = (names: string[], limit = 12) => (names.length > limit ? [...names.slice(0, limit), `and ${names.length - limit} more`] : names);

export function assessStandardAgent(input: { name: string; description?: string; files: SourceFile[] }): MigrationAssessment {
  let agent: Doc = {};
  let settings: Doc = {};
  const custom: { name: string; file: SourceFile; doc: Doc }[] = [];
  const interceptors: string[] = [];
  const cardTopics: string[] = [];
  const tools: { name: string; action: string }[] = [];
  const knowledge: { name: string; azureSearch: boolean }[] = [];
  const childAgents: string[] = [];
  let systemTopics = 0;
  let powerFx = 0;

  for (const file of input.files) {
    const doc = parse(file.text);
    const kind = str(doc.kind);
    const fileName = basename(file.path).toLowerCase();
    if (fileName === "settings.mcs.yml") settings = doc;
    else if (kind === "GptComponentMetadata") agent = doc;
    else if (kind === "AdaptiveDialog") {
      const trigger = str(rec(doc.beginDialog).kind);
      const name = nameOf(file, doc);
      if (/AdaptiveCard/.test(file.text)) cardTopics.push(name);
      if (trigger && INTERCEPTORS.has(trigger)) interceptors.push(name);
      if (trigger === "OnRecognizedIntent" && !DEFAULT_TOPICS.has(stem(file))) {
        custom.push({ name, file, doc });
        powerFx += powerFxLines(file.text);
      } else systemTopics++;
    } else if (kind === "TaskDialog") {
      tools.push({ name: nameOf(file, doc), action: str(rec(doc.action).kind) ?? "action" });
      powerFx += powerFxLines(file.text);
    } else if (kind === "AgentDialog") {
      childAgents.push(nameOf(file, doc));
      powerFx += powerFxLines(file.text);
    } else if (kind === "KnowledgeSourceConfiguration") {
      const source = rec(doc.source);
      knowledge.push({ name: str(source.siteUrl) ?? nameOf(file, doc), azureSearch: /AzureAISearch/i.test(str(source.kind) ?? "") });
    }
  }

  const instructions = (str(agent.instructions) ?? "").replace(/\s+$/, "");
  const prompts = starters(agent);
  const groundedOnly = rec(agent.aISettings).useModelKnowledge === false || rec(agent.gptCapabilities).useModelKnowledge === false;
  const model = str(rec(rec(agent.aISettings).model).modelNameHint);
  const auth = str(settings.authenticationMode);
  const problem = instructions ? instructionProblem(instructions) : "The Standard agent has no instructions to carry over. Write instructions for the new agent.";

  const blockers: string[] = [];
  if (cardTopics.length) blockers.push(`Adaptive Cards (${list(cardTopics).join(", ")}): the Copilot harness cannot display Adaptive Cards or collect input with them yet. Keep this agent on the Standard harness, or plan a workaround.`);

  const inventory: MigrationInventory = {
    customTopics: custom.length,
    systemTopics,
    tools: tools.length,
    knowledgeSources: knowledge.length,
    childAgents: childAgents.length,
    adaptiveCardTopics: cardTopics.length,
    powerFxExpressions: powerFx,
    interceptors: interceptors.length,
    starterPrompts: prompts.length,
    groundedOnly,
  };

  const items: MigrationItem[] = [
    problem
      ? { area: "Instructions", status: "attention", detail: `${problem} Fix them before creating the new agent.` }
      : { area: "Instructions", status: "migrated", detail: "Carried over as the new agent's instructions. Review them: in the Copilot harness the agent decides how to reach the outcome, so instructions that script every step can be shortened." },
    { area: "Name and description", status: "migrated", detail: "Carried over. The new agent's name ends with (Upgraded) so the copy is easy to tell apart." },
  ];
  if (model) items.push({ area: "Model", status: "attention", detail: `The Standard agent asks for ${model}. Models are not mapped between harnesses; the new agent uses the CLI's default. Pick a model in Copilot Studio if you need a specific one.` });
  if (prompts.length) items.push({ area: "Suggested prompts", status: "attention", detail: "This app cannot write them into the new project. Add them in Copilot Studio (they are saved with this report).", entries: list(prompts.map((p) => p.title ?? p.text)) });

  if (custom.length) {
    const target = (c: (typeof custom)[number]) => {
      const text = c.file.text;
      if (/InvokeFlowAction|InvokeFlow\b/.test(text)) return "workflow";
      if (/HttpRequestAction|InvokeConnectorAction|InvokeExternalAgentTaskAction/.test(text)) return "tool";
      return "skill";
    };
    items.push({
      area: "Custom topics",
      status: "attention",
      detail: "Rebuild by purpose, not one for one. Use a skill for a reusable procedure, a tool for a single action or lookup, and a workflow for deterministic steps. Splitting a topic that collects input, calls a service and formats a reply is usually right.",
      entries: list(custom.map((c) => `${c.name} → ${target(c)}`)),
    });
  }
  if (systemTopics) items.push({ area: "System topics", status: "skipped", detail: "Greeting, fallback, error and similar conversation-frame topics have no one-for-one target. Cover them in instructions, knowledge and evaluations." });
  if (tools.length) items.push({ area: "Tools and actions", status: "attention", detail: "Tools use connection references that belong to the Standard agent, so they are not copied. Add them again to the new agent (connectors, MCP servers) and review their authentication.", entries: list(tools.map((t) => `${t.name} (${t.action})`)) });
  if (knowledge.length) {
    items.push({
      area: "Knowledge sources",
      status: "skipped",
      detail: knowledge.some((k) => k.azureSearch)
        ? "Not migrated. Azure AI Search is not supported as a knowledge source in the Copilot harness: connect Foundry IQ as a tool, or add an Azure AI Search connector action."
        : "Not migrated. Reconnect or replace each source in the new agent.",
      entries: list(knowledge.map((k) => k.name)),
    });
  }
  if (powerFx) items.push({ area: "Power Fx", status: "skipped", detail: `About ${powerFx} expression line${powerFx === 1 ? "" : "s"} in custom topics, tools and child agents. Move deterministic logic into code in the agent sandbox, a tool or a skill helper, or delegate to a workflow.` });
  if (childAgents.length) items.push({ area: "Child agents", status: "skipped", detail: "Not migrated. Review how each maps to a skill, tool or workflow in the new design.", entries: list(childAgents) });
  if (cardTopics.length) items.push({ area: "Adaptive Cards", status: "attention", detail: "No Copilot harness replacement for displaying cards or collecting input with them.", entries: list(cardTopics) });
  if (interceptors.length) items.push({ area: "Message and response interception", status: "attention", detail: "Triggers that intercept user messages or agent responses have no Copilot harness replacement.", entries: list(interceptors) });
  if (groundedOnly) items.push({ area: "Grounded answers only", status: "attention", detail: "The Standard agent turns off general knowledge. The Copilot harness does not offer that restriction by design: put grounding rules in the instructions and test them with evaluations." });
  if (auth && auth !== "Integrated") items.push({ area: "Authentication", status: "attention", detail: `The Standard agent uses ${auth} authentication. The new agent starts with the CLI's default; verify who can reach it.` });
  items.push({ area: "Variables", status: "attention", detail: "Keep short-lived context in the conversation, use Dataverse for durable task context, memory for user context, and the agent sandbox for derived values. There are no system variables: instruct the agent to call a tool that fetches user context." });

  return {
    sourceName: input.name,
    instructions,
    instructionProblem: problem,
    description: input.description?.trim() ?? "",
    suggestedName: upgradedName(input.name),
    starterPrompts: prompts,
    inventory,
    blockers,
    items,
    checklist: MIGRATION_CHECKLIST,
    whenNotToMigrate: WHEN_NOT_TO_MIGRATE,
  };
}
