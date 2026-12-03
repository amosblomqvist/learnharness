export const CLAUDE_CODE_PROVIDER = "claude-code";

/** Claude Code honors `--fast-mode on` only for Opus (the CLI's own check:
 *  Opus 5.x and 4.8). Of this app's Claude Code aliases that is `opus`. */
export function claudeCodeFastMode(provider: string, id: string): boolean {
	return provider === CLAUDE_CODE_PROVIDER && id === "opus";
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
