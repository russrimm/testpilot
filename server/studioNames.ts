export const STUDIO_PREFIX = "new";

/**
 * The Standard Copilot Studio agents were created under the app's former name, Bropilot. Their schema names (new_Bropilot...)
 * cannot be renamed in place and are how the app finds them, so this prefix is deliberately unchanged.
 */
export const studioDisplayName = (name: string) => `Bropilot ${name}`;

/** Schema name Copilot Studio uses for the agent (publisher prefix + sanitized display name). */
export const studioSchemaName = (name: string) => `${STUDIO_PREFIX}_${studioDisplayName(name).replace(/[^A-Za-z0-9]/g, "")}`;
