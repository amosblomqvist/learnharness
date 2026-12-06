/** Small helpers for the JSON the questions carry: reading a saved value, and describing a field in a tool's schema. */

/** A plain object, or null for anything else (an array, a string, null). */
export const object = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);

/** The schema of a string field that must hold more than spaces. */
export const text = (description: string) => ({ type: "string", pattern: "\\S", description }) as const;
