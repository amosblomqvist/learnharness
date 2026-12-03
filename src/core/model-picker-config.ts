/**
 * Fork-owned model picker preferences, favorites, model visibility/ordering,
 * and unified multi-account configuration (T3 Code-style model picker).
 *
 * Data model matches T3 Code:
 *  - `hiddenModels` (denylist per provider/account so newly released models appear automatically)
 *  - `modelOrder` (custom display order per provider/account)
 *  - `favorites` (ordered starred models)
 *  - `accounts` (one unified generic account list: name, accentColor, provider, provider-specific settings;
 *    the icon badge letter is derived directly from `name` + `accentColor`)
 *
 * Pure, browser-safe: no node builtins, no fs, no network.
 */
import { ANTIGRAVITY_PROVIDER, isAgentVersion, sanitizeLevels, sanitizeModelEntry } from "./contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "./contracts/claude-code.ts";

export const ACCOUNT_PROVIDER_SEP = "@";
export const CHATGPT_PROVIDER = "chatgpt";
export const DEFAULT_ACCOUNT_ID = "default";

export const ACCOUNT_PROVIDER_KINDS = ["claude-code", "antigravity", "chatgpt"] as const;
export type AccountProviderKind = (typeof ACCOUNT_PROVIDER_KINDS)[number];

export const ACCOUNT_BADGE_COLORS = [
	"purple",
	"amber",
	"blue",
	"emerald",
	"rose",
	"cyan",
	"orange",
	"slate",
] as const;

export type AccountBadgeColor = (typeof ACCOUNT_BADGE_COLORS)[number];

export interface FavoriteModel {
	provider: string;
	id: string;
}

export interface AntigravityAccountModel {
	id: string;
	name: string;
	levels: string[];
	defaultLevel?: string;
}

export interface ProviderAccountSettings {
	/** Claude Code: custom CLAUDE_CONFIG_DIR (keeps .claude.json and .claude separate). Absent for default account. */
	configDir?: string;
	/** Antigravity: isolated --app-data-dir. Absent for default account. */
	appDataDir?: string;
	/** Antigravity: last discovered models for non-default instances. */
	models?: AntigravityAccountModel[];
	agentVersion?: string;
	checkedAt?: string;
	/** ChatGPT: linked OAuth registration ID from electron/chatgpt.cjs. */
	registrationId?: string;
}

export interface ProviderAccount {
	/** Stable identifier ("default" for a provider's built-in primary instance, slug for added instances, or ChatGPT registrationId). */
	id: string;
	provider: AccountProviderKind;
	/** User-facing display name; the 1-letter icon badge is derived from this name. */
	name: string;
	/** Accent color for the account's icon badge. */
	accentColor: AccountBadgeColor;
	enabled: boolean;
	settings: ProviderAccountSettings;
}

export interface ModelPickerConfig {
	version: 1;
	favorites: FavoriteModel[];
	/** Per provider/account hidden model IDs (denylist: absent = none hidden; newly added models show automatically). */
	hiddenModels: Record<string, string[]>;
	/** Per provider/account custom model order (IDs listed here appear first in order, followed by remaining models). */
	modelOrder: Record<string, string[]>;
	/** Unified generic account instances across ChatGPT, Claude Code, and Antigravity. */
	accounts: ProviderAccount[];
}

export interface ProviderAccountStatus {
	id: string;
	provider: AccountProviderKind;
	providerId: string;
	name: string;
	badge: string;
	accentColor: AccountBadgeColor;
	enabled: boolean;
	isDefault: boolean;
	settings: ProviderAccountSettings;
	/** Claude Code: whether configDir exists on disk. */
	dirExists?: boolean;
	/** Antigravity: CLI binary installed & discovered model count / live probe state. */
	installed?: boolean;
	models?: number;
	problem?: string;
	signingIn?: true;
}

export interface ModelPickerApiResponse {
	config: ModelPickerConfig;
	accounts: ProviderAccountStatus[];
	antigravityAvailable: boolean;
}

