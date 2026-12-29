import React, { act, useRef, useState } from "react";
import type { Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { SessionFolderPicker } from "../components/session-folder-picker.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppShell, SidebarProvider } from "../components/sidebar.tsx";
import { applyOrganizationAction, type ChatListItem, type OrganizationAction, type SourceOrganization } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

const folder = (id: string, name: string, parentId: string | null = null) => ({ id, name, parentId, createdAt: "now" });
const organization: SourceOrganization = {
	version: 1,
	folders: [
		folder("physics", "Physics"),
		folder("physics-lab", "Lab", "physics"),
		folder("organic", "Organic", "chemistry"),
		folder("chem-lab", "Lab", "organic"),
		folder("chemistry", "Chemistry"),
		folder("analytical", "Analytical", "chemistry"),
	],
	placements: { session: { folderId: "organic" } },
};

const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const option = (id: string) => byTest(`move-folder-option-${id}`)!;
const click = async (element: HTMLElement) => { await act(async () => { element.click(); }); };

async function withDom(run: (root: Root) => Promise<void>, globals: Record<string, unknown> = {}) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const values = { React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
		getSelection: () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 }), ...globals };
	const saved = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	const restore = installModalDom(dom);
	const prototype = dom.window.HTMLElement.prototype;
	const props = { scrollIntoView: () => {}, scrollHeight: 100, clientHeight: 100 };
	const descriptors = Object.keys(props).map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)] as const);
	for (const [key, value] of Object.entries(props)) Object.defineProperty(prototype, key, { configurable: true, value });
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("#root")!);
	try {
		await run(root);
	} finally {
		await act(async () => { root.unmount(); await new Promise(resolve => setTimeout(resolve, 5)); });
		for (const [key, descriptor] of descriptors) {
			if (descriptor) Object.defineProperty(prototype, key, descriptor); else Reflect.deleteProperty(prototype, key);
		}
		restore();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
}

type PickerKey = (value: string, composition?: Pick<Partial<KeyboardEvent>, "isComposing" | "keyCode">) => Promise<Event>;
async function withPicker(run: (picks: (string | null)[], key: PickerKey, refresh: (value: SourceOrganization) => Promise<void>) => Promise<void>, sessionId = "session") {
	return withDom(async root => {
		const picks: (string | null)[] = [];
		let controller!: InteractionLayersController;
		function Fixture({ directory }: { directory: SourceOrganization }) {
			controller = useInteractionLayers();
			const [open, setOpen] = useState(false);
			const anchorRef = useRef<HTMLButtonElement>(null);
			return <div onKeyDown={(event) => {
				if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) assert.notEqual(event.key, "Enter");
			}}>
				<button ref={anchorRef} data-testid="session-row" onClick={() => setOpen(true)}>Session</button>
				{open && <SessionFolderPicker organization={directory} sessionId={sessionId} anchorRef={anchorRef}
					onClose={() => setOpen(false)} onPick={(id) => { picks.push(id); setOpen(false); }} />}
			</div>;
		}
		const refresh = async (value: SourceOrganization) => {
			await act(async () => { root.render(<InteractionLayersProvider><Fixture directory={value} /></InteractionLayersProvider>); });
		};
		await refresh(organization);
		await click(byTest("session-row")!);
		await run(picks, async (value, composition) => {
			const target = byTest("move-folder-search")!;
			const event = new window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: value }, composition);
			await act(async () => {
				controller.captureKeyDown(event as KeyboardEvent);
				target.dispatchEvent(event);
			});
			return event;
		}, refresh);
	});
}

const options = () => Array.from(byTest("move-folder-list")!.querySelectorAll("button"));
const names = () => options().map(button => button.querySelector("[title]")?.textContent);
const indent = (id: string) => option(id).querySelector<HTMLElement>("[style]")?.style.paddingLeft;

