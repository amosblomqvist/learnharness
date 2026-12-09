export { ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";

export const ANTIGRAVITY_API = "antigravity-acp";

// Metadata discovery does not establish that native built-in actions are
// confined to LearnHarness's tools. Until that contract is verified, no
// production native task can launch; this is not a user setting/env switch.
export const ANTIGRAVITY_NATIVE_CONFINEMENT_VERIFIED = false;
export const ANTIGRAVITY_CONFINEMENT_UNVERIFIED = "Native tool confinement is not yet verified";

export const AntigravityError = {
	NotInstalled: "agy CLI is not installed or could not be found on PATH",
	UpdateRequired: "agy CLI version is below the minimum required for ACP support",
	NotSignedIn: "agy CLI is not signed in — run `agy` in your terminal to sign in",
	StartFailed: "agy acp failed to start",
} as const;
