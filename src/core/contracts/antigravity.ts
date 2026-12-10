export const ANTIGRAVITY_PROVIDER = "antigravity";

/** Host-generated terminal errors for a particular historical native pose.
 * They are ordinary error snapshots, not learner answers or dismissals. */
export const ANTIGRAVITY_POSE_UNSYNCHRONIZED = "This Antigravity question or problem is saved, but its native continuation is not synchronized. It cannot be answered in this session.";
export const ANTIGRAVITY_POSE_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this session to check whether the saved question or problem can be resumed.";
export const antigravityPoseErrorId = (messageId: string) => `agy-unsynchronized-${messageId}`;

/** Installation/version and optional metadata discovery. Never a quota,
 * billing, or successful-inference verdict. */
export interface AntigravityStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
	modelCount?: number;
	catalogError?: string;
}

// First verified native default-agent ACP build with HTTP MCP and native resume.
export const ANTIGRAVITY_MINIMUM_VERSION = "1.5.25";
