/**
 * Workspace switcher + manager modal (Phase 3A): the sidebar-footer popover,
 * the collapsed-rail button, search/create/archive/restore/permanent-delete
 * in the modal, the 409 busy banner, SSE multi-tab reload, and Electron sync
 * — all against a stateful fake /api/workspaces.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { ArchivedWorkspaceRecord, WorkspaceSummary } from "../src/core/index.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { WorkspaceProvider, useWorkspaces, type WorkspacesContextValue } from "../components/workspaces.tsx";
import { CollapsedWorkspaceButton, WorkspaceSwitcher } from "../components/workspace-switcher.tsx";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(dom.document, { oninput: null });
const storage = new Map<string, string>();
const fakeLocalStorage = {
	getItem: (key: string) => storage.get(key) ?? null,
	setItem: (key: string, value: string) => { storage.set(key, value); },
	removeItem: (key: string) => { storage.delete(key); },
};
Object.assign(dom.window as unknown as Record<string, unknown>, { localStorage: fakeLocalStorage });
const assigned: string[] = [];
Object.defineProperty(dom.window, "location", {
	configurable: true,
	get: () => ({
		assign: (url: string) => { assigned.push(url); },
		href: "http://localhost/",
		pathname: "/",
		search: "",
	}),
});
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	localStorage: fakeLocalStorage,
	CSS: { escape: (value: string) => value },
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});
const restoreModalDom = installModalDom(dom);
after(() => restoreModalDom());
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const { createRoot } = await import("react-dom/client");

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let captured: WorkspacesContextValue | null = null;
const electronSyncs: { workspaceId: string }[] = [];
const eventHandlers = new Map<string, (data: string) => void>();
let eventOpen: (() => void) | null = null;

function fakeConnect(): NotifySource {
	return {
		close() {},
		onOpen(cb) { eventOpen = cb; },
		onEvent(name, cb) { eventHandlers.set(name, cb); },
	};
}

interface FakeRequest { url: string; method: string; body: Record<string, unknown> | null }
let requests: FakeRequest[] = [];
let busyOnSwitch = false;
let db: {
	activeId: string;
	epoch: number;
	workspaces: Omit<WorkspaceSummary, "active">[];
	archived: ArchivedWorkspaceRecord[];
};

function listBody() {
	return {
		activeId: db.activeId,
		epoch: db.epoch,
		workspaces: db.workspaces.map((w) => ({ ...w, active: w.id === db.activeId })),
		archived: db.archived,
	};
}

function summaryOf(w: Omit<WorkspaceSummary, "active">): WorkspaceSummary {
	return { ...w, active: w.id === db.activeId };
}

function installFetch() {
	globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
		requests.push({ url, method, body });
		if (url === "/api/workspaces" && method === "GET") return Response.json(listBody());
		if (url === "/api/workspaces" && method === "POST") {
			const name = String(body?.["name"] ?? "Workspace");
			let id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
			if (db.workspaces.some((w) => w.id === id)) id = `${id}-2`;
			const workspace: Omit<WorkspaceSummary, "active"> = {
				id,
				name,
				createdAt: "2026-01-01T00:00:00.000Z",
				authMode: body?.["authMode"] === "isolated" ? "isolated" : "shared",
				sessionCount: 0,
				nodeCount: 0,
			};
			db.workspaces.push(workspace);
			return Response.json({ workspace: summaryOf(workspace) }, { status: 201 });
		}
		if (url === "/api/workspaces/switch" && method === "POST") {
			if (busyOnSwitch) {
				return Response.json(
					{ error: "This workspace still has running activity (A conversation turn is running). Wait for it to finish, then try again.", busyReasons: ["A conversation turn is running"] },
					{ status: 409 },
				);
			}
			const id = String(body?.["id"] ?? "");
			if (!db.workspaces.some((w) => w.id === id)) return Response.json({ error: "Unknown workspace" }, { status: 404 });
			db.activeId = id;
			db.epoch += 1;
			return Response.json(listBody());
		}
		const segment = url.startsWith("/api/workspaces/") ? decodeURIComponent(url.slice("/api/workspaces/".length)) : "";
		const [idPart, queryPart] = segment.split("?");
		const query = new URLSearchParams(queryPart ?? "");
		if (method === "PATCH") {
			const w = db.workspaces.find((entry) => entry.id === idPart);
			if (!w) return Response.json({ error: "Unknown workspace" }, { status: 404 });
			if (typeof body?.["name"] === "string") w.name = body["name"];
			if (body?.["authMode"] === "isolated" || body?.["authMode"] === "shared") w.authMode = body["authMode"];
			return Response.json({ workspace: summaryOf(w) });
		}
		if (method === "DELETE" && query.get("permanent") === "1") {
			db.archived = db.archived.filter((a) => a.archiveId !== idPart);
			return Response.json({ deleted: true, archiveId: idPart });
		}
		if (method === "DELETE") {
			const index = db.workspaces.findIndex((entry) => entry.id === idPart);
			if (index < 0) return Response.json({ error: "Unknown workspace" }, { status: 404 });
			const [removed] = db.workspaces.splice(index, 1);
			const archivedRec: ArchivedWorkspaceRecord = {
				archiveId: `${removed!.id}-archived`,
				id: removed!.id,
				name: removed!.name,
				archivedAt: "2026-01-02T00:00:00.000Z",
				authMode: removed!.authMode,
			};
			db.archived.unshift(archivedRec);
			return Response.json({ archived: archivedRec });
		}
		if (method === "POST" && idPart && url.endsWith("/restore")) {
			const index = db.archived.findIndex((a) => a.archiveId === idPart.replace(/\/restore$/, ""));
			if (index < 0) return Response.json({ error: "Unknown archived workspace" }, { status: 404 });
			const [restored] = db.archived.splice(index, 1);
			const workspace: Omit<WorkspaceSummary, "active"> = {
				id: restored!.id,
				name: restored!.name,
				createdAt: "2026-01-01T00:00:00.000Z",
				authMode: restored!.authMode ?? "shared",
				sessionCount: 1,
				nodeCount: 1,
			};
			db.workspaces.push(workspace);
			return Response.json({ workspace: summaryOf(workspace) });
		}
		throw new Error(`Unexpected request ${method} ${url}`);
	};
}

function resetDb() {
	db = {
		activeId: "default",
		epoch: 3,
		workspaces: [
			{ id: "default", name: "Default", createdAt: "2026-01-01T00:00:00.000Z", authMode: "shared", sessionCount: 2, nodeCount: 5 },
			{ id: "alpha", name: "Alpha", createdAt: "2026-01-01T00:00:00.000Z", authMode: "isolated", sessionCount: 3, nodeCount: 4 },
			{ id: "beta", name: "Beta", createdAt: "2026-01-01T00:00:00.000Z", authMode: "shared", sessionCount: 1, nodeCount: 1 },
		],
		archived: [
			{ archiveId: "ghost-archived", id: "ghost", name: "Ghost", archivedAt: "2026-01-01T00:00:00.000Z", authMode: "shared" },
		],
	};
	busyOnSwitch = false;
	requests = [];
	assigned.length = 0;
	electronSyncs.length = 0;
	eventHandlers.clear();
	storage.clear();
	(dom.window as unknown as { lh?: unknown }).lh = {
		workspace: { sync: async (p: { workspaceId: string }) => { electronSyncs.push(p); } },
	};
	installFetch();
}

function Reader() {
	captured = useWorkspaces();
	return null;
}

async function flushAct() {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 1));
	});
}

async function renderApp(withLayers = true) {
	if (!root) {
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
	}
	const tree = (
		<ServerEventsProvider connect={fakeConnect}>
			<WorkspaceProvider>
				<WorkspaceSwitcher />
				<CollapsedWorkspaceButton />
				<Reader />
			</WorkspaceProvider>
		</ServerEventsProvider>
	);
	await act(async () => {
		root!.render(withLayers ? <InteractionLayersProvider>{tree}</InteractionLayersProvider> : tree);
	});
	await flushAct();
	await flushAct();
}

const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
function mustTest(id: string): HTMLElement {
	const el = byTest(id);
	assert.ok(el, `missing ${id}`);
	return el;
}
async function click(element: HTMLElement) {
	await act(async () => {
		element.click();
		await new Promise((resolve) => setTimeout(resolve, 1));
	});
	await flushAct();
}
async function clickTest(id: string) {
	await click(mustTest(id));
}

async function typeInto(element: HTMLInputElement | HTMLSelectElement, value: string) {
	await act(async () => {
		if (element.tagName === "SELECT") {
			const select = element as HTMLSelectElement;
			for (const opt of Array.from(select.options)) {
				const optVal = opt.getAttribute("value") ?? opt.value;
				const match = optVal === value;
				opt.selected = match;
				if (match) opt.setAttribute("selected", "");
				else opt.removeAttribute("selected");
			}
			Object.defineProperty(select, "value", { configurable: true, value });
			select.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		} else {
			const proto = Object.getPrototypeOf(element) as { value?: string };
			const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
			if (descriptor?.set) descriptor.set.call(element, value);
			else (element as { value: string }).value = value;
			element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			element.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		}
		await new Promise((resolve) => setTimeout(resolve, 1));
	});
	await flushAct();
}

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	host?.remove();
	root = undefined;
	host = undefined;
	captured = null;
	globalThis.fetch = originalFetch;
});

describe("workspace switcher + modal", () => {
	it("renders the trigger with the active name and isolated-keys cue, and the collapsed button tooltip", async () => {
		resetDb();
		db.activeId = "alpha";
		await renderApp();
		const trigger = mustTest("workspace-switcher");
		assert.ok(trigger.textContent?.includes("Alpha"), trigger.textContent);
		assert.ok(trigger.querySelector('[aria-label="Isolated keys"]'), "isolated cue on the trigger");
		const collapsed = mustTest("workspace-collapsed-button");
		assert.equal(collapsed.getAttribute("title"), "Workspace: Alpha (Mod+Shift+W)");
		assert.equal(collapsed.getAttribute("aria-label"), "Workspace: Alpha (Mod+Shift+W)");
		// Boot reconciliation persisted the server's active id client-side.
		assert.equal(storage.get("lh:active-workspace"), "alpha");
	});

	it("the footer popover lists counts and its actions open the modal", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-switcher");
		const menu = mustTest("workspace-switcher-menu");
		assert.ok(menu.textContent?.includes("Alpha"));
		assert.ok(menu.textContent?.includes("3 sessions · 4 nodes"), menu.textContent);
		assert.ok(menu.textContent?.includes("New workspace…"));
		assert.ok(menu.textContent?.includes("Manage workspaces…"));
		await clickTest("workspace-manage");
		assert.ok(byTest("workspace-manager-modal"), "manage opens the modal");
		assert.ok(mustTest("workspace-row-default").textContent?.includes("Active"));
		assert.ok(mustTest("workspace-row-alpha").textContent?.includes("Isolated keys"));
		assert.ok(mustTest("workspace-row-default").textContent?.includes("Shared keys"));
		assert.ok(mustTest("workspace-row-alpha").textContent?.includes("3 sessions · 4 nodes"));
		assert.equal(byTest("workspace-switch-default"), null, "no Switch button on the active row");
		assert.ok(byTest("workspace-switch-alpha"), "Switch button on a non-active row");
	});

	it("the collapsed button opens the modal, and search filters by name/id", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-collapsed-button");
		assert.ok(byTest("workspace-manager-modal"));
		assert.ok(byTest("workspace-row-alpha"));
		await typeInto(mustTest("workspace-search") as HTMLInputElement, "alp");
		assert.ok(byTest("workspace-row-alpha"), "alpha matches 'alp'");
		assert.ok(!byTest("workspace-row-default"), "default filtered out");
		await typeInto(mustTest("workspace-search") as HTMLInputElement, "bt");
		assert.ok(byTest("workspace-row-beta"), "beta subsequence-matches 'bt'");
		assert.ok(!byTest("workspace-row-alpha"), "alpha filtered out");
		await typeInto(mustTest("workspace-search") as HTMLInputElement, "");
		assert.ok(byTest("workspace-row-default"));
	});

	it("rename and auth-toggle ride PATCH and refresh the row", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-collapsed-button");
		await clickTest("workspace-rename-alpha");
		await typeInto(mustTest("workspace-rename-input") as HTMLInputElement, "Alpha Prime");
		await clickTest("workspace-rename-save");
		assert.ok(mustTest("workspace-row-alpha").textContent?.includes("Alpha Prime"));
		assert.ok(requests.some((r) => r.method === "PATCH" && r.url === "/api/workspaces/alpha" && r.body?.["name"] === "Alpha Prime"));
		await clickTest("workspace-toggle-auth-alpha");
		assert.ok(mustTest("workspace-row-alpha").textContent?.includes("Shared keys"), "isolated toggled to shared");
		assert.ok(requests.some((r) => r.method === "PATCH" && r.body?.["authMode"] === "shared"));
	});

	it("the create panel offers modes, source + credential choices, and Create", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-collapsed-button");
		await clickTest("workspace-new-button");
		const panel = mustTest("workspace-create-panel");
		assert.ok(panel.textContent?.includes("Start fresh"));
		assert.ok(panel.textContent?.includes("Copy settings & themes"));
		assert.ok(panel.textContent?.includes("Clone existing workspace"));
		assert.ok(panel.textContent?.includes("Shared with global keys"));
		assert.ok(panel.textContent?.includes("Isolated credentials"));
		// Clone reveals the source selector and the never-copied note.
		await click(mustTest("workspace-create-mode-clone"));
		const source = mustTest("workspace-create-source") as HTMLSelectElement;
		assert.ok(Array.from(source.options).some((o) => o.textContent === "Alpha"));
		assert.ok(panel.textContent?.includes("credentials are never copied"), panel.textContent);
		assert.ok(panel.textContent?.includes("Folder access permissions"), panel.textContent);
		await typeInto(source, "alpha");
		await typeInto(mustTest("workspace-create-name") as HTMLInputElement, "Delta");
		await click(mustTest("workspace-create-auth-isolated"));
		await clickTest("workspace-create-submit");
		const post = requests.find((r) => r.method === "POST" && r.url === "/api/workspaces");
		assert.deepEqual(
			{ name: post?.body?.["name"], mode: post?.body?.["mode"], sourceId: post?.body?.["sourceId"], authMode: post?.body?.["authMode"] },
			{ name: "Delta", mode: "clone", sourceId: "alpha", authMode: "isolated" },
		);
		assert.ok(byTest("workspace-row-delta"), "back on the list with the new workspace");
	});

	it("Create & switch creates, switches, syncs Electron, and navigates home", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-collapsed-button");
		await clickTest("workspace-new-button");
		await typeInto(mustTest("workspace-create-name") as HTMLInputElement, "Echo");
		const panel = mustTest("workspace-create-panel");
		assert.equal(mustTest("workspace-create-switch-submit").getAttribute("type"), "submit");
		await act(async () => {
			panel.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
		});
		await flushAct();
		assert.ok(requests.some((r) => r.method === "POST" && r.url === "/api/workspaces/switch" && r.body?.["id"] === "echo"));
		assert.deepEqual(assigned, ["/"]);
		assert.deepEqual(electronSyncs, [{ workspaceId: "echo" }]);
		assert.equal(storage.get("lh:active-workspace"), "echo");
		assert.equal(captured?.activeId, "echo");
	});

	it("archive asks inline, then Restore brings the workspace back", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-collapsed-button");
		await clickTest("workspace-archive-alpha");
		const confirmPanel = mustTest("workspace-archive-confirm-panel-alpha");
		assert.ok(confirmPanel.textContent?.includes("Archived"), confirmPanel.textContent);
		assert.ok(confirmPanel.textContent?.includes("restored"), confirmPanel.textContent);
		await clickTest("workspace-archive-confirm-alpha");
		assert.ok(requests.some((r) => r.method === "DELETE" && r.url === "/api/workspaces/alpha"));
		assert.ok(!byTest("workspace-row-alpha"));
		assert.ok(byTest("workspace-archived-row-alpha-archived"));
		await clickTest("workspace-restore-alpha-archived");
		assert.ok(requests.some((r) => r.method === "POST" && r.url === "/api/workspaces/alpha-archived/restore"));
		assert.ok(byTest("workspace-row-alpha"), "restored workspace is listed again");
	});

	it("permanent delete is gated on typing the exact archived name", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-collapsed-button");
		assert.ok(byTest("workspace-archived-row-ghost-archived"));
		await clickTest("workspace-delete-permanent-ghost-archived");
		const confirmButton = mustTest("workspace-delete-permanent-confirm-ghost-archived") as HTMLButtonElement;
		assert.equal(confirmButton.disabled, true, "disabled before typing");
		await typeInto(mustTest("workspace-delete-confirm-input-ghost-archived") as HTMLInputElement, "ghost");
		assert.equal((mustTest("workspace-delete-permanent-confirm-ghost-archived") as HTMLButtonElement).disabled, true, "case must match exactly");
		await typeInto(mustTest("workspace-delete-confirm-input-ghost-archived") as HTMLInputElement, "Ghost");
		assert.equal((mustTest("workspace-delete-permanent-confirm-ghost-archived") as HTMLButtonElement).disabled, false);
		await clickTest("workspace-delete-permanent-confirm-ghost-archived");
		assert.ok(requests.some((r) => r.method === "DELETE" && r.url === "/api/workspaces/ghost-archived?permanent=1"));
		assert.ok(!byTest("workspace-archived-row-ghost-archived"));
	});

	it("a 409 switch shows the busy alert in the modal and does not navigate", async () => {
		resetDb();
		busyOnSwitch = true;
		await renderApp();
		await clickTest("workspace-collapsed-button");
		await clickTest("workspace-switch-alpha");
		const alert = mustTest("workspace-busy-alert");
		assert.equal(alert.getAttribute("role"), "alert");
		assert.ok(alert.textContent?.includes("A conversation turn is running"), alert.textContent);
		assert.deepEqual(assigned, []);
		assert.equal(captured?.activeId, "default");
	});

	it("a 409 switch shows the busy notice in the switcher popover", async () => {
		resetDb();
		busyOnSwitch = true;
		await renderApp();
		await clickTest("workspace-switcher");
		await clickTest("workspace-menu-switch-alpha");
		const notice = mustTest("workspace-switcher-busy");
		assert.ok(notice.textContent?.includes("A conversation turn is running"), notice.textContent);
		assert.deepEqual(assigned, []);
	});

	it("a successful modal switch syncs Electron, persists the id, and navigates", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-collapsed-button");
		await clickTest("workspace-switch-alpha");
		assert.deepEqual(assigned, ["/"]);
		assert.deepEqual(electronSyncs, [{ workspaceId: "alpha" }]);
		assert.equal(storage.get("lh:active-workspace"), "alpha");
		assert.equal(captured?.activeId, "alpha");
		assert.ok(!byTest("workspace-manager-modal"), "modal closed on switch");
	});

	it("an SSE workspace-changed for another tab reloads this tab; a stale one does not", async () => {
		resetDb();
		await renderApp();
		const handler = eventHandlers.get("workspace-changed");
		assert.ok(handler, "provider subscribed to workspace-changed");
		await act(async () => {
			handler!(JSON.stringify({ workspaceId: "beta", workspaceName: "Beta", epoch: db.epoch + 2 }));
		});
		await flushAct();
		assert.deepEqual(assigned, ["/"], "other-tab switch reloads to /");
		assert.equal(storage.get("lh:active-workspace"), "beta");
		assert.deepEqual(electronSyncs, [{ workspaceId: "beta" }]);
		// Same id, no newer epoch: already reconciled — no second reload.
		await act(async () => {
			handler!(JSON.stringify({ workspaceId: "beta", workspaceName: "Beta", epoch: db.epoch + 2 }));
		});
		await flushAct();
		assert.deepEqual(assigned, ["/"]);
	});

	it("does not match across name and id boundary in fuzzy search, and Escape cancels inline rename without closing the modal", async () => {
		resetDb();
		await renderApp();
		await clickTest("workspace-collapsed-button");
		await typeInto(mustTest("workspace-search") as HTMLInputElement, "la");
		assert.equal(Boolean(byTest("workspace-row-default")), false, "must not match l in Default + a in default");
		assert.equal(Boolean(byTest("workspace-row-alpha")), true);
		await typeInto(mustTest("workspace-search") as HTMLInputElement, "");

		await clickTest("workspace-rename-alpha");
		const renameInput = mustTest("workspace-rename-input") as HTMLInputElement;
		const win = dom.window as unknown as { getSelection?: () => unknown };
		const prevGetSelection = win.getSelection;
		win.getSelection = () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0, rangeCount: 0, getRangeAt: () => null });
		try {
			await act(async () => {
				renameInput.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
			});
		} finally {
			win.getSelection = prevGetSelection;
		}
		await flushAct();
		assert.equal(Boolean(byTest("workspace-rename-input")), false, "rename input closed");
		assert.equal(Boolean(byTest("workspace-manager-modal")), true, "modal stays open");
	});

	it("the modal opens without an InteractionLayersProvider ancestor (production layout path)", async () => {
		resetDb();
		await renderApp(false);
		await clickTest("workspace-collapsed-button");
		assert.ok(byTest("workspace-manager-modal"), "modal self-wraps the interaction layers");
		assert.ok(byTest("workspace-row-alpha"));
	});
});