test("lists Top level and alphabetical folder branches with depth and the current location", async () => withPicker(async () => {
	assert.deepEqual(names(), ["Top level", "Chemistry", "Analytical", "Organic", "Lab", "Physics", "Lab"]);
	assert.equal(indent("chemistry"), "0");
	assert.equal(indent("organic"), "18px");
	assert.equal(indent("chem-lab"), "36px");
	assert.equal(option("chem-lab").textContent, "Lab");
	assert.equal(option("chem-lab").querySelector("[title]")?.getAttribute("title"), "Chemistry / Organic / Lab");
	assert.equal(byTest("move-folder-list")!.querySelector('[aria-label="Current location"]')?.closest("button"), option("organic"));
}));

async function searchFolders(value: string) {
	const input = byTest("move-folder-search") as HTMLInputElement;
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
}

test("search matches names and shows parent paths for matching nested folders", async () => withPicker(async () => {
	await searchFolders("Lab");
	assert.deepEqual(names(), ["Lab", "Lab"]);
	assert.equal(option("chem-lab").textContent, "LabChemistry / Organic");
	assert.equal(option("physics-lab").textContent, "LabPhysics");
	assert.equal(indent("chem-lab"), "0");
}));

test("blank Enter is consumed and Down then Enter picks Top level", async () => withPicker(async (picks, key) => {
	assert.equal((await key("Enter")).defaultPrevented, true);
	assert.deepEqual(picks, []);
	assert(byTest("move-folder-menu"));
	await key("ArrowDown");
	await key("Enter");
	assert.deepEqual(picks, [null]);
	assert.equal(byTest("move-folder-menu"), null);
}));

test("a live reorder preserves the walked folder by identity", async () => withPicker(async (picks, key, refresh) => {
	await key("ArrowDown"); // Top level
	await key("ArrowDown"); // Chemistry
	await refresh({ ...organization, folders: [folder("astronomy", "Astronomy"), ...organization.folders] });
	assert.deepEqual(names().slice(0, 3), ["Top level", "Astronomy", "Chemistry"]);
	assert.equal(byTest("move-folder-search")!.getAttribute("aria-activedescendant"), option("chemistry").id);
	await key("Enter");
	assert.deepEqual(picks, ["chemistry"]);
}));

test("Enter does not substitute another match when the walked folder disappears", async () => withPicker(async (picks, key, refresh) => {
	await searchFolders("Lab");
	await key("ArrowDown"); // Lab in Chemistry
	await refresh({ ...organization, folders: organization.folders.filter(item => item.id !== "chem-lab") });
	assert.deepEqual(names(), ["Lab"]);
	assert.equal(byTest("move-folder-search")!.hasAttribute("aria-activedescendant"), false);
	await key("Enter");
	assert.deepEqual(picks, []);
	await key("ArrowDown");
	await key("Enter");
	assert.deepEqual(picks, ["physics-lab"]);
}));

test("IME arrows and Enter do not select a matching folder or cancel composition", async () => withPicker(async (picks, key) => {
	await searchFolders("Lab");
	for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
		assert.equal((await key("ArrowDown", composition)).defaultPrevented, false);
		assert.equal((await key("Enter", composition)).defaultPrevented, false);
	}
	assert.equal(byTest("move-folder-search")!.hasAttribute("aria-activedescendant"), false);
	assert.deepEqual(picks, []);
	await key("Enter");
	assert.deepEqual(picks, ["chem-lab"]);
}));

test("picks a nested folder immediately", async () => withPicker(async picks => {
	await click(option("chem-lab"));
	assert.deepEqual(picks, ["chem-lab"]);
}));

test("announces the walked destination without taking focus from search", async () => withPicker(async (_picks, key) => {
	const input = byTest("move-folder-search")!;
	const list = byTest("move-folder-list")!;
	assert.equal(input.getAttribute("role"), "combobox");
	assert.equal(list.getAttribute("role"), "listbox");
	assert.equal(input.getAttribute("aria-controls"), list.id);
	assert.equal(input.hasAttribute("aria-activedescendant"), false);
	await key("ArrowDown");
	assert.equal(input.getAttribute("aria-activedescendant"), option("top").id);
	await key("ArrowDown");
	assert.equal(input.getAttribute("aria-activedescendant"), option("chemistry").id);
	assert.equal(document.activeElement, input);
	assert.equal(option("organic").getAttribute("aria-selected"), "true");
	assert.equal(option("chem-lab").getAttribute("aria-label"), "Chemistry / Organic / Lab");
}));

