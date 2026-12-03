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

/** How the CLI says it authenticates. Only "subscription" (authMethod "claude.ai")
 * means a Claude plan login; "token" is an access token from the environment,
 * which may or may not bill a plan. */
export type ClaudeCodeAuthMethod = "subscription" | "api-key" | "token" | "third-party" | "other";

/** Client-safe sign-in state from `claude auth status`. Never tokens, paths,
 * organization IDs, or authorization URLs. The CLI owns the login itself. */
export interface ClaudeCodeAuthStatus {
	/** "unavailable": the CLI is missing, too old, or its status could not be read. */
	state: "signed-in" | "signed-out" | "unavailable";
	method: ClaudeCodeAuthMethod | null;
	/** Plan name such as "Pro" or "Max"; only for subscription logins. */
	plan: string | null;
	email: string | null;
	/** The one app-started `claude auth login` run, if any. */
	login: "idle" | "pending" | "failed";
	/** Sign in / Sign out run on the server's machine, so only the desktop app offers them. */
	controls: boolean;
}

export type ClaudeCodeAuthOperation = "login" | "cancel" | "logout";

// --permission-prompts none was added in 2.1.259. This is not an official
// minimum-version/stability contract for claudecode/toolUseId; admission fails closed.
export const CLAUDE_CODE_MINIMUM_VERSION = "2.1.259";
