export { ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";

export const ANTIGRAVITY_API = "antigravity-acp";

export const AntigravityError = {
	NotInstalled: "agy CLI is not installed or could not be found on PATH",
	UpdateRequired: "agy CLI version is below the minimum required for ACP support",
	NotSignedIn: "Antigravity is not signed in. Open Settings → Providers → Antigravity and sign in with Google.",
	StartFailed: "agy acp failed to start",
} as const;
