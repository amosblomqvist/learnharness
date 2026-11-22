import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import type { AntigravityAuthPhase, AntigravityAuthState } from "../../core/contracts/antigravity.ts";
import {
	classifyAntigravityRpcError,
	spawnAcpClient,
	supportsAntigravityLogout,
	terminateAcpProcess,
} from "./acp-client.ts";
import {
	ANTIGRAVITY_AUTH_URL_WAIT_MS,
	ANTIGRAVITY_INIT_PROBE_TIMEOUT_MS,
	ANTIGRAVITY_LOGOUT_TIMEOUT_MS,
	ANTIGRAVITY_OAUTH_TIMEOUT_MS,
} from "./constants.ts";
import {
	antigravityLoginArgs,
	buildAntigravitySpawnTarget,
	type ResolvedAntigravityRuntime,
} from "./installation.ts";
import { shutdownAntigravityProcesses } from "./live-processes.ts";
import {
	buildAntigravityEnvironment,
	deleteAntigravityModelsCache,
	deleteAntigravityTokenFile,
	ensureAntigravityProfile,
	isAntigravityProfileSignedIn,
	touchAntigravityKeyringUnavailable,
} from "./profile.ts";

export { terminateAcpProcess };

const GOOGLE_OAUTH_ORIGIN = "https://accounts.google.com";
const GOOGLE_OAUTH_PATH = "/o/oauth2/auth";
const ANTIGRAVITY_CALLBACK_BASE = "https://antigravity.google/oauth-callback";
const BARE_AUTH_CODE_RE = /^[\w./~-]{1,2048}$/;

export interface ValidatedAntigravityOAuthUrl {
	authUrl: string;
	state: string;
	redirectUri: string;
}

export function extractAntigravityLoginUrlFromLine(line: string): string | null {
	const trimmed = line.trim();
	if (trimmed.startsWith("https://accounts.google.com/")) {
		return trimmed;
	}
	return null;
}

export function parseAndValidateAntigravityOAuthUrl(rawUrl: string): ValidatedAntigravityOAuthUrl | null {
	const trimmed = rawUrl.trim();
	if (!trimmed || trimmed.length > 16_384 || /\s/.test(trimmed)) return null;

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return null;
	}

	if (parsed.origin !== GOOGLE_OAUTH_ORIGIN) return null;
	if (parsed.pathname !== GOOGLE_OAUTH_PATH) return null;
	if (parsed.username || parsed.password || parsed.hash) return null;

	const responseTypes = parsed.searchParams.getAll("response_type");
	if (responseTypes.length !== 1 || responseTypes[0] !== "code") return null;

	const states = parsed.searchParams.getAll("state");
	if (states.length !== 1) return null;
	const state = states[0] ?? "";
	if (!state || state.length > 512 || /\s/.test(state)) return null;

	const redirects = parsed.searchParams.getAll("redirect_uri");
	if (redirects.length !== 1 || redirects[0] !== ANTIGRAVITY_CALLBACK_BASE) return null;

	return {
		authUrl: parsed.toString(),
		state,
		redirectUri: ANTIGRAVITY_CALLBACK_BASE,
	};
}

export type LoginResponseValidationResult =
	| { ok: true; value: string }
	| { ok: false; error: string };

