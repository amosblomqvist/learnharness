import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";

import { ChatFolderTree } from "../components/chat-folder-tree.tsx";
import { ArchivePage } from "../components/archive-page.tsx";
import { SessionsSidebar, SidebarProvider } from "../components/sidebar.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { getSiblingMoveAction } from "../components/chat-organization-interactions.tsx";
import type { ChatDirectoryItem, ChatFolder, PluginPageDirectoryEntry, OrganizationV2 } from "../src/core/index.ts";

const folder: ChatFolder = { id: "f1", name: "Tools", parentId: null, createdAt: "2026-11-01T10:00:00Z" };

const rootPage: PluginPageDirectoryEntry = {
	kind: "plugin-page",
	id: "plugin_page_11111111-1111-4111-8111-111111111111",
	title: "ShellDesk",
	pluginId: "shelldesk",
	viewId: "last-view",
	createdAt: "2026-11-01T11:00:00Z",
	updatedAt: "2026-11-01T11:00:00Z",
	folderId: null,
	archivedAt: null,
	availability: "available",
};

const folderPage: PluginPageDirectoryEntry = {
	...rootPage,
	id: "plugin_page_22222222-2222-4222-8222-222222222222",
	title: "Packet Lab",
	pluginId: "packets",
	viewId: "main",
	folderId: "f1",
	order: 1,
};

const missingPage: PluginPageDirectoryEntry = {
	...rootPage,
	id: "plugin_page_33333333-3333-4333-8333-333333333333",
	title: "Gone Plugin",
	pluginId: "gone",
	availability: "plugin-missing",
};

const chat: ChatDirectoryItem = {
	id: "chat-alpha",
	title: "Lecture",
	kind: "teach",
	createdAt: "2026-11-01T10:00:00Z",
	updatedAt: "2026-11-01T10:00:00Z",
	folderId: null,
	archivedAt: null,
};

const organization: OrganizationV2 = { version: 2, folders: [folder], placements: {} };

function treeHtml(props: Partial<React.ComponentProps<typeof ChatFolderTree>> = {}): string {
	return renderToStaticMarkup(
		<ChatFolderTree
			folders={[folder]}
			items={[chat, rootPage, folderPage, missingPage]}
			activeChatId={null}
			expandedFolderIds={new Set(["f1"])}
			onToggleFolder={() => {}}
			onSelectChat={() => {}}
			{...props}
		/>,
	);
}

describe("plugin page rows in the folder tree", () => {
	it("renders in the root and inside an expanded folder", () => {
		const html = treeHtml();
		assert.ok(html.includes(`data-plugin-page-id="${rootPage.id}"`));
		assert.ok(html.includes(`data-plugin-page-id="${folderPage.id}"`));
		assert.ok(html.indexOf("Packet Lab") > html.indexOf("Tools"), "folder page renders under its folder");
		assert.ok(html.includes("ShellDesk"));
	});

	it("marks every page of the active plugin as active and others not", () => {
		const html = treeHtml({ activePluginId: "shelldesk" });
		const rowFor = (id: string) => {
			const start = html.indexOf(`data-plugin-page-id="${id}"`);
			const open = html.lastIndexOf("<button", start);
			return html.slice(open, html.indexOf(">", start));
		};
		assert.ok(rowFor(rootPage.id).includes("bg-accent"));
		assert.ok(!rowFor(folderPage.id).includes("bg-accent text-foreground"));
	});

	it("keyboard selection uses the kbd test id", () => {
		const html = treeHtml({ kbdChatId: rootPage.id });
		assert.ok(html.includes('data-testid="plugin-page-row-kbd"'));
	});

	it("shows the unavailable state like a workspace", () => {
		const html = treeHtml();
		assert.ok(html.includes('data-availability="plugin-missing"'));
		assert.ok(html.includes("Unavailable: plugin-missing"));
		assert.ok(html.includes("(plugin-missing)"));
	});

	it("falls back to the generic plugin icon when the plugin is not loaded", () => {
		const html = treeHtml();
		assert.ok(html.includes('data-testid="plugin-page-icon"'));
		assert.ok(html.includes("lucide-puzzle"));
	});

	it("sibling move actions carry the plugin-page kind", () => {
		const second: PluginPageDirectoryEntry = { ...rootPage, id: "plugin_page_44444444-4444-4444-8444-444444444444", order: 2 };
		const first: PluginPageDirectoryEntry = { ...rootPage, order: 1 };
		const action = getSiblingMoveAction("plugin-page", first.id, "down", organization, [first, second]);
		assert.deepEqual(action, {
			action: "reorder-siblings",
			parentId: null,
			entries: [
				{ kind: "plugin-page", id: second.id },
				{ kind: "plugin-page", id: first.id },
			],
		});
	});
});

interface Harness {
	dom: ReturnType<typeof parseHTML>;
	pushes: string[];
	calls: { url: string; method: string; body: Record<string, unknown> | null }[];
	cleanup: () => void;
}