test("picking the current location only closes the picker", async () => withPicker(async picks => {
	assert(option("top").querySelector('[aria-label="Current location"]'));
	await click(option("top"));
	assert.deepEqual(picks, []);
	assert.equal(byTest("move-folder-menu"), null);
}, "unplaced"));

test("Escape closes the picker without moving the session", async () => withPicker(async (picks, key) => {
	assert.equal(document.activeElement, byTest("move-folder-search"));
	await key("Escape");
	assert.deepEqual(picks, []);
	assert.equal(byTest("move-folder-menu"), null);
}));

test("pointerdown on the anchor dismisses the picker", async () => withPicker(async picks => {
	await act(async () => {
		byTest("session-row")!.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
	});
	assert.deepEqual(picks, []);
	assert.equal(byTest("move-folder-menu"), null);
}));

const sessionRow = () => document.querySelector<HTMLElement>('[data-session-id="session"]');
const sidebarFolder = (id: string) => byTest(`sidebar-folder-${id}`)!;
const chat: ChatListItem = {
	id: "session", title: "A session", kind: "practice", phase: "teach", messageCount: 0,
	createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
	busy: false, compacting: false, pendingProblem: false, pendingQuestion: false,
};

async function openSidebarSessionMenu() {
	await act(async () => {
		sessionRow()!.dispatchEvent(new window.Event("contextmenu", { bubbles: true, cancelable: true }));
	});
	const menu = byTest("session-context-menu");
	assert(menu);
	return menu;
}

async function openSidebarPicker() {
	await openSidebarSessionMenu();
	await click(byTest("ctx-move")!);
	assert.equal(document.activeElement, byTest("move-folder-search"));
}

