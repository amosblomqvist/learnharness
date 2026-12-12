import { execFile, spawn } from "node:child_process";
import * as os from "node:os";
import { externalCliEnv } from "../../core/auth-env.ts";
import type { AntigravityCliAuthStatus } from "../../core/contracts/antigravity-cli.ts";
import { AcpClient } from "./acp-client.ts";
import { getAntigravityLaunch, type AntigravityLaunchSpec } from "./binary.ts";

export type AntigravityExecFn = typeof execFile;

const AUTH_ERROR_PATTERN = /\b(authentication required|not signed in|not logged in|login required|unauthenticated|invalid_grant)\b|-32000/i;

/** Strip BYOK Gemini/Google API env vars so Antigravity CLI uses its own account auth cleanly. */
export function antigravityCliEnv(
	baseEnv: Record<string, string | undefined> = externalCliEnv(),
): NodeJS.ProcessEnv {
	const env = { ...baseEnv } as NodeJS.ProcessEnv;
	delete env.GEMINI_API_KEY;
	delete env.GOOGLE_API_KEY;
	delete env.GOOGLE_GENAI_USE_VERTEXAI;
	return env;
}

/** Parse tab-separated `agy usage` output into a concise weekly quota summary. */
export function parseAgyUsageOutput(output: string): string | undefined {
	let geminiPct: string | undefined;
	let claudeGptPct: string | undefined;
	const fallback: string[] = [];

	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const cols = line.split("\t").map((c) => c.trim()).filter(Boolean);
		if (cols.length < 3) continue;
		const [bucket, metric, pct] = cols;
		if (!bucket || !metric || !pct || !/\d+%/.test(pct)) continue;
		const isWeekly = /weekly/i.test(metric);
		if (/gemini/i.test(bucket)) {
			if (isWeekly || !geminiPct) geminiPct = pct;
		} else if (/claude|gpt/i.test(bucket)) {
			if (isWeekly || !claudeGptPct) claudeGptPct = pct;
		} else if (isWeekly) {
			fallback.push(`${bucket} ${pct}`);
		}
	}

	const parts: string[] = [];
	if (geminiPct) parts.push(`Gemini ${geminiPct}`);
	if (claudeGptPct) parts.push(`Claude/GPT ${claudeGptPct}`);
	if (parts.length > 0) return parts.join(" · ");
	return fallback.length > 0 ? fallback.join(" · ") : undefined;
}

export async function inspectAntigravityAuth(deps: {
	findLaunch?: () => AntigravityLaunchSpec | null;
	runExec?: AntigravityExecFn;
	env?: Record<string, string | undefined>;
} = {}): Promise<AntigravityCliAuthStatus> {
	const launch = (deps.findLaunch ?? getAntigravityLaunch)();
	if (!launch) return { loggedIn: false, authMethod: "none" };

	const runExec = deps.runExec ?? execFile;
	const env = deps.env ? antigravityCliEnv(deps.env) : antigravityCliEnv();

	return new Promise((resolve) => {
		runExec(
			launch.command,
			[...launch.prefixArgs, "usage"],
			{
				cwd: os.tmpdir(),
				env,
				windowsHide: true,
				timeout: 20_000,
				killSignal: "SIGKILL",
				maxBuffer: 16_384,
			},
			(error, stdout, stderr) => {
				const combined = `${stdout ?? ""}\n${stderr ?? ""}`;
				if (!error) {
					const quotaSummary = parseAgyUsageOutput(combined);
					resolve({
						loggedIn: true,
						authMethod: "google-oauth",
						...(quotaSummary ? { quotaSummary } : {}),
					});
					return;
				}
				if (AUTH_ERROR_PATTERN.test(combined)) {
					resolve({ loggedIn: false, authMethod: "none" });
					return;
				}
				resolve({ loggedIn: false, authMethod: "unknown" });
			},
		);
	});
}

export type AntigravityLoginLaunchResult =
	| { ok: true; alreadyLoggedIn?: boolean; launched?: boolean; auth: AntigravityCliAuthStatus }
	| { ok: false; auth: AntigravityCliAuthStatus; error: string };

