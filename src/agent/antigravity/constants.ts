export { ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";

export const ANTIGRAVITY_API = "antigravity-acp";

/** What agy prints, in place of JSON-RPC, when it needs a Google sign-in. */
export const ACP_AUTH_LINK_PREFIX = "Open the following link to authenticate the ACP server: ";

/** What the browser helper prints to stderr before the sign-in URL it was handed. */
export const ANTIGRAVITY_BROWSER_MARKER = "__LEARNHARNESS_ANTIGRAVITY_AUTH_URL__";

export const AntigravityError = {
	NotInstalled: "agy CLI is not installed or could not be found on PATH",
	UpdateRequired: "agy CLI version is below the minimum required for ACP support",
	NotSignedIn: "Antigravity is not signed in. Open Settings → Providers → Antigravity and sign in with Google.",
	StartFailed: "agy acp failed to start",
	NoResponse: "Antigravity did not respond. Try again.",
} as const;

/** How long agy may take to answer a setup request (initialize, session/new, model choice). */
export const ACP_SETUP_TIMEOUT_MS = 60_000;
