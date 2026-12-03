/**
 * Fork-owned server surface for the T3-style model picker:
 *  - favorites, per-provider hiddenModels (denylist), custom modelOrder
 *  - one unified generic account system (`accounts: ProviderAccount[]`) across
 *    Claude Code (CLAUDE_CONFIG_DIR), Antigravity (--app-data-dir), and ChatGPT
 *  - /api/model-picker HTTP handler
 */
import fs from "node:fs";
import type { MutableModels } from "@earendil-works/pi-ai";

import { AntigravityMessage } from "../agent/antigravity/constants.ts";
import type { AntigravityHost } from "../agent/antigravity/host.ts";
import { checkAntigravityAgent, createAntigravityProvider, type ConnectionCheck } from "../agent/antigravity/provider.ts";
import { antigravityRuntimeForAccount, describeAgentError, stopAntigravityAccountRuntime } from "../agent/antigravity/runtime.ts";
import { createAntigravityStreamFunction } from "../agent/antigravity/stream.ts";
import { chatGPTConnected, chatGPTConnectedAccounts, chatGPTStatus } from "../agent/chatgpt-bridge.ts";
import { CLAUDE_CODE_PROVIDER } from "../agent/claude-code/constants.ts";
import { createClaudeCodeProvider } from "../agent/claude-code/provider.ts";
import { createClaudeCodeAccountStream } from "../agent/claude-code/stream.ts";
import { configureAccountProviderSync } from "../agent/models.ts";
import { AUTH_PROVIDER_KEYS, CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import type { CatalogProvider } from "../core/contracts/models.ts";
import { NATIVE_SUBSCRIPTIONS } from "../core/contracts/subscriptions.ts";
import { antigravityHelpersOn, antigravitySwitchOn } from "../core/fork-config.ts";
import {
	antigravityAccountIdOf,
	badgeLetterFromName,
	baseProviderOf,
	CHATGPT_PROVIDER,
	claudeCodeAccountIdOf,
	DEFAULT_ACCOUNT_ID,
	defaultBadgeFor,
	formatAccountProvider,
	isAccountProviderKind,
	isAntigravityProvider,
	isBadgeColor,
	isClaudeCodeProvider,
	providerIdForAccount,
	sanitizeModelPickerConfig,
	slugifyAccountId,
	type AccountProviderKind,
	type ModelPickerApiResponse,
	type ModelPickerConfig,
	type ProviderAccount,
	type ProviderAccountStatus,
} from "../core/model-picker-config.ts";
import { chatStore } from "../store/chats.ts";
import {
	managedAntigravityDir,
	managedClaudeCodeDir,
	modelPickerConfigStore,
	resolveAccountPath,
} from "../store/model-picker-config.ts";
import { antigravityAvailable, antigravityInstalled, mergeModels } from "./antigravity-config.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";
import { initAuthEnv } from "./keys.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

type AccountCheckState = { message?: string; generation: number; signingIn?: boolean };
const AG_ACCOUNT_PROBLEMS_KEY = Symbol.for("lh.antigravity.accountProblems");
function accountProblemMap(): Map<string, AccountCheckState> {
	const g = globalThis as Record<symbol, Map<string, AccountCheckState> | undefined>;
	g[AG_ACCOUNT_PROBLEMS_KEY] ??= new Map();
	return g[AG_ACCOUNT_PROBLEMS_KEY];
}
function accountCheckState(accountId: string): AccountCheckState {
	const map = accountProblemMap();
	let state = map.get(accountId);
	if (!state) {
		state = { generation: 0 };
		map.set(accountId, state);
	}
	return state;
}

function extraAccountsOf(config: ModelPickerConfig, provider: AccountProviderKind): ProviderAccount[] {
	return config.accounts.filter((a) => a.provider === provider && a.id !== DEFAULT_ACCOUNT_ID);
}

function findAccountRecord(config: ModelPickerConfig, provider: AccountProviderKind, id: string): ProviderAccount | undefined {
	return config.accounts.find((a) => a.provider === provider && a.id === id);
}

export function findClaudeCodeAccount(provider: string): ProviderAccount | undefined {
	const accountId = claudeCodeAccountIdOf(provider);
	if (!accountId) return undefined;
	return findAccountRecord(modelPickerConfigStore.read(), CLAUDE_CODE_PROVIDER, accountId);
}

export function findAntigravityAccount(provider: string): ProviderAccount | undefined {
	const accountId = antigravityAccountIdOf(provider);
	if (!accountId) return undefined;
	return findAccountRecord(modelPickerConfigStore.read(), ANTIGRAVITY_PROVIDER, accountId);
}

export function claudeCodeProviderAvailable(provider: string): boolean {
	if (provider === CLAUDE_CODE_PROVIDER) return claudeCodeAvailable();
	const account = findClaudeCodeAccount(provider);
	return Boolean(account && account.enabled && account.settings.configDir && claudeCodeAvailable());
}

export function antigravityProviderAvailable(provider: string): boolean {
	if (provider === ANTIGRAVITY_PROVIDER) return antigravityAvailable();
	if (!antigravitySwitchOn() || !antigravityInstalled()) return false;
	const account = findAntigravityAccount(provider);
	return Boolean(account && account.enabled && account.settings.appDataDir);
}

export function antigravityProviderHelpersAllowed(provider: string): boolean {
	return antigravityHelpersOn() && antigravityProviderAvailable(provider);
}

function antigravityAccountHost(accountId: string): AntigravityHost {
	return {
		available: () => antigravityProviderAvailable(formatAccountProvider(ANTIGRAVITY_PROVIDER, accountId)),
		models: () => {
			if (!antigravitySwitchOn() || !antigravityInstalled()) return [];
			const account = findAccountRecord(modelPickerConfigStore.read(), ANTIGRAVITY_PROVIDER, accountId);
			return account && account.enabled ? account.settings.models ?? [] : [];
		},
		saveModels: (models) => {
			modelPickerConfigStore.update((current) => ({
				accounts: current.accounts.map((a) =>
					a.provider === ANTIGRAVITY_PROVIDER && a.id === accountId
						? { ...a, settings: { ...a.settings, models: mergeModels(a.settings.models ?? [], models) } }
						: a,
				),
			}));
		},
		isLessonKey: (key) => chatStore.getChat(key) !== null,
		helpersOn: antigravityHelpersOn,
	};
}

const registeredAccountProviders = new Map<string, string>(); // providerId → signature

export function syncAccountProviders(models: MutableModels): void {
	const config = modelPickerConfigStore.read();
	const desired = new Map<string, () => void>();

	for (const account of extraAccountsOf(config, CLAUDE_CODE_PROVIDER)) {
		if (!account.enabled || !account.settings.configDir) continue;
		const providerId = providerIdForAccount(account);
		const configDir = resolveAccountPath(account.settings.configDir);
		const sig = `cc:${account.name}:${configDir}`;
		desired.set(providerId, () => {
			if (registeredAccountProviders.get(providerId) === sig && models.getProvider(providerId)) return;
			models.setProvider(
				createClaudeCodeProvider(
					createClaudeCodeAccountStream(configDir),
					providerId,
					`Claude Code (${account.name})`,
				),
			);
			registeredAccountProviders.set(providerId, sig);
		});
	}

	if (antigravitySwitchOn()) {
		for (const account of extraAccountsOf(config, ANTIGRAVITY_PROVIDER)) {
			if (!account.enabled || !account.settings.appDataDir) continue;
			const providerId = providerIdForAccount(account);
			const appDataDir = resolveAccountPath(account.settings.appDataDir);
			const sig = `ag:${account.name}:${appDataDir}`;
			desired.set(providerId, () => {
				if (registeredAccountProviders.get(providerId) === sig && models.getProvider(providerId)) return;
				const host = antigravityAccountHost(account.id);
				const stream = createAntigravityStreamFunction({
					runtime: () => antigravityRuntimeForAccount(account.id, appDataDir),
					host: () => host,
				});
				models.setProvider(
					createAntigravityProvider(stream, () => host.models(), providerId, `Antigravity (${account.name})`),
				);
				registeredAccountProviders.set(providerId, sig);
			});
		}
	}

	for (const existingId of [...registeredAccountProviders.keys()]) {
		if (!desired.has(existingId)) {
			models.deleteProvider(existingId);
			registeredAccountProviders.delete(existingId);
		}
	}
	for (const register of desired.values()) register();
}

export function installAccountProviderSync(): void {
	configureAccountProviderSync(syncAccountProviders);
}

export function extraAccountCatalogRows(): CatalogProvider[] {
	const config = modelPickerConfigStore.read();
	const rows: CatalogProvider[] = [];
	const ccAvail = claudeCodeAvailable();
	for (const account of extraAccountsOf(config, CLAUDE_CODE_PROVIDER)) {
		rows.push({
			id: providerIdForAccount(account),
			envVar: "",
			keyPresent: ccAvail && account.enabled && Boolean(account.settings.configDir),
		});
	}
	if (antigravitySwitchOn()) {
		const installed = antigravityInstalled();
		for (const account of extraAccountsOf(config, ANTIGRAVITY_PROVIDER)) {
			rows.push({
				id: providerIdForAccount(account),
				envVar: "",
				keyPresent: installed && account.enabled && Boolean(account.settings.appDataDir),
			});
		}
	}
	return rows;
}

export function chatGPTCatalogRows(): CatalogProvider[] {
	const connected = chatGPTConnectedAccounts();
	if (connected.length <= 1) {
		return [{ id: CHATGPT_PROVIDER, envVar: "", keyPresent: chatGPTConnected() }];
	}
	return connected.map((account) => ({
		id: formatAccountProvider(CHATGPT_PROVIDER, account.id),
		envVar: "",
		keyPresent: true,
	}));
}

function defaultProviderLabel(id: string): string {
	const base = baseProviderOf(id) ?? id;
	if (base === CHATGPT_PROVIDER) {
		const status = chatGPTStatus();
		const active = status.accounts.find((a) => a.id === status.activeId);
		return active?.email ? `ChatGPT · ${active.email}` : "ChatGPT";
	}
	if (base === CLAUDE_CODE_PROVIDER) return "Claude Code";
	if (base === ANTIGRAVITY_PROVIDER) return "Antigravity";
	if (base === CUSTOM_PROVIDER.id) return CUSTOM_PROVIDER.label;
	const native = NATIVE_SUBSCRIPTIONS.find((p) => p.logicalId === base);
	if (native) return native.label;
	const keyInfo = AUTH_PROVIDER_KEYS.find((p) => p.id === base);
	return keyInfo?.label ?? base;
}

export interface ProviderDisplayMeta {
	label: string;
	baseProvider: string;
	badge?: string;
	badgeColor?: string;
	accountId?: string;
}

/** Build display metadata map (label, baseProvider, accent-colored badge) for catalog providers without mutating CatalogProvider shape. */
export function buildProviderMeta(rows: readonly CatalogProvider[]): Record<string, ProviderDisplayMeta> {
	const config = modelPickerConfigStore.read();
	const byProviderId = new Map<string, ProviderAccount>();
	for (const account of config.accounts) {
		byProviderId.set(providerIdForAccount(account), account);
		if (account.provider === CHATGPT_PROVIDER && account.settings.registrationId) {
			byProviderId.set(formatAccountProvider(CHATGPT_PROVIDER, account.settings.registrationId), account);
		}
	}
	const chatgptById = new Map(chatGPTConnectedAccounts().map((a) => [a.id, a]));
	const countByBase = new Map<string, number>();
	for (const row of rows) {
		if (!row.keyPresent) continue;
		const base = baseProviderOf(row.id) ?? row.id;
		countByBase.set(base, (countByBase.get(base) ?? 0) + 1);
	}
	const seenByBase = new Map<string, number>();
	const out: Record<string, ProviderDisplayMeta> = {};
	for (const row of rows) {
		if (!row.keyPresent) continue;
		const base = baseProviderOf(row.id) ?? row.id;
		const accountId = row.id.includes("@") ? row.id.slice(row.id.indexOf("@") + 1) : undefined;
		const custom = byProviderId.get(row.id);
		const cgAccount = base === CHATGPT_PROVIDER && accountId ? chatgptById.get(accountId) : undefined;
		const label = custom?.name ?? cgAccount?.email ?? defaultProviderLabel(row.id);
		const multi = (countByBase.get(base) ?? 0) > 1;
		const idx = seenByBase.get(base) ?? 0;
		seenByBase.set(base, idx + 1);
		const auto = multi ? defaultBadgeFor(row.id === base ? "Default" : label, idx) : undefined;
		const badge = custom ? badgeLetterFromName(custom.name, idx) : auto?.badge;
		const badgeColor = custom?.accentColor ?? auto?.color;
		out[row.id] = {
			baseProvider: base,
			label,
			...(badge ? { badge } : {}),
			...(badgeColor ? { badgeColor } : {}),
			...(accountId ? { accountId } : {}),
		};
	}
	return out;
}

function dirExistsOnDisk(dir: string | undefined): boolean {
	if (!dir) return false;
	try {
		return fs.statSync(/* turbopackIgnore: true */ resolveAccountPath(dir)).isDirectory();
	} catch {
		return false;
	}
}

function buildAccountStatuses(config: ModelPickerConfig): ProviderAccountStatus[] {
	const installed = antigravityInstalled();
	return config.accounts.map((account, idx) => {
		const providerId = providerIdForAccount(account);
		const baseStatus: ProviderAccountStatus = {
			id: account.id,
			provider: account.provider,
			providerId,
			name: account.name,
			badge: badgeLetterFromName(account.name, idx),
			accentColor: account.accentColor,
			enabled: account.enabled,
			isDefault: account.id === DEFAULT_ACCOUNT_ID,
			settings: account.settings,
		};
		if (account.provider === CLAUDE_CODE_PROVIDER && account.settings.configDir) {
			baseStatus.dirExists = dirExistsOnDisk(account.settings.configDir);
		}
		if (account.provider === ANTIGRAVITY_PROVIDER && account.id !== DEFAULT_ACCOUNT_ID) {
			const state = accountCheckState(account.id);
			baseStatus.installed = installed;
			baseStatus.models = account.settings.models?.length ?? 0;
			if (state.message) baseStatus.problem = state.message;
			if (state.signingIn) baseStatus.signingIn = true;
		}
		return baseStatus;
	});
}

export function modelPickerSnapshot(): ModelPickerApiResponse {
	const config = modelPickerConfigStore.read();
	return {
		config,
		accounts: buildAccountStatuses(config),
		antigravityAvailable: antigravitySwitchOn(),
	};
}

function recordAccountFailedCheck(accountId: string, problem: string | undefined): void {
	accountCheckState(accountId).message = problem;
	try {
		modelPickerConfigStore.update((current) => ({
			accounts: current.accounts.map((a) =>
				a.provider === ANTIGRAVITY_PROVIDER && a.id === accountId
					? { ...a, settings: { ...a.settings, checkedAt: undefined } }
					: a,
			),
		}));
	} catch {
		console.error("Antigravity account: could not record failed check.");
	}
}

export async function checkAntigravityAccountConnection(
	accountId: string,
	probe?: () => Promise<ConnectionCheck>,
): Promise<ModelPickerApiResponse> {
	const config = modelPickerConfigStore.read();
	const account = findAccountRecord(config, ANTIGRAVITY_PROVIDER, accountId);
	if (!account || account.id === DEFAULT_ACCOUNT_ID || !account.settings.appDataDir || !antigravitySwitchOn()) {
		return modelPickerSnapshot();
	}
	const state = accountCheckState(accountId);
	const generation = ++state.generation;
	if (!account.enabled) {
		state.message = undefined;
		return modelPickerSnapshot();
	}
	if (!antigravityInstalled()) {
		recordAccountFailedCheck(accountId, AntigravityMessage.NotInstalled);
		return modelPickerSnapshot();
	}
	initAuthEnv();
	const appDataDir = resolveAccountPath(account.settings.appDataDir);
	const runProbe = probe ?? (() => checkAntigravityAgent(antigravityRuntimeForAccount(accountId, appDataDir)));
	let result: ConnectionCheck;
	try {
		result = await runProbe();
	} catch (error) {
		if (state.generation !== generation) return modelPickerSnapshot();
		recordAccountFailedCheck(accountId, describeAgentError(error));
		return modelPickerSnapshot();
	}
	if (state.generation !== generation) return modelPickerSnapshot();
	modelPickerConfigStore.update((current) => ({
		accounts: current.accounts.map((a) =>
			a.provider === ANTIGRAVITY_PROVIDER && a.id === accountId
				? {
						...a,
						settings: {
							...a.settings,
							models: mergeModels(a.settings.models ?? [], result.models),
							agentVersion: result.agentVersion ?? undefined,
							checkedAt: new Date().toISOString(),
						},
					}
				: a,
		),
	}));
	state.message = undefined;
	return modelPickerSnapshot();
}

export async function signInAntigravityAccount(accountId: string): Promise<ModelPickerApiResponse> {
	const config = modelPickerConfigStore.read();
	const account = findAccountRecord(config, ANTIGRAVITY_PROVIDER, accountId);
	if (!account || account.id === DEFAULT_ACCOUNT_ID || !account.enabled || !account.settings.appDataDir || !antigravitySwitchOn()) {
		return modelPickerSnapshot();
	}
	const state = accountCheckState(accountId);
	if (state.signingIn) return modelPickerSnapshot();
	if (!antigravityInstalled()) {
		recordAccountFailedCheck(accountId, AntigravityMessage.NotInstalled);
		return modelPickerSnapshot();
	}
	state.signingIn = true;
	const generation = ++state.generation;
	const superseded = () => {
		const latest = findAccountRecord(modelPickerConfigStore.read(), ANTIGRAVITY_PROVIDER, accountId);
		return state.generation !== generation || !latest?.enabled;
	};
	try {
		let signedIn = false;
		try {
			initAuthEnv();
			const runtime = antigravityRuntimeForAccount(accountId, resolveAccountPath(account.settings.appDataDir));
			await runtime.signIn();
			signedIn = true;
		} catch (error) {
			if (!superseded()) recordAccountFailedCheck(accountId, describeAgentError(error));
		}
		if (signedIn && !superseded()) await checkAntigravityAccountConnection(accountId);
	} finally {
		state.signingIn = false;
	}
	return modelPickerSnapshot();
}

function sameOriginAllowed(request: Request): boolean {
	if (request.method === "GET") return true;
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	if (request.headers.get("sec-fetch-site") === "cross-site") return false;
	if (supplied !== null && origin && supplied !== origin) return false;
	return true;
}

export async function modelPickerResponse(request: Request): Promise<Response> {
	if (!sameOriginAllowed(request)) {
		return Response.json({ error: "Model picker settings require a same-origin request." }, { status: 403, headers: HEADERS });
	}
	if (request.method === "GET") {
		return Response.json(modelPickerSnapshot(), { headers: HEADERS });
	}
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "Expected a JSON object body." }, { status: 400, headers: HEADERS });
	}

	if (request.method === "PUT") {
		modelPickerConfigStore.update((current) => {
			const next: ModelPickerConfig = { ...current };
			if (Object.hasOwn(body, "favorites")) {
				next.favorites = sanitizeModelPickerConfig({ favorites: body.favorites }).favorites;
			}
			if (Object.hasOwn(body, "hiddenModels")) {
				next.hiddenModels = sanitizeModelPickerConfig({ hiddenModels: body.hiddenModels }).hiddenModels;
			}
			if (Object.hasOwn(body, "modelOrder")) {
				next.modelOrder = sanitizeModelPickerConfig({ modelOrder: body.modelOrder }).modelOrder;
			}
			return next;
		});
		return Response.json(modelPickerSnapshot(), { headers: HEADERS });
	}

	if (request.method === "POST") {
		const action = typeof body.action === "string" ? body.action : "";
		switch (action) {
			case "addAccount": {
				const provider = body.provider;
				if (!isAccountProviderKind(provider)) {
					return Response.json({ error: "Invalid provider kind." }, { status: 400, headers: HEADERS });
				}
				if (provider === ANTIGRAVITY_PROVIDER && !antigravitySwitchOn()) {
					return Response.json({ error: "Antigravity is unavailable." }, { status: 404, headers: HEADERS });
				}
				const name = typeof body.name === "string" ? body.name.trim() : "";
				if (!name) return Response.json({ error: "Account name is required." }, { status: 400, headers: HEADERS });
				const current = modelPickerConfigStore.read();
				const sameProviderIds = current.accounts.filter((a) => a.provider === provider).map((a) => a.id);
				const explicitId = typeof body.id === "string" ? body.id.trim() : "";
				const id = explicitId || slugifyAccountId(name, sameProviderIds);
				const fallback = defaultBadgeFor(name, current.accounts.length + 1);
				const accentColor = isBadgeColor(body.accentColor) ? body.accentColor : fallback.color;
				const rawSettings =
					body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)
						? (body.settings as Record<string, unknown>)
						: {};
				const settings: ProviderAccount["settings"] = {};
				if (provider === CLAUDE_CODE_PROVIDER && id !== DEFAULT_ACCOUNT_ID) {
					const rawDir = typeof rawSettings.configDir === "string" ? rawSettings.configDir.trim() : "";
					const configDir = rawDir || managedClaudeCodeDir(id);
					if (!rawDir) fs.mkdirSync(/* turbopackIgnore: true */ resolveAccountPath(configDir), { recursive: true, mode: 0o700 });
					settings.configDir = configDir;
				} else if (provider === ANTIGRAVITY_PROVIDER && id !== DEFAULT_ACCOUNT_ID) {
					const rawDir = typeof rawSettings.appDataDir === "string" ? rawSettings.appDataDir.trim() : "";
					const appDataDir = rawDir || managedAntigravityDir(id);
					fs.mkdirSync(/* turbopackIgnore: true */ resolveAccountPath(appDataDir), { recursive: true, mode: 0o700 });
					settings.appDataDir = appDataDir;
					settings.models = [];
				} else if (provider === CHATGPT_PROVIDER) {
					const regId = typeof rawSettings.registrationId === "string" ? rawSettings.registrationId.trim() : id !== DEFAULT_ACCOUNT_ID ? id : undefined;
					if (regId) settings.registrationId = regId;
				}
				const record: ProviderAccount = { id, provider, name, accentColor, enabled: true, settings };
				modelPickerConfigStore.update((c) => {
					const filtered = c.accounts.filter((a) => !(a.provider === provider && a.id === id));
					return { accounts: [...filtered, record] };
				});
				return Response.json(modelPickerSnapshot(), { status: 201, headers: HEADERS });
			}
			case "updateAccount": {
				const provider = body.provider;
				const id = typeof body.id === "string" ? body.id.trim() : "";
				if (!isAccountProviderKind(provider) || !id) {
					return Response.json({ error: "Provider and account id are required." }, { status: 400, headers: HEADERS });
				}
				const current = modelPickerConfigStore.read();
				const existing = findAccountRecord(current, provider, id);
				if (!existing) {
					// Upsert customization record for default accounts or ChatGPT OAuth accounts.
					const name = typeof body.name === "string" ? body.name.trim() : "";
					if (!name) return Response.json({ error: "Account not found." }, { status: 404, headers: HEADERS });
					const fallback = defaultBadgeFor(name, current.accounts.length);
					const accentColor = isBadgeColor(body.accentColor) ? body.accentColor : fallback.color;
					const settings: ProviderAccount["settings"] =
						provider === CHATGPT_PROVIDER && id !== DEFAULT_ACCOUNT_ID ? { registrationId: id } : {};
					const created: ProviderAccount = {
						id,
						provider,
						name,
						accentColor,
						enabled: typeof body.enabled === "boolean" ? body.enabled : true,
						settings,
					};
					modelPickerConfigStore.update((c) => ({ accounts: [...c.accounts, created] }));
					return Response.json(modelPickerSnapshot(), { headers: HEADERS });
				}
				if (provider === ANTIGRAVITY_PROVIDER && id !== DEFAULT_ACCOUNT_ID && body.enabled === false) {
					stopAntigravityAccountRuntime(id);
				}
				const rawSettings =
					body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)
						? (body.settings as Record<string, unknown>)
						: undefined;
				modelPickerConfigStore.update((c) => ({
					accounts: c.accounts.map((a) => {
						if (a.provider !== provider || a.id !== id) return a;
						const nextSettings = { ...a.settings };
						if (rawSettings) {
							if (provider === CLAUDE_CODE_PROVIDER && typeof rawSettings.configDir === "string" && rawSettings.configDir.trim()) {
								nextSettings.configDir = rawSettings.configDir.trim();
							}
							if (provider === ANTIGRAVITY_PROVIDER && typeof rawSettings.appDataDir === "string" && rawSettings.appDataDir.trim()) {
								nextSettings.appDataDir = rawSettings.appDataDir.trim();
							}
						}
						return {
							...a,
							...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
							...(isBadgeColor(body.accentColor) ? { accentColor: body.accentColor } : {}),
							...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
							settings: nextSettings,
						};
					}),
				}));
				return Response.json(modelPickerSnapshot(), { headers: HEADERS });
			}
			case "deleteAccount": {
				const provider = body.provider;
				const id = typeof body.id === "string" ? body.id.trim() : "";
				if (!isAccountProviderKind(provider) || !id) {
					return Response.json({ error: "Provider and account id are required." }, { status: 400, headers: HEADERS });
				}
				if (provider === ANTIGRAVITY_PROVIDER && id !== DEFAULT_ACCOUNT_ID) {
					stopAntigravityAccountRuntime(id);
					accountProblemMap().delete(id);
				}
				const providerId = formatAccountProvider(provider, id);
				modelPickerConfigStore.update((c) => {
					const hiddenModels = { ...c.hiddenModels };
					const modelOrder = { ...c.modelOrder };
					if (id !== DEFAULT_ACCOUNT_ID) {
						delete hiddenModels[providerId];
						delete modelOrder[providerId];
					}
					return {
						accounts: c.accounts.filter((a) => !(a.provider === provider && a.id === id)),
						...(id !== DEFAULT_ACCOUNT_ID
							? { favorites: c.favorites.filter((f) => f.provider !== providerId) }
							: {}),
						hiddenModels,
						modelOrder,
					};
				});
				return Response.json(modelPickerSnapshot(), { headers: HEADERS });
			}
			case "checkAntigravityAccount": {
				const id = typeof body.id === "string" ? body.id.trim() : "";
				if (!id) return Response.json({ error: "Account id is required." }, { status: 400, headers: HEADERS });
				return Response.json(await checkAntigravityAccountConnection(id), { headers: HEADERS });
			}
			case "signInAntigravityAccount": {
				const id = typeof body.id === "string" ? body.id.trim() : "";
				if (!id) return Response.json({ error: "Account id is required." }, { status: 400, headers: HEADERS });
				return Response.json(await signInAntigravityAccount(id), { headers: HEADERS });
			}
			default:
				return Response.json({ error: `Unknown action "${action}".` }, { status: 400, headers: HEADERS });
		}
	}

	return Response.json({ error: "Method not allowed" }, { status: 405, headers: HEADERS });
}

export { isAntigravityProvider, isClaudeCodeProvider };

// Install dynamic multi-account provider sync once this server module loads.
installAccountProviderSync();
