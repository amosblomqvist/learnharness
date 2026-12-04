import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { parseHTML } from "linkedom";
import type { SourceDirectory } from "../src/core/index.ts";
const dom = parseHTML("<html><head></head><body></body></html>");
// Enable React's input-event path before loading react-dom, and make focus observable.
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
// linkedom reports null rather than the browser's default input type.
const inputType = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "type")!;
Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", {
	...inputType,
	get() {
		return inputType.get!.call(this) ?? "text";
	},
});
let focused: Element | undefined,
	scrolled = 0;
dom.window.HTMLElement.prototype.focus = function () {
	focused = this;
};
dom.window.HTMLElement.prototype.scrollIntoView = function () {
	scrolled++;
};
dom.window.HTMLInputElement.prototype.select = function () {};
Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => focused ?? dom.document.body });
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true });
const { createRoot } = await import("react-dom/client");
const { ChainTableOverlay } = await import("../components/chain-table.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const originalFetch = globalThis.fetch;
after(() => {
	globalThis.fetch = originalFetch;
});

function overlayDocument(onClose: () => void) {
	return (
		<html>
			{/* eslint-disable-next-line @next/next/no-head-element -- document-root React fixture, not a Next page */}
			<head />
			<body>
				<InteractionLayersProvider>
					<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
						<ChainTableOverlay open nodes={[]} chains={[]} sessions={{}} fileSources={{}} onClose={onClose} />
					</ServerEventsProvider>
				</InteractionLayersProvider>
			</body>
		</html>
	);
}

it("one Escape cancels inline source/folder editing without closing the overlay (document-root event delegation)", async () => {
	let closed = 0,
		writes = 0,
		windowEscapes = 0;
	globalThis.fetch = async (_url, init) => {
		if (init?.method === "POST") writes++;
		return Response.json({
			organization: { version: 1, folders: [{ id: "parent", name: "Chemistry", parentId: null, createdAt: "2026-12-02" }], placements: {} },
			sources: [{ id: "chat", kind: "chat", label: "Unextracted", createdAt: "2026-10-30" }],
		});
	};
	const root = createRoot(document);
	const onWindow = (event: KeyboardEvent) => {
		if (!event.defaultPrevented) windowEscapes++;
	};
	window.addEventListener("keydown", onWindow);
	try {
		await act(async () => {
			root.render(
				overlayDocument(() => {
					closed++;
				}),
			);
		});
		for (const raw of ["null", "3", '"text"', "{"]) {
			const drop = new dom.window.Event("drop", { bubbles: true, cancelable: true });
			Object.defineProperty(drop, "dataTransfer", { value: { getData: () => raw } });
			await act(async () => {
				document.querySelector('[data-testid="source-root-drop"]')!.dispatchEvent(drop);
			});
		}
		assert.equal(writes, 0, "malformed drag payloads cannot mutate organization");
		const escape = async () => {
			const input = document.querySelector('[data-testid="source-name-input"]')!;
			assert.ok(input);
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "key", { value: "Escape" });
			await act(async () => {
				input.dispatchEvent(event);
			});
			assert.equal(document.querySelector('[data-testid="source-name-input"]'), null);
			assert.equal(closed, 0);
			assert.equal(writes, 0);
			assert.equal(windowEscapes, 0);
		};
		await act(async () => {
			(document.querySelector('button[title="Rename"]') as HTMLElement).click();
		});
		await escape();
		await act(async () => {
			(document.querySelector('[data-testid="add-source-folder"]') as HTMLElement).click();
		});
		await escape();
		await act(async () => {
			(document.querySelector('[data-testid="folder-new-subfolder-parent"]') as HTMLElement).click();
		});
		assert.ok(document.querySelector('[data-testid="new-subfolder-row-parent"]'));
		await escape();
		assert.equal(document.querySelector('[data-testid="new-subfolder-row-parent"]'), null);
		const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "key", { value: "Escape" });
		await act(async () => {
			document.querySelector('[data-testid="chain-table"]')!.dispatchEvent(event);
		});
		assert.equal(closed, 1, "the next Escape closes the overlay normally");
		assert.equal(windowEscapes, 0);
	} finally {
		await act(async () => {
			root.unmount();
		});
		window.removeEventListener("keydown", onWindow);
	}
});

