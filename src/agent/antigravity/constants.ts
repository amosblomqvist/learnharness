export {
	ANTIGRAVITY_PROVIDER,
	ANTIGRAVITY_PROFILE_DIRNAME,
	ANTIGRAVITY_MINIMUM_CLI_VERSION,
	ANTIGRAVITY_MANAGED_VERSION,
} from "../../core/contracts/antigravity.ts";

export const ANTIGRAVITY_API = "antigravity-acp";

export const ANTIGRAVITY_CLI_MANIFEST_BASE_URL =
	"https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
export const ANTIGRAVITY_MANIFEST_TIMEOUT_MS = 10_000;
export const ANTIGRAVITY_MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
export const ANTIGRAVITY_MAX_EXECUTABLE_BYTES = 512 * 1024 * 1024;

export const ANTIGRAVITY_VERSION_TIMEOUT_MS = 5_000;
export const ANTIGRAVITY_INIT_PROBE_TIMEOUT_MS = 15_000;
export const ANTIGRAVITY_AUTH_URL_WAIT_MS = 10_000;
export const ANTIGRAVITY_OAUTH_TIMEOUT_MS = 300_000;
export const ANTIGRAVITY_LOGOUT_TIMEOUT_MS = 15_000;
export const ANTIGRAVITY_SESSION_NEW_TIMEOUT_MS = 30_000;
export const ANTIGRAVITY_SESSION_CLOSE_TIMEOUT_MS = 2_000;
export const ANTIGRAVITY_MODEL_PROBE_TIMEOUT_MS = 4_000;
export const ANTIGRAVITY_SET_CONFIG_TIMEOUT_MS = 10_000;
export const ANTIGRAVITY_CANCEL_GRACE_MS = 2_000;
/** Local orphan-reap ceiling for parked ACP processes. In practice agy 1.5.x
 *  cancels held MCP calls after ~180s (~3 min), after which LearnHarness
 *  unparks and cold-replays the learner answer. */
export const ANTIGRAVITY_PARK_IDLE_TIMEOUT_MS = 10 * 60_000;
export const ANTIGRAVITY_MCP_TOOL_TIMEOUT_MS = 30 * 60_000;

/** @deprecated Removed in Task 6 once models-discovery and stream migrate to _meta.disableBuiltInTools. */
export const ANTIGRAVITY_DISABLED_TOOLS = ["run_workflow", "search_web"] as const;

/** @deprecated Removed in Task 5 once auth.ts migrates to acp --login. */
export const ANTIGRAVITY_AUTH_URL_MARKER = "__LH_ANTIGRAVITY_AUTH_URL__";
/** @deprecated Removed in Task 5 once auth.ts migrates to acp --login. */
export const ANTIGRAVITY_STDERR_AUTH_PROMPT = "Open the following link to authenticate the ACP server:";

/** Default synthetic SSH_CONNECTION injected on non-auth ACP spawns so 1.5.13+
 *  never launches an unsolicited host browser window if credentials expire. */
export const ANTIGRAVITY_DEFAULT_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";

/** Ambient Google / Gemini / Vertex / GCloud and internal ACP/CLI keys stripped
 *  case-insensitively from Antigravity child environments so BYOK API keys never
 *  silently bill instead of the user's Antigravity subscription. */
export const ANTIGRAVITY_ENV_STRIP_KEYS = [
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_APPLICATION_CREDENTIALS",
	"GOOGLE_CLOUD_PROJECT",
	"GOOGLE_CLOUD_LOCATION",
	"GOOGLE_CLOUD_QUOTA_PROJECT",
	"GOOGLE_GENAI_USE_VERTEXAI",
	"GCLOUD_PROJECT",
	"CLOUDSDK_CORE_PROJECT",
	"AGY_ACP_CCPA_PROJECT",
	"AGY_ACP_ENABLE_OAUTH",
	"GEMINI_HOME",
	"AGY_ACP_FORCE_FILE_STORAGE",
	"AGY_CLI_DISABLE_AUTO_UPDATE",
	"ANTIGRAVITY_HARNESS_PATH",
	"BROWSER",
	"PYTHONUNBUFFERED",
	"ELECTRON_RUN_AS_NODE",
	"CHROME_CRASHPAD_PIPE_NAME",
	"SSH_CONNECTION",
	"SSH_CLIENT",
	"SSH_TTY",
] as const;

export const ANTIGRAVITY_ENV_STRIP_KEYS_UPPER: ReadonlySet<string> = new Set(
	ANTIGRAVITY_ENV_STRIP_KEYS.map((key) => key.toUpperCase()),
);

/** Extra GUI/SSH variables stripped case-insensitively on `acp --login` spawns
 *  so Antigravity always prints the OAuth link to stdout and reads the code from stdin. */
export const ANTIGRAVITY_LOGIN_STRIP_KEYS_UPPER: ReadonlySet<string> = new Set([
	"DISPLAY",
	"WAYLAND_DISPLAY",
	"SSH_CONNECTION",
]);

export const LINUX_CA_BUNDLE_PATHS = [
	"/etc/ssl/certs/ca-bundle.crt",
	"/etc/ssl/certs/ca-certificates.crt",
	"/etc/pki/tls/certs/ca-bundle.crt",
	"/etc/ssl/cert.pem",
] as const;

export const ANTIGRAVITY_IPV6_ERROR_RE = /\b(?:AF_INET6|enforce_kernel_ipv6_support)\b/i;
export const ANTIGRAVITY_LARGE_PAGE_KERNEL_RE = /page-size\.cc|Compile-time page size does not match/i;

const ANTIGRAVITY_LARGE_PAGE_HINT =
	"Google's linux-arm64 Antigravity runtime requires a kernel with 4 KiB memory pages, and this kernel uses larger pages (such as Asahi Linux or Raspberry Pi 5). Configure a custom compatible executable or use a 4 KiB page-size kernel.";
const ANTIGRAVITY_IPV6_HINT_LINUX =
	"Antigravity failed on Linux because kernel IPv6 support is disabled (AF_INET6 / enforce_kernel_ipv6_support). Enable kernel IPv6 support and retry.";
const ANTIGRAVITY_IPV6_HINT_GENERIC =
	"Antigravity failed because kernel IPv6 support is disabled (AF_INET6 / enforce_kernel_ipv6_support). Enable kernel IPv6 support and retry.";

export function hasAntigravityEnvironmentHint(message: string): boolean {
	return (
		message.includes(ANTIGRAVITY_LARGE_PAGE_HINT) ||
		message.includes(ANTIGRAVITY_IPV6_HINT_LINUX) ||
		message.includes(ANTIGRAVITY_IPV6_HINT_GENERIC)
	);
}

export function formatAntigravityError(
	message: string,
	stderrTail = "",
	platform: NodeJS.Platform = process.platform,
): string {
	if (hasAntigravityEnvironmentHint(message)) {
		return message;
	}
	const combined = `${message}\n${stderrTail}`;
	if (ANTIGRAVITY_LARGE_PAGE_KERNEL_RE.test(combined)) {
		return ANTIGRAVITY_LARGE_PAGE_HINT;
	}
	if (ANTIGRAVITY_IPV6_ERROR_RE.test(combined)) {
		const hint = platform === "linux" ? ANTIGRAVITY_IPV6_HINT_LINUX : ANTIGRAVITY_IPV6_HINT_GENERIC;
		const trimmed = message.trim();
		return trimmed ? `${hint} (${trimmed})` : hint;
	}
	return message;
}
