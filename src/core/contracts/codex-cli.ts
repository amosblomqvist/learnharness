export const CODEX_CLI_PROVIDER = "codex-cli";

export type CodexCliState = "ready" | "not-found" | "not-logged-in" | "expired";

export interface CodexCliStatus {
	state: CodexCliState;
	planType: string | null;
	email: string | null;
	expiresAt: number | null;
	modelCount: number;
}