export interface CatalogProviderDisplayMeta {
	label: string;
	baseProvider: string;
	badge?: string;
	badgeColor?: string;
	accountId?: string;
}

export interface CatalogPickerPayload {
	favorites: FavoriteModel[];
	hiddenModels: Record<string, string[]>;
	modelOrder: Record<string, string[]>;
	providerMeta?: Record<string, CatalogProviderDisplayMeta>;
}

/** Read fork-attached `picker` metadata from a /api/models catalog payload without modifying upstream ModelCatalogResponse. */
export function readCatalogPicker(catalog: unknown): CatalogPickerPayload | undefined {
	if (!catalog || typeof catalog !== "object") return undefined;
	const picker = (catalog as { picker?: unknown }).picker;
	if (!picker || typeof picker !== "object") return undefined;
	return picker as CatalogPickerPayload;
}

export function isAccountProviderKind(value: unknown): value is AccountProviderKind {
	return typeof value === "string" && (ACCOUNT_PROVIDER_KINDS as readonly string[]).includes(value);
}

export function parseAccountProvider(provider: string): { base: string; accountId?: string } {
	const at = provider.indexOf(ACCOUNT_PROVIDER_SEP);
	if (at <= 0 || at === provider.length - 1) return { base: provider };
	return { base: provider.slice(0, at), accountId: provider.slice(at + 1) };
}

export function formatAccountProvider(base: string, accountId?: string): string {
	return accountId && accountId !== DEFAULT_ACCOUNT_ID ? `${base}${ACCOUNT_PROVIDER_SEP}${accountId}` : base;
}

export function providerIdForAccount(account: Pick<ProviderAccount, "provider" | "id">): string {
	return formatAccountProvider(account.provider, account.id);
}

export function baseProviderOf(provider: string | undefined): string | undefined {
	if (!provider) return undefined;
	return parseAccountProvider(provider).base;
}

export function isChatGPTProvider(provider: string | undefined): boolean {
	return baseProviderOf(provider) === CHATGPT_PROVIDER;
}

export function isClaudeCodeProvider(provider: string | undefined): boolean {
	return baseProviderOf(provider) === CLAUDE_CODE_PROVIDER;
}

export function isAntigravityProvider(provider: string | undefined): boolean {
	return baseProviderOf(provider) === ANTIGRAVITY_PROVIDER;
}

export function chatGPTAccountIdOf(provider: string | undefined): string | undefined {
	if (!provider) return undefined;
	const parsed = parseAccountProvider(provider);
	return parsed.base === CHATGPT_PROVIDER ? parsed.accountId : undefined;
}

export function claudeCodeAccountIdOf(provider: string | undefined): string | undefined {
	if (!provider) return undefined;
	const parsed = parseAccountProvider(provider);
	return parsed.base === CLAUDE_CODE_PROVIDER ? parsed.accountId : undefined;
}

export function antigravityAccountIdOf(provider: string | undefined): string | undefined {
	if (!provider) return undefined;
	const parsed = parseAccountProvider(provider);
	return parsed.base === ANTIGRAVITY_PROVIDER ? parsed.accountId : undefined;
}

export function isBadgeColor(value: unknown): value is AccountBadgeColor {
	return typeof value === "string" && (ACCOUNT_BADGE_COLORS as readonly string[]).includes(value);
}

/** Derive the single-character badge letter directly from the account's display name (matching T3 Code). */
export function badgeLetterFromName(name: string, fallbackIndex = 0): string {
	const match = /[a-z0-9]/i.exec(name.trim());
	return match ? match[0].toUpperCase() : String(fallbackIndex + 1);
}

export function defaultBadgeFor(name: string, index = 0): { badge: string; color: AccountBadgeColor } {
	return {
		badge: badgeLetterFromName(name, index),
		color: ACCOUNT_BADGE_COLORS[Math.abs(index) % ACCOUNT_BADGE_COLORS.length]!,
	};
}

export function isValidAccountId(id: string): boolean {
	return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id);
}

