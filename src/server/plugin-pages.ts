import { randomUUID } from "node:crypto";
import {
	parsePluginPageId,
	parsePluginPagePluginId,
	parsePluginPageRecord,
	parsePluginPageTitle,
	parsePluginPageViewId,
	type PluginPageId,
	type PluginPageRecord,
} from "../core/plugin-pages.ts";
import type { PluginPageStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { pluginPageKey } from "../core/organization.ts";
import { stores } from "./stores.ts";
import { directoryService } from "./directory.ts";

export class PluginPageNotFoundError extends Error {}

export interface EnsurePluginPageInput {
	pluginId: string;
	viewId: string;
	title?: string;
}

export interface PluginPageServiceOptions {
	store: PluginPageStore;
	now?: () => string;
	createId?: () => PluginPageId;
	/** Runs after a stored record was deleted. */
	onDelete?: (id: PluginPageId) => void;
	/** Runs after any mutation, for client refresh. */
	onChange?: () => void;
	/** Un-archives the entry, used when ensure reopens an archived one. */
	unarchive?: (id: PluginPageId) => void;
}

/**
 * Plugin page entries: one record per plugin. Every method is synchronous
 * read-modify-write on a single file, so concurrent requests in this process
 * cannot interleave.
 */
export function createPluginPageService({ store, now = () => new Date().toISOString(), createId = newPluginPageId, onDelete, onChange, unarchive }: PluginPageServiceOptions) {
	function list(): PluginPageRecord[] {
		return store.read();
	}

	function ensure(input: EnsurePluginPageInput): PluginPageRecord {
		const pluginId = parsePluginPagePluginId(input.pluginId);
		const viewId = parsePluginPageViewId(input.viewId);
		const title = input.title === undefined ? undefined : parsePluginPageTitle(input.title);
		const pages = store.read();
		const timestamp = now();
		const current = pages.find((page) => page.pluginId === pluginId);
		let record: PluginPageRecord;
		if (current) {
			record = current.viewId === viewId ? current : parsePluginPageRecord({ ...current, viewId, updatedAt: timestamp });
			if (record !== current) store.write(pages.map((page) => (page.id === current.id ? record : page)));
		} else {
			record = parsePluginPageRecord({
				version: 1,
				id: createId(),
				pluginId,
				viewId,
				title: title ?? pluginId,
				createdAt: timestamp,
				updatedAt: timestamp,
			});
			store.write([...pages, record]);
		}
		unarchive?.(record.id);
		onChange?.();
		return record;
	}

	function update(idValue: string, patch: { title?: string; viewId?: string }): PluginPageRecord {
		const id = parsePluginPageId(idValue);
		const pages = store.read();
		const current = pages.find((page) => page.id === id);
		if (!current) throw new PluginPageNotFoundError(`Plugin page does not exist: ${id}.`);
		const record = parsePluginPageRecord({
			...current,
			...(patch.title === undefined ? {} : { title: parsePluginPageTitle(patch.title) }),
			...(patch.viewId === undefined ? {} : { viewId: parsePluginPageViewId(patch.viewId) }),
			updatedAt: now(),
		});
		store.write(pages.map((page) => (page.id === id ? record : page)));
		onChange?.();
		return record;
	}

	/** Sets the view of an existing entry; never creates one. Emits only when the view changed. */
	function syncView(input: { pluginId: string; viewId: string }): PluginPageRecord | null {
		const pluginId = parsePluginPagePluginId(input.pluginId);
		const viewId = parsePluginPageViewId(input.viewId);
		const pages = store.read();
		const current = pages.find((page) => page.pluginId === pluginId);
		if (!current) return null;
		if (current.viewId === viewId) return current;
		const record = parsePluginPageRecord({ ...current, viewId, updatedAt: now() });
		store.write(pages.map((page) => (page.id === current.id ? record : page)));
		onChange?.();
		return record;
	}

	function remove(idValue: string): void {
		const id = parsePluginPageId(idValue);
		const pages = store.read();
		if (!pages.some((page) => page.id === id)) throw new PluginPageNotFoundError(`Plugin page does not exist: ${id}.`);
		store.write(pages.filter((page) => page.id !== id));
		onDelete?.(id);
		onChange?.();
	}

	return { list, ensure, update, syncView, delete: remove };
}

export type PluginPageService = ReturnType<typeof createPluginPageService>;

export const pluginPageService = createPluginPageService({
	store: stores.pluginPageStore,
	onDelete: (id) => directoryService.removePlacement(pluginPageKey(id)),
	onChange: () => emit("workspaces-changed", {}),
	unarchive: (id) => directoryService.unarchive(pluginPageKey(id)),
});

function newPluginPageId(): PluginPageId {
	return parsePluginPageId(`plugin_page_${randomUUID()}`);
}

const BODY_LIMIT = 16 * 1024;

class PluginPageInputError extends Error {}

async function readBody(request: Request, allowed: readonly string[]): Promise<Record<string, unknown>> {
	let body: unknown;
	try {
		const text = await request.text();
		if (new TextEncoder().encode(text).byteLength > BODY_LIMIT) throw new PluginPageInputError("Request body is too large.");
		body = JSON.parse(text);
	} catch (error) {
		if (error instanceof PluginPageInputError) throw error;
		throw new PluginPageInputError("Expected a JSON object.");
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new PluginPageInputError("Expected a JSON object.");
	const object = body as Record<string, unknown>;
	if (Object.keys(object).some((key) => !allowed.includes(key))) throw new PluginPageInputError("Unexpected property in request.");
	return object;
}

export interface PluginPageRoutesDeps {
	service: PluginPageService;
	entryFor(id: string): unknown;
}

/** Thin HTTP adapters for app/api/plugin-pages; body is `{ entry }` (a plugin-page DirectoryEntry). */
export function createPluginPageRoutes({ service, entryFor }: PluginPageRoutesDeps) {
	const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
	const guarded = async (handle: () => Promise<Response>) => {
		try {
			return await handle();
		} catch (error) {
			if (error instanceof PluginPageNotFoundError) return json({ error: error.message }, 404);
			const message = error instanceof Error ? error.message : String(error);
			const invalid = error instanceof PluginPageInputError || /^(Invalid plugin|Plugin page title)/.test(message);
			return json({ error: message }, invalid ? 400 : 500);
		}
	};
	return {
		ensure: (request: Request) => guarded(async () => {
			const body = await readBody(request, ["pluginId", "viewId", "title"]);
			const record = service.ensure({ pluginId: body.pluginId as string, viewId: body.viewId as string, ...(body.title === undefined ? {} : { title: body.title as string }) });
			return json({ entry: entryFor(record.id) });
		}),
		update: (id: string, request: Request) => guarded(async () => {
			const body = await readBody(request, ["title", "viewId"]);
			if (body.title === undefined && body.viewId === undefined) throw new PluginPageInputError("Expected a title or viewId.");
			const record = service.update(id, { title: body.title as string | undefined, viewId: body.viewId as string | undefined });
			return json({ entry: entryFor(record.id) });
		}),
		syncView: (request: Request) => guarded(async () => {
			const body = await readBody(request, ["pluginId", "viewId"]);
			const record = service.syncView({ pluginId: body.pluginId as string, viewId: body.viewId as string });
			return json({ entry: record ? entryFor(record.id) : null });
		}),
		remove: (id: string) => guarded(async () => {
			service.delete(id);
			return json({ ok: true });
		}),
	};
}

export const pluginPageRoutes = createPluginPageRoutes({
	service: pluginPageService,
	entryFor: (id) => directoryService.read({ includeArchived: true }).items.find((item) => item.kind === "plugin-page" && item.id === id) ?? null,
});
