import { execFile, spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { externalCliEnv } from "../../core/auth-env.ts";
import type { ClaudeCodeAuthMethod, ClaudeCodeAuthStatus } from "../../core/contracts/claude-code.ts";
import { getClaudeBinary } from "./binary.ts";
import { inspectClaudeInstallation } from "./installation.ts";

/**
 * Claude subscription sign-in goes only through the unmodified Claude Code CLI:
 * Anthropic does not permit third-party apps to offer Claude.ai login or to
 * collect, store, or relay its credentials. These commands let the CLI run its
 * own browser flow and keep its own tokens; LearnHarness reads a few status
 * fields and never sees a token, an authorization code, or the authorization URL.
 */

export type ClaudeCliAuth = Omit<ClaudeCodeAuthStatus, "login" | "controls">;
export type ClaudeLoginProgress = ClaudeCodeAuthStatus["login"];

export class ClaudeAuthError extends Error {}

const UNAVAILABLE: ClaudeCliAuth = { state: "unavailable", method: null, plan: null, email: null };
const SIGNED_OUT: ClaudeCliAuth = { state: "signed-out", method: null, plan: null, email: null };

function cliOptions(timeout: number) {
	return { cwd: tmpdir(), env: externalCliEnv(), windowsHide: true, timeout, killSignal: "SIGKILL" as const, maxBuffer: 16_384 };
}

async function readyBinary(): Promise<string> {
	const binary = getClaudeBinary();
	if (!binary) throw new ClaudeAuthError("Claude Code was not found. Install it, then click Check again.");
	const installation = await inspectClaudeInstallation(() => binary);
	if (installation.state === "update-required") throw new ClaudeAuthError(`Update Claude Code to ${installation.minimumVersion} or later, then try again.`);
	if (installation.state !== "meets-minimum") throw new ClaudeAuthError("Claude Code's version could not be checked. Check your installation, then try again.");
	return binary;
}

/** `claude auth status --json` exits 1 when signed out but still prints the status. */
function runAuthStatus(binary: string): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(binary, ["auth", "status", "--json"], cliOptions(10_000), (error, stdout) => {
			if (error && error.code !== 1) reject(error);
			else resolve(stdout);
		});
	});
}

function authMethod(method: unknown, provider: unknown): ClaudeCodeAuthMethod {
	if (method === "claude.ai") return provider === "firstParty" ? "subscription" : "other";
	if (method === "api_key" || method === "api_key_helper") return "api-key";
	if (method === "oauth_token") return "token";
	if (method === "third_party") return "third-party";
	return "other";
}

function planName(value: unknown): string | null {
	if (typeof value !== "string" || !/^[a-z][a-z0-9]{0,23}$/i.test(value)) return null;
	return value[0]!.toUpperCase() + value.slice(1);
}

function emailAddress(value: unknown): string | null {
	return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value) ? value : null;
}

/** Keeps only the fields Settings shows; paths, org IDs, and anything else stay on the server. */
export function parseClaudeAuthStatus(stdout: string): ClaudeCliAuth {
	let value: unknown;
	try { value = JSON.parse(stdout); } catch { return UNAVAILABLE; }
	if (!value || typeof value !== "object" || Array.isArray(value)) return UNAVAILABLE;
	const fields = value as Record<string, unknown>;
	if (typeof fields.loggedIn !== "boolean") return UNAVAILABLE;
	if (!fields.loggedIn) return SIGNED_OUT;
	const method = authMethod(fields.authMethod, fields.apiProvider);
	return {
		state: "signed-in",
		method,
		plan: method === "subscription" ? planName(fields.subscriptionType) : null,
		email: emailAddress(fields.email),
	};
}

export async function readClaudeAuth(): Promise<ClaudeCliAuth> {
	const binary = getClaudeBinary();
	if (!binary) return UNAVAILABLE;
	const installation = await inspectClaudeInstallation(() => binary);
	if (installation.state !== "meets-minimum") return UNAVAILABLE;
	try {
		return parseClaudeAuthStatus(await runAuthStatus(binary));
	} catch {
		return UNAVAILABLE;
	}
}

// One app-started login at a time, on globalThis because Next dev can load this module twice.
interface LoginState { child: ChildProcess | null; outcome: "idle" | "failed" }
const LOGIN_KEY = Symbol.for("lh.claudeCodeLogin");

function loginState(): LoginState {
	const g = globalThis as typeof globalThis & { [LOGIN_KEY]?: LoginState };
	return g[LOGIN_KEY] ??= { child: null, outcome: "idle" };
}

export function claudeLoginProgress(): ClaudeLoginProgress {
	const state = loginState();
	return state.child ? "pending" : state.outcome;
}

/** Starts `claude auth login --claudeai`; the CLI opens the browser itself. No time limit:
 * it runs until the browser sign-in finishes, the CLI exits, or the user cancels. */
export async function startClaudeLogin(): Promise<void> {
	const state = loginState();
	if (state.child) return;
	const binary = await readyBinary();
	if (state.child) return;
	const child = spawn(binary, ["auth", "login", "--claudeai"], { cwd: tmpdir(), env: externalCliEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
	state.child = child;
	state.outcome = "idle";
	// stdin stays open but is never written: pasted authorization codes are not relayed,
	// so only the browser's localhost callback can finish this login.
	child.stdin?.on("error", () => undefined);
	// The CLI prints the authorization URL. Drain the output; never log or forward it.
	child.stdout?.resume();
	child.stderr?.resume();
	const settle = (outcome: LoginState["outcome"]) => {
		if (state.child !== child) return;
		state.child = null;
		state.outcome = outcome;
	};
	child.once("error", () => settle("failed"));
	child.once("exit", (code) => settle(code === 0 ? "idle" : "failed"));
}

export function cancelClaudeLogin(): void {
	const state = loginState();
	const child = state.child;
	state.child = null;
	state.outcome = "idle";
	if (!child) return;
	child.stdin?.destroy();
	child.kill();
	setTimeout(() => {
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
	}, 1000).unref();
}

/** `claude auth logout` signs the CLI out on the whole machine, terminal included. */
export async function claudeLogout(): Promise<void> {
	if (loginState().child) throw new ClaudeAuthError("Finish or cancel the sign-in first.");
	const binary = await readyBinary();
	loginState().outcome = "idle";
	await new Promise<void>((resolve, reject) => {
		execFile(binary, ["auth", "logout"], cliOptions(30_000), (error) => {
			if (error) reject(new ClaudeAuthError("Claude Code could not sign out. Run `claude auth logout` in a terminal."));
			else resolve();
		});
	});
}
