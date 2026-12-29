export const CLAUDE_CODE_PROVIDER = "claude-code";

/** Fixed supported CLI aliases, not account-specific model discovery. */
export const CLAUDE_CODE_MODEL_ALIASES = [
	{ id: "opus", name: "Claude Opus" },
	{ id: "sonnet", name: "Claude Sonnet" },
	{ id: "haiku", name: "Claude Haiku" },
	{ id: "fable", name: "Claude Fable" },
] as const;

/** "claude-opus-5-6" becomes "Opus 5.6" and "claude-haiku-4-5-20251001"
 * becomes "Haiku 4.5". Null for an ID that isn't in Claude's own format. */
export function claudeModelVersionLabel(modelId: string): string | null {
	const match = /^claude-([a-z])([a-z]*)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+\])?$/.exec(modelId);
	if (!match) return null;
	const [, initial, rest, major, minor] = match;
	return `${initial!.toUpperCase()}${rest} ${major}${minor ? `.${minor}` : ""}`;
}

/** Installation/version only. Never an authentication, quota, or billing verdict. */
export interface ClaudeCodeStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
}

// --permission-prompts none was added in 2.1.259. This is not an official
// minimum-version/stability contract for claudecode/toolUseId; admission fails closed.
export const CLAUDE_CODE_MINIMUM_VERSION = "2.1.259";