async function withSidebar(run: (fixture: { requests: unknown[]; acknowledge: () => Promise<void> }) => Promise<void>,
	{ open = [], hasFolders = true }: { open?: string[]; hasFolders?: boolean } = {}) {
	let saved: SourceOrganization = { ...organization, folders: hasFolders ? organization.folders : [], placements: {} };
	const requests: unknown[] = [];
	let releasePost!: () => void;
	const post = new Promise<void>(resolve => { releasePost = resolve; });
	const sources = [{ id: chat.id, kind: "chat", chatKind: chat.kind, label: chat.title, createdAt: chat.createdAt }];
	const fetch = async (url: string, init?: RequestInit) => {
		if (url === "/api/chats") return Response.json({ chats: [chat] });
		if (url !== "/api/graph/sources") throw new Error(`Unexpected request: ${url}`);
		if (init?.method !== "POST") {
			requests.push("read");
			return Response.json({ organization: saved, sources });
		}
		const action = JSON.parse(String(init.body)) as OrganizationAction;
		requests.push(action);
		const prior = saved;
		assert(action.action === "move");
		saved = applyOrganizationAction(saved, action, new Set([chat.id]), { id: "unused", createdAt: chat.createdAt });
		await post;
		return Response.json({ organization: prior, sources }); // deliberately stale acknowledgement
	};
	const storage = new Map([["lh:sidebar-open-folders", JSON.stringify(open)]]);
	const router = { bfcacheId: "folder-picker-fixture", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
	await withDom(async root => {
		await act(async () => root.render(<AppRouterContext.Provider value={router}><PathnameContext.Provider value="/">
			<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
				<SidebarProvider><AppShell><button data-testid="outside">Outside</button></AppShell></SidebarProvider>
			</ServerEventsProvider>
		</PathnameContext.Provider></AppRouterContext.Provider>));
		await run({ requests, acknowledge: async () => { await act(async () => { releasePost(); }); } });
	}, {
		fetch, CSS: { escape: (value: string) => value },
		ResizeObserver: class { observe() {} disconnect() {} },
		localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
	});
}

const moveToLab = { action: "move", kind: "source", id: chat.id, parentId: "chem-lab" };
const managementActions = (menu: HTMLElement) => Array.from(menu.children)
	.filter(element => element.matches("button")).map(button => button.textContent?.trim());

test("the right-click menu puts Move to folder after Rename and keeps Delete last", async () => withSidebar(async ({ requests }) => {
	const menu = await openSidebarSessionMenu();
	assert.deepEqual(managementActions(menu), ["Rename", "Move to folder…", "Export as Markdown…", "Delete…"]);
	await click(byTest("ctx-move")!);
	assert.equal(byTest("session-context-menu"), null);
	assert(byTest("move-folder-menu"));
	await click(option("top")); // already at Top level
	assert.equal(byTest("move-folder-menu"), null);
	assert.equal(document.activeElement, sessionRow());
	assert.deepEqual(requests, ["read"]);
}));

test("the right-click menu does not offer a move if there are no folders", async () => withSidebar(async () => {
	const menu = await openSidebarSessionMenu();
	assert.deepEqual(managementActions(menu), ["Rename", "Export as Markdown…", "Delete…"]);
}, { hasFolders: false }));

test("the sidebar saves a folder choice, re-reads it, and focuses the remounted row", async () => withSidebar(async ({ requests, acknowledge }) => {
	const before = sessionRow();
	await openSidebarPicker();
	await click(option("chem-lab"));
	assert.deepEqual(requests, ["read", moveToLab]);
	assert.equal(document.activeElement, before);
	await acknowledge();
	assert.deepEqual(requests, ["read", moveToLab, "read"]);
	assert(sessionRow());
	assert.notEqual(sessionRow(), before);
	assert(byTest("sidebar-folder-branch-chem-lab")?.contains(sessionRow()));
	assert.equal(document.activeElement, sessionRow());
}, { open: ["chemistry", "organic", "chem-lab"] }));

test("a saved move into a hidden folder focuses the visible closed ancestor", async () => withSidebar(async ({ acknowledge }) => {
	await openSidebarPicker();
	await click(option("chem-lab"));
	await acknowledge();
	assert.equal(sessionRow(), null);
	assert.equal(sidebarFolder("chemistry").getAttribute("aria-expanded"), "false");
	assert.equal(document.activeElement, sidebarFolder("chemistry"));
}));

test("a slow move does not take focus from another control", async () => withSidebar(async ({ acknowledge }) => {
	await openSidebarPicker();
	await click(option("chem-lab"));
	byTest("outside")!.focus();
	await acknowledge();
	assert.equal(document.activeElement, byTest("outside"));
}));

test("a slow move does not reclaim focus after a click that blurs to the page", async () => withSidebar(async ({ acknowledge }) => {
	await openSidebarPicker();
	await click(option("chem-lab"));
	assert.equal(document.activeElement, sessionRow());
	await act(async () => {
		document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
		// Simulate native blur to body without sending a focusin event.
		const activeElement = Object.getOwnPropertyDescriptor(document, "activeElement")!;
		let blurred = true;
		document.addEventListener("focusin", () => { blurred = false; }, { once: true });
		Object.defineProperty(document, "activeElement", {
			...activeElement, get: () => blurred ? document.body : activeElement.get!.call(document),
		});
	});
	await acknowledge();
	assert.equal(sessionRow(), null);
	assert.equal(document.activeElement, document.body);
}));

test("Escape returns to the session row; losing that row dismisses the picker", async () => withSidebar(async ({ requests }) => {
	await openSidebarPicker();
	await act(async () => {
		const escape = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
		byTest("move-folder-search")!.dispatchEvent(escape);
	});
	assert.equal(byTest("move-folder-menu"), null);
	assert.equal(document.activeElement, sessionRow());
	await openSidebarPicker();
	await click(byTest("kind-filter-teach")!);
	assert.equal(sessionRow(), null);
	assert.equal(byTest("move-folder-menu"), null);
	assert.equal(document.activeElement, byTest("session-search"));
	assert.deepEqual(requests, ["read"]);
}));
