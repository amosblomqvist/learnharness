import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import {
	parsePluginPageFile,
	parsePluginPageRecord,
	parsePluginPageId,
	resolvePluginPageAvailability,
	type PluginPageId,
	type PluginPageRecord,
} from "../src/core/plugin-pages.ts";
import { parseOrganizationAction, parseOrganizationV2, pluginPageKey, parseItemKey } from "../src/core/organization.ts";
import { createPluginPageStore } from "../src/store/plugin-pages.ts";
import { createPluginPageService, createPluginPageRoutes } from "../src/server/plugin-pages.ts";
import { createDirectoryService } from "../src/server/directory.ts";
import { isSyncedDataRelPath } from "../src/core/sync.ts";
import type { PluginPageDirectoryEntry, DirectoryEntry } from "../src/core/directory.ts";
import type { OrganizationV2 } from "../src/core/organization.ts";
import type { ChatStore, WorkspaceStore } from "../src/core/ports.ts";

function pageEntry(items: DirectoryEntry[]): PluginPageDirectoryEntry {
	const entry = items.find((item): item is PluginPageDirectoryEntry => item.kind === "plugin-page");
	assert.ok(entry);
	return entry;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-pages-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const ID_A = "plugin_page_00000000-0000-4000-8000-00000000000a" as PluginPageId;
const ID_B = "plugin_page_00000000-0000-4000-8000-00000000000b" as PluginPageId;
const T0 = "2026-01-01T00:00:00.000Z";

function record(overrides: Partial<PluginPageRecord> = {}): PluginPageRecord {
	return { version: 1, id: ID_A, pluginId: "demo", viewId: "main", title: "Demo", createdAt: T0, updatedAt: T0, ...overrides };
}

function fixture(name: string) {
	const store = createPluginPageStore(path.join(root, name, "pages.json"));
	let orgState: OrganizationV2 = { version: 2, folders: [], placements: {} };
	const orgStore = { read: () => structuredClone(orgState), write: (next: OrganizationV2) => { orgState = structuredClone(next); } };
	let plugins: { id: string; enabled: boolean }[] = [{ id: "demo", enabled: true }];
	const directory = createDirectoryService({
		chatStore: { listChats: () => [] } as unknown as ChatStore,
		workspaceStore: { list: () => ({ workspaces: [], issues: [] }) } as unknown as WorkspaceStore,
		pluginPageStore: store,
		organizationStore: orgStore,
		resolveAvailability: () => "plugin-missing",
		resolvePluginPageAvailability: (page) => resolvePluginPageAvailability(page, plugins),
	});
	const ids = [ID_A, ID_B];
	let tick = 0;
	let changes = 0;
	const service = createPluginPageService({
		store,
		now: () => new Date(Date.parse(T0) + ++tick * 1000).toISOString(),
		createId: () => ids.shift() as PluginPageId,
		onDelete: (id) => directory.removePlacement(pluginPageKey(id)),
		onChange: () => { changes++; },
		unarchive: (id) => directory.unarchive(pluginPageKey(id)),
	});
	const routes = createPluginPageRoutes({
		service,
		entryFor: (id) => directory.read({ includeArchived: true }).items.find((item) => item.id === id) ?? null,
	});
	return { store, directory, service, routes, orgStore, setPlugins: (next: typeof plugins) => { plugins = next; }, changes: () => changes };
}

const post = (body: unknown, raw?: string) => new Request("http://x/api/plugin-pages", { method: "POST", body: raw ?? JSON.stringify(body) });
const patch = (body: unknown) => new Request("http://x/api/plugin-pages/x", { method: "PATCH", body: JSON.stringify(body) });

describe("plugin page core", () => {
	it("parses valid records and rejects malformed ones", () => {
		assert.deepEqual(parsePluginPageRecord(record()), record());
		assert.throws(() => parsePluginPageRecord({ ...record(), extra: 1 }));
		assert.throws(() => parsePluginPageRecord(record({ id: "workspace_x" as PluginPageId })));
		assert.throws(() => parsePluginPageRecord(record({ pluginId: "Bad Id" })));
		assert.throws(() => parsePluginPageRecord(record({ viewId: "../x" })));
		assert.throws(() => parsePluginPageRecord(record({ title: "  " })));
		assert.throws(() => parsePluginPageRecord(record({ createdAt: "yesterday" })));
		assert.throws(() => parsePluginPageId("plugin_page_nope"));
	});

	it("rejects duplicate ids or duplicate plugins in the file", () => {
		assert.equal(parsePluginPageFile({ version: 1, pages: [record()] }).pages.length, 1);
		assert.throws(() => parsePluginPageFile({ version: 1, pages: [record(), record()] }));
		assert.throws(() => parsePluginPageFile({ version: 1, pages: [record(), record({ id: ID_B })] }));
		assert.throws(() => parsePluginPageFile({ version: 2, pages: [] }));
	});

	it("resolves availability without a mode check", () => {
		assert.equal(resolvePluginPageAvailability(record(), []), "plugin-missing");
		assert.equal(resolvePluginPageAvailability(record(), [{ id: "demo", enabled: false }]), "plugin-disabled");
		assert.equal(resolvePluginPageAvailability(record(), [{ id: "demo", enabled: true }]), "available");
	});

	it("accepts the plugin-page key kind in organization data and actions", () => {
		assert.equal(pluginPageKey(ID_A), `plugin-page:${ID_A}`);
		assert.equal(parseItemKey(`plugin-page:${ID_A}`), `plugin-page:${ID_A}`);
		assert.equal(parseItemKey("plugin-page:"), null);
		parseOrganizationV2({ version: 2, folders: [], placements: { [`plugin-page:${ID_A}`]: { folderId: null } } });
		assert.deepEqual(parseOrganizationAction({ action: "archive", kind: "plugin-page", id: ID_A }), { action: "archive", kind: "plugin-page", id: ID_A });
		assert.throws(() => parseOrganizationAction({ action: "archive", kind: "bogus", id: ID_A }));
	});

	it("syncs the plugin-pages directory", () => {
		assert.equal(isSyncedDataRelPath("plugin-pages/pages.json"), true);
	});
});

describe("plugin page service", () => {
	it("ensure creates one entry per plugin, then updates its view", () => {
		const f = fixture("ensure");
		const created = f.service.ensure({ pluginId: "demo", viewId: "main", title: "Demo Plugin" });
		assert.equal(created.id, ID_A);
		assert.equal(created.title, "Demo Plugin");
		const again = f.service.ensure({ pluginId: "demo", viewId: "settings", title: "Ignored" });
		assert.equal(again.id, ID_A);
		assert.equal(again.viewId, "settings");
		assert.equal(again.title, "Demo Plugin");
		assert.equal(f.service.list().length, 1);
		assert.equal(f.service.ensure({ pluginId: "other", viewId: "main" }).title, "other");
		assert.equal(f.service.list().length, 2);
		assert.equal(f.changes(), 3);
	});

	it("ensure unarchives an archived entry", () => {
		const f = fixture("unarchive");
		f.service.ensure({ pluginId: "demo", viewId: "main" });
		f.directory.change({ action: "archive", kind: "plugin-page", id: ID_A });
		assert.equal(f.directory.read().items.length, 0);
		f.service.ensure({ pluginId: "demo", viewId: "main" });
		assert.equal(f.directory.read().items.length, 1);
	});

	it("update changes title and view, and reports missing ids", () => {
		const f = fixture("rename");
		f.service.ensure({ pluginId: "demo", viewId: "main" });
		assert.equal(f.service.update(ID_A, { title: "  New  " }).title, "New");
		assert.equal(f.service.update(ID_A, { viewId: "other" }).viewId, "other");
		assert.throws(() => f.service.update(ID_A, { title: "" }));
		assert.throws(() => f.service.update(ID_A, { viewId: "a/b" }));
		assert.throws(() => f.service.update(ID_B, { title: "x" }), /does not exist/);
	});

	it("syncView never creates, and emits only when the view changed", async () => {
		const f = fixture("sync-view");
		const file = path.join(root, "sync-view", "pages.json");
		const patchSync = (body: unknown) => f.routes.syncView(new Request("http://x/api/plugin-pages", { method: "PATCH", body: JSON.stringify(body) }));
		let res = await patchSync({ pluginId: "demo", viewId: "main" });
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { entry: null });
		assert.equal(fs.existsSync(file), false);
		assert.equal(f.changes(), 0);

		f.service.ensure({ pluginId: "demo", viewId: "main" });
		const before = fs.readFileSync(file, "utf8");
		const changesBefore = f.changes();
		res = await patchSync({ pluginId: "demo", viewId: "main" });
		assert.equal(((await res.json()) as { entry: PluginPageDirectoryEntry }).entry.viewId, "main");
		assert.equal(f.changes(), changesBefore);
		assert.equal(fs.readFileSync(file, "utf8"), before);

		res = await patchSync({ pluginId: "demo", viewId: "settings" });
		assert.equal(res.status, 200);
		assert.equal(((await res.json()) as { entry: PluginPageDirectoryEntry }).entry.viewId, "settings");
		assert.equal(f.changes(), changesBefore + 1);
		assert.equal(f.service.list()[0]?.viewId, "settings");

		assert.equal((await patchSync({ pluginId: "demo", viewId: "x", extra: 1 })).status, 400);
		assert.equal((await patchSync({ pluginId: "Bad", viewId: "x" })).status, 400);
		assert.equal((await patchSync({ pluginId: "demo", viewId: "a/b" })).status, 400);
	});

	it("delete removes the record and its placement only", () => {
		const f = fixture("delete");
		f.service.ensure({ pluginId: "demo", viewId: "main" });
		f.directory.change({ action: "archive", kind: "plugin-page", id: ID_A });
		assert.ok(f.orgStore.read().placements[pluginPageKey(ID_A)]);
		f.service.delete(ID_A);
		assert.deepEqual(f.service.list(), []);
		assert.equal(f.orgStore.read().placements[pluginPageKey(ID_A)], undefined);
		assert.throws(() => f.service.delete(ID_A), /does not exist/);
	});

	it("rejects invalid plugin and view ids on ensure", () => {
		const f = fixture("invalid");
		assert.throws(() => f.service.ensure({ pluginId: "Bad", viewId: "main" }));
		assert.throws(() => f.service.ensure({ pluginId: "demo", viewId: "" }));
		assert.deepEqual(f.service.list(), []);
	});

	it("store rejects corrupt files instead of overwriting them", () => {
		const file = path.join(root, "corrupt", "pages.json");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "{not json");
		const store = createPluginPageStore(file);
		assert.throws(() => store.read());
	});
});

