/**
 * Limits and field rules for the agent builder. Pure functions with no Node imports, so the server and the browser enforce
 * exactly the same rules. Each returns the reason a value is rejected, or undefined when it is acceptable.
 */

export const NAME_LIMIT = 42;
export const DESCRIPTION_LIMIT = 2000;
/** Copilot Studio's limit on an agent's instructions. */
export const INSTRUCTION_LIMIT = 8000;
export const QUERY_LIMIT = 4000;

const count = (n: number) => n.toLocaleString("en-US");

/** True when the text holds a control character (other than tab and line breaks when `allowLayout` is set). */
export const hasControl = (text: string, allowLayout: boolean) =>
  [...text].some((c) => (c.charCodeAt(0) < 32 && !(allowLayout && "\n\r\t".includes(c))) || c.charCodeAt(0) === 127);

export function nameProblem(value: string): string | undefined {
  const name = value.trim();
  if (!name) return "A name is required.";
  if (name.length > NAME_LIMIT) return `Names are limited to ${NAME_LIMIT} characters; this one has ${name.length}.`;
  if (/[<>]/.test(name) || hasControl(name, false)) return "Names cannot contain < or > or control characters.";
  return undefined;
}

export function descriptionProblem(value: string): string | undefined {
  const description = value.trim();
  if (!description) return "A description is required.";
  if (description.length > DESCRIPTION_LIMIT) return `Descriptions are limited to ${count(DESCRIPTION_LIMIT)} characters; this one has ${count(description.length)}.`;
  if (hasControl(description, true)) return "Descriptions cannot contain control characters.";
  return undefined;
}

export function instructionProblem(text: string): string | undefined {
  if (!text.trim()) return "Instructions are required.";
  if (text.length > INSTRUCTION_LIMIT) return `Instructions are limited to ${count(INSTRUCTION_LIMIT)} characters; these have ${count(text.length)}.`;
  if (/[{}]/.test(text)) return "Remove the { and } characters: Copilot Studio parses braces in instructions as Power Fx.";
  if (hasControl(text, true)) return "Instructions cannot contain control characters.";
  return undefined;
}

export function queryProblem(text: string): string | undefined {
  if (!text.trim()) return "Enter a message to send.";
  if (text.length > QUERY_LIMIT) return `Messages are limited to ${count(QUERY_LIMIT)} characters.`;
  if (hasControl(text, true)) return "Messages cannot contain control characters.";
  return undefined;
}
