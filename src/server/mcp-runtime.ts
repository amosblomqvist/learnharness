import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { PATHS } from "../../config.ts";
import { CURRENT_SETTINGS_VERSION } from "../core/settings.ts";
import { resolveSettings } from "../core/settings-resolution.ts";
import { startMcpHttp, type McpHttpServer } from "../mcp/http.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { readSettings, writeSettings } from "../store/settings.ts";
import { parseMcpSettingsBody } from "./settings-body.ts";

export const MCP_CREDENTIALS_FILENAME = "mcp-credentials.json";

export interface McpRuntimeStatus {
	enabled: boolean;
	port: number;
	running: boolean;
	url: string | null;
	error: string | null;
	hasToken: boolean;
}

interface ActiveMcpServer {
	server: McpHttpServer;
	dataDir: string;
	port: number;
	token: string;
}

interface McpRuntimeState {
	initialized: boolean;
	exitHooked: boolean;
	queue: Promise<void>;
	active: ActiveMcpServer | null;
	error: string | null;
}

const globals = globalThis as typeof globalThis & { __lhMcpRuntime?: McpRuntimeState };

function runtimeState(): McpRuntimeState {
	if (!globals.__lhMcpRuntime) {
		globals.__lhMcpRuntime = {
			initialized: false,
			exitHooked: false,
			queue: Promise.resolve(),
			active: null,
			error: null,
		};
	}
	return globals.__lhMcpRuntime;
}

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
	const state = runtimeState();
	const run = state.queue.then(fn, fn);
	state.queue = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

export function isValidMcpToken(value: unknown): value is string {
	return typeof value === "string" && value.length >= 32 && !/\s/.test(value);
}

export function generateMcpToken(): string {
	return randomBytes(32).toString("hex");
}

function credentialsFilePath(dataDir: string): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), MCP_CREDENTIALS_FILENAME);
}

export function readMcpTokenFromDir(dataDir: string): string | null {
	const file = credentialsFilePath(dataDir);
	const stat = fs.lstatSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false });
	if (!stat) return null;
	if (stat.isSymbolicLink() || !stat.isFile()) {
		throw new Error(`Unsafe ${MCP_CREDENTIALS_FILENAME} file`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"));
	} catch {
		throw new Error(`Invalid ${MCP_CREDENTIALS_FILENAME}; regenerate the MCP token.`);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`Invalid ${MCP_CREDENTIALS_FILENAME}; regenerate the MCP token.`);
	}
	const token = (parsed as Record<string, unknown>).token;
	if (!isValidMcpToken(token)) {
		throw new Error(`Invalid ${MCP_CREDENTIALS_FILENAME}; regenerate the MCP token.`);
	}
	return token;
}

export function writeMcpTokenToDir(dataDir: string, token: string): void {
	if (!isValidMcpToken(token)) throw new Error("Invalid MCP token");
	const resolvedDir = path.resolve(/* turbopackIgnore: true */ dataDir);
	const dirStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedDir, { throwIfNoEntry: false });
	if (dirStat?.isSymbolicLink()) {
		throw new Error("Unsafe data directory");
	}
	fs.mkdirSync(/* turbopackIgnore: true */ resolvedDir, { recursive: true });
	const file = credentialsFilePath(resolvedDir);
	const stat = fs.lstatSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false });
	if (stat?.isSymbolicLink()) {
		throw new Error(`Unsafe ${MCP_CREDENTIALS_FILENAME} symlink`);
	}
	writeFileAtomicSync(file, JSON.stringify({ token }, null, "\t") + "\n", { mode: 0o600, allowInPlaceFallback: true });
}

export function ensureMcpTokenInDir(dataDir: string): string {
	const existing = readMcpTokenFromDir(dataDir);
	if (existing) return existing;
	const token = generateMcpToken();
	writeMcpTokenToDir(dataDir, token);
	return token;
}

function formatMcpStartError(error: unknown, port: number): string {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	if (code === "EADDRINUSE") return `Port ${port} is already in use.`;
	if (code === "EACCES") return `Permission denied binding port ${port}.`;
	return error instanceof Error ? error.message : String(error);
}

