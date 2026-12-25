import React, { act, useRef, useState } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { SessionFolderPicker } from "../components/session-folder-picker.tsx";
import type { SourceOrganization } from "../src/core/index.ts";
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

async function withPicker(run: (picks: (string | null)[], key: (value: string) => Promise<Event>) => Promise<void>, sessionId = "session") {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const values = { React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
		getSelection: () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 }) };
	const saved = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	const restore = installModalDom(dom);
	const prototype = dom.window.HTMLElement.prototype;
	const scrollIntoView = Object.getOwnPropertyDescriptor(prototype, "scrollIntoView");
	Object.defineProperty(prototype, "scrollIntoView", { configurable: true, value: () => {} });
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("#root")!);
	const picks: (string | null)[] = [];
	let controller!: InteractionLayersController;
	function Fixture() {
		controller = useInteractionLayers();
		const [open, setOpen] = useState(false);
		const anchorRef = useRef<HTMLButtonElement>(null);
		return <div onKeyDown={(event) => { assert.notEqual(event.key, "Enter"); }}>
			<button ref={anchorRef} data-testid="session-row" onClick={() => setOpen(true)}>Session</button>
			{open && <SessionFolderPicker organization={organization} sessionId={sessionId} anchorRef={anchorRef}
				onClose={() => setOpen(false)} onPick={(id) => { picks.push(id); setOpen(false); }} />}
		</div>;
	}
	try {
		await act(async () => { root.render(<InteractionLayersProvider><Fixture /></InteractionLayersProvider>); });
		await click(byTest("session-row")!);
		await run(picks, async value => {
			const target = byTest("move-folder-search")!;
			const event = new window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: value });
			await act(async () => {
				controller.captureKeyDown(event as KeyboardEvent);
				target.dispatchEvent(event);
			});
			return event;
		});
	} finally {
		await act(async () => { root.unmount(); await new Promise(resolve => setTimeout(resolve, 5)); });
		if (scrollIntoView) Object.defineProperty(prototype, "scrollIntoView", scrollIntoView);
		else Reflect.deleteProperty(prototype, "scrollIntoView");
		restore();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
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

test("search matches names and shows parent paths for matching nested folders", async () => withPicker(async () => {
	const input = byTest("move-folder-search") as HTMLInputElement;
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "Lab");
		input.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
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

test("picks a nested folder immediately and focuses the row", async () => withPicker(async picks => {
	await click(option("chem-lab"));
	assert.deepEqual(picks, ["chem-lab"]);
	assert.equal(document.activeElement, byTest("session-row"));
}));

test("picking the current location only closes the picker", async () => withPicker(async picks => {
	assert(option("top").querySelector('[aria-label="Current location"]'));
	await click(option("top"));
	assert.deepEqual(picks, []);
	assert.equal(byTest("move-folder-menu"), null);
}, "unplaced"));

test("Escape closes the picker and returns focus to the row", async () => withPicker(async (picks, key) => {
	assert.equal(document.activeElement, byTest("move-folder-search"));
	await key("Escape");
	assert.deepEqual(picks, []);
	assert.equal(byTest("move-folder-menu"), null);
	assert.equal(document.activeElement, byTest("session-row"));
}));

test("pointerdown on the anchor dismisses the picker", async () => withPicker(async picks => {
	await act(async () => {
		byTest("session-row")!.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
	});
	assert.deepEqual(picks, []);
	assert.equal(byTest("move-folder-menu"), null);
}));
