import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import React, { act } from "react";
import { claimClipboardImages } from "../components/clipboard-images.ts";
import { PathInput } from "../components/path-input.tsx";
import { PATH_SOURCE_ATTRIBUTE, readPathInput, readPathSelection, restorePathSelection } from "../components/path-input-dom.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/** linkedom has no Selection/default editing actions. The shim tests our offset
 * contract, NOT browser caret navigation or the native IME implementation. */
async function fixture(initial: string, options: {
	bridge?: Pick<NonNullable<Window["lh"]>, "platform" | "getPathForFile">;
	onPasteImages?: (event: ClipboardEvent) => void;
	fileInsertion?: boolean;
} = {}) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	const selection = {
		anchorNode: null as Node | null, anchorOffset: 0, focusNode: null as Node | null, focusOffset: 0,
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	win.HTMLElement.prototype.focus = function () { active = this; };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({ React, window: win, document: doc, HTMLElement: win.HTMLElement, Element: win.Element, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	const previousBridge = Object.getOwnPropertyDescriptor(win, "lh");
	Object.defineProperty(win, "lh", { configurable: true, value: options.bridge });
	const { createRoot } = await import("react-dom/client");
	const reactRoot = createRoot(doc.getElementById("root")!);
	const ref = React.createRef<HTMLDivElement>();
	let value = initial;
	const writes: string[] = [];
	function draw() {
		reactRoot.render(<PathInput ref={ref} value={value} onValueChange={(next) => { writes.push(next); value = next; draw(); }}
			onPasteImages={options.onPasteImages} fileInsertion={options.fileInsertion} />);
	}
	await act(async () => { draw(); });
	cleanup = async () => {
		await act(async () => { reactRoot.unmount(); });
		if (previousBridge) Object.defineProperty(win, "lh", previousBridge);
		else delete (win as Window).lh;
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	const root = ref.current!;
	root.focus();
	function select(anchor: number, focus = anchor) {
		restorePathSelection(root, { anchor, focus });
		doc.dispatchEvent(new win.Event("selectionchange"));
	}
	async function event(type: string, properties: Record<string, unknown> = {}) {
		const event = new win.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, properties);
		await act(async () => { root.dispatchEvent(event); });
		return event;
	}
	return { root, doc, select, event, writes, get value() { return value; } };
}

test("desktop mixed paste keeps native image bytes on their existing path and inserts files and text as one undoable edit", async () => {
	const paths = ["/course/B one.pdf", "/course/A.htm"];
	const files = paths.map(path => new File([], path.split("/").at(-1)!, { type: "application/pdf" }));
	const image = new File(["a synthetic image"], "figure.png", { type: "image/png" });
	const seen: File[] = [], images: File[] = [];
	const start = "Read replacement before class";
	const f = await fixture(start, {
		bridge: { platform: "linux", getPathForFile(file) { seen.push(file); return paths[files.indexOf(file)] ?? ""; } },
		onPasteImages: event => { claimClipboardImages(event, payload => images.push(...payload)); },
	});
	const a = "Read ".length, b = "Read replacement".length;
	f.select(b, a);
	const pasted = await f.event("paste", { clipboardData: {
		files: [files[0], image, files[1]],
		getData: (type: string) => type === "text/plain" ? "and summarize" : "",
	} });
	assert.equal(pasted.defaultPrevented, true);
	assert.deepEqual(seen, files, "only documents reach the host path bridge, in clipboard order");
	assert.deepEqual(images, [image], "the existing native image callback keeps the original File");
	assert.deepEqual(f.writes, ["Read " + paths.map(quoteFilePath).join(" ") + " and summarize before class"]);
	assert.equal(f.root.querySelectorAll("[" + PATH_SOURCE_ATTRIBUTE + "]").length, 2);
	await f.event("keydown", { key: "z", ctrlKey: true });
	assert.equal(f.value, start);
	assert.deepEqual(readPathSelection(f.root), { anchor: b, focus: a });
});

test("mixed file-manager path listings describe the existing PDF chip and PNG attachment, not a caption", async () => {
	const pdf = new File(["handout"], "notes one.pdf", { type: "application/pdf" });
	const png = new File(["picture"], "figure.png", { type: "image/png" });
	const paths = ["/course/notes one.pdf", "/course/figure.png"];
	const urls = ["file:///course/notes%20one.pdf", "file:///course/figure.png"];
	const bridge = { platform: "linux", getPathForFile: (file: File) => file === pdf ? paths[0]! : file === png ? paths[1]! : "" };
	for (const [text, caption] of [
		[paths.join("\r\n"), ""], [urls.join("\n"), ""], [urls[0]!, ""],
		["Figure 1: Altitude", "Figure 1: Altitude"], ["/other/figure.png", "/other/figure.png"],
		[urls.toReversed().join("\n"), urls.toReversed().join("\n")],
		[paths.join("\n") + "\nExplain the figure", paths.join("\n") + "\nExplain the figure"],
	]) {
		const images: File[] = [];
		const f = await fixture("draft", { bridge, onPasteImages(event) { claimClipboardImages(event, files => images.push(...files)); } });
		f.select(0, 5);
		await f.event("paste", { clipboardData: { files: [pdf, png], getData: (type: string) => type === "text/plain" ? text : "" } });
		assert.deepEqual(images, [png]);
		assert.deepEqual(f.writes, [quoteFilePath(paths[0]!) + (caption ? " " + caption : "")]);
		assert.equal(f.root.querySelectorAll("[" + PATH_SOURCE_ATTRIBUTE + "]").length, 1);
		await f.event("keydown", { key: "z", ctrlKey: true });
		assert.equal(f.value, "draft");
		await cleanup?.(); cleanup = undefined;
	}
	const f = await fixture("", { bridge });
	await f.event("paste", { clipboardData: { files: [pdf, png], getData: (type: string) => type === "text/plain" ? paths.join("\n") : "" } });
	assert.equal(f.value, quoteFilePath(paths[0]!) + " " + paths.join("\n"), "if no handler received the image, its path must not silently disappear");
});

test("browser pastes URI text as text; an opted-out desktop editor does the same without consulting the bridge", async () => {
	const text = "file:///course/notes.pdf";
	for (const options of [{}, {
		bridge: { platform: "linux", getPathForFile: () => assert.fail("Opted-out editors cannot receive file paths") },
		fileInsertion: false,
	}]) {
		const f = await fixture("", options);
		await f.event("paste", { clipboardData: { getData: () => text } });
		assert.equal(f.value, text);
		assert.equal(f.root.querySelector("[" + PATH_SOURCE_ATTRIBUTE + "]"), null);
		await cleanup?.();
		cleanup = undefined;
	}
});

test("file-only paste and text paste stay in arrival order while IME owns the selection", async () => {
	const f = await fixture("", { bridge: { platform: "linux", getPathForFile: () => assert.fail("URI paste needs no file access") } });
	f.select(0);
	await f.event("compositionstart");
	f.root.replaceChildren(f.doc.createTextNode("中"));
	f.select(1);
	await f.event("input", { isComposing: true });
	await f.event("paste", { clipboardData: { getData: (type: string) => type === "text/plain" ? " earlier" : "" } });
	await f.event("paste", { clipboardData: { getData: (type: string) => type === "text/uri-list" ? "file:///course/%C3%9C.pdf" : "" } });
	await f.event("paste", { clipboardData: { getData: (type: string) => type === "text/plain" ? " later" : "" } });
	assert.equal(readPathInput(f.root), "中");
	assert.deepEqual(f.writes, []);
	await f.event("compositionend");
	assert.equal(f.value, "中 earlier " + quoteFilePath("/course/Ü.pdf") + " later");
	assert.equal(f.root.querySelector("[" + PATH_SOURCE_ATTRIBUTE + "]")?.getAttribute(PATH_SOURCE_ATTRIBUTE), quoteFilePath("/course/Ü.pdf"));
});
