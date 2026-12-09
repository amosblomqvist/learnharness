export const ANTIGRAVITY_PROVIDER = "antigravity";

/** Installation/version and optional metadata discovery. Never a quota,
 * billing, or successful-inference verdict. */
export interface AntigravityStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
	modelCount?: number;
	catalogError?: string;
}

// Native `agy acp` with HTTP MCP server support and advertised session config.
export const ANTIGRAVITY_MINIMUM_VERSION = "1.5.16";
