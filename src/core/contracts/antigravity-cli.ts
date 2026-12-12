export const ANTIGRAVITY_CLI_PROVIDER = "antigravity-cli";
export const ANTIGRAVITY_CLI_API = "antigravity-cli";
export const ANTIGRAVITY_CLI_MINIMUM_VERSION = "1.5.0";

export type AntigravityCliAuthMethod = "google-oauth" | "api-key" | "unknown" | "none";

export interface AntigravityCliAuthStatus {
	loggedIn: boolean;
	authMethod: AntigravityCliAuthMethod;
	quotaSummary?: string;
}

export interface AntigravityCliStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
	auth?: AntigravityCliAuthStatus;
	modelCount?: number;
}
