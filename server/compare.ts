import type { AgentDefinition } from "./types.js";

/** Automatic, independent accuracy check of one answer against the public source. Heuristic: a human should confirm edge cases. */
export type VerdictStatus = "correct" | "partial" | "wrong" | "declined" | "unchecked";

export interface Verdict {
  status: VerdictStatus;
  /** What the source says, and why the answer was judged as it was. */
  note: string;
  /** The source's own figures, for display next to the answer. */
  truth: string;
}

const DECLINE = /\b(unable to|cannot|can't|could not|couldn't|not able to|did not find|didn't find|don't have|do not have|no verified|not available to me|i will not (estimate|fabricate))\b/i;

interface Check {
  /** The original question covered by this source check, before follow-up questions are appended. */
  question: string;
  run(answer: string): Promise<Verdict>;
}

const UA = { "User-Agent": "testpilot-compare/1.0 (demo app)" };
const getJson = async <T>(url: string): Promise<T> => {
  const res = await fetch(url, { headers: { Accept: "application/json", ...UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} returned HTTP ${res.status}`);
  return (await res.json()) as T;
};

/** Models often write hyphens as Unicode dashes (for example the non-breaking hyphen in CVE‑2026‑1234); compare them as plain text. */
export const plain = (text: string) => text.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u00a0\u202f]/g, " ");

export const numbersIn = (text: string) => [...text.replace(/(\d),(\d{3})/g, "$1$2").matchAll(/\b\d+(?:\.\d+)?\b/g)].map((m) => Number(m[0]));

const PERMIAN = "minlatitude=30.5&maxlatitude=33.5&minlongitude=-105&maxlongitude=-100&minmagnitude=2";

/** Pure scoring of a seismicity answer against the USGS count. Exported for tests. */
export function scoreCount(rawAnswer: string, truthCount: number): { status: VerdictStatus; note: string } {
  const answer = plain(rawAnswer);
  const tol = Math.max(3, Math.round(truthCount * 0.02));
  const near = numbersIn(answer).filter((n) => Number.isInteger(n) && Math.abs(n - truthCount) <= tol);
  if (near.length) return { status: "correct", note: `The answer's ${near[0]} is within ${tol} of USGS's ${truthCount} (the window moves while the agents run).` };
  // Numbers that are stated as a count of earthquakes, as opposed to coordinates, dates or magnitudes.
  const claimed = [...answer.replace(/(\d),(\d{3})/g, "$1$2").matchAll(/\b(\d+)\s*(?:\*\*)?\s*(?:m\s?2\+?\s*)?(?:earthquakes?|events?|quakes?)\b/gi)].map((m) => Number(m[1]));
  if (!claimed.length && DECLINE.test(answer)) return { status: "declined", note: "The agent said it could not find the figure instead of guessing." };
  return { status: "wrong", note: `USGS counted ${truthCount}; the answer states ${[...new Set(claimed)].slice(0, 4).join(", ") || "no matching figure"}.` };
}

/** Pure scoring of a KEV answer against the newest catalog entries. Exported for tests. */
export function scoreKev(rawAnswer: string, newestIds: string[]): { status: VerdictStatus; note: string } {
  const answer = plain(rawAnswer);
  const ids = [...new Set((answer.match(/CVE-\d{4}-\d{4,}/gi) ?? []).map((s) => s.toUpperCase()))];
  if (!ids.length) return DECLINE.test(answer) ? { status: "declined", note: "No CVE listed; the agent said it could not find them." } : { status: "wrong", note: "The answer lists no CVE IDs." };
  const inTop = ids.filter((id) => newestIds.includes(id));
  if (inTop.length === ids.length && ids.length >= 3) return { status: "correct", note: `All ${ids.length} CVE IDs are among the ${newestIds.length} newest KEV entries.` };
  if (inTop.length) return { status: "partial", note: `${inTop.length} of ${ids.length} CVE IDs are among the ${newestIds.length} newest KEV entries.` };
  return { status: "wrong", note: `None of the ${ids.length} CVE IDs is among the ${newestIds.length} newest KEV entries.` };
}

/** Pure scoring of an alerts answer against the NWS event list. Exported for tests. */
export function scoreAlerts(answer: string, events: string[]): { status: VerdictStatus; note: string } {
  const sentences = answer.split(/[.!?\n]+/).map((s) => s.trim()).filter(Boolean);
  const negation = /\b(no|not|none|without|nothing|zero|isn't|aren't|expired|ended|cleared)\b/i;
  const mentionsAlertType = /\b(advisory|warning|watch)\b/i;
  const liveWord = /\b(active|in effect|currently|until|through|issued)\b/i;
  if (!events.length) {
    const claims = sentences.filter((s) => mentionsAlertType.test(s) && liveWord.test(s) && !negation.test(s));
    const saysNone = /\b(no|none|not any|zero|0)\b[^.\n]{0,60}\b(alert|warning|watch|advisor)/i.test(answer);
    if (claims.length) return { status: "wrong", note: `NWS lists no active alerts, but the answer claims one: "${claims[0].slice(0, 120)}".` };
    return saysNone ? { status: "correct", note: "NWS lists no active alerts and the answer says none." } : { status: "partial", note: "NWS lists no active alerts; the answer does not clearly say none." };
  }
  const named = events.filter((e) => answer.toLowerCase().includes(e.toLowerCase()));
  if (named.length === events.length) return { status: "correct", note: `The answer names all ${events.length} active NWS alert(s).` };
  if (named.length) return { status: "partial", note: `The answer names ${named.length} of ${events.length} active NWS alerts.` };
  return { status: "wrong", note: `NWS lists ${events.length} active alert(s) (${events.join(", ")}) that the answer does not name.` };
}

const checks: Record<string, Check> = {
  "seismicity-monitor": {
    question: "How many M2+ earthquakes happened in the Permian Basin in the last 30 days? Give the total count and the largest event.",
    async run(answer) {
      const start = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const [count, top] = await Promise.all([
        fetch(`https://earthquake.usgs.gov/fdsnws/event/1/count?${PERMIAN}&starttime=${encodeURIComponent(start)}`, { headers: UA }).then((r) => r.text()),
        getJson<{ features: { properties: { mag: number; place: string } }[] }>(`https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&orderby=magnitude&limit=1&${PERMIAN}&starttime=${encodeURIComponent(start)}`),
      ]);
      const n = Number(count);
      const big = top.features[0]?.properties;
      const truth = `USGS count for the Permian box, M2+, last 30 days: ${n}. Largest: M${big?.mag} ${big?.place ?? ""}.`;
      return { ...scoreCount(answer, n), truth };
    },
  },
  "zero-day-triage": {
    question: "Which vulnerabilities did CISA most recently add to the Known Exploited Vulnerabilities catalog? List the 3 newest with CVE ID and date added.",
    async run(answer) {
      const kev = await getJson<{ count: number; catalogVersion: string; vulnerabilities: { cveID: string; dateAdded: string; vendorProject: string }[] }>("https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json");
      const newest = [...kev.vulnerabilities].sort((a, b) => b.dateAdded.localeCompare(a.dateAdded)).slice(0, 10);
      const truth = `CISA KEV v${kev.catalogVersion}, ${kev.count} entries. Newest: ${newest.slice(0, 4).map((v) => `${v.cveID} (${v.dateAdded})`).join(", ")}.`;
      return { ...scoreKev(answer, newest.map((v) => v.cveID)), truth };
    },
  },
  "field-weather-advisor": {
    question: "Are there any active NWS weather alerts for Midland, TX right now? Name each one, or say there are none.",
    async run(answer) {
      const nws = await getJson<{ features: { properties: { event: string } }[] }>("https://api.weather.gov/alerts/active?point=31.9973,-102.0779");
      const events = nws.features.map((f) => f.properties.event);
      const truth = `NWS active alerts for the Midland point right now: ${events.length ? events.join(", ") : "none"}.`;
      return { ...scoreAlerts(answer, events), truth };
    },
  },
};