describe("plugin page directory", () => {
	it("merges entries with availability, folders, order and archive", () => {
		const f = fixture("directory");
		f.service.ensure({ pluginId: "demo", viewId: "main", title: "Demo" });
		assert.equal(pageEntry(f.directory.read().items).viewId, "main");
		assert.equal(pageEntry(f.directory.read().items).availability, "available");
		f.setPlugins([{ id: "demo", enabled: false }]);
		assert.equal(pageEntry(f.directory.read().items).availability, "plugin-disabled");
		f.setPlugins([]);
		assert.equal(pageEntry(f.directory.read().items).availability, "plugin-missing");

		const folder = f.directory.change({ action: "create-folder", name: "F", parentId: null });
		f.directory.change({ action: "move", kind: "plugin-page", id: ID_A, parentId: folder.createdFolderId ?? null });
		assert.equal(pageEntry(f.directory.read().items).folderId, folder.createdFolderId);
		f.directory.change({ action: "reorder", kind: "plugin-page", id: ID_A, targetOrder: 5 });
		assert.equal(pageEntry(f.directory.read().items).order, 5);

		f.directory.change({ action: "archive", kind: "plugin-page", id: ID_A });
		assert.equal(f.directory.read().items.length, 0);
		assert.equal(f.directory.readArchived().items[0]?.id, ID_A);
		f.directory.change({ action: "restore", kind: "plugin-page", id: ID_A });
		assert.equal(f.directory.read().items.length, 1);
	});

	it("counts plugin pages when checking folder emptiness", () => {
		const f = fixture("folder-empty");
		f.service.ensure({ pluginId: "demo", viewId: "main" });
		const folder = f.directory.change({ action: "create-folder", name: "F", parentId: null });
		f.directory.change({ action: "move", kind: "plugin-page", id: ID_A, parentId: folder.createdFolderId ?? null });
		assert.throws(() => f.directory.change({ action: "delete-folder", id: folder.createdFolderId ?? "" }));
	});

	it("rejects actions on an unknown plugin page", () => {
		const f = fixture("unknown");
		assert.throws(() => f.directory.change({ action: "archive", kind: "plugin-page", id: ID_B }));
	});
});