it("creating a nested folder retries a failed write, reveals current ancestors, and focuses the returned child", async () => {
	const directory: SourceDirectory = {
		organization: {
			version: 1,
			folders: [
				{ id: "outer", name: "Chemistry", parentId: null, createdAt: "2026-12-02" },
				{ id: "inner", name: "Week One", parentId: "outer", createdAt: "2026-12-02" },
				{ id: "existing", name: "Exercises", parentId: null, createdAt: "2026-12-02" },
			],
			placements: {},
		},
		sources: [],
	};
	const writes: unknown[] = [];
	let respond!: (response: Response) => void;
	globalThis.fetch = async (url, init) => {
		assert.equal(url, "/api/graph/sources");
		if (init?.method !== "POST") return Response.json(directory);
		writes.push(JSON.parse(String(init.body)));
		if (writes.length === 1) return Response.json({ error: "Try again" }, { status: 500 });
		return new Promise<Response>((resolve) => {
			respond = resolve;
		});
	};
	const root = createRoot(document);
	const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
	const click = async (id: string) => {
		await act(async () => {
			byTest(id).click();
		});
	};
	const type = async (input: HTMLInputElement, value: string) => {
		await act(async () => {
			input.focus();
			Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
			input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
	};
	const enter = (input: HTMLInputElement) => {
		const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "key", { value: "Enter" });
		input.dispatchEvent(event);
	};
	try {
		await act(async () => {
			root.render(overlayDocument(() => assert.fail("Editor must not close overlay")));
		});
		const search = byTest("chain-table-search") as HTMLInputElement;
		await type(search, "Week One");
		assert.ok(!byTest("folder-row-existing"), "search hides the unrelated root folder");
		await click("folder-new-subfolder-inner");
		const input = byTest("source-name-input") as HTMLInputElement;
		assert.ok(document.activeElement === input, "child editor receives focus");
		await type(input, " Exercises ");
		const action = { action: "create-folder", name: "Exercises", parentId: "inner" };
		await act(async () => {
			enter(input);
			input.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
		});
		assert.deepEqual(writes, [action], "Enter followed by blur writes once");
		assert.ok(byTest("source-name-input") === input, "failed save retains editor");
		assert.equal(input.value, " Exercises ");
		assert.ok(document.activeElement === input, "failed save restores editor focus");
		assert.match(byTest("new-subfolder-row-inner").textContent ?? "", /Try again/);
		await act(async () => {
			enter(input);
		});
		assert.deepEqual(writes, [action, action], "retry submits the retained draft");

		// Search auto-expanded both folders at submit time, while their saved
		// expansion was collapsed. Open only the outer folder while the write
		// is pending: success must keep it open AND expand the inner one.
		await type(search, "");
		await click("folder-toggle-outer");
		await type(search, "Week One");
		assert.ok(!byTest("folder-row-existing"));
		const child = { id: "server-child", name: "Exercises", parentId: "inner", createdAt: "2026-12-03" };
		scrolled = 0;
		await act(async () => {
			respond(
				Response.json({
					...directory,
					organization: { ...directory.organization, folders: [...directory.organization.folders, child] },
					createdFolderId: child.id,
				}),
			);
		});
		assert.equal(search.value, "");
		assert.ok(byTest("folder-row-existing"), "clearing search restores unrelated rows");
		for (const id of ["outer", "inner"]) assert.equal(byTest(`folder-row-${id}`).dataset.chainNavExpanded, "true");
		const row = byTest("folder-row-server-child");
		assert.ok(row, "returned child is visible");
		assert.ok(byTest("source-folder-inner").contains(row));
		assert.ok(document.querySelector("[data-chain-nav-active]") === row, "new child is highlighted");
		assert.ok(document.activeElement === row, "new child receives focus");
		assert.ok(scrolled > 0);
		assert.ok(!byTest("new-subfolder-row-inner"));
		assert.deepEqual(writes, [action, action]);
	} finally {
		await act(async () => {
			root.unmount();
		});
	}
});
