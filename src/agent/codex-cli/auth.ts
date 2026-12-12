import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CodexCliStatus } from "../../core/contracts/codex-cli.ts";

const OPENAI_CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const OPENAI_TOKEN_URL = "https://auth.openai.com/oauth/token";
const JWT_AUTH_CLAIM = "https://api.openai.com/auth";
const JWT_PROFILE_CLAIM = "https://api.openai.com/profile";
const REFRESH_MARGIN_MS = 60_000;

export interface CodexAuthFileTokens {
	access_token?: string;
	refresh_token?: string;
	id_token?: string;
	account_id?: string;
	[key: string]: unknown;
}

export interface CodexAuthFileRecord {
	OPENAI_API_KEY?: string | null;
	auth_mode?: string;
	last_refresh?: string;
	tokens?: CodexAuthFileTokens;
	[key: string]: unknown;
}

export interface CodexAuthDeps {
	authFile?: string;
	env?: Record<string, string | undefined>;
	homeDir?: string;
	fetch?: typeof globalThis.fetch;
	now?: () => number;
}

export function resolveCodexAuthPath(deps: Pick<CodexAuthDeps, "authFile" | "env" | "homeDir"> = {}): string {
	if (deps.authFile) return deps.authFile;
	const env = deps.env ?? process.env;
	const codexHome = env.CODEX_HOME?.trim();
	if (codexHome) {
		return path.join(/* turbopackIgnore: true */ codexHome, "auth.json");
	}
	const home = deps.homeDir ?? os.homedir();
	return path.join(/* turbopackIgnore: true */ home, ".codex", "auth.json");
}

function decodeJwtPayload(token: string | undefined): Record<string, unknown> | null {
	if (typeof token !== "string") return null;
	const parts = token.split(".");
	if (parts.length !== 3 || !parts[1]) return null;
	try {
		const json = Buffer.from(parts[1], "base64url").toString("utf8");
		const parsed = JSON.parse(json) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function extractJwtMeta(accessToken: string | undefined, idToken: string | undefined): {
	expiresAt: number | null;
	planType: string | null;
	email: string | null;
	accountId: string | null;
} {
	const access = decodeJwtPayload(accessToken);
	const id = decodeJwtPayload(idToken);
	const expSec = typeof access?.exp === "number" && Number.isFinite(access.exp) ? access.exp : null;
	const authClaim = (access?.[JWT_AUTH_CLAIM] ?? id?.[JWT_AUTH_CLAIM]) as Record<string, unknown> | undefined;
	const profileClaim = (access?.[JWT_PROFILE_CLAIM] ?? id?.[JWT_PROFILE_CLAIM]) as Record<string, unknown> | undefined;
	const planType = typeof authClaim?.chatgpt_plan_type === "string" ? authClaim.chatgpt_plan_type : null;
	const accountId = typeof authClaim?.chatgpt_account_id === "string" ? authClaim.chatgpt_account_id : null;
	const email = typeof id?.email === "string"
		? id.email
		: typeof profileClaim?.email === "string"
			? profileClaim.email
			: typeof access?.email === "string"
				? access.email
				: null;
	return {
		expiresAt: expSec !== null ? expSec * 1000 : null,
		planType,
		email,
		accountId,
	};
}

function readCodexAuthRecord(filePath: string): { exists: boolean; record: CodexAuthFileRecord | null } {
	try {
		const raw = fs.readFileSync(/* turbopackIgnore: true */ filePath, "utf8");
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return { exists: true, record: null };
		}
		return { exists: true, record: parsed as CodexAuthFileRecord };
	} catch (error) {
		const code = (error as NodeJS.ErrnoException)?.code;
		if (code === "ENOENT") return { exists: false, record: null };
		return { exists: true, record: null };
	}
}

function writeCodexAuthRecordAtomic(filePath: string, record: CodexAuthFileRecord): void {
	const dir = path.dirname(/* turbopackIgnore: true */ filePath);
	fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true, mode: 0o700 });
	const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
	try {
		fs.writeFileSync(/* turbopackIgnore: true */ tmp, `${JSON.stringify(record, null, 2)}\n`, {
			encoding: "utf8",
			mode: 0o600,
		});
		fs.renameSync(/* turbopackIgnore: true */ tmp, /* turbopackIgnore: true */ filePath);
	} finally {
		try {
			if (fs.existsSync(/* turbopackIgnore: true */ tmp)) {
				fs.unlinkSync(/* turbopackIgnore: true */ tmp);
			}
		} catch { /* best-effort cleanup */ }
	}
}

export function hasLocalCodexOAuthFile(deps: Pick<CodexAuthDeps, "authFile" | "env" | "homeDir"> = {}): boolean {
	const filePath = resolveCodexAuthPath(deps);
	const { record } = readCodexAuthRecord(filePath);
	const access = record?.tokens?.access_token;
	const refresh = record?.tokens?.refresh_token;
	return (typeof access === "string" && access.trim().length > 0)
		|| (typeof refresh === "string" && refresh.trim().length > 0);
}

