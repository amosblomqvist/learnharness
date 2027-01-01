export const CLAUDE_CODE_PROVIDER = "claude-code";

/** Fixed supported CLI aliases, not account-specific model discovery. */
export const CLAUDE_CODE_MODEL_ALIASES = [
	{ id: "opus", name: "Claude Opus" },
	{ id: "sonnet", name: "Claude Sonnet" },
	{ id: "haiku", name: "Claude Haiku" },
	{ id: "fable", name: "Claude Fable" },
] as const;

/** Installation/version only. Never an authentication, quota, or billing verdict. */
export interface ClaudeCodeStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
}

// --permission-prompts none was added in 2.1.259. This is not an official
// minimum-version/stability contract for claudecode/toolUseId; admission fails closed.
export const CLAUDE_CODE_MINIMUM_VERSION = "2.1.259";

/** The login plan names LearnHarness recognizes; any other is an unknown account. */
export const CLAUDE_CODE_PLANS = ["pro", "max", "team", "enterprise"] as const;
export type ClaudeCodePlan = (typeof CLAUDE_CODE_PLANS)[number];

/** Which account the CLI says it would use. Never carries an identity, key, or token. */
export type ClaudeCodeAccount =
	| { source: "plan"; plan: ClaudeCodePlan }
	| { source: "api-key" | "api-key-helper" | "cloud" | "token" | "signed-out" | "unknown" };

/** The status route's reply. The account is present only when the
 * installation meets the minimum version. */
export interface ClaudeCodeStatusResponse extends ClaudeCodeStatus {
	account?: ClaudeCodeAccount;
}
