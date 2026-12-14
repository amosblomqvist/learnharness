import { PLUGIN_ID_PATTERN } from "./plugins.ts";

declare const pluginPageIdBrand: unique symbol;
export type PluginPageId = string & { readonly [pluginPageIdBrand]: true };

export const PLUGIN_PAGE_ID_PATTERN = /^plugin_page_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const PLUGIN_PAGE_VIEW_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TITLE_MAX_LENGTH = 200;

/** One sidebar entry per plugin; `viewId` is the last page opened inside it. */
export interface PluginPageRecord {
	version: 1;
	id: PluginPageId;
	pluginId: string;
	viewId: string;
	title: string;
	createdAt: string;
	updatedAt: string;
}

export interface PluginPageFile {
	version: 1;
	pages: PluginPageRecord[];
}

export type PluginPageAvailability = "available" | "plugin-disabled" | "plugin-missing";

export interface PluginPageSnapshot {
	id: string;
	enabled: boolean;
}

export function isPluginPageId(value: unknown): value is PluginPageId {
	return typeof value === "string" && PLUGIN_PAGE_ID_PATTERN.test(value);
}

export function parsePluginPageId(value: unknown): PluginPageId {
	if (!isPluginPageId(value)) throw new Error("Invalid plugin page ID.");
	return value;
}

export function parsePluginPageTitle(value: unknown): string {
	if (typeof value !== "string") throw new Error("Plugin page title must be a string.");
	const title = value.trim();
	if (!title || title.length > TITLE_MAX_LENGTH) throw new Error(`Plugin page title must contain 1 to ${TITLE_MAX_LENGTH} characters.`);
	return title;
}

export function parsePluginPagePluginId(value: unknown): string {
	if (typeof value !== "string" || !PLUGIN_ID_PATTERN.test(value)) throw new Error("Invalid plugin ID.");
	return value;
}

export function parsePluginPageViewId(value: unknown): string {
	if (typeof value !== "string" || !PLUGIN_PAGE_VIEW_ID_PATTERN.test(value)) throw new Error("Invalid plugin view ID.");
	return value;
}

export function parsePluginPageRecord(value: unknown): PluginPageRecord {
	if (!isPlainObject(value)) return invalidRecord();
	const keys = Object.keys(value).sort();
	const expectedKeys = ["createdAt", "id", "pluginId", "title", "updatedAt", "version", "viewId"];
	if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) return invalidRecord();
	if (value.version !== 1) return invalidRecord();
	try {
		const id = parsePluginPageId(value.id);
		const pluginId = parsePluginPagePluginId(value.pluginId);
		const viewId = parsePluginPageViewId(value.viewId);
		const title = parsePluginPageTitle(value.title);
		if (typeof value.createdAt !== "string" || !isIsoTimestamp(value.createdAt)
			|| typeof value.updatedAt !== "string" || !isIsoTimestamp(value.updatedAt)) return invalidRecord();
		return { version: 1, id, pluginId, viewId, title, createdAt: value.createdAt, updatedAt: value.updatedAt };
	} catch (error) {
		return invalidRecord(error);
	}
}

export function parsePluginPageFile(value: unknown): PluginPageFile {
	const fail = (cause?: unknown): never => {
		throw new Error("Could not read plugin pages. Their data is invalid or newer than this app.", { cause });
	};
	if (!isPlainObject(value)) return fail();
	const keys = Object.keys(value).sort();
	if (keys.length !== 2 || keys[0] !== "pages" || keys[1] !== "version" || value.version !== 1 || !Array.isArray(value.pages)) return fail();
	try {
		const pages = value.pages.map(parsePluginPageRecord);
		if (new Set(pages.map((page) => page.id)).size !== pages.length) return fail();
		if (new Set(pages.map((page) => page.pluginId)).size !== pages.length) return fail();
		return { version: 1, pages };
	} catch (error) {
		return fail(error);
	}
}

export function emptyPluginPageFile(): PluginPageFile {
	return { version: 1, pages: [] };
}

export function resolvePluginPageAvailability(
	page: Pick<PluginPageRecord, "pluginId">,
	plugins: readonly PluginPageSnapshot[],
): PluginPageAvailability {
	const plugin = plugins.find((candidate) => candidate.id === page.pluginId);
	if (!plugin) return "plugin-missing";
	return plugin.enabled ? "available" : "plugin-disabled";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidRecord(cause?: unknown): never {
	throw new Error("Could not read plugin page record. Its data is invalid or newer than this app.", { cause });
}

function isIsoTimestamp(value: string): boolean {
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}
