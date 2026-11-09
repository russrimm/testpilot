export const STUDIO_PREFIX = "new";

export const studioDisplayName = (name: string) => `Bropilot ${name}`;

/** Schema name Copilot Studio uses for the agent (publisher prefix + sanitized display name). */
export const studioSchemaName = (name: string) => `${STUDIO_PREFIX}_${studioDisplayName(name).replace(/[^A-Za-z0-9]/g, "")}`;