describe("plugin page routes", () => {
	it("ensure returns the directory entry", async () => {
		const f = fixture("route-ensure");
		const response = await f.routes.ensure(post({ pluginId: "demo", viewId: "main", title: "Demo" }));
		assert.equal(response.status, 200);
		const body = await response.json();
		assert.equal(body.entry.kind, "plugin-page");
		assert.equal(body.entry.id, ID_A);
		assert.equal(body.entry.availability, "available");
	});

	it("validates bodies with 400 and unknown ids with 404", async () => {
		const f = fixture("route-errors");
		assert.equal((await f.routes.ensure(post(null, "nope"))).status, 400);
		assert.equal((await f.routes.ensure(post({ pluginId: "demo" }))).status, 400);
		assert.equal((await f.routes.ensure(post({ pluginId: "Bad", viewId: "main" }))).status, 400);
		assert.equal((await f.routes.ensure(post({ pluginId: "demo", viewId: "main", extra: 1 }))).status, 400);
		assert.equal((await f.routes.ensure(post({ pluginId: "demo", viewId: "main", title: " " }))).status, 400);
		assert.equal((await f.routes.update(ID_A, patch({}))).status, 400);
		assert.equal((await f.routes.update(ID_A, patch({ title: "x" }))).status, 404);
		assert.equal((await f.routes.update("bogus", patch({ title: "x" }))).status, 400);
		assert.equal((await f.routes.remove(ID_A)).status, 404);
	});

	it("patches title and viewId and deletes", async () => {
		const f = fixture("route-patch");
		await f.routes.ensure(post({ pluginId: "demo", viewId: "main" }));
		const patched = await (await f.routes.update(ID_A, patch({ title: "T", viewId: "v2" }))).json();
		assert.equal(patched.entry.title, "T");
		assert.equal(patched.entry.viewId, "v2");
		assert.equal((await f.routes.remove(ID_A)).status, 200);
		assert.deepEqual(f.service.list(), []);
	});
});