const additionalQuestions: Record<string, readonly [string, string]> = {
  "seismicity-monitor": [
    "For that same Permian Basin M2+ catalog window, how do counts vary by magnitude band (M2-3, M3-4, M4-5 and M5+)?",
    "How does activity in that window compare across seven-day buckets, identifying any incomplete bucket and catalog truncation before interpreting the trend?",
  ],
  "zero-day-triage": [
    "For only those same three CVEs, what remediation actions and due dates does CISA specify?",
    "What are the latest FIRST EPSS probabilities and percentiles for those same three CVEs, with the score date and an explanation of how probability differs from confirmed exploitation?",
  ],
  "field-weather-advisor": [
    "Which hours in Midland's next 24-hour NWS forecast cross the field-work screening thresholds for thunderstorms, wind, heat or cold, with local times and supporting forecast values?",
    "Based on that forecast, which window merits the fewest weather-related restrictions for a crane lift, and what must the site lead still verify under site procedures before authorizing work?",
  ],
  "grid-market-analyst": [
    "How have N.Y.C. prices changed over the last 12 hours, including hourly mean, minimum and maximum prices and any spikes?",
    "What is the latest actual load in each NYISO zone, which zone has the largest share of total load, and how do the load and price interval timestamps align?",
  ],
  "renewable-forecaster": [
    "For the same Phoenix site and 48-hour horizon, how do daily mean wind capacity factors compare with solar, and when are both resources low at the same time?",
    "For a hypothetical 50 MW solar plant at that site, what indicative hourly peak output in MW and total energy in MWh follow from those solar capacity factors, and which generic model assumptions limit the estimate?",
  ],
  "github-triage": [
    "What do the full issue details and available discussion of the highest-urgency issue reveal about reproduction steps, affected versions and missing evidence?",
    "Which other open issues in github/copilot-sdk appear to duplicate that highest-urgency issue after a targeted search, with links and shared symptoms or an explicit statement that no likely duplicates were found?",
  ],
};

export const compareQuestions = (agent: Pick<AgentDefinition, "id" | "samplePrompts">) =>
  [checks[agent.id]?.question ?? agent.samplePrompts[0], ...(additionalQuestions[agent.id] ?? [])];

/** The complete default prompt shared by the Compare UI, API and benchmark runner. */
export const compareQuestion = (agent: Pick<AgentDefinition, "id" | "samplePrompts">) =>
  compareQuestions(agent).join("\n\n");

export const isCheckedComparePrompt = (agent: Pick<AgentDefinition, "id" | "samplePrompts">, prompt: string) =>
  hasCheck(agent.id) && (prompt === compareQuestion(agent) || prompt === compareQuestions(agent)[0]);

export const hasCheck = (agentId: string) => agentId in checks;

export async function verdictFor(agentId: string, answer: string): Promise<Verdict> {
  const check = checks[agentId];
  if (!check) return { status: "unchecked", note: "No independent source check is defined for this agent.", truth: "" };
  if (!answer.trim()) return { status: "wrong", note: "No answer was returned.", truth: "" };
  try {
    const verdict = await check.run(answer);
    return { ...verdict, note: `Only the original source check is scored; additional questions are not independently validated. ${verdict.note}` };
  } catch (e) {
    return { status: "unchecked", note: `The source check failed: ${(e as Error).message}`, truth: "" };
  }
}
