export { ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";

export const ANTIGRAVITY_API = "antigravity-acp";
/** Isolates LearnHarness ACP session files from interactive `agy /resume` history. */
export const ANTIGRAVITY_APP_DATA_DIR = "learnharness-acp";

export const AntigravityError = {
	NotInstalled: "agy CLI is not installed or could not be found on PATH",
	UpdateRequired: "agy CLI version is below the minimum required for ACP support",
	NotSignedIn: "agy CLI is not signed in — run `agy` in your terminal to sign in",
	StartFailed: "agy acp failed to start",
} as const;
