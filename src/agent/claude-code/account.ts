import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { externalCliEnv } from "../../core/auth-env.ts";
import { CLAUDE_CODE_PLANS, type ClaudeCodeAccount } from "../../core/contracts/claude-code.ts";

export type ReadClaudeAuthStatus = (binary: string) => Promise<string>;

/** Local CLI query: no shell, model request, or credential-file inspection.
 * It exits 1 when signed out but still prints its JSON, so any output counts. */
export const readClaudeAuthStatus: ReadClaudeAuthStatus = (binary) => new Promise((resolve, reject) => {
	execFile(binary, ["auth", "status", "--json"], {
		cwd: tmpdir(), env: externalCliEnv(), windowsHide: true,
		timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 65_536,
	}, (error, stdout) => error && (error.killed || !stdout) ? reject(error) : resolve(stdout));
});

/** Keeps only the category and plan. The raw output also names the user's
 * email and organization, which must not reach logs or the browser. */
export function parseClaudeAccount(output: string): ClaudeCodeAccount {
	let value: unknown;
	try { value = JSON.parse(output); } catch { return { source: "unknown" }; }
	if (!value || typeof value !== "object") return { source: "unknown" };
	const { loggedIn, authMethod, apiKeySource, subscriptionType } = value as Record<string, unknown>;

	if (loggedIn === false) return { source: "signed-out" };
	if (loggedIn !== true) return { source: "unknown" };
	// Cloud routing outranks any key that is also set.
	if (authMethod === "third_party") return { source: "cloud" };
	// Covers both plan tokens and gateway tokens. A key beside one can win or
	// lose depending on which it is, and the CLI does not say.
	if (authMethod === "oauth_token") return { source: "token" };
	// Check the key before the method: 2.1.259 reports "claude.ai" for a login
	// even when an API key is what its requests send.
	const plan = CLAUDE_CODE_PLANS.find((name) => name === subscriptionType);
	if (apiKeySource === "apiKeyHelper") return { source: "api-key-helper" };
	if (typeof apiKeySource === "string" && apiKeySource) {
		// A Console key saved by /login beside a plan login: the docs say the key
		// is used, but the tested versions send the login.
		return apiKeySource === "/login managed key" && plan ? { source: "unknown" } : { source: "api-key" };
	}
	return authMethod === "claude.ai" && plan ? { source: "plan", plan } : { source: "unknown" };
}

/** A failed check is an unknown account, never an installation failure. */
export async function inspectClaudeAccount(binary: string, readStatus: ReadClaudeAuthStatus = readClaudeAuthStatus): Promise<ClaudeCodeAccount> {
	try { return parseClaudeAccount(await readStatus(binary)); } catch { return { source: "unknown" }; }
}