describe("plugin page resilience", () => {
	const chat = { id: "chat_1", title: "C", kind: "chat", createdAt: T0, updatedAt: T0, messageCount: 0 };
	function broken(name: string, contents: string) {
		const file = path.join(root, name, "pages.json");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, contents);
		let orgState: OrganizationV2 = { version: 2, folders: [], placements: {} };
		const directory = createDirectoryService({
			chatStore: { listChats: () => [chat] } as unknown as ChatStore,
			workspaceStore: { list: () => ({ workspaces: [], issues: [] }) } as unknown as WorkspaceStore,
			pluginPageStore: createPluginPageStore(file),
			organizationStore: { read: () => structuredClone(orgState), write: (next: OrganizationV2) => { orgState = structuredClone(next); } },
			resolveAvailability: () => "plugin-missing",
		});
		return { file, directory };
	}

	for (const [label, contents] of [["corrupt", "{not json"], ["newer version", JSON.stringify({ version: 99, pages: [] })]] as const) {
		it(`${label} pages.json keeps the directory and organization actions working`, () => {
			const { file, directory } = broken(`resilient-${label.replace(" ", "-")}`, contents);
			const read = directory.read({ includeIssues: true });
			assert.deepEqual(read.items.map((item) => item.id), ["chat_1"]);
			assert.deepEqual(read.issues, [{ kind: "unreadable-plugin-pages" }]);
			assert.deepEqual(directory.readArchived().items, []);
			const created = directory.change({ action: "create-folder", name: "F", parentId: null });
			const moved = directory.change({ action: "move", kind: "chat", id: "chat_1", parentId: created.createdFolderId ?? null });
			assert.equal(moved.items[0]?.folderId, created.createdFolderId);
			assert.equal(fs.readFileSync(file, "utf8"), contents);
		});
	}

	it("service writes still throw on a bad file and leave it unchanged", () => {
		const { file } = broken("resilient-write", "{not json");
		const service = createPluginPageService({ store: createPluginPageStore(file) });
		assert.throws(() => service.ensure({ pluginId: "demo", viewId: "main" }));
		assert.throws(() => service.syncView({ pluginId: "demo", viewId: "main" }));
		assert.equal(fs.readFileSync(file, "utf8"), "{not json");
	});

	it("an orphan plugin-page placement does not keep a folder non-empty", () => {
		const f = fixture("orphan");
		const folder = f.directory.change({ action: "create-folder", name: "F", parentId: null }).createdFolderId ?? "";
		f.service.ensure({ pluginId: "demo", viewId: "main" });
		f.directory.change({ action: "move", kind: "plugin-page", id: ID_A, parentId: folder });
		assert.throws(() => f.directory.change({ action: "delete-folder", id: folder }), /still contains/);
		f.store.write([]);
		f.directory.change({ action: "delete-folder", id: folder });
		assert.deepEqual(f.directory.read().folders, []);
	});
});
