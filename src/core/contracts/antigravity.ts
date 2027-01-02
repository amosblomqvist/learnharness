export const ANTIGRAVITY_PROVIDER = "antigravity";
// Immutable: saved-history readers identify this host-authored failure by its exact phrase.
export const ANTIGRAVITY_LEARNER_WRITE_FAILED = "Antigravity could not send your input.";

/** A retryable turn failure message, not an assistant reply or proof of native settlement. */
export const ANTIGRAVITY_TOOL_REQUEST_UNANSWERED = "Antigravity stopped without replying after requesting a tool LearnHarness couldn’t approve. Ask it to use LearnHarness’s tools, or paste the relevant text.";

/** Host-generated terminal errors for a particular historical native pose.
 * They are ordinary error snapshots, not learner answers or dismissals. */
export const ANTIGRAVITY_POSE_UNSYNCHRONIZED = "This Antigravity question or problem is saved, but its native continuation is not synchronized. It cannot be answered in this session.";
export const ANTIGRAVITY_POSE_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this session to check whether the saved question or problem can be resumed.";
export const antigravityPoseErrorId = (messageId: string) => `agy-unsynchronized-${messageId}`;

/** Side answers retain their text when native continuation is unavailable.
 * These host messages are not ordinary provider failures offering Retry. */
export const ANTIGRAVITY_SIDE_UNSYNCHRONIZED = "This Antigravity side answer is saved, but its native continuation is not synchronized. This thread cannot be continued with Antigravity.";
export const ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this side conversation to check whether it can be resumed.";
export function isAntigravitySideContinuationUnavailable(error: string | undefined): boolean {
	return error === ANTIGRAVITY_SIDE_UNSYNCHRONIZED || error === ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE;
}

/** Installation/version and optional metadata discovery. Never a quota,
 * billing, or successful-inference verdict. */
export interface AntigravityStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
	modelCount?: number;
	catalogError?: string;
}

// Minimum supported native default-agent ACP build with HTTP MCP and native resume.
export const ANTIGRAVITY_MINIMUM_VERSION = "1.5.28";

/** Display-only quota observations, with no account, tool or model metadata. */
export interface AntigravityQuotaBucket {
	name: string;
	window?: string;
	remainingFraction?: number;
	remainingAmount?: number;
	resetAt?: string;
}
export interface AntigravityQuotaGroup {
	name: string;
	buckets: AntigravityQuotaBucket[];
}
export type AntigravityUsageResult =
	| { state: "available"; groups: AntigravityQuotaGroup[]; checkedAt: string }
	| { state: "unavailable"; checkedAt?: string }
	| { state: "timeout"; checkedAt: string }
	| { state: "busy" };
