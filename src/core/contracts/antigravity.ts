import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export const ANTIGRAVITY_PROVIDER = "antigravity";

export const ANTIGRAVITY_PROFILE_DIRNAME = "antigravity-profile";

export const ANTIGRAVITY_MINIMUM_CLI_VERSION = "1.5.0";
/** The CLI gained the account-safe login status command in 1.5.28. */
export const ANTIGRAVITY_MINIMUM_ACCOUNT_STATUS_CLI_VERSION = "1.5.28";

export const ANTIGRAVITY_MANAGED_VERSION = "1.4.5";

export interface AntigravitySettings {
	enabled?: boolean;
	binaryPath?: string;
	autoUpdate?: boolean;
	disableTelemetry?: boolean;
	/** Opt-in: absent defaults to `false` (local read-only MCP context store); `true` uses sequential ACK chunk preloading > 190 KB. */
	ackContextPreloading?: boolean;
	/** Opt-in: absent defaults to `false` (fail thinking-only stops immediately for explicit user Retry); `true` sends one hidden in-session retry prompt. */
	autoRetryEmptyResponses?: boolean;
	allowBackgroundUse?: boolean;
	/** Opt-in: absent defaults to `false`; hides Antigravity from plugin catalogs and blocks plugin inference. */
	allowPluginInference?: boolean;
	/** Summarizer for Antigravity session compaction; absent follows the cheap slot. */
	compactionModel?: { provider: string; id: string; thinkingLevel?: ThinkingLevel };
}

export type AntigravityRuntimeSource = "env" | "custom" | "managed" | "cli";

export type AntigravityInstallPhase =
	| "idle"
	| "downloading"
	| "validating"
	| "installed"
	| "error";

export interface AntigravityInstallProgress {
	phase: AntigravityInstallPhase;
	error?: string | null;
}

export type AntigravityAuthPhase =
	| "idle"
	| "starting"
	| "waiting"
	| "verifying"
	| "succeeded"
	| "failed"
	| "cancelled";

export interface AntigravityAuthState {
	signedIn: boolean;
	accountEmail?: string | null;
	phase: AntigravityAuthPhase;
	attemptId: string | null;
	authUrl: string | null;
	error: string | null;
}

export interface AntigravityModelsStatus {
	count: number;
	updatedAt: string | null;
	discovering: boolean;
	error: string | null;
}

/** Client-safe runtime & installer status DTO for Settings. */
export interface AntigravityUpdateStatus {
	busy: boolean;
	eligible: boolean;
	lastAttemptAt: string | null;
	lastSuccessAt: string | null;
	error: string | null;
}

export interface AntigravityUsageBucket {
	id: string;
	name: string;
	window: string;
	/** null means the CLI did not report a usable fractional balance; not 0%. */
	remainingFraction: number | null;
	resetAt: string | null;
}

export interface AntigravityUsageGroup {
	name: string;
	/** Model display names the CLI lists for this shared quota; empty when it lists none. */
	models: string[];
	buckets: AntigravityUsageBucket[];
}

export interface AntigravityStatus {
	enabled: boolean;
	binaryPath: string | null;
	state: "not-installed" | "ready" | "update-required" | "error";
	source: AntigravityRuntimeSource | null;
	version: string | null;
	minimumCliVersion: string;
	managedInstalled: boolean;
	canInstallOfficialCli?: boolean;
	busy: boolean;
	install: AntigravityInstallProgress;
	auth: AntigravityAuthState;
	models?: AntigravityModelsStatus;
	updates?: AntigravityUpdateStatus;
	usage?: AntigravityUsageGroup[] | null;
	usageUnavailableReason?: "cli-version";
	error: string | null;
}