export function isMcpRuntimeInitialized(): boolean {
	return runtimeState().initialized;
}

export function getMcpStatus(): McpRuntimeStatus {
	const state = runtimeState();
	const mcp = resolveSettings(readSettings()).mcp;
	let hasToken = false;
	let tokenError: string | null = null;
	try {
		hasToken = Boolean(readMcpTokenFromDir(PATHS.data));
	} catch (error) {
		tokenError = error instanceof Error ? error.message : String(error);
	}
	return {
		enabled: mcp.enabled,
		port: mcp.port,
		running: Boolean(state.active),
		url: state.active?.server.url ?? null,
		error: state.error ?? tokenError,
		hasToken,
	};
}

async function reconcileMcpRuntimeLocked(): Promise<McpRuntimeStatus> {
	const state = runtimeState();
	const dataDir = path.resolve(/* turbopackIgnore: true */ PATHS.data);
	const mcp = resolveSettings(readSettings()).mcp;

	if (!mcp.enabled) {
		if (state.active) {
			await state.active.server.close();
			state.active = null;
		}
		state.error = null;
		return getMcpStatus();
	}

	let token: string;
	try {
		token = ensureMcpTokenInDir(dataDir);
	} catch (error) {
		if (state.active) {
			await state.active.server.close();
			state.active = null;
		}
		state.error = error instanceof Error ? error.message : String(error);
		console.error("[mcp] Failed to prepare MCP token:", state.error);
		return getMcpStatus();
	}

	if (
		state.active &&
		state.active.dataDir === dataDir &&
		state.active.port === mcp.port &&
		state.active.token === token
	) {
		state.error = null;
		return getMcpStatus();
	}

	if (state.active) {
		await state.active.server.close();
		state.active = null;
	}

	try {
		const server = await startMcpHttp({ port: mcp.port, token, dataDir });
		state.active = { server, dataDir, port: mcp.port, token };
		state.error = null;
	} catch (error) {
		state.active = null;
		state.error = formatMcpStartError(error, mcp.port);
		console.error("[mcp] Failed to start HTTP server:", state.error);
	}
	return getMcpStatus();
}

export function reconcileMcpRuntime(): Promise<McpRuntimeStatus> {
	return enqueue(() => reconcileMcpRuntimeLocked());
}

function closeActiveSync(): void {
	const state = runtimeState();
	if (state.active) {
		void state.active.server.close();
		state.active = null;
	}
}

export async function initializeMcpRuntime(): Promise<McpRuntimeStatus> {
	const state = runtimeState();
	if (!state.initialized) {
		state.initialized = true;
		if (!state.exitHooked) {
			state.exitHooked = true;
			// No SIGINT/SIGTERM listeners: adding one disables Node's default
			// exit-on-signal, so the app server could ignore a quit. The OS
			// releases the listening socket when the process ends.
			process.once("exit", closeActiveSync);
		}
	}
	return reconcileMcpRuntime();
}

export function stopMcpRuntime(): Promise<void> {
	return enqueue(async () => {
		const state = runtimeState();
		state.initialized = false;
		if (state.active) {
			await state.active.server.close();
			state.active = null;
		}
		state.error = null;
	});
}

export async function updateMcpSettings(
	input: unknown,
): Promise<{ ok: true; status: McpRuntimeStatus } | { ok: false; error: string }> {
	const parsed = parseMcpSettingsBody(input);
	if (!parsed.ok) return { ok: false, error: parsed.error };
	const record = readSettings() ?? { version: CURRENT_SETTINGS_VERSION };
	writeSettings({ ...record, mcp: parsed.settings });
	const status = await reconcileMcpRuntime();
	return { ok: true, status };
}

export function regenerateMcpToken(): Promise<McpRuntimeStatus> {
	return enqueue(async () => {
		const token = generateMcpToken();
		writeMcpTokenToDir(PATHS.data, token);
		return reconcileMcpRuntimeLocked();
	});
}

export function revealMcpToken(): string | null {
	return readMcpTokenFromDir(PATHS.data);
}