export function inspectCodexCliAuth(
	modelCount: number,
	deps: Pick<CodexAuthDeps, "authFile" | "env" | "homeDir" | "now"> = {},
): CodexCliStatus {
	const filePath = resolveCodexAuthPath(deps);
	const { exists, record } = readCodexAuthRecord(filePath);
	if (!exists) {
		return { state: "not-found", planType: null, email: null, expiresAt: null, modelCount };
	}
	const accessToken = record?.tokens?.access_token;
	const refreshToken = record?.tokens?.refresh_token;
	if (!accessToken && !refreshToken) {
		return { state: "not-logged-in", planType: null, email: null, expiresAt: null, modelCount };
	}
	const meta = extractJwtMeta(accessToken, record?.tokens?.id_token);
	const now = (deps.now ?? Date.now)();
	const isExpired = meta.expiresAt !== null && meta.expiresAt <= now;
	if (isExpired && !refreshToken) {
		return {
			state: "expired",
			planType: meta.planType,
			email: meta.email,
			expiresAt: meta.expiresAt,
			modelCount,
		};
	}
	return {
		state: "ready",
		planType: meta.planType,
		email: meta.email,
		expiresAt: meta.expiresAt,
		modelCount,
	};
}

const IN_FLIGHT_KEY = Symbol.for("lh.codex-cli.in-flight-refresh");
function getInFlightMap(): Map<string, Promise<string>> {
	const g = globalThis as typeof globalThis & { [IN_FLIGHT_KEY]?: Map<string, Promise<string>> };
	return (g[IN_FLIGHT_KEY] ??= new Map());
}

async function performRefresh(filePath: string, deps: CodexAuthDeps, signal?: AbortSignal): Promise<string> {
	const { record } = readCodexAuthRecord(filePath);
	const now = (deps.now ?? Date.now)();
	const currentAccess = record?.tokens?.access_token;
	const currentMeta = extractJwtMeta(currentAccess, record?.tokens?.id_token);
	// Re-check disk in case Codex CLI or an account manager already refreshed the token.
	if (currentAccess && currentMeta.expiresAt !== null && currentMeta.expiresAt - now > REFRESH_MARGIN_MS) {
		return currentAccess;
	}
	const refreshToken = record?.tokens?.refresh_token;
	if (!refreshToken) {
		throw new Error("Codex OAuth session expired and no refresh token is available. Re-authenticate with `codex login`.");
	}
	const doFetch = deps.fetch ?? globalThis.fetch;
	const response = await doFetch(OPENAI_TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: OPENAI_CODEX_CLIENT_ID,
		}),
		signal,
	});
	if (!response.ok) {
		throw new Error(`Codex OAuth token refresh failed (${response.status}). Re-authenticate with \`codex login\`.`);
	}
	const payload = await response.json() as {
		access_token?: string;
		refresh_token?: string;
		id_token?: string;
	};
	if (typeof payload.access_token !== "string" || !payload.access_token) {
		throw new Error("Codex OAuth refresh response did not contain an access token.");
	}
	const nextMeta = extractJwtMeta(payload.access_token, payload.id_token ?? record?.tokens?.id_token);
	const updated: CodexAuthFileRecord = {
		...(record ?? {}),
		auth_mode: record?.auth_mode ?? "chatgpt",
		last_refresh: new Date(now).toISOString(),
		tokens: {
			...(record?.tokens ?? {}),
			access_token: payload.access_token,
			...(typeof payload.refresh_token === "string" && payload.refresh_token ? { refresh_token: payload.refresh_token } : {}),
			...(typeof payload.id_token === "string" && payload.id_token ? { id_token: payload.id_token } : {}),
			...(nextMeta.accountId ? { account_id: nextMeta.accountId } : {}),
		},
	};
	try {
		writeCodexAuthRecordAtomic(filePath, updated);
	} catch {
		// Still return the fresh access token if disk write is temporarily blocked.
	}
	return payload.access_token;
}

/** Resolve the live Codex OAuth access token from ~/.codex/auth.json (respecting CODEX_HOME). */
export async function resolveCodexAccessToken(
	options: { forceRefresh?: boolean; signal?: AbortSignal } & CodexAuthDeps = {},
): Promise<string> {
	const filePath = resolveCodexAuthPath(options);
	const { exists, record } = readCodexAuthRecord(filePath);
	if (!exists) {
		throw new Error("Local Codex auth file (~/.codex/auth.json) was not found. Sign in with `codex login`.");
	}
	const accessToken = record?.tokens?.access_token;
	const refreshToken = record?.tokens?.refresh_token;
	if (!accessToken && !refreshToken) {
		throw new Error("Local Codex auth file (~/.codex/auth.json) has no OAuth tokens. Sign in with `codex login`.");
	}
	const now = (options.now ?? Date.now)();
	const meta = extractJwtMeta(accessToken, record?.tokens?.id_token);
	const needsRefresh = options.forceRefresh === true
		|| !accessToken
		|| (meta.expiresAt !== null && meta.expiresAt - now <= REFRESH_MARGIN_MS);

	if (!needsRefresh && accessToken) {
		return accessToken;
	}

	// Deduplicate concurrent refreshes for the same auth.json file so rotating refresh tokens never race.
	const inFlight = getInFlightMap();
	let pending = inFlight.get(filePath);
	if (!pending) {
		pending = performRefresh(filePath, options, options.signal).finally(() => {
			inFlight.delete(filePath);
		});
		inFlight.set(filePath, pending);
	}
	return pending;
}