class MockIntersectionObserver {
	observe() {}
	unobserve() {}
	disconnect() {}
}

class MockMutationObserver {
	observe() {}
	disconnect() {}
	takeRecords() { return []; }
}

function setupDom(): Harness {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const g = globalThis as Record<string, unknown>;
	const keys = ["window", "self", "document", "HTMLElement", "Element", "Node", "CustomEvent", "Event", "IS_REACT_ACT_ENVIRONMENT", "localStorage", "requestIdleCallback", "cancelIdleCallback", "requestAnimationFrame", "cancelAnimationFrame", "IntersectionObserver", "MutationObserver", "fetch"];
	const saved = new Map(keys.map((k) => [k, g[k]]));
	const calls: Harness["calls"] = [];
	Object.assign(dom.window.HTMLInputElement.prototype, { select() {} });
	Object.assign(globalThis, {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		CustomEvent: dom.window.CustomEvent,
		Event: dom.window.Event,
		IS_REACT_ACT_ENVIRONMENT: true,
		localStorage: { getItem: () => null, setItem() {} },
		requestIdleCallback: (cb: () => void) => setTimeout(cb, 0),
		cancelIdleCallback: (id: NodeJS.Timeout) => clearTimeout(id),
		requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
		cancelAnimationFrame: (id: NodeJS.Timeout) => clearTimeout(id),
		IntersectionObserver: MockIntersectionObserver,
		MutationObserver: MockMutationObserver,
		fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (method !== "GET") {
				calls.push({ url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
				return Response.json({ ok: true });
			}
			if (url.includes("/api/directory?archived=true")) {
				return Response.json({ archivedFolders: [], items: [{ ...rootPage, archivedAt: "2026-11-02T00:00:00Z" }] });
			}
			if (url.includes("/api/directory")) {
				return Response.json({ organization, folders: [folder], items: [chat, rootPage, folderPage] });
			}
			return Response.json({ chats: [] });
		},
	});
	return {
		dom,
		pushes: [],
		calls,
		cleanup: () => {
			for (const [k, v] of saved) g[k] = v;
		},
	};
}

async function mountSidebar(h: Harness, pathname: string) {
	const router = {
		bfcacheId: "test",
		push: (url: string) => { h.pushes.push(url); },
		replace: () => {},
		refresh: () => {},
		back: () => {},
		forward: () => {},
		prefetch: () => {},
	};
	const root = createRoot(h.dom.document.getElementById("root") as unknown as HTMLElement);
	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<AppRouterContext.Provider value={router}>
					<PathnameContext.Provider value={pathname}>
						<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
							<SettingsDialogProvider>
								<SidebarProvider>
									<SessionsSidebar initialChats={[chat, rootPage, folderPage]} initialFolders={[folder]} />
								</SidebarProvider>
							</SettingsDialogProvider>
						</ServerEventsProvider>
					</PathnameContext.Provider>
				</AppRouterContext.Provider>
			</InteractionLayersProvider>,
		);
	});
	return root;
}

async function openMenu(h: Harness, rowId: string) {
	const row = h.dom.document.querySelector(`[data-plugin-page-id="${rowId}"]`);
	assert.ok(row, "row exists");
	await act(async () => {
		row.dispatchEvent(new h.dom.window.Event("contextmenu", { bubbles: true, cancelable: true }));
	});
}

