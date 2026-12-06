export const ANTIGRAVITY_PROVIDER = "antigravity";

/** Installation/version only. Never an authentication, quota, or billing verdict. */
export interface AntigravityStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
}

export type AntigravitySignInPhase = "idle" | "starting" | "waiting-for-code" | "finishing";

/** The in-app Google sign-in on the LearnHarness-owned agy profile. */
export interface AntigravitySignInState {
	phase: AntigravitySignInPhase;
	/** While waiting for the code: a one-use same-origin path that redirects to
	 *  Google. The Google link itself never leaves the server. */
	browserAction?: string;
	/** The last attempt's failure, in words the learner can act on. */
	error?: string;
	/** A sign-in token file exists on the profile (never read). */
	signedIn: boolean;
	/** How many models agy has reported for this account; 0 or absent while the built-in list is offered. */
	accountModelCount?: number;
}

// `agy acp` with HTTP MCP server support and session/set_model.
export const ANTIGRAVITY_MINIMUM_VERSION = "1.5.16";