export function validateAntigravityLoginResponse(
	rawInput: string,
	expected: { state: string },
): LoginResponseValidationResult {
	const trimmed = rawInput.trim();
	if (!trimmed) {
		return { ok: false, error: "Paste the authorization code or callback URL from your browser." };
	}
	if (/[\s\r\n\0]/.test(trimmed)) {
		return { ok: false, error: "Authorization code or callback URL must not contain spaces or line breaks." };
	}

	if (trimmed.includes("://")) {
		let parsed: URL;
		try {
			parsed = new URL(trimmed);
		} catch {
			return { ok: false, error: "Callback URL is not a valid URL." };
		}
		if (parsed.username || parsed.password || `${parsed.origin}${parsed.pathname}` !== ANTIGRAVITY_CALLBACK_BASE) {
			return { ok: false, error: `Callback URL must start with ${ANTIGRAVITY_CALLBACK_BASE}.` };
		}
		if (parsed.searchParams.getAll("error").some((v) => v.trim().length > 0)) {
			return { ok: false, error: "Google sign-in was not approved. Start sign-in again." };
		}
		const states = parsed.searchParams.getAll("state");
		if (states.length !== 1 || !states[0]) {
			return { ok: false, error: "Callback URL is missing a valid OAuth state parameter." };
		}
		const actualBuf = Buffer.from(states[0], "utf8");
		const expectedBuf = Buffer.from(expected.state, "utf8");
		if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
			return { ok: false, error: "Callback URL state does not match the active sign-in attempt." };
		}
		const codes = parsed.searchParams.getAll("code");
		if (codes.length !== 1 || !codes[0] || codes[0].length > 2048 || /[\s\r\n\0]/.test(codes[0])) {
			return { ok: false, error: "Callback URL is missing a valid authorization code." };
		}
		return { ok: true, value: trimmed };
	}

	if (!BARE_AUTH_CODE_RE.test(trimmed)) {
		return {
			ok: false,
			error: `Paste a valid authorization code or ${ANTIGRAVITY_CALLBACK_BASE} URL.`,
		};
	}
	return { ok: true, value: trimmed };
}

export interface AntigravityAuthManagerDeps {
	authFile?: string;
	dataDir?: string;
	env?: Record<string, string | undefined>;
	homeDir?: string;
	platform?: NodeJS.Platform;
	spawnProcess?: typeof spawn;
	ensureProfile?: () => string;
	isSignedIn?: () => boolean;
	clearModelsCache?: () => boolean;
	clearTokenFile?: () => boolean;
	onSignedIn?: (runtime: ResolvedAntigravityRuntime) => Promise<void> | void;
	authUrlWaitMs?: number;
	oauthTimeoutMs?: number;
	logoutTimeoutMs?: number;
	initTimeoutMs?: number;
}

interface ActiveAttempt {
	attemptId: string;
	phase: AntigravityAuthPhase;
	authUrl: string | null;
	expectedState: string | null;
	error: string | null;
	cancelled: boolean;
	child: ChildProcess | null;
	runDir: string | null;
	completionPromise: Promise<void>;
	resolveUrlReady: () => void;
	urlReadyPromise: Promise<void>;
}

export class AntigravityAuthError extends Error {
	statusCode: number;
	constructor(message: string, statusCode = 400) {
		super(message);
		this.statusCode = statusCode;
	}
}