export async function launchAntigravityLogin(deps: {
	findLaunch?: () => AntigravityLaunchSpec | null;
	inspectAuth?: () => Promise<AntigravityCliAuthStatus>;
	spawnProcess?: typeof spawn;
	platform?: NodeJS.Platform;
	env?: Record<string, string | undefined>;
	force?: boolean;
} = {}): Promise<AntigravityLoginLaunchResult> {
	const current = await (deps.inspectAuth ?? (() => inspectAntigravityAuth({ findLaunch: deps.findLaunch, env: deps.env })))();
	if (current.loggedIn && !deps.force) {
		return { ok: true, alreadyLoggedIn: true, auth: current };
	}

	const launch = (deps.findLaunch ?? getAntigravityLaunch)();
	if (!launch) {
		return { ok: false, auth: current, error: "Antigravity CLI (`agy`) is not installed." };
	}

	const spawnProcess = deps.spawnProcess ?? spawn;
	const platform = deps.platform ?? process.platform;
	const childEnv = deps.env ? antigravityCliEnv(deps.env) : antigravityCliEnv();

	try {
		if (platform === "win32") {
			const child = spawnProcess(
				"cmd.exe",
				["/c", "start", "Antigravity CLI Login", launch.command, ...launch.prefixArgs, "acp", "--login"],
				{ cwd: os.tmpdir(), env: childEnv, detached: true, stdio: "ignore", windowsHide: false },
			);
			child.on?.("error", () => {});
			child.unref?.();
			return { ok: true, launched: true, auth: current };
		}

		if (platform === "darwin") {
			const cmdText = [launch.command, ...launch.prefixArgs, "acp", "--login"]
				.map((part) => `'${part.replace(/'/g, "'\\''")}'`)
				.join(" ");
			const escaped = cmdText.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
			const child = spawnProcess(
				"osascript",
				["-e", `tell application "Terminal" to do script "${escaped}"`, "-e", 'tell application "Terminal" to activate'],
				{ cwd: os.tmpdir(), env: childEnv, detached: true, stdio: "ignore" },
			);
			child.on?.("error", () => {});
			child.unref?.();
			return { ok: true, launched: true, auth: current };
		}

		const shellCmd = [launch.command, ...launch.prefixArgs, "acp", "--login"]
			.map((part) => `'${part.replace(/'/g, "'\\''")}'`)
			.join(" ");
		const child = spawnProcess(
			"x-terminal-emulator",
			["-e", "sh", "-lc", shellCmd],
			{ cwd: os.tmpdir(), env: childEnv, detached: true, stdio: "ignore" },
		);
		child.on?.("error", () => {});
		child.unref?.();
		return { ok: true, launched: true, auth: current };
	} catch (error) {
		return {
			ok: false,
			auth: current,
			error: error instanceof Error ? error.message : "Failed to launch Antigravity CLI login terminal.",
		};
	}
}

export type AntigravityLogoutResult =
	| { ok: true; auth: AntigravityCliAuthStatus }
	| { ok: false; auth: AntigravityCliAuthStatus; error: string };

export async function logoutAntigravityCli(deps: {
	findLaunch?: () => AntigravityLaunchSpec | null;
	inspectAuth?: () => Promise<AntigravityCliAuthStatus>;
	spawnProcess?: typeof spawn;
	env?: Record<string, string | undefined>;
} = {}): Promise<AntigravityLogoutResult> {
	const launch = (deps.findLaunch ?? getAntigravityLaunch)();
	if (!launch) {
		return { ok: false, auth: { loggedIn: false, authMethod: "none" }, error: "Antigravity CLI (`agy`) is not installed." };
	}

	const spawnProcess = deps.spawnProcess ?? spawn;
	const childEnv = deps.env ? antigravityCliEnv(deps.env) : antigravityCliEnv();
	const child = spawnProcess(
		launch.command,
		[...launch.prefixArgs, "acp", "--stdio", "--disable-telemetry"],
		{ cwd: os.tmpdir(), env: childEnv, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
	);
	const client = new AcpClient(child);
	const timeoutSignal = AbortSignal.timeout(15_000);
	try {
		await client.request("initialize", {
			protocolVersion: 1,
			clientCapabilities: {},
			clientInfo: { name: "learnharness", version: "0.8.0" },
		}, timeoutSignal);
		await client.request("auth/logout", {}, timeoutSignal);
		const auth = deps.inspectAuth
			? await deps.inspectAuth()
			: { loggedIn: false, authMethod: "none" as const };
		return { ok: true, auth };
	} catch (error) {
		const auth = await (deps.inspectAuth ?? (() => inspectAntigravityAuth({ findLaunch: deps.findLaunch, env: deps.env })))();
		return {
			ok: false,
			auth,
			error: error instanceof Error ? error.message : "Failed to sign out of Antigravity CLI.",
		};
	} finally {
		client.close();
		if (child.exitCode === null) child.kill();
	}
}