export function slugifyAccountId(name: string, existing?: Iterable<string>): string {
	const taken = new Set([...(existing ?? []), DEFAULT_ACCOUNT_ID]);
	const raw = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 28);
	const base = raw || "account";
	if (!taken.has(base)) return base;
	for (let i = 2; i < 1000; i++) {
		const candidate = `${base.slice(0, 28 - String(i).length - 1)}-${i}`;
		if (!taken.has(candidate)) return candidate;
	}
	return `${base.slice(0, 20)}-${Date.now().toString(36).slice(-6)}`;
}

const MAX_FAVORITES = 100;
const MAX_ACCOUNTS = 64;
const MAX_MODELS = 200;

function sanitizeString(raw: unknown, maxLen: number): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return undefined;
	return trimmed.slice(0, maxLen);
}

function sanitizeAccountModels(raw: unknown): AntigravityAccountModel[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	return raw
		.flatMap((entry): AntigravityAccountModel[] => {
			const value = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
			const model = sanitizeModelEntry(value.id, value.name);
			if (!model || seen.has(model.id)) return [];
			seen.add(model.id);
			const levels = sanitizeLevels(value.levels);
			const defaultLevel = typeof value.defaultLevel === "string" && levels.includes(value.defaultLevel) ? value.defaultLevel : undefined;
			return [{ id: model.id, name: model.name, levels, ...(defaultLevel ? { defaultLevel } : {}) }];
		})
		.slice(0, MAX_MODELS);
}

function sanitizeStringListMap(raw: unknown): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [rawProvider, rawIds] of Object.entries(raw as Record<string, unknown>)) {
		const provider = sanitizeString(rawProvider, 128);
		if (!provider || provider.includes(":") || !Array.isArray(rawIds)) continue;
		const seen = new Set<string>();
		const ids: string[] = [];
		for (const rawId of rawIds) {
			const id = sanitizeString(rawId, 256);
			if (!id || seen.has(id)) continue;
			seen.add(id);
			ids.push(id);
		}
		if (ids.length > 0) {
			Object.defineProperty(out, provider, { value: ids, enumerable: true, configurable: true, writable: true });
		}
	}
	return out;
}

export function emptyModelPickerConfig(): ModelPickerConfig {
	return {
		version: 1,
		favorites: [],
		hiddenModels: {},
		modelOrder: {},
		accounts: [],
	};
}