export function createAntigravityAuthManager(deps: AntigravityAuthManagerDeps = {}) {
	const platform = deps.platform ?? process.platform;
	const spawnProcess = deps.spawnProcess ?? spawn;
	const ensureProfile =
		deps.ensureProfile ??
		(() =>
			ensureAntigravityProfile({
				authFile: deps.authFile,
				env: deps.env,
				homeDir: deps.homeDir,
				platform,
			}));
	const checkSignedIn =
		deps.isSignedIn ?? (() => isAntigravityProfileSignedIn({ authFile: deps.authFile, env: deps.env }));
	const clearModelsCache =
		deps.clearModelsCache ?? (() => deleteAntigravityModelsCache({ dataDir: deps.dataDir, env: deps.env }));
	const clearTokenFile =
		deps.clearTokenFile ?? (() => deleteAntigravityTokenFile({ authFile: deps.authFile, env: deps.env }));

	const authUrlWaitMs = deps.authUrlWaitMs ?? ANTIGRAVITY_AUTH_URL_WAIT_MS;
	const oauthTimeoutMs = deps.oauthTimeoutMs ?? ANTIGRAVITY_OAUTH_TIMEOUT_MS;
	const logoutTimeoutMs = deps.logoutTimeoutMs ?? ANTIGRAVITY_LOGOUT_TIMEOUT_MS;
	const initTimeoutMs = deps.initTimeoutMs ?? ANTIGRAVITY_INIT_PROBE_TIMEOUT_MS;

	let phase: AntigravityAuthPhase = "idle";
	let lastAttemptId: string | null = null;
	let lastAuthUrl: string | null = null;
	let lastError: string | null = null;
	let active: ActiveAttempt | null = null;

	function getState(): AntigravityAuthState {
		const diskSignedIn = checkSignedIn();
		if (active) {
			return {
				signedIn: diskSignedIn,
				phase: active.phase,
				attemptId: active.attemptId,
				authUrl: active.authUrl,
				error: active.error,
			};
		}
		return {
			signedIn: diskSignedIn,
			phase,
			attemptId: lastAttemptId,
			authUrl: lastAuthUrl,
			error: lastError,
		};
	}

	function syncSnapshotFromAttempt(attempt: ActiveAttempt): void {
		phase = attempt.phase;
		lastAttemptId = attempt.attemptId;
		lastAuthUrl = attempt.authUrl;
		lastError = attempt.error;
	}

	async function cleanupAttemptResources(attempt: ActiveAttempt, forceTerm = false): Promise<void> {
		if (attempt.child) {
			const child = attempt.child;
			attempt.child = null;
			await terminateAcpProcess(child, { forceTerm });
		}
		if (attempt.runDir) {
			const runDir = attempt.runDir;
			attempt.runDir = null;
			try {
				fs.rmSync(runDir, { recursive: true, force: true });
			} catch {
				// ignore
			}
		}
	}

	async function startAuth(runtime: ResolvedAntigravityRuntime): Promise<AntigravityAuthState> {
		if (active && (active.phase === "starting" || active.phase === "waiting" || active.phase === "verifying")) {
			return getState();
		}

		const attemptId = randomUUID();
		let resolveUrlReady!: () => void;
		const urlReadyPromise = new Promise<void>((resolve) => {
			resolveUrlReady = resolve;
		});

		const attempt: ActiveAttempt = {
			attemptId,
			phase: "starting",
			authUrl: null,
			expectedState: null,
			error: null,
			cancelled: false,
			child: null,
			runDir: null,
			completionPromise: Promise.resolve(),
			resolveUrlReady,
			urlReadyPromise,
		};
		active = attempt;
		syncSnapshotFromAttempt(attempt);

		attempt.completionPromise = (async () => {
			let stdoutRl: readline.Interface | null = null;
			let stderrRl: readline.Interface | null = null;
			let oauthTimer: ReturnType<typeof setTimeout> | null = null;

			const finishAttempt = async (
				nextPhase: AntigravityAuthPhase,
				errorMessage: string | null,
				forceTerm = false,
			) => {
				if (oauthTimer) clearTimeout(oauthTimer);
				stdoutRl?.close();
				stderrRl?.close();
				if (attempt.cancelled) {
					attempt.phase = "cancelled";
					attempt.authUrl = null;
					attempt.error = null;
				} else {
					attempt.phase = nextPhase;
					attempt.error = errorMessage;
					if (nextPhase !== "waiting") attempt.authUrl = null;
				}
				syncSnapshotFromAttempt(attempt);
				attempt.resolveUrlReady();
				await cleanupAttemptResources(attempt, forceTerm);
				if (active === attempt) active = null;
			};

			try {
				const profileDir = ensureProfile();
				touchAntigravityKeyringUnavailable(profileDir, platform);

				const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-auth-"));
				const cwd = path.join(runDir, "cwd");
				const tempDir = path.join(runDir, "tmp");
				fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
				fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
				attempt.runDir = runDir;

				const env = buildAntigravityEnvironment({
					baseEnv: deps.env ?? process.env,
					geminiHome: profileDir,
					tempDir,
					mode: "login",
					platform,
				});

				const target = buildAntigravitySpawnTarget(
					runtime.executablePath,
					antigravityLoginArgs(runtime, profileDir),
					platform,
					env,
				);
				const child = spawnProcess(target.command, target.args, {
					cwd,
					env,
					stdio: ["pipe", "pipe", "pipe"],
					windowsHide: true,
					...target.options,
				});
				attempt.child = child;
				child.stdin?.on("error", () => {
					// Handled by submitCode write callback and child close.
				});

				let settled = false;
				let stderrTail = "";
				let stdoutTail = "";

				await new Promise<void>((resolveRun) => {
					const failRun = (msg: string, forceTerm = true) => {
						if (settled) return;
						settled = true;
						void finishAttempt("failed", msg, forceTerm).then(resolveRun);
					};

					const succeedRun = () => {
						if (settled) return;
						settled = true;
						if (oauthTimer) clearTimeout(oauthTimer);
						void (async () => {
							if (!attempt.cancelled) {
								attempt.phase = "verifying";
								attempt.authUrl = null;
								syncSnapshotFromAttempt(attempt);
							}
							stdoutRl?.close();
							stderrRl?.close();
							await cleanupAttemptResources(attempt, false);
							if (!attempt.cancelled && !checkSignedIn()) {
								await finishAttempt("failed", "Antigravity sign-in exited without saving credentials.", false);
								resolveRun();
								return;
							}
							if (!attempt.cancelled && deps.onSignedIn) {
								try {
									await deps.onSignedIn(runtime);
								} catch {
									// Sign-in succeeded even if initial model discovery fails.
								}
							}
							await finishAttempt("succeeded", null, false);
							resolveRun();
						})();
					};

					oauthTimer = setTimeout(() => {
						failRun("Google sign-in timed out before completing.", true);
					}, oauthTimeoutMs);
					oauthTimer.unref();

					if (child.stderr) {
						stderrRl = readline.createInterface({ input: child.stderr });
						stderrRl.on("line", (line) => {
							if (stderrTail.length < 4096) stderrTail += `${line}\n`;
						});
					}

					if (child.stdout) {
						stdoutRl = readline.createInterface({ input: child.stdout });
						stdoutRl.on("line", (line) => {
							if (stdoutTail.length < 4096) stdoutTail += `${line}\n`;
							if (attempt.cancelled || settled || attempt.authUrl) return;
							const trimmed = line.trim();
							if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) return;
							const candidate = extractAntigravityLoginUrlFromLine(trimmed);
							const validated = candidate ? parseAndValidateAntigravityOAuthUrl(candidate) : null;
							if (!validated) {
								failRun("Antigravity emitted an invalid OAuth authorization URL.", true);
								return;
							}
							attempt.authUrl = validated.authUrl;
							attempt.expectedState = validated.state;
							attempt.phase = "waiting";
							syncSnapshotFromAttempt(attempt);
							attempt.resolveUrlReady();
						});
					}

					child.on("error", (err) => {
						failRun(
							classifyAntigravityRpcError(new Error(`Failed to start Antigravity runtime: ${err.message}`), {
								phase: "auth",
								stderrTail,
								platform,
							}),
							true,
						);
					});

					child.on("close", (code) => {
						if (settled) return;
						if (attempt.cancelled) {
							settled = true;
							void finishAttempt("cancelled", null, false).then(resolveRun);
							return;
						}
						if (code === 0) {
							succeedRun();
							return;
						}
						const rawDetail = (stderrTail.trim() || stdoutTail.trim()).slice(0, 300);
						const rawMsg = rawDetail
							? `Google sign-in failed (code ${code ?? "null"}): ${rawDetail}`
							: `Antigravity exited before sign-in finished (code ${code ?? "null"}).`;
						failRun(
							classifyAntigravityRpcError(new Error(rawMsg), {
								phase: "auth",
								stderrTail: `${stderrTail}\n${stdoutTail}`,
								platform,
							}),
							false,
						);
					});
				});
			} catch (err) {
				const msg = classifyAntigravityRpcError(err, { phase: "auth", platform });
				await finishAttempt("failed", msg, true);
			}
		})();

		const waitTimer = new Promise<void>((resolve) => {
			const t = setTimeout(resolve, authUrlWaitMs);
			t.unref();
		});
		await Promise.race([attempt.urlReadyPromise, waitTimer]);
		return getState();
	}

	async function submitCode(rawInput: string, attemptId?: string): Promise<AntigravityAuthState> {
		const current = active;
		if (!current || current.phase !== "waiting") {
			throw new AntigravityAuthError("No active Google sign-in attempt is waiting for an authorization code.", 409);
		}
		if (attemptId && attemptId !== current.attemptId) {
			throw new AntigravityAuthError("Authorization code does not match the active sign-in attempt.", 409);
		}
		if (!current.expectedState || !current.child?.stdin || current.child.stdin.destroyed) {
			throw new AntigravityAuthError("Sign-in attempt is not ready to accept an authorization code.", 409);
		}

		const validated = validateAntigravityLoginResponse(rawInput, { state: current.expectedState });
		if (!validated.ok) {
			throw new AntigravityAuthError(validated.error, 400);
		}

		current.phase = "verifying";
		syncSnapshotFromAttempt(current);

		await new Promise<void>((resolve, reject) => {
			current.child!.stdin!.write(`${validated.value}\n`, (err) => {
				if (err) reject(new AntigravityAuthError(`Failed delivering authorization code: ${err.message}`, 502));
				else resolve();
			});
		}).catch((err) => {
			if (active === current && !current.cancelled) {
				current.phase = "waiting";
				syncSnapshotFromAttempt(current);
			}
			throw err;
		});

		const settleTimeout = new Promise<void>((resolve) => {
			const t = setTimeout(resolve, 15_000);
			t.unref();
		});
		await Promise.race([current.completionPromise, settleTimeout]);
		return getState();
	}

	async function cancelAuth(attemptId?: string): Promise<AntigravityAuthState> {
		const current = active;
		if (!current) {
			if (phase !== "idle" && phase !== "succeeded") {
				phase = "cancelled";
				lastAuthUrl = null;
				lastError = null;
			}
			return getState();
		}
		if (attemptId && attemptId !== current.attemptId) {
			throw new AntigravityAuthError("Attempt ID does not match active sign-in.", 409);
		}
		current.cancelled = true;
		current.phase = "cancelled";
		current.authUrl = null;
		current.error = null;
		syncSnapshotFromAttempt(current);
		current.resolveUrlReady();
		if (current.child) {
			await terminateAcpProcess(current.child, { forceTerm: true });
		}
		await current.completionPromise;
		return getState();
	}

	async function logout(runtime: ResolvedAntigravityRuntime | null): Promise<AntigravityAuthState> {
		if (active) await cancelAuth();
		await shutdownAntigravityProcesses();

		try {
			if (runtime) {
				const profileDir = ensureProfile();
				touchAntigravityKeyringUnavailable(profileDir, platform);
				const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-logout-"));
				try {
					const cwd = path.join(runDir, "cwd");
					const tempDir = path.join(runDir, "tmp");
					fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
					fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });

					const env = buildAntigravityEnvironment({
						baseEnv: deps.env ?? process.env,
						geminiHome: profileDir,
						tempDir,
						mode: "acp",
						platform,
					});
					const client = spawnAcpClient({
						cwd,
						env,
						runtime,
						profileDir,
						platform,
						spawnProcess,
					});
					try {
						const initResult = await client.initialize(initTimeoutMs);
						if (supportsAntigravityLogout(initResult)) {
							await client.logout(logoutTimeoutMs);
						}
					} finally {
						await client.close().catch(() => {});
					}
				} finally {
					fs.rmSync(runDir, { recursive: true, force: true });
				}
			}
		} finally {
			clearTokenFile();
			clearModelsCache();
			phase = "idle";
			lastAttemptId = null;
			lastAuthUrl = null;
			lastError = null;
		}
		return getState();
	}

	async function waitForIdle(): Promise<void> {
		if (active) await active.completionPromise;
	}

	return {
		getState,
		startAuth,
		submitCode,
		cancelAuth,
		logout,
		waitForIdle,
	};
}