describe("plugin page rows in the sidebar", () => {
	it("click navigates to the last viewed page", async () => {
		const h = setupDom();
		try {
			const root = await mountSidebar(h, "/");
			const row = h.dom.document.querySelector(`[data-plugin-page-id="${rootPage.id}"]`) as HTMLElement | null;
			assert.ok(row);
			await act(async () => { row.click(); });
			assert.deepEqual(h.pushes, ["/plugins/shelldesk/last-view"]);
			await act(async () => { root.unmount(); });
		} finally {
			h.cleanup();
		}
	});

	it("is active on another page of the same plugin and expands its folder", async () => {
		const h = setupDom();
		try {
			const root = await mountSidebar(h, "/plugins/packets/other-page");
			const row = h.dom.document.querySelector(`[data-plugin-page-id="${folderPage.id}"]`);
			assert.ok(row, "folder page row is visible because its folder auto-expanded");
			assert.ok(row.className.includes("bg-accent"));
			const rootRow = h.dom.document.querySelector(`[data-plugin-page-id="${rootPage.id}"]`);
			assert.ok(rootRow && !rootRow.className.includes("bg-accent text-foreground"));
			await act(async () => { root.unmount(); });
		} finally {
			h.cleanup();
		}
	});

	it("context menu Open navigates, Archive posts to /api/directory", async () => {
		const h = setupDom();
		try {
			const root = await mountSidebar(h, "/");
			await openMenu(h, rootPage.id);
			assert.ok(h.dom.document.querySelector('[data-testid="plugin-page-context-menu"]'));
			await act(async () => { (h.dom.document.querySelector('[data-testid="ctx-open"]') as HTMLElement).click(); });
			assert.deepEqual(h.pushes, ["/plugins/shelldesk/last-view"]);

			await openMenu(h, rootPage.id);
			h.calls.length = 0;
			await act(async () => { (h.dom.document.querySelector('[data-testid="ctx-archive"]') as HTMLElement).click(); });
			const post = h.calls.find((c) => c.method === "POST");
			assert.ok(post?.url.includes("/api/directory"));
			assert.deepEqual(post?.body, { action: "archive", kind: "plugin-page", id: rootPage.id });
			await act(async () => { root.unmount(); });
		} finally {
			h.cleanup();
		}
	});

	it("context menu Rename commits through PATCH /api/plugin-pages/[id]", async () => {
		const h = setupDom();
		try {
			const root = await mountSidebar(h, "/");
			await openMenu(h, rootPage.id);
			await act(async () => { (h.dom.document.querySelector('[data-testid="ctx-rename"]') as HTMLElement).click(); });
			const input = h.dom.document.querySelector('[data-testid="plugin-page-rename-input"]') as HTMLInputElement | null;
			assert.ok(input, "inline rename input shows");
			h.calls.length = 0;
			await act(async () => {
				const enter = new h.dom.window.Event("keydown", { bubbles: true, cancelable: true });
				Object.defineProperty(enter, "key", { value: "Enter" });
				input.dispatchEvent(enter);
			});
			const patch = h.calls.find((c) => c.method === "PATCH");
			assert.ok(patch?.url.endsWith(`/api/plugin-pages/${rootPage.id}`));
			assert.equal(patch?.method, "PATCH");
			assert.deepEqual(patch?.body, { title: rootPage.title });
			await act(async () => { root.unmount(); });
		} finally {
			h.cleanup();
		}
	});

	it("Delete confirms that only the list entry goes, calls DELETE, and leaves the plugin page", async () => {
		const h = setupDom();
		try {
			const root = await mountSidebar(h, "/plugins/shelldesk/last-view");
			await openMenu(h, rootPage.id);
			await act(async () => { (h.dom.document.querySelector('[data-testid="ctx-delete"]') as HTMLElement).click(); });
			const dialog = h.dom.document.querySelector('[data-testid="delete-plugin-page-dialog"]');
			assert.ok(dialog, "confirm dialog shows");
			assert.ok(dialog.textContent?.includes("only removes the entry"));
			assert.ok(dialog.textContent?.includes("plugin and its data are not affected"));
			h.calls.length = 0;
			const confirm = Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Delete") as HTMLElement | undefined;
			assert.ok(confirm);
			await act(async () => { confirm.click(); });
			const del = h.calls.find((c) => c.method === "DELETE");
			assert.ok(del?.url.endsWith(`/api/plugin-pages/${rootPage.id}`));
			assert.ok(h.pushes.includes("/"), "navigates home when the open plugin page was deleted");
			await act(async () => { root.unmount(); });
		} finally {
			h.cleanup();
		}
	});
});

describe("plugin pages on the archive page", () => {
	it("lists an archived plugin page and restores it through /api/directory", async () => {
		const h = setupDom();
		try {
			const archived: PluginPageDirectoryEntry = { ...rootPage, archivedAt: "2026-11-02T00:00:00Z" };
			const router = { bfcacheId: "t", push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
			const root = createRoot(h.dom.document.getElementById("root") as unknown as HTMLElement);
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<AppRouterContext.Provider value={router}>
							<SettingsDialogProvider>
								<SidebarProvider>
									<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
										<ArchivePage initialItems={[archived]} initialFolders={[]} />
									</ServerEventsProvider>
								</SidebarProvider>
							</SettingsDialogProvider>
						</AppRouterContext.Provider>
					</InteractionLayersProvider>,
				);
			});
			const row = h.dom.document.querySelector(`[data-testid="archive-chat-${archived.id}"]`);
			assert.ok(row, "archived plugin page is listed");
			assert.equal(row.getAttribute("data-plugin-page-item"), "true");
			await act(async () => {
				row.dispatchEvent(new h.dom.window.Event("contextmenu", { bubbles: true, cancelable: true }));
			});
			const restore = h.dom.document.querySelector('[data-testid="ctx-restore-chat"]') as HTMLElement | null;
			assert.ok(restore, "restore item shows");
			assert.ok(restore.textContent?.includes("Restore plugin page"));
			h.calls.length = 0;
			await act(async () => { restore.click(); });
			const post = h.calls.find((c) => c.method === "POST");
			assert.ok(post?.url.includes("/api/directory"));
			assert.equal(post?.body?.action, "restore");
			assert.equal(post?.body?.kind, "plugin-page");
			assert.equal(post?.body?.id, archived.id);
			await act(async () => { root.unmount(); });
		} finally {
			h.cleanup();
		}
	});
});