export function sanitizeModelPickerConfig(raw: unknown): ModelPickerConfig {
	const rec = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

	// Favorites
	const favSeen = new Set<string>();
	const favorites: FavoriteModel[] = [];
	if (Array.isArray(rec.favorites)) {
		for (const item of rec.favorites) {
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const entry = item as Record<string, unknown>;
			const provider = sanitizeString(entry.provider, 128);
			const id = sanitizeString(entry.id, 256);
			if (!provider || !id || provider.includes(":")) continue;
			const key = `${provider}:${id}`;
			if (favSeen.has(key)) continue;
			favSeen.add(key);
			favorites.push({ provider, id });
			if (favorites.length >= MAX_FAVORITES) break;
		}
	}

	const hiddenModels = sanitizeStringListMap(rec.hiddenModels);
	const modelOrder = sanitizeStringListMap(rec.modelOrder);

	// Unified accounts
	const accSeen = new Set<string>();
	const accounts: ProviderAccount[] = [];
	if (Array.isArray(rec.accounts)) {
		for (const item of rec.accounts) {
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const a = item as Record<string, unknown>;
			if (!isAccountProviderKind(a.provider)) continue;
			const id = typeof a.id === "string" ? a.id.trim() : "";
			const name = sanitizeString(a.name, 80);
			if (!isValidAccountId(id) || !name) continue;
			const uniqueKey = `${a.provider}:${id}`;
			if (accSeen.has(uniqueKey)) continue;
			accSeen.add(uniqueKey);
			const rawSettings =
				a.settings && typeof a.settings === "object" && !Array.isArray(a.settings)
					? (a.settings as Record<string, unknown>)
					: {};
			const settings: ProviderAccountSettings = {};
			if (a.provider === CLAUDE_CODE_PROVIDER) {
				const configDir = sanitizeString(rawSettings.configDir, 1024);
				if (configDir) settings.configDir = configDir;
				else if (id !== DEFAULT_ACCOUNT_ID) continue; // non-default Claude Code accounts require a configDir
			} else if (a.provider === ANTIGRAVITY_PROVIDER) {
				const appDataDir = sanitizeString(rawSettings.appDataDir, 1024);
				if (appDataDir) settings.appDataDir = appDataDir;
				else if (id !== DEFAULT_ACCOUNT_ID) continue; // non-default Antigravity accounts require an appDataDir
				if (id !== DEFAULT_ACCOUNT_ID) {
					settings.models = sanitizeAccountModels(rawSettings.models);
					const agentVersion = isAgentVersion(rawSettings.agentVersion) ? rawSettings.agentVersion : undefined;
					if (agentVersion) settings.agentVersion = agentVersion;
					const checkedAt =
						typeof rawSettings.checkedAt === "string" && !Number.isNaN(Date.parse(rawSettings.checkedAt))
							? rawSettings.checkedAt
							: undefined;
					if (checkedAt) settings.checkedAt = checkedAt;
				}
			} else if (a.provider === CHATGPT_PROVIDER) {
				const registrationId = sanitizeString(rawSettings.registrationId, 128) ?? (id !== DEFAULT_ACCOUNT_ID ? id : undefined);
				if (registrationId) settings.registrationId = registrationId;
			}
			const fallback = defaultBadgeFor(name, accounts.length);
			accounts.push({
				id,
				provider: a.provider,
				name,
				accentColor: isBadgeColor(a.accentColor) ? a.accentColor : fallback.color,
				enabled: a.enabled !== false,
				settings,
			});
			if (accounts.length >= MAX_ACCOUNTS) break;
		}
	}

	return {
		version: 1,
		favorites,
		hiddenModels,
		modelOrder,
		accounts,
	};
}

export function isModelHidden(config: Pick<ModelPickerConfig, "hiddenModels">, provider: string, id: string): boolean {
	return config.hiddenModels[provider]?.includes(id) === true;
}

export function isModelVisible(config: Pick<ModelPickerConfig, "hiddenModels">, provider: string, id: string): boolean {
	return !isModelHidden(config, provider, id);
}

/** Sort a provider's models according to the user's custom modelOrder; unordered/new models follow in original order. */
export function sortModelsByOrder<T extends { id: string }>(models: readonly T[], order: readonly string[] | undefined): T[] {
	if (!order || order.length === 0) return [...models];
	const rank = new Map<string, number>();
	order.forEach((id, idx) => rank.set(id, idx));
	return [...models].sort((a, b) => {
		const ra = rank.get(a.id);
		const rb = rank.get(b.id);
		if (ra !== undefined && rb !== undefined) return ra - rb;
		if (ra !== undefined) return -1;
		if (rb !== undefined) return 1;
		return 0;
	});
}

export function isModelFavorited(config: Pick<ModelPickerConfig, "favorites">, provider: string, id: string): boolean {
	return config.favorites.some((f) => f.provider === provider && f.id === id);
}

export function toggleFavorite(favorites: readonly FavoriteModel[], provider: string, id: string): FavoriteModel[] {
	const exists = favorites.some((f) => f.provider === provider && f.id === id);
	if (exists) return favorites.filter((f) => !(f.provider === provider && f.id === id));
	return [...favorites, { provider, id }];
}

/**
 * Compact pill/header label matching T3 Code style (e.g. "Gemini 4 Neon" → "4 Neon",
 * "Claude Opus 4.6" → "Opus 4.6", "GPT-6.2-Sol" → "GPT-6.2-Sol").
 */
export function shortModelLabel(id: string, name?: string): string {
	const raw = (name || id).trim();
	const stripped = raw.replace(/^(?:Google\s+Gemini|Gemini|Anthropic\s+Claude|Claude)\s+(?=\S)/i, "");
	return stripped || raw;
}
