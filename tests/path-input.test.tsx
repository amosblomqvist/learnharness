import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { PathInput, INSERT_CITATION_EVENT, INSERT_FILE_PATHS_EVENT, MATH_STATE_EVENT, TOGGLE_MATH_EVENT, UPDATE_CITATION_EVENT } from "../components/path-input.tsx";
import { MathToggleButton } from "../components/math-toggle-button.tsx";
import {
	PATH_CARET_ATTRIBUTE, PATH_SOURCE_ATTRIBUTE, PathInputHistory, adjacentPathRange, atomicPathRange,
	insertCitation, insertFilePaths, normalizePathEdit, normalizePathInputValue, pathInputOffset, pathInputPoint, pathInputStaticRange, readPathInput,
	readNativePathInputChips, readPathSelection, renderPathInput, replacePathSelection, restorePathSelection,
} from "../components/path-input-dom.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";
import {
	atSubscriptEnd, closeKeyboard, editableLatex, isMathToggle, mathModel, openKeyboard, revealBox, scriptTarget, setMathLiveLoader, storableLatex,
} from "../components/math-chip.tsx";
import { serializeCitation } from "../src/core/citations.ts";

function installGlobals(entries: Record<string, unknown>) {
	const previous = Object.keys(entries).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
	for (const [name, value] of Object.entries(entries)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	return () => {
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
}

/** Stands in for MathLive's field, which cannot mount under linkedom. It never fires `mount` by itself.
 *  `pending` is text typed in LaTeX mode: not in the value until switchMode commits it. */
function FakeField() {
	const field: any = document.createElement("span");
	return Object.assign(field, {
		value: "", selection: null, placeholderSymbol: "", position: 0, lastOffset: 0, mode: "math", pending: "", commands: [] as unknown[],
		getValue: (format?: string) => (format === "latex-expanded" ? field.value : ""),
		hasFocus: () => document.activeElement === field,
		executeCommand: (command: string | [string, ...unknown[]]) => {
			field.commands.push(command);
			if (Array.isArray(command) && command[0] === "typedText") field.value += command[1];
			if (Array.isArray(command) && command[0] === "switchMode") { field.value += field.pending; field.pending = ""; field.mode = command[1]; }
		},
	});
}
FakeField.fontsDirectory = null as string | null;
FakeField.soundsDirectory = null as string | null;
const fakeMathLive = () => setMathLiveLoader(async () => ({ MathfieldElement: FakeField }) as never);

function editor() {
	const { document } = parseHTML("<html><body><div id='editor'></div></body></html>");
	return document.getElementById("editor")!;
}

test("DOM projection is lossless across whitespace, Unicode and all rooted path forms", () => {
	const root = editor();
	const paths = ["/a/notes one.pdf", "C:\\a\\notes.pdf", "\\\\host\\share\\sheet.csv", "~/notes`final`.pdf"];
	const value = `  👩🏽‍💻\t中\n${paths.map(quoteFilePath).join("\n\t")}\n \n`;
	const hosts = renderPathInput(root, value);
	assert.equal(hosts.length, paths.length);
	for (const { host } of hosts) {
		host.textContent = "abbreviated.pdf";
		assert.equal(host.getAttribute("contenteditable"), "false");
	}
	assert.equal(readPathInput(root), value);
	assert.equal(root.dataset.empty, "false");
	renderPathInput(root, "");
	assert.equal(readPathInput(root), "");
	assert.equal(root.dataset.empty, "true");
});

test("logical offsets round-trip across text, adjacent chips, line breaks and reversed selections", () => {
	const root = editor();
	const value = `🙂A ${quoteFilePath("/one")} ${quoteFilePath("/two")}\nend`;
	renderPathInput(root, value);
	for (let offset = 0; offset <= value.length; offset++) {
		const point = pathInputPoint(root, offset);
		const mapped = pathInputOffset(root, point.node, point.offset)!;
		const token = Array.from(root.querySelectorAll(`[${PATH_SOURCE_ATTRIBUTE}]`)).find((host) => {
			const start = value.indexOf(host.getAttribute(PATH_SOURCE_ATTRIBUTE)!);
			return offset > start && offset < start + host.getAttribute(PATH_SOURCE_ATTRIBUTE)!.length;
		});
		if (!token) assert.equal(mapped, offset, `offset ${offset}`);
		else {
			const raw = token.getAttribute(PATH_SOURCE_ATTRIBUTE)!;
			const start = value.indexOf(raw);
			assert.ok(mapped === start || mapped === start + raw.length);
		}
	}
	assert.equal(pathInputOffset(root, root.ownerDocument.body, 0), null);
});

test("BR/block fallback never reads visual labels or normalizes ordinary spaces", () => {
	const root = editor();
	root.innerHTML = "<div> a  </div><div><br></div><div>b</div>";
	assert.equal(readPathInput(root), " a  \n\nb");
	root.innerHTML = "<br>";
	assert.equal(readPathInput(root), "");
	root.innerHTML = "a<br>b";
	assert.equal(readPathInput(root), "a\nb");
});

test("trailing newline caret placeholder is presentation-only and logical end maps before it", () => {
	const root = editor();
	for (const value of ["\n", "\n\n", "one\n", "one\n\n", "one\n\n\n"]) {
		renderPathInput(root, value);
		assert.equal(root.querySelectorAll(`[${PATH_CARET_ATTRIBUTE}]`).length, 1);
		assert.equal(root.lastElementChild?.tagName, "BR");
		assert.equal(root.lastElementChild?.getAttribute("aria-hidden"), "true");
		assert.equal(root.textContent, value);
		assert.equal(readPathInput(root), value);
		const point = pathInputPoint(root, value.length);
		assert.equal(point.node, root);
		assert.equal(point.offset, root.childNodes.length - 1);
		assert.equal(pathInputOffset(root, point.node, point.offset), value.length);
		assert.equal(pathInputOffset(root, root.lastChild!, 0), value.length);
	}
	for (const value of ["", "one", "one\ntwo"]) {
		renderPathInput(root, value);
		assert.equal(root.querySelector(`[${PATH_CARET_ATTRIBUTE}]`), null);
		assert.equal(readPathInput(root), value);
	}
});

test("range replacement/deletion is atomic and leaves neighboring whitespace untouched", () => {
	const token = quoteFilePath("/course/notes.pdf");
	const value = `a ${token} b`;
	assert.deepEqual(atomicPathRange(value, { anchor: 5, focus: 1 }), { start: 1, end: 2 + token.length });
	assert.equal(replacePathSelection(value, { anchor: 3, focus: 8 }, "").value, "a  b");
	assert.deepEqual(adjacentPathRange(value, { anchor: 2, focus: 2 }, "forward"), { anchor: 2, focus: 2 + token.length });
	assert.deepEqual(adjacentPathRange(value, { anchor: 2 + token.length, focus: 2 + token.length }, "backward"), { anchor: 2, focus: 2 + token.length });
	assert.equal(adjacentPathRange(value, { anchor: 1, focus: 1 }, "forward"), null);
});

test("file insertion uses full quoted sources at saved ranges with separating spaces", () => {
	const next = insertFilePaths("readthis", { anchor: 4, focus: 4 }, ["/a b.pdf", "C:\\a\\x.txt"]);
	assert.equal(next.value, "read `/a b.pdf` `C:\\a\\x.txt` this");
	assert.equal(next.selection.anchor, next.value.length - 4);
	assert.equal(insertFilePaths("a\n", { anchor: 2, focus: 2 }, ["~/x"]).value, "a\n`~/x`");
	assert.throws(() => insertFilePaths("", { anchor: 0, focus: 0 }, ["relative.txt"]), TypeError);
});

test("owned history restores values and directional selections; a new edit discards redo", () => {
	const history = new PathInputHistory();
	const a = { value: "a", selection: { anchor: 1, focus: 0 } };
	const b = { value: "ab", selection: { anchor: 2, focus: 2 } };
	history.push(a);
	assert.deepEqual(history.undo(b), a);
	assert.deepEqual(history.redo(a), b);
	history.undo(b);
	history.push(a);
	assert.equal(history.redo(b), null);
	history.reset();
	assert.equal(history.undo(b), null);
});

test("textbox exposes accessibility, placeholder, global-drop markers and requested sizing", () => {
	const html = renderToStaticMarkup(<PathInput value="" onValueChange={() => {}} placeholder="Ask" aria-label="Message" defaultDropTarget className="min-h-24 max-h-64" />);
	for (const pattern of [/role="textbox"/, /aria-multiline="true"/, /aria-label="Message"/, /data-file-path-input=""/, /data-file-path-default=""/, /data-placeholder="Ask"/, /min-h-24 max-h-64/]) assert.match(html, pattern);
});

test("SSR preserves the full escaped initial draft without waiting for client effects", () => {
	const draft = "  Restored <reasoning> & notes\n`/course/full notes.pdf`\n ";
	const html = renderToStaticMarkup(<PathInput value={draft} onValueChange={() => assert.fail("SSR cannot emit changes")} placeholder="Reasoning" />);
	const { document } = parseHTML(`<html><body>${html}</body></html>`);
	const field = document.querySelector('[data-file-path-input]')!;
	assert.equal(field.textContent, draft);
	assert.equal(field.getAttribute("contenteditable") ?? field.getAttribute("contentEditable"), "true");
	assert.equal(field.getAttribute("data-empty"), "false");
	assert.equal(field.querySelector("reasoning"), null);
	assert.match(html, /&lt;reasoning&gt;/);
	const single = renderToStaticMarkup(<PathInput singleLine value={"one\r\ntwo"} onValueChange={() => {}} />);
	assert.equal(parseHTML(`<html><body>${single}</body></html>`).document.body.textContent, "onetwo");
});

test("textbox accessible name falls back to placeholder and preserves explicit aria-label", () => {
	const fallback = renderToStaticMarkup(<PathInput value="" onValueChange={() => {}} placeholder="Your reasoning" />);
	assert.match(fallback, /aria-label="Your reasoning"/);
	const explicit = renderToStaticMarkup(<PathInput value="" onValueChange={() => {}} placeholder="Your reasoning" aria-label="Custom answer" />);
	assert.match(explicit, /aria-label="Custom answer"/);
	assert.doesNotMatch(explicit, /aria-label="Your reasoning"/);
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/** linkedom has no Selection/default editing actions. The shim tests our offset
 * contract, NOT browser caret navigation or the native IME implementation. */
async function fixture(initial: string, singleLine = false, fileInsertion = true) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div><button id='elsewhere'></button></body></html>");
	let active: Element = doc.body;
	// Like a browser: focus falls back to the body when the focused element is removed.
	Object.defineProperty(doc, "activeElement", { get: () => active.isConnected ? active : doc.body });
	const selection = {
		anchorNode: null as Node | null, anchorOffset: 0, focusNode: null as Node | null, focusOffset: 0,
		writes: 0,
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			this.writes++;
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	win.HTMLElement.prototype.focus = function () { active = this; };
	Object.assign(win, { getComputedStyle: () => ({ overflowY: "visible" }), mathVirtualKeyboard: { layouts: [], boundingRect: { height: 0 }, addEventListener() {}, show() {}, hide() {} } });
	// MathLive cannot load under linkedom; a test that needs a working field calls fakeMathLive().
	setMathLiveLoader(() => Promise.reject(new Error("MathLive does not load under linkedom")));
	const restoreGlobals = installGlobals({ React, window: win, document: doc, HTMLElement: win.HTMLElement, Element: win.Element, Event: win.Event, CustomEvent: win.CustomEvent, requestAnimationFrame: (run: () => void) => run(), IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const reactRoot = createRoot(doc.getElementById("root")!);
	const ref = React.createRef<HTMLDivElement>();
	let value = initial;
	const writes: string[] = [];
	let keys = 0;
	function draw() {
		reactRoot.render(<PathInput ref={ref} singleLine={singleLine} fileInsertion={fileInsertion} value={value} onValueChange={(next) => { writes.push(next); value = next; draw(); }} onKeyDown={() => { keys++; }} />);
	}
	await act(async () => { draw(); });
	cleanup = async () => {
		await act(async () => { reactRoot.unmount(); });
		// A folding math keyboard removes itself on a timer that still needs these globals.
		if (doc.querySelector(".lh-math-keyboard")) await new Promise((resolve) => setTimeout(resolve, 300));
		restoreGlobals();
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
	return {
		root, doc, select, event, writes, selection,
		get value() { return value; }, get keys() { return keys; },
		async external(next: string) { await act(async () => { value = next; draw(); }); },
		async nativeText(next: string, inputType = "insertText") {
			await event("beforeinput", { inputType, isComposing: false });
			root.replaceChildren(doc.createTextNode(next));
			select(next.length);
			await event("input", { inputType });
		},
	};
}

test("plain native edits retain the text node and browser selection without a selection write", async () => {
	const f = await fixture(" ");
	const text = f.root.firstChild as Text;
	f.select(1);
	await f.event("beforeinput", { inputType: "insertText", isComposing: false });
	text.data = "Grüße";
	Object.assign(f.selection, { anchorNode: text, anchorOffset: 5, focusNode: text, focusOffset: 2 });
	const selectionWrites = f.selection.writes;
	await f.event("input", { inputType: "insertText" });
	assert.ok(f.root.firstChild === text, "the browser text node survives normal typing");
	assert.equal(f.selection.writes, selectionWrites);
	assert.deepEqual(readPathSelection(f.root), { anchor: 5, focus: 2 });
	assert.equal(f.root.dataset.empty, "false");
	assert.deepEqual(f.writes, ["Grüße"]);

	await f.event("beforeinput", { inputType: "deleteContentBackward", isComposing: false });
	f.root.replaceChildren(f.doc.createElement("br"));
	Object.assign(f.selection, { anchorNode: f.root, anchorOffset: 0, focusNode: f.root, focusOffset: 0 });
	await f.event("input", { inputType: "deleteContentBackward" });
	assert.equal(readPathInput(f.root), "");
	assert.equal(f.root.querySelector("br"), null, "the browser placeholder was normalized");
	assert.equal(f.root.dataset.empty, "true");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "Grüße");
	assert.deepEqual(readPathSelection(f.root), { anchor: 5, focus: 2 });
});

test("native text edits beside an existing chip retain its host and move its source range", async () => {
	const f = await fixture("a `/notes.pdf` z");
	const host = f.root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}]`)!;
	const text = f.root.firstChild as Text;
	f.select(1);
	await f.event("beforeinput", { inputType: "insertText", isComposing: false });
	text.data = "ab ";
	Object.assign(f.selection, { anchorNode: text, anchorOffset: 2, focusNode: text, focusOffset: 2 });
	const selectionWrites = f.selection.writes;
	await f.event("input", { inputType: "insertText" });
	assert.ok(f.root.firstChild === text, "ordinary text was not repainted");
	assert.ok(f.root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}]`) === host, "the existing chip was not replaced");
	assert.equal(f.selection.writes, selectionWrites);
	assert.deepEqual(f.writes, ["ab `/notes.pdf` z"]);
	assert.deepEqual(readPathSelection(f.root), { anchor: 2, focus: 2 });

	const root = editor();
	const chips = renderPathInput(root, "a `/notes.pdf` z");
	(root.firstChild as Text).data = "ab ";
	const updated = readNativePathInputChips(root, "ab `/notes.pdf` z", chips);
	assert.ok(updated?.[0]?.host === chips[0]?.host);
	assert.deepEqual([updated?.[0]?.token.start, updated?.[0]?.token.end], [3, 15]);
});

test("native text still materializes completed chips and normalizes a browser paragraph", async () => {
	const f = await fixture("See `/notes.pdf");
	f.select(f.value.length);
	await f.nativeText(f.value + "`");
	assert.equal(f.root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}]`)?.getAttribute(PATH_SOURCE_ATTRIBUTE), "`/notes.pdf`");
	assert.equal(f.value, "See `/notes.pdf`");
	await f.event("beforeinput", { inputType: "insertText", isComposing: false });
	const paragraph = f.doc.createElement("div");
	paragraph.textContent = "replacement";
	f.root.replaceChildren(paragraph);
	f.select("replacement".length);
	await f.event("input", { inputType: "insertText" });
	assert.equal(f.value, "replacement");
	assert.equal(f.root.firstChild?.nodeType, 3);
	assert.equal(f.root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}]`), null);
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

/** Mounts the open equation's (fake) field, as MathLive does once it has loaded. */
async function openField(f: { root: HTMLElement; doc: Document }) {
	await settle();
	const field = f.root.querySelector(".lh-math-field > *") as HTMLElement;
	if (!field) throw new Error("expected field under .lh-math-field");
	await act(async () => { field.dispatchEvent(new f.doc.defaultView!.Event("mount")); });
	return field;
}

async function edit(field: HTMLElement, latex: string) {
	(field as any).value = latex;
	await act(async () => { field.dispatchEvent(new field.ownerDocument.defaultView!.Event("input", { bubbles: true })); });
}

async function key(field: HTMLElement, init: Record<string, unknown>) {
	const event = Object.assign(new field.ownerDocument.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), init);
	await act(async () => { field.dispatchEvent(event); });
	return event;
}

test("native typing, token insertion/deletion and undo/redo share one history", async () => {
	const f = await fixture("a");
	f.select(1);
	await f.nativeText("ab");
	await f.event(INSERT_FILE_PATHS_EVENT, { detail: ["/notes.pdf"] });
	assert.equal(f.value, "ab `/notes.pdf`");
	assert.match(f.root.textContent!, /notes.pdf/);
	await f.event("keydown", { key: "Backspace" });
	assert.equal(f.value, "ab ");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "ab `/notes.pdf`");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "ab");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "a");
	await f.event("beforeinput", { inputType: "historyRedo" });
	assert.equal(f.value, "ab");
});

test("the focused composer offers Mod+Y to chat and keeps redo available", async () => {
	const f = await fixture("");
	await f.nativeText("draft");
	await f.event("keydown", { key: "z", ctrlKey: true });
	let toggles = 0;
	const claimWhy = (event: Event) => { toggles++; event.preventDefault(); };
	window.addEventListener("lh:kbd-toggle-why", claimWhy);
	try {
		for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
			const key = await f.event("keydown", { key: "y", ...mod });
			assert.equal(key.defaultPrevented, true);
			assert.equal(f.value, "");
		}
		assert.equal(toggles, 2);
		await f.event("keydown", { key: "Z", ctrlKey: true, shiftKey: true });
		assert.equal(f.value, "draft");
	} finally {
		window.removeEventListener("lh:kbd-toggle-why", claimWhy);
	}
	await f.event("keydown", { key: "z", ctrlKey: true });
	await f.event("keydown", { key: "y", ctrlKey: true });
	assert.equal(f.value, "draft", "outside an active chat Mod+Y keeps editor redo");
});

test("Cmd+Backspace delegates line extent to beforeinput instead of deleting just the final chip", async () => {
	const source = "Explain `/tmp/notes.pdf`";
	const f = await fixture(source);
	f.select(source.length);
	const key = await f.event("keydown", { key: "Backspace", metaKey: true });
	assert.equal(key.defaultPrevented, false);
	assert.equal(f.value, source);
	const deletion = await f.event("beforeinput", {
		inputType: "deleteSoftLineBackward",
		getTargetRanges: () => [{ startContainer: f.root.firstChild!, startOffset: 0, endContainer: f.root, endOffset: f.root.childNodes.length }],
	});
	assert.equal(deletion.defaultPrevented, true);
	assert.equal(f.value, "");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, source);
	assert.deepEqual(readPathSelection(f.root), { anchor: source.length, focus: source.length });
});

test("native word and soft/hard line deletion ranges retain mixed text/chip extents in both directions", async () => {
	const source = "keep old `/tmp/notes.pdf` tail\nnext";
	const f = await fixture(source);
	const lineEnd = source.indexOf("\n");
	const chipEnd = source.indexOf(" tail");
	const cases = [
		["deleteWordBackward", 5, lineEnd], ["deleteWordForward", 5, chipEnd],
		["deleteSoftLineBackward", 0, lineEnd], ["deleteSoftLineForward", 5, lineEnd],
		["deleteHardLineBackward", 0, chipEnd], ["deleteHardLineForward", 5, lineEnd],
	] as const;
	for (const [inputType, start, end] of cases) {
		await f.external(source);
		const backward = inputType.endsWith("Backward");
		f.select(backward ? end : start);
		const key = await f.event("keydown", { key: backward ? "Backspace" : "Delete", ctrlKey: true });
		assert.equal(key.defaultPrevented, false, inputType);
		assert.equal(f.value, source);
		const a = pathInputPoint(f.root, start);
		const b = pathInputPoint(f.root, end);
		const deletion = await f.event("beforeinput", {
			inputType,
			getTargetRanges: () => [{ startContainer: a.node, startOffset: a.offset, endContainer: b.node, endOffset: b.offset }],
		});
		assert.equal(deletion.defaultPrevented, true, inputType);
		assert.equal(f.value, source.slice(0, start) + source.slice(end), inputType);
		assert.deepEqual(readPathSelection(f.root), { anchor: start, focus: start });
	}
});

test("deleteEntireSoftLine honors the browser extent and never substitutes a chip when ranges are absent", async () => {
	const source = "before\nExplain `/tmp/notes.pdf` tail\nafter";
	const f = await fixture(source);
	const start = source.indexOf("Explain");
	const end = source.indexOf("\nafter");
	f.select(source.indexOf("`")); // Adjacent to a chip, but not a chip-only command.
	for (const getTargetRanges of [undefined, () => []]) {
		const missing = await f.event("beforeinput", { inputType: "deleteEntireSoftLine", getTargetRanges });
		assert.equal(missing.defaultPrevented, false);
		assert.equal(f.value, source);
	}
	const a = pathInputPoint(f.root, start);
	const b = pathInputPoint(f.root, end);
	const deletion = await f.event("beforeinput", {
		inputType: "deleteEntireSoftLine",
		getTargetRanges: () => [{ startContainer: a.node, startOffset: a.offset, endContainer: b.node, endOffset: b.offset }],
	});
	assert.equal(deletion.defaultPrevented, true);
	assert.equal(f.value, "before\n\nafter");
	assert.deepEqual(readPathSelection(f.root), { anchor: start, focus: start });
});

test("browser target ranges that intersect a visual chip interior expand the complete source atomically", async () => {
	const source = "keep old `/tmp/notes.pdf` tail";
	const f = await fixture(source);
	f.select(5);
	const label = f.root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}] [role=img] span`)!.firstChild!;
	const start = pathInputPoint(f.root, 5);
	const target = { startContainer: start.node, startOffset: start.offset, endContainer: label, endOffset: 2 };
	const mapped = pathInputStaticRange(f.root, target)!;
	assert.ok(mapped.focus > source.indexOf("`"));
	assert.ok(mapped.focus < source.lastIndexOf("`") + 1);
	await f.event("beforeinput", { inputType: "deleteWordForward", getTargetRanges: () => [target] });
	assert.equal(f.value, "keep  tail");
	assert.equal(f.root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}]`), null);
});

test("missing or invalid word/line target ranges defer to native editing and preserve owned undo", async () => {
	const source = "Explain `/tmp/notes.pdf`";
	const f = await fixture(source);
	f.select(source.length);
	for (const modifier of ["metaKey", "ctrlKey", "altKey"]) {
		for (const key of ["Backspace", "Delete"]) {
			const event = await f.event("keydown", { key, [modifier]: true });
			assert.equal(event.defaultPrevented, false);
			assert.equal(f.value, source);
		}
	}
	for (const inputType of ["deleteWordBackward", "deleteWordForward", "deleteSoftLineBackward", "deleteSoftLineForward", "deleteHardLineBackward", "deleteHardLineForward"]) {
		for (const getTargetRanges of [undefined, () => []]) {
			const beforeInput = await f.event("beforeinput", { inputType, getTargetRanges });
			assert.equal(beforeInput.defaultPrevented, false, `${inputType} must not fall through to adjacent-chip deletion`);
			assert.equal(f.value, source);
		}
	}
	const valid = { startContainer: f.root, startOffset: 0, endContainer: f.root, endOffset: f.root.childNodes.length };
	for (const getTargetRanges of [
		undefined, () => [], () => [{ ...valid, startContainer: f.doc.body }],
		() => [{ ...valid, startOffset: -1 }], () => [{ ...valid, endOffset: 999 }],
		() => [{ ...valid, endOffset: 0 }], () => [valid, valid], () => { throw new Error("not available"); },
	]) {
		const beforeInput = await f.event("beforeinput", { inputType: "deleteWordBackward", getTargetRanges });
		assert.equal(beforeInput.defaultPrevented, false);
		assert.equal(f.value, source);
	}
	// With no usable target ranges the browser edits the DOM, then input projects it.
	await f.nativeText("", "deleteHardLineBackward");
	assert.equal(f.value, "");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, source);
});

test("ordinary backward/forward chip deletion and selected ranges retain their existing behavior", async () => {
	const source = "a `/tmp/notes.pdf` b";
	const f = await fixture(source);
	f.select(source.length - 2);
	const backspace = await f.event("keydown", { key: "Backspace" });
	assert.equal(backspace.defaultPrevented, true);
	assert.equal(f.value, "a  b");
	await f.external(source);
	f.select(2);
	const forward = await f.event("keydown", { key: "Delete" });
	assert.equal(forward.defaultPrevented, true);
	assert.equal(f.value, "a  b");
	await f.external(source);
	f.select(source.length, 0);
	const selected = await f.event("keydown", { key: "Backspace" });
	assert.equal(selected.defaultPrevented, true);
	assert.equal(f.value, "");
});

test("immutable SSR fallback never stomps native edits, controlled updates, chips or reset", async () => {
	const initial = "Restored draft `/course/original.pdf`";
	const f = await fixture(initial);
	assert.equal(readPathInput(f.root), initial);
	assert.equal(f.root.querySelectorAll(`[${PATH_SOURCE_ATTRIBUTE}]`).length, 1);
	f.select(initial.length);
	await f.nativeText("New typed draft");
	assert.equal(readPathInput(f.root), "New typed draft");
	assert.equal(f.root.textContent, "New typed draft");
	await f.external("Controlled `/course/replaced.pdf`");
	assert.equal(readPathInput(f.root), "Controlled `/course/replaced.pdf`");
	assert.equal(f.root.querySelectorAll(`[${PATH_SOURCE_ATTRIBUTE}]`).length, 1);
	assert.doesNotMatch(f.root.textContent!, /Restored draft/);
	await f.external("");
	await f.external(""); // Re-render again with the same initial fallback child prop.
	assert.equal(readPathInput(f.root), "");
	assert.equal(f.root.textContent, "");
	assert.equal(f.root.dataset.empty, "true");
});

test("external dictation append/reset and drop at an unfocused saved selection", async () => {
	const f = await fixture("one two");
	f.select(3);
	f.doc.getElementById("elsewhere")!.focus();
	await f.event(INSERT_FILE_PATHS_EVENT, { detail: ["/notes one.pdf"] });
	assert.equal(f.value, "one `/notes one.pdf` two");
	assert.equal(f.doc.activeElement, f.root);
	assert.equal(f.keys, 0, "staging must not submit");
	f.select(f.value.length);
	await f.external(`${f.value}\nspoken words`);
	assert.equal(readPathInput(f.root), f.value);
	await f.event("keydown", { key: "z", ctrlKey: true });
	assert.equal(f.value, "one `/notes one.pdf` two");
	await f.external("");
	assert.equal(readPathInput(f.root), "");
	await f.event("keydown", { key: "z", ctrlKey: true });
	assert.equal(f.value, "");
});

test("unfocused dictation appends wait for focus, then place the caret at the end", async () => {
	const f = await fixture("one two  ");
	f.select(3);
	const elsewhere = f.doc.getElementById("elsewhere")!;
	elsewhere.focus();
	const selectionWrites = f.selection.writes;
	await f.external("one two spoken");
	await f.external("one two spoken again");
	assert.equal(f.doc.activeElement, elsewhere, "question dictation must not steal focus");
	assert.equal(f.selection.writes, selectionWrites);
	f.root.focus();
	// Native Tab/programmatic focus may initially put the selection at zero.
	restorePathSelection(f.root, { anchor: 0, focus: 0 });
	await f.event("focus");
	assert.deepEqual(readPathSelection(f.root), { anchor: f.value.length, focus: f.value.length });
	await f.event("keydown", { key: "z", ctrlKey: true });
	assert.equal(f.value, "one two spoken");
	await f.event("keydown", { key: "z", ctrlKey: true });
	assert.equal(f.value, "one two  ");
});

test("first dictation into an empty field moves the caret only on the next keyboard focus", async () => {
	const f = await fixture("");
	const elsewhere = f.doc.getElementById("elsewhere")!;
	elsewhere.focus();
	const selectionWrites = f.selection.writes;
	await f.external("dictated phrase");
	assert.equal(f.doc.activeElement, elsewhere);
	assert.equal(f.selection.writes, selectionWrites);
	f.root.focus();
	restorePathSelection(f.root, { anchor: 0, focus: 0 });
	await f.event("focus");
	assert.deepEqual(readPathSelection(f.root), { anchor: f.value.length, focus: f.value.length });

	// Subsequent focus without another append leaves the browser's caret alone.
	f.select(4);
	elsewhere.focus();
	f.root.focus();
	restorePathSelection(f.root, { anchor: 2, focus: 2 });
	await f.event("focus");
	assert.deepEqual(readPathSelection(f.root), { anchor: 2, focus: 2 });
});

test("ordinary controlled prefix changes preserve selection behavior and undo history", async () => {
	const f = await fixture("draft");
	f.select(3, 1);
	await f.external("drafted");
	assert.deepEqual(readPathSelection(f.root), { anchor: 3, focus: 1 });
	const elsewhere = f.doc.getElementById("elsewhere")!;
	elsewhere.focus();
	const selectionWrites = f.selection.writes;
	await f.external("draftedly");
	assert.equal(f.doc.activeElement, elsewhere);
	assert.equal(f.selection.writes, selectionWrites);
	f.root.focus();
	restorePathSelection(f.root, { anchor: 1, focus: 1 });
	await f.event("focus");
	assert.deepEqual(readPathSelection(f.root), { anchor: 1, focus: 1 }, "a prefix alone is not enough to imply dictation");
	await f.event("keydown", { key: "z", ctrlKey: true });
	assert.equal(f.value, "drafted");
	assert.deepEqual(readPathSelection(f.root), { anchor: 3, focus: 1 });
	await f.event("keydown", { key: "z", ctrlKey: true });
	assert.equal(f.value, "draft");
	assert.deepEqual(readPathSelection(f.root), { anchor: 3, focus: 1 });
});

test("mouse caret placement and controlled resets do not inherit an old dictation caret", async () => {
	const f = await fixture("one two");
	const elsewhere = f.doc.getElementById("elsewhere")!;
	f.select(3);
	elsewhere.focus();
	await f.external("one two spoken");
	await f.event("pointerdown");
	f.root.focus();
	restorePathSelection(f.root, { anchor: 1, focus: 1 });
	await f.event("focus");
	assert.deepEqual(readPathSelection(f.root), { anchor: 1, focus: 1 });
	elsewhere.focus();
	await f.external("one two spoken again");
	await f.external("Another draft");
	f.root.focus();
	restorePathSelection(f.root, { anchor: 0, focus: 0 });
	await f.event("focus");
	assert.deepEqual(readPathSelection(f.root), { anchor: 0, focus: 0 });
});

test("plaintext paste ignores HTML and copy/cut use full token source in either direction", async () => {
	const source = "read `/deep/course/notes.pdf` now";
	const f = await fixture(source);
	f.select(source.length - 4, 5);
	const clipboard = new Map<string, string>();
	const clipboardData = { setData: (type: string, text: string) => clipboard.set(type, text), getData: (type: string) => type === "text/plain" ? "<img src=x onerror=alert(1)>\n中" : "<b>unsafe HTML</b>" };
	await f.event("copy", { clipboardData });
	assert.equal(clipboard.get("text/plain"), "`/deep/course/notes.pdf`");
	await f.event("cut", { clipboardData });
	assert.equal(f.value, "read  now");
	f.select(5);
	await f.event("paste", { clipboardData });
	assert.equal(f.value, "read <img src=x onerror=alert(1)>\n中 now");
	assert.equal(f.root.querySelector("img"), null);
	assert.equal(readPathInput(f.root), f.value);
});

test("image/file-only paste prevents native insertion without deleting selected text or chips", async () => {
	const source = "plain `/course/notes.pdf` end";
	const f = await fixture(source);
	const clipboardData = { types: ["Files", "image/png"], getData: () => "" };
	for (const [anchor, focus] of [[0, 5], [6, source.length - 4]]) {
		f.select(anchor!, focus!);
		const paste = await f.event("paste", { clipboardData });
		assert.equal(paste.defaultPrevented, true);
		assert.equal(f.value, source);
		assert.equal(readPathInput(f.root), source);
	}
	assert.deepEqual(f.writes, []);
	assert.equal(f.root.querySelectorAll(`[${PATH_SOURCE_ATTRIBUTE}]`).length, 1);
});

test("empty clipboard text stays a no-op before, during and after IME with a chip selected", async () => {
	const source = "a `/course/notes.pdf` z";
	const f = await fixture(source);
	f.select(2, source.length - 2);
	const clipboardData = { getData: () => "", types: ["text/html"] };
	await f.event("paste", { clipboardData });
	await f.event("compositionstart");
	const during = await f.event("paste", { clipboardData });
	assert.equal(during.defaultPrevented, true);
	assert.equal(readPathInput(f.root), source);
	await f.event("compositionend");
	assert.equal(readPathInput(f.root), source, "no empty pending paste can remove the selected chip");
	await f.event("paste", { clipboardData });
	assert.equal(f.value, source);
	assert.deepEqual(f.writes, []);
});

test("Shift+Delete delegates to cut, preserving full-source clipboard and deleting only once", async () => {
	const f = await fixture("plain`/next.pdf`");
	for (const [source, selected] of [["plain`/next.pdf`", "plain"], ["`/course/notes.pdf` `/next.pdf`", "`/course/notes.pdf` "]] as const) {
		await f.external(source);
		f.select(0, selected.length);
		const key = await f.event("keydown", { key: "Delete", shiftKey: true });
		assert.equal(key.defaultPrevented, false, "native Cut shortcut must reach the browser");
		assert.equal(f.value, source, "keydown alone must not delete the selection");
		let copied = "";
		const cut = await f.event("cut", { clipboardData: { setData: (type: string, value: string) => { assert.equal(type, "text/plain"); copied = value; } } });
		assert.equal(cut.defaultPrevented, true);
		assert.equal(copied, selected);
		assert.equal(f.value, "`/next.pdf`");
		const beforeInput = await f.event("beforeinput", { inputType: "deleteByCut" });
		assert.equal(beforeInput.defaultPrevented, true);
		assert.equal(f.value, "`/next.pdf`", "a trailing deleteByCut must not delete the neighboring chip");
	}
});

test("copying even a partial visual chip label copies its complete source", async () => {
	const f = await fixture("read `/deep/course/notes.pdf` now");
	const label = f.root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}] [role=img] span`)!.firstChild!;
	f.selection.setBaseAndExtent(label, 1, label, 3);
	f.doc.dispatchEvent(new window.Event("selectionchange"));
	let copied = "";
	await f.event("copy", { clipboardData: { setData: (_type: string, value: string) => { copied = value; } } });
	assert.equal(copied, "`/deep/course/notes.pdf`");
});

test("composition keeps native DOM untouched, emits once, and suppresses consumer Enter", async () => {
	const f = await fixture("hello ");
	f.select(6);
	await f.event("compositionstart");
	f.root.replaceChildren(f.doc.createTextNode("hello 中"));
	f.select(7);
	await f.event("input", { isComposing: true });
	await f.event("keydown", { key: "Enter", keyCode: 229, isComposing: true });
	assert.equal(f.writes.length, 0);
	assert.equal(f.keys, 0);
	assert.equal(readPathInput(f.root), "hello 中");
	await f.event("compositionend");
	assert.deepEqual(f.writes, ["hello 中"]);
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "hello ");
});

test("Enter inserts a literal newline and range deletion spans text and complete chips", async () => {
	const f = await fixture("a `/one.pdf` b");
	f.select(f.value.length);
	await f.event("beforeinput", { inputType: "insertParagraph" });
	assert.equal(f.value, "a `/one.pdf` b\n");
	f.select(1, f.value.length - 1);
	await f.event("keydown", { key: "Delete" });
	assert.equal(f.value, "a\n");
	assert.equal(readPathInput(f.root), "a\n");
});

test("multiple trailing newlines preserve selection and survive native Backspace plus undo/redo", async () => {
	const f = await fixture("one\n\n");
	f.select(f.value.length, 1);
	assert.deepEqual(readPathSelection(f.root), { anchor: 5, focus: 1 });
	f.select(f.value.length);
	assert.equal(f.selection.focusNode, f.root);
	assert.equal(f.root.lastElementChild?.hasAttribute(PATH_CARET_ATTRIBUTE), true);
	// linkedom has no default Backspace action; model the native text deletion.
	await f.nativeText("one\n", "deleteContentBackward");
	assert.equal(f.value, "one\n");
	assert.equal(readPathInput(f.root), f.value);
	assert.equal(f.root.querySelectorAll(`[${PATH_CARET_ATTRIBUTE}]`).length, 1);
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "one\n\n");
	assert.deepEqual(readPathSelection(f.root), { anchor: 5, focus: 5 });
	assert.equal(f.root.querySelectorAll(`[${PATH_CARET_ATTRIBUTE}]`).length, 1);
	await f.event("keydown", { key: "z", metaKey: true, shiftKey: true });
	assert.equal(f.value, "one\n");
	assert.deepEqual(readPathSelection(f.root), { anchor: 4, focus: 4 });
	await f.external("");
	assert.equal(f.root.dataset.empty, "true");
	assert.equal(f.root.querySelector(`[${PATH_CARET_ATTRIBUTE}]`), null);
});

test("single-line mode never adds a trailing newline caret placeholder", async () => {
	const f = await fixture("one\n\n", true);
	assert.equal(readPathInput(f.root), "one");
	assert.equal(f.root.querySelector(`[${PATH_CARET_ATTRIBUTE}]`), null);
});

test("paste during IME stays plaintext and is deferred until composition finishes", async () => {
	const f = await fixture("");
	f.select(0);
	await f.event("compositionstart");
	f.root.replaceChildren(f.doc.createTextNode("中"));
	f.select(1);
	await f.event("input", { isComposing: true });
	assert.equal(f.root.dataset.empty, "false", "placeholder hides without normalizing the composing DOM");
	const paste = await f.event("paste", { clipboardData: { getData: () => "<b>plain</b>" } });
	assert.equal(paste.defaultPrevented, true);
	assert.equal(readPathInput(f.root), "中");
	assert.equal(f.writes.length, 0);
	await f.event("compositionend");
	assert.equal(f.value, "中<b>plain</b>");
	assert.equal(f.root.querySelector("b"), null);
});

test("single-line normalization strips only CR/LF and remaps directional UTF-16 selections", () => {
	const source = "🙂\r\n中\t x\ny\r";
	assert.equal(normalizePathInputValue(source, false), source);
	assert.equal(normalizePathInputValue(source, true), "🙂中\t xy");
	assert.deepEqual(normalizePathEdit({ value: source, selection: { anchor: source.length, focus: 4 } }, true), {
		value: "🙂中\t xy", selection: { anchor: 7, focus: 2 },
	});
});

test("single-line mode exposes native input accessibility and horizontal, nonwrapping layout", () => {
	const html = renderToStaticMarkup(<PathInput value="" onValueChange={() => {}} singleLine className="h-8" />);
	assert.match(html, /aria-multiline="false"/);
	assert.match(html, /whitespace-pre /);
	assert.match(html, /overflow-x-auto/);
	assert.match(html, /overflow-y-hidden/);
	assert.doesNotMatch(html, /whitespace-pre-wrap/);
	assert.match(html, /h-8/);
});

test("single-line initial/external assignment sanitizes silently; native edits and paste emit sanitized values", async () => {
	const f = await fixture("one\r\ntwo\n", true);
	assert.equal(readPathInput(f.root), "onetwo");
	assert.deepEqual(f.writes, []);
	await f.external("hello\r\nworld");
	assert.equal(readPathInput(f.root), "helloworld");
	assert.deepEqual(f.writes, []);
	f.select(10);
	await f.nativeText("ab\r\nc");
	assert.equal(f.value, "abc");
	assert.equal(readPathInput(f.root), "abc");
	assert.equal(pathInputOffset(f.root, f.selection.focusNode!, f.selection.focusOffset), 3);
	await f.event("paste", { clipboardData: { getData: () => "x\r\n y\n" } });
	assert.equal(f.value, "abcx y");
	assert.deepEqual(f.writes, ["abc", "abcx y"]);
});

test("single-line Enter reaches its consumer but cannot insert a newline", async () => {
	const f = await fixture("answer", true);
	f.select(6);
	await f.event("keydown", { key: "Enter", shiftKey: true });
	assert.equal(f.keys, 1);
	const paragraph = await f.event("beforeinput", { inputType: "insertParagraph" });
	const lineBreak = await f.event("beforeinput", { inputType: "insertLineBreak" });
	assert.equal(paragraph.defaultPrevented, true);
	assert.equal(lineBreak.defaultPrevented, true);
	assert.equal(f.value, "answer");
	assert.deepEqual(f.writes, []);
	await f.event(INSERT_FILE_PATHS_EVENT, { detail: ["/course/notes.pdf"] });
	assert.equal(f.value, "answer `/course/notes.pdf`");
});

test("single-line IME sanitizes after completion, and queued external assignments do not synthesize changes", async () => {
	const f = await fixture("a", true);
	f.select(1);
	await f.event("compositionstart");
	f.root.replaceChildren(f.doc.createTextNode("a中\r\n文"));
	f.select(5);
	await f.event("input", { isComposing: true });
	assert.deepEqual(f.writes, []);
	await f.event("compositionend");
	assert.equal(f.value, "a中文");
	assert.equal(readPathInput(f.root), "a中文");
	await f.event("compositionstart");
	await f.external("external\r\nvalue");
	assert.equal(readPathInput(f.root), "a中文", "assignment waits for native composition to finish");
	await f.event("compositionend");
	assert.equal(readPathInput(f.root), "externalvalue");
	assert.deepEqual(f.writes, ["a中文"]);
});

test("\\(…\\) equations are atomic chips: lossless DOM, whole-token delete and selection", () => {
	const root = editor();
	const value = `so \\(\\frac12\\) costs $5 and $6 ${quoteFilePath("/a.pdf")}`;
	const hosts = renderPathInput(root, value);
	assert.deepEqual(hosts.map(({ token }) => token.kind === "math" ? token.latex : token.kind === "path" ? token.path : null), ["\\frac12", "/a.pdf"]);
	assert.equal(hosts[0]!.token.start, 3);
	for (const { host } of hosts) host.textContent = "rendered";
	assert.equal(readPathInput(root), value);
	const end = 3 + "\\(\\frac12\\)".length;
	assert.deepEqual(adjacentPathRange(value, { anchor: end, focus: end }, "backward"), { anchor: 3, focus: end });
	assert.deepEqual(atomicPathRange(value, { anchor: 5, focus: end + 2 }), { start: 3, end: end + 2 });
});

test("equations are stored without MathLive's empty-slot markers or empty limits", () => {
	// An integral left with empty limits is indefinite; KaTeX cannot render \\placeholder.
	// Input is MathLive's "latex-expanded" output, which keeps \\placeholder.
	assert.equal(storableLatex("\\int_{\\placeholder{}}^{\\placeholder{}}\\sqrt{3-\\sin^2x}\\mathrm{d}x"), "\\int\\sqrt{3-\\sin^2x}\\mathrm{d}x");
	assert.equal(storableLatex("\\sum_{n=1}^{\\placeholder[up]{}}a_n"), "\\sum_{n=1}a_n");
	assert.equal(storableLatex("\\frac{\\placeholder{}}{2}"), "\\frac{}{2}");
	// Removing a slot must not glue a command to the letters after it (\\int + xdx ≠ \\intxdx).
	assert.equal(storableLatex("\\int_{\\placeholder{}}^{\\placeholder{}}xdx"), "\\int xdx");
	assert.equal(storableLatex("\\alpha\\placeholder{}x"), "\\alpha x");
	assert.equal(editableLatex(storableLatex("\\int_{\\placeholder{}}^{\\placeholder{}}xdx")), "\\int_{\\placeholder{}}^{\\placeholder{}} xdx");
	assert.equal(storableLatex("\\{\\}_\\{"), "\\{\\}_\\{");
	// A subscript left empty when an operator stepped out of it (p_= → p=).
	assert.equal(storableLatex("p_{}=0.7"), "p=0.7");
});

test("reopened integrals, sums and products get their empty limit boxes back", () => {
	const empty = "_{\\placeholder{}}^{\\placeholder{}}";
	assert.equal(editableLatex("\\int\\sqrt{x}\\mathrm{d}x"), `\\int${empty}\\sqrt{x}\\mathrm{d}x`);
	assert.equal(editableLatex("\\sum a+\\prod b"), `\\sum${empty} a+\\prod${empty} b`);
	// Existing limits, spaced/\limits forms, and longer or escaped commands are left alone.
	for (const latex of ["\\int_0^1x", "\\sum^{n}a", "\\intop x", "\\iint f", "\\int _0^1 x", "\\sum\\limits_{i=1}^n a_i", "\\int\\nolimits_0^1 x", "\\\\int"]) assert.equal(editableLatex(latex), latex);
	for (const latex of ["\\int\\sqrt{x}\\mathrm{d}x", "\\sum a+\\prod b"]) assert.equal(storableLatex(editableLatex(latex)), latex);
});

test("ArrowUp/Down cross between an atom's subscript and superscript, like the limits of an integral", () => {
	// Minimal stand-in for MathLive's atom tree: branches start with a "first" atom.
	type FakeAtom = { parent?: FakeAtom; parentBranch?: string; branches: Record<string, FakeAtom[]>; createBranch(name: string): FakeAtom[] };
	const atom = (parent?: FakeAtom, parentBranch?: string, first = false): FakeAtom => {
		const made: FakeAtom = {
			parent, parentBranch, branches: {},
			createBranch: (name) => (made.branches[name] ??= [atom(made, name, true)]),
		};
		if (parent && parentBranch && !first) parent.createBranch(parentBranch).push(made);
		return made;
	};
	const integral = atom(atom());
	const lower = atom(integral, "subscript");
	const upper = atom(integral, "superscript");
	assert.equal(scriptTarget(lower, "upward"), upper);
	assert.equal(scriptTarget(upper, "downward"), lower);
	// The nearest script wins, through any nesting (x^2 inside the lower limit).
	const power = atom(atom(lower.parent, "subscript"), "superscript");
	assert.equal(scriptTarget(power, "upward"), upper);
	// A missing limit is created (the caret lands on its "first" atom), as MathLive does for \underset.
	const sum = atom(atom());
	const onlyLower = atom(sum, "subscript");
	assert.equal(scriptTarget(onlyLower, "upward"), sum.branches.superscript![0]);
	// Already on top, or not in a script: no target, so the caret leaves the equation.
	assert.equal(scriptTarget(upper, "upward"), undefined);
	assert.equal(scriptTarget(integral, "downward"), undefined);
});

test("MathLive's private model is used only while it has the expected shape", () => {
	const model = { at() {}, offsetOf() {}, setPositionHandlingPlaceholder() {} };
	assert.equal(mathModel({ _mathfield: { model } } as never), model);
	// A MathLive upgrade that renames or removes it falls back to MathLive's own keys.
	assert.equal(mathModel({} as never), undefined);
	assert.equal(mathModel({ _mathfield: { model: { at() {} } } } as never), undefined);
});

test("only the end of a variable subscript counts for stepping out of it", () => {
	const subsup = { type: "subsup" };
	assert.equal(atSubscriptEnd({ parent: subsup, parentBranch: "subscript", isLastSibling: true } as never), true);
	// Limits of \sum/\prod/\int/\lim stay in place so i=1 and a-1 work.
	assert.equal(atSubscriptEnd({ parent: { type: "extensible-symbol" }, parentBranch: "subscript", isLastSibling: true } as never), false);
	assert.equal(atSubscriptEnd({ parent: { type: "operator" }, parentBranch: "subscript", isLastSibling: true } as never), false);
	// In the middle of a subscript, in a superscript, or in the body: type in place.
	assert.equal(atSubscriptEnd({ parent: subsup, parentBranch: "subscript", isLastSibling: false } as never), false);
	assert.equal(atSubscriptEnd({ parent: subsup, parentBranch: "superscript", isLastSibling: true } as never), false);
	assert.equal(atSubscriptEnd({ parent: subsup, parentBranch: "body", isLastSibling: true } as never), false);
	assert.equal(atSubscriptEnd(undefined), false);
});

test("Mod+E toggles an equation on any keyboard layout, and only without extra modifiers", () => {
	const key = (init: Partial<KeyboardEvent>) => ({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;
	assert.equal(isMathToggle(key({ key: "e", code: "KeyE", metaKey: true })), true);
	assert.equal(isMathToggle(key({ key: "e", code: "KeyE", ctrlKey: true })), true);
	// Russian layout: the physical E key reports "у".
	assert.equal(isMathToggle(key({ key: "у", code: "KeyE", metaKey: true })), true);
	assert.equal(isMathToggle(key({ key: "E", code: "KeyE", metaKey: true, shiftKey: true })), false);
	assert.equal(isMathToggle(key({ key: "´", code: "KeyE", metaKey: true, altKey: true })), false);
	assert.equal(isMathToggle(key({ key: "e", code: "KeyE" })), false);
});

test("the Σ button's toggle event inserts an equation at the saved caret and reports it open", async () => {
	const f = await fixture("a b");
	const states: boolean[] = [];
	f.root.addEventListener(MATH_STATE_EVENT, (event) => states.push((event as CustomEvent<{ open: boolean }>).detail.open));
	f.select(1);
	f.doc.getElementById("elsewhere")!.focus(); // the button click took focus away
	await f.event(TOGGLE_MATH_EVENT);
	assert.equal(f.writes[0], "a\\(\\) b");
	assert.equal(states[0], true);
	assert.equal(f.keys, 0, "toggling must not submit");
	// MathLive cannot load here: the equation closes instead of leaving a dead field, the
	// empty equation leaves no trace, and the box keeps focus.
	await settle();
	assert.deepEqual(states, [true, false]);
	assert.equal(f.value, "a b");
	assert.equal(f.doc.activeElement, f.root);
});

test("the math keyboard unfolds in the typing box, above its anchor row, and lingers while it folds", () => {
	const { window: win, document: doc } = parseHTML(`<html><body>
		<div id="field"><div>YOUR THINKING</div><div id="input" data-path-input=""><span id="eq"></span></div></div>
		<div id="card"><form id="row" data-math-keyboard-anchor=""><div data-path-input=""><span id="eq2"></span></div></form></div>
	</body></html>`);
	const calls: string[] = [];
	const keyboard = { container: null as Element | null, show: () => calls.push("show"), hide: () => calls.push("hide") };
	const restoreGlobals = installGlobals({ document: doc, window: Object.assign(win, { mathVirtualKeyboard: keyboard, getComputedStyle: () => ({ overflowY: "visible" }) }), requestAnimationFrame: (run: () => void) => run() });
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		// Inner field: directly above the typing line, under the label.
		openKeyboard(doc.getElementById("eq")!);
		const slot = doc.getElementById("input")!.previousElementSibling as HTMLElement;
		assert.equal(slot.className, "lh-math-keyboard");
		assert.equal(keyboard.container, slot.firstElementChild);
		assert.equal(slot.dataset.open, "");
		// Leaving and re-entering an equation in the same box keeps the one keyboard.
		closeKeyboard();
		assert.equal(slot.dataset.open, undefined);
		openKeyboard(doc.getElementById("eq")!);
		mock.timers.tick(1000);
		assert.deepEqual(calls, ["show"]);
		assert.equal(slot.dataset.open, "");
		// Another box: the old keyboard goes at once; the new one sits above the anchor row.
		openKeyboard(doc.getElementById("eq2")!);
		assert.equal(slot.isConnected, false);
		const row = doc.getElementById("row")!;
		assert.equal(row.previousElementSibling?.className, "lh-math-keyboard");
		// A late unmount from the first box must not close the second box's keyboard.
		closeKeyboard(doc.getElementById("eq")!);
		mock.timers.tick(1000);
		assert.equal((row.previousElementSibling as HTMLElement | null)?.dataset.open, "");
		assert.deepEqual(calls, ["show", "hide", "show"]);
		// Closing folds first and removes the keyboard only after the transition.
		closeKeyboard(doc.getElementById("eq2")!);
		mock.timers.tick(199);
		assert.equal(row.previousElementSibling?.className, "lh-math-keyboard");
		mock.timers.tick(1);
		assert.equal(row.previousElementSibling, null);
		assert.deepEqual(calls, ["show", "hide", "show", "hide"]);
	} finally {
		mock.timers.reset();
		restoreGlobals();
	}
});

test("an open keyboard scrolls the dock just enough to show its typing line and Submit row", () => {
	const { document: doc, window: win } = parseHTML(`<html><body>
		<div id="dock" style="overflow-y: auto"><p>question</p><div id="box"><div id="slot"></div><div>typing line</div><div>Submit</div></div></div>
	</body></html>`);
	const dock = doc.getElementById("dock")!;
	const rect = (bottom: number) => () => ({ bottom }) as DOMRect;
	Object.assign(win, { getComputedStyle: (element: HTMLElement) => ({ overflowY: element.style.overflowY || "visible" }) });
	Object.defineProperties(dock, { scrollHeight: { value: 900 }, clientHeight: { value: 400 }, scrollTop: { value: 100, writable: true } });
	dock.getBoundingClientRect = rect(700);
	doc.getElementById("box")!.getBoundingClientRect = rect(760);
	revealBox(doc.getElementById("slot")!);
	assert.equal(dock.scrollTop, 160);
	// Already visible: nothing moves.
	doc.getElementById("box")!.getBoundingClientRect = rect(650);
	revealBox(doc.getElementById("slot")!);
	assert.equal(dock.scrollTop, 160);
});

test("clicking another equation while one is open closes the first and opens the clicked one", async () => {
	const f = await fixture("\\(x\\) and \\(y\\)");
	fakeMathLive();
	f.select(0);
	await f.event("keydown", { key: "ArrowRight" });
	await edit(await openField(f), "x+1");
	assert.equal(f.value, "\\(x+1\\) and \\(y\\)");
	await act(async () => { f.root.querySelector('[role="img"][aria-label="y"]')!.dispatchEvent(new f.doc.defaultView!.Event("mousedown", { bubbles: true, cancelable: true })); });
	const second = await openField(f);
	assert.ok(f.root.querySelector('[role="img"][aria-label="x+1"]'), "first chip shows its edit");
	await edit(second, "y2");
	assert.equal(f.value, "\\(x+1\\) and \\(y2\\)");
	await key(second, { key: "Enter" });
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "\\(x+1\\) and \\(y\\)");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "\\(x\\) and \\(y\\)");
});

test("clicking an equation while a new empty one is open removes the empty one and opens the clicked one", async () => {
	const f = await fixture("a \\(y\\)");
	fakeMathLive();
	f.select(1);
	await f.event("keydown", { key: "e", ctrlKey: true });
	await openField(f);
	assert.equal(f.value, "a\\(\\) \\(y\\)");
	await act(async () => { f.root.querySelector('[role="img"][aria-label="y"]')!.dispatchEvent(new f.doc.defaultView!.Event("mousedown", { bubbles: true, cancelable: true })); });
	await edit(await openField(f), "y2");
	assert.equal(f.value, "a \\(y2\\)");
});

test("an equation whose editor fails to load closes and gives the keyboard back", async () => {
	const f = await fixture("a");
	f.select(1);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	await settle();
	assert.equal(f.value, "a");
	assert.equal((await f.event("keydown", { key: "b" })).defaultPrevented, false);
});

test("an equation toggled inside a code span stays text and undoes in one step", async () => {
	const f = await fixture("`ab`");
	fakeMathLive();
	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	await settle();
	assert.equal(f.value, "`a\\(\\)b`");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "`ab`");
});

test("focus that left before the editor mounted stays where it went", async () => {
	const f = await fixture("\\(x\\)");
	fakeMathLive();
	f.select(0);
	await f.event("keydown", { key: "ArrowRight" });
	await settle();
	const field = f.root.querySelector(".lh-math-field > *")!;
	(f.doc.getElementById("elsewhere") as HTMLElement).focus();
	await act(async () => { field.dispatchEvent(new f.doc.defaultView!.Event("mount")); });
	assert.equal(f.doc.activeElement!.id, "elsewhere");
	assert.equal(f.root.querySelector(".lh-math-field"), null);
});

test("text typed in LaTeX mode is kept when the equation is left, by any exit", async () => {
	for (const leave of ["Enter", "Escape", "Mod+E", "Σ button", "click another equation", "click elsewhere", "keyboard ↵"] as const) {
		const f = await fixture("a  \\(y\\)");
		fakeMathLive();
		f.select(2);
		await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
		const field = await openField(f) as any;
		// \alpha typed after "\": MathLive holds it outside the value until it is committed.
		Object.assign(field, { mode: "latex", pending: "\\alpha" });
		if (leave === "Enter") await key(field, { key: "Enter" });
		else if (leave === "Escape") await key(field, { key: "Escape" });
		else if (leave === "Mod+E") await key(field, { key: "e", code: "KeyE", ctrlKey: true });
		else if (leave === "Σ button") await f.event(TOGGLE_MATH_EVENT);
		else if (leave === "click another equation") {
			await act(async () => { f.root.querySelector('[role="img"][aria-label="y"]')!.dispatchEvent(new f.doc.defaultView!.Event("mousedown", { bubbles: true, cancelable: true })); });
			await openField(f);
		} else if (leave === "keyboard ↵") {
			field.focus();
			await act(async () => { field.dispatchEvent(new f.doc.defaultView!.Event("change")); });
		} else {
			(f.doc.getElementById("elsewhere") as HTMLElement).focus();
			await act(async () => { field.dispatchEvent(new f.doc.defaultView!.Event("focusout")); });
			await settle();
		}
		assert.equal(f.value, "a \\(\\alpha\\) \\(y\\)", leave);
		if (leave === "click another equation") {
			assert.ok(Array.from(f.root.querySelectorAll('[role="img"]')).some((el) => el.getAttribute("aria-label") === "\\alpha"), leave);
			assert.ok(f.root.querySelector(".lh-math-field"), leave);
		} else {
			assert.equal(f.root.querySelector(".lh-math-field"), null, leave);
		}
		await cleanup?.(); cleanup = undefined;
	}
});

test("clicking an equation in an unfocused box opens and focuses it", async () => {
	const f = await fixture("see \\(x\\)");
	fakeMathLive();
	(f.doc.getElementById("elsewhere") as HTMLElement).focus();
	await act(async () => { f.root.querySelector('[role="img"][aria-label="x"]')!.dispatchEvent(new f.doc.defaultView!.Event("mousedown", { bubbles: true, cancelable: true })); });
	const field = await openField(f);
	assert.ok(f.doc.activeElement === field, "clicked equation should be focused");
	await edit(field, "x^2");
	assert.equal(f.value, "see \\(x^2\\)");
});

test("equations open and attach their keyboard when fileInsertion is false", async () => {
	const f = await fixture("a ", false, false);
	fakeMathLive();
	assert.equal(f.root.hasAttribute("data-file-path-input"), false);
	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	const field = await openField(f);
	assert.ok(f.doc.activeElement === field, "opened equation should be focused");
	assert.equal(f.root.previousElementSibling?.className, "lh-math-keyboard");
	await edit(field, "x+1");
	await key(field, { key: "Enter" });
	assert.equal(f.value, "a \\(x+1\\)");
	assert.equal(f.doc.activeElement, f.root);
});

test("Tab and Shift+Tab inside an equation navigate slots and accept LaTeX suggestions even when already defaultPrevented", async () => {
	const f = await fixture("a ");
	fakeMathLive();
	// Outside an equation, Tab still reaches the editor's consumer.
	const outsideBefore = f.keys;
	await f.event("keydown", { key: "Tab" });
	assert.equal(f.keys, outsideBefore + 1);

	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	const field = await openField(f) as any;
	const keysBefore = f.keys;
	// Mirror InteractionLayersProvider's window-capture Tab prevention before MathField sees the event.
	const sendPreventedTab = async (shiftKey = false) => {
		const event = Object.assign(new f.doc.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key: "Tab", shiftKey });
		event.preventDefault();
		await act(async () => { field.dispatchEvent(event); });
		return event;
	};
	const tab = await sendPreventedTab();
	assert.equal(tab.defaultPrevented, true);
	await sendPreventedTab(true);
	field.mode = "latex";
	await sendPreventedTab();
	await sendPreventedTab(true);
	assert.deepEqual(field.commands, [
		"moveToNextPlaceholder",
		"moveToPreviousPlaceholder",
		["complete", "accept-suggestion"],
		["switchMode", "math"],
		"moveToPreviousPlaceholder",
	]);
	assert.equal(f.keys, keysBefore, "Tab inside an equation stays in the equation");
});

test("MathToggleButton tracks its own editor's math state, prevents blur on mousedown, and dispatches toggle", async () => {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	const restoreGlobals = installGlobals({ React, window: win, document: doc, HTMLElement: win.HTMLElement, Element: win.Element, Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const reactRoot = createRoot(doc.getElementById("root")!);
	const mine = React.createRef<HTMLDivElement>();
	const other = React.createRef<HTMLDivElement>();
	await act(async () => {
		reactRoot.render(<>
			<div ref={mine} />
			<div ref={other} />
			<MathToggleButton editorRef={mine} />
		</>);
	});
	try {
		const button = doc.querySelector<HTMLButtonElement>('[data-testid="math-toggle"]')!;
		assert.equal(button.getAttribute("aria-pressed"), "false");

		// State events from a different editor are ignored.
		await act(async () => {
			other.current!.dispatchEvent(new win.CustomEvent(MATH_STATE_EVENT, { bubbles: true, detail: { open: true } }));
		});
		assert.equal(button.getAttribute("aria-pressed"), "false");

		// State events from the paired editor update aria-pressed.
		await act(async () => {
			mine.current!.dispatchEvent(new win.CustomEvent(MATH_STATE_EVENT, { bubbles: true, detail: { open: true } }));
		});
		assert.equal(button.getAttribute("aria-pressed"), "true");
		await act(async () => {
			mine.current!.dispatchEvent(new win.CustomEvent(MATH_STATE_EVENT, { bubbles: true, detail: { open: false } }));
		});
		assert.equal(button.getAttribute("aria-pressed"), "false");

		// Mousedown prevents default so clicking Σ does not blur an open equation first.
		const down = new win.Event("mousedown", { bubbles: true, cancelable: true });
		await act(async () => { button.dispatchEvent(down); });
		assert.equal(down.defaultPrevented, true);

		// Click dispatches TOGGLE_MATH_EVENT directly on editorRef.
		let toggles = 0;
		mine.current!.addEventListener(TOGGLE_MATH_EVENT, () => { toggles++; });
		await act(async () => { button.click(); });
		assert.equal(toggles, 1);
	} finally {
		await act(async () => { reactRoot.unmount(); });
		restoreGlobals();
	}
});

test("Escape leaves the equation and goes no further", async () => {
	const f = await fixture("a ");
	fakeMathLive();
	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	const field = await openField(f);
	await edit(field, "y");
	const keys = f.keys;
	const escape = await key(field, { key: "Escape" });
	assert.equal(escape.defaultPrevented, true);
	assert.equal(f.keys, keys, "the box's own Escape (stop dictation) must not also run");
	assert.equal(f.value, "a \\(y\\)");
	assert.equal(f.root.querySelector(".lh-math-field"), null);
	assert.equal(f.doc.activeElement, f.root);
});

test("the on-screen ↵ key leaves the equation; a change event from leaving by blur does not steal focus back", async () => {
	const f = await fixture("a ");
	fakeMathLive();
	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	const field = await openField(f);
	field.focus();
	await edit(field, "y");
	// MathLive's commit command (the ↵ key) fires change while the field keeps focus.
	await act(async () => { field.dispatchEvent(new f.doc.defaultView!.Event("change")); });
	assert.equal(f.value, "a \\(y\\)");
	assert.equal(f.root.querySelector(".lh-math-field"), null);
	assert.equal(f.doc.activeElement, f.root);

	f.select(f.value.length);
	await f.event("keydown", { key: "ArrowLeft" });
	const again = await openField(f);
	const elsewhere = f.doc.getElementById("elsewhere") as HTMLElement;
	elsewhere.focus();
	await act(async () => { again.dispatchEvent(new f.doc.defaultView!.Event("change")); });
	assert.equal(f.doc.activeElement, elsewhere);
});

test("an operator typed at the end of a subscript steps out of it first", async () => {
	const f = await fixture("a ");
	fakeMathLive();
	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	const field = await openField(f) as any;
	let atom: any = { parent: { type: "subsup" }, parentBranch: "subscript", isLastSibling: true };
	field._mathfield = { model: { at: () => atom, offsetOf() {}, setPositionHandlingPlaceholder() {} } };
	const stepsOut = () => field.commands.filter((command: unknown) => command === "moveAfterParent").length;
	for (const typed of ["=", "+", "-", "<", ">", ","]) await key(field, { key: typed });
	assert.equal(stepsOut(), 6);
	// Space is handled natively by MathLive (avoid double moveAfterParent); letters, digits, chords and operator limits stay in place.
	await key(field, { key: " " });
	await key(field, { key: "n" });
	await key(field, { key: "1" });
	await key(field, { key: "=", metaKey: true });
	atom = { parent: { type: "extensible-symbol" }, parentBranch: "subscript", isLastSibling: true };
	await key(field, { key: "=" });
	assert.equal(stepsOut(), 6);
	// Not at the end of a subscript, or in LaTeX mode: MathLive types the key in place.
	atom = { parent: { type: "subsup" }, parentBranch: "subscript", isLastSibling: false };
	await key(field, { key: "=" });
	atom = { parent: { type: "subsup" }, parentBranch: "subscript", isLastSibling: true };
	field.mode = "latex";
	await key(field, { key: "=" });
	assert.equal(stepsOut(), 6);
});

const citationLink = (text: string, comment?: string) => serializeCitation({ version: 1, chatId: "c", messageId: "m", text, start: 0, end: text.length, prefix: "", suffix: "", ...(comment ? { comment } : {}) });

test("tutor citations render as atomic chips that keep their full link source", () => {
	const root = editor();
	const link = citationLink("the derivatives multiply");
	const value = `why ${link} ${quoteFilePath("/a.pdf")}`;
	const hosts = renderPathInput(root, value);
	assert.deepEqual(hosts.map(({ token }) => token.kind), ["citation", "path"]);
	assert.equal(hosts[0]!.host.getAttribute(PATH_SOURCE_ATTRIBUTE), link);
	assert.equal(readPathInput(root), value);
	assert.deepEqual(atomicPathRange(value, { anchor: 6, focus: 6 }), { start: 4, end: 4 + link.length });
	assert.deepEqual(adjacentPathRange(value, { anchor: 4 + link.length, focus: 4 + link.length }, "backward"), { anchor: 4, focus: 4 + link.length });
});

test("citation insertion adds a separating space before and one after, swallowing an existing one", () => {
	const link = citationLink("q");
	const next = insertCitation("ab cd", { anchor: 2, focus: 2 }, link);
	assert.equal(next.value, `ab ${link} cd`);
	assert.deepEqual(next.inserted, { start: 3, end: 3 + link.length, spaceBefore: true, spaceAfter: false });
	assert.equal(next.selection.anchor, 3 + link.length + 1);
	const atEnd = insertCitation("ab ", { anchor: 3, focus: 3 }, link);
	assert.equal(atEnd.value, `ab ${link} `);
	assert.deepEqual(atEnd.inserted, { start: 3, end: 3 + link.length, spaceBefore: false, spaceAfter: true });
});

test("citation events insert, re-comment and remove the chip through the owned history", async () => {
	const f = await fixture("ab");
	f.select(2);
	const link = citationLink("q");
	let inserted: { start: number; end: number; spaceBefore: boolean; spaceAfter: boolean } | undefined;
	await f.event(INSERT_CITATION_EVENT, { detail: { link, onInserted: (range: typeof inserted) => { inserted = range; } } });
	assert.equal(f.value, `ab ${link} `);
	assert.deepEqual(inserted, { start: 3, end: 3 + link.length, spaceBefore: true, spaceAfter: true });
	const commented = citationLink("q", "why");
	await f.event(UPDATE_CITATION_EVENT, { detail: { start: 3, end: 3 + link.length, previous: link, source: commented } });
	assert.equal(f.value, `ab ${commented} `);
	await f.event(UPDATE_CITATION_EVENT, { detail: { start: 3, end: 3 + commented.length, previous: commented, source: null, spaceBefore: true, spaceAfter: true } });
	assert.equal(f.value, "ab");
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, `ab ${commented} `);
});

test("a citation update whose source moved or vanished never edits other text", async () => {
	const link = citationLink("q");
	const f = await fixture(`x ${link}`);
	await f.event(UPDATE_CITATION_EVENT, { detail: { start: 0, end: link.length, previous: link, source: null } });
	assert.equal(f.value, "x ");
	await f.event(UPDATE_CITATION_EVENT, { detail: { start: 2, end: 2 + link.length, previous: link, source: null } });
	assert.equal(f.value, "x ");
});

test("Backspace after a citation chip deletes the whole link", async () => {
	const link = citationLink("q");
	const f = await fixture(`a ${link}`);
	f.select(2 + link.length);
	await f.event("keydown", { key: "Backspace" });
	assert.equal(f.value, "a ");
});

test("move-out leaves only after MathLive's command returns, on the side it names", async () => {
	for (const [direction, caret] of [["forward", 7], ["backward", 2]] as const) {
		try {
			const f = await fixture("a ");
			fakeMathLive();
			f.select(2);
			await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
			const field = await openField(f);
			await edit(field, "y");
			const event = new f.doc.defaultView!.CustomEvent("move-out", { detail: { direction }, cancelable: true });
			field.dispatchEvent(event);
			assert.equal(event.defaultPrevented, true);
			// MathLive's Tab (leap) still uses the field after a cancelled move-out.
			assert.equal(field.isConnected, true, `${direction}: the field must outlive the event`);
			await act(async () => { await Promise.resolve(); });
			assert.equal(f.value, "a \\(y\\)");
			assert.equal(f.root.querySelector(".lh-math-field"), null, direction);
			assert.deepEqual(readPathSelection(f.root), { anchor: caret, focus: caret }, direction);
		} finally {
			await cleanup?.(); cleanup = undefined;
		}
	}
});

test("upward/downward move-out crosses to the opposite script without closing the equation", async () => {
	const f = await fixture("a \\(\\int_0^1 x\\)");
	fakeMathLive();
	f.select(2);
	await f.event("keydown", { key: "ArrowRight" });
	const field = await openField(f) as any;
	const upper = { parentBranch: "superscript" };
	const parent = { createBranch: (name: string) => (name === "superscript" ? [upper] : []) };
	const moved: number[] = [];
	let currentAtom: unknown = { parent, parentBranch: "subscript" };
	field._mathfield = {
		model: {
			at: () => currentAtom,
			offsetOf: (atom: unknown) => (atom === upper ? 7 : -1),
			setPositionHandlingPlaceholder: (offset: number) => moved.push(offset),
		},
	};
	await act(async () => {
		field.dispatchEvent(new f.doc.defaultView!.CustomEvent("move-out", { detail: { direction: "upward" }, cancelable: true }));
		await Promise.resolve();
	});
	assert.deepEqual(moved, [7]);
	assert.ok(f.root.querySelector(".lh-math-field"), "crossing to the opposite script keeps the equation open");
	// Without an opposite script target, upward move-out leaves before the equation.
	currentAtom = { parent: {}, parentBranch: "body" };
	await act(async () => {
		field.dispatchEvent(new f.doc.defaultView!.CustomEvent("move-out", { detail: { direction: "upward" }, cancelable: true }));
		await Promise.resolve();
	});
	assert.equal(f.root.querySelector(".lh-math-field"), null);
	assert.deepEqual(readPathSelection(f.root), { anchor: 2, focus: 2 });
});

test("Shift+Tab in LaTeX mode commits the command before it jumps back", async () => {
	const f = await fixture("a ");
	fakeMathLive();
	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	const field = await openField(f) as any;
	Object.assign(field, { mode: "latex", pending: "\\alpha" });
	await key(field, { key: "Tab", shiftKey: true });
	assert.deepEqual(field.commands, [["switchMode", "math"], "moveToPreviousPlaceholder"]);
	assert.equal(f.value, "a \\(\\alpha\\)", "the committed command reaches the box's value");
});

test("exiting right after a math-mode edit keeps it before MathLive's deferred input fires, and no-op exits write nothing", async () => {
	const f = await fixture("a ");
	fakeMathLive();
	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	const field = await openField(f) as any;
	// MathLive dispatches `input` on setTimeout(0); exit before it runs.
	field.value = "x";
	await key(field, { key: "Enter" });
	assert.equal(f.value, "a \\(x\\)");

	// Reopening and leaving unchanged writes nothing and pushes no extra undo step.
	const writesBefore = f.writes.length;
	f.select(f.value.length);
	await f.event("keydown", { key: "ArrowLeft" });
	await key(await openField(f), { key: "Enter" });
	assert.equal(f.writes.length, writesBefore);
	await f.event("keydown", { key: "z", metaKey: true });
	assert.equal(f.value, "a ");

	// Deleting an existing equation's content without a prior `input` event notifies once (no transient empty \(\)).
	await f.event("keydown", { key: "z", metaKey: true, shiftKey: true });
	assert.equal(f.value, "a \\(x\\)");
	const beforeDeleteWrites = f.writes.length;
	f.select("a \\(x\\)".length);
	await f.event("keydown", { key: "ArrowLeft" });
	const opened = await openField(f) as any;
	opened.value = "";
	await key(opened, { key: "Enter" });
	assert.equal(f.value, "a ");
	assert.deepEqual(f.writes.slice(beforeDeleteWrites), ["a "]);
});

test("keys typed before MathLive mounts replay one character at a time so fractions and commands parse cleanly", async () => {
	const f = await fixture("a ");
	fakeMathLive();
	f.select(2);
	await f.event("keydown", { key: "e", code: "KeyE", ctrlKey: true });
	for (const ch of "1/2") await f.event("keydown", { key: ch });
	const field = await openField(f) as any;
	assert.deepEqual(field.commands, [
		["typedText", "1", { focus: true, feedback: false, simulateKeystroke: true }],
		["typedText", "/", { focus: true, feedback: false, simulateKeystroke: true }],
		["typedText", "2", { focus: true, feedback: false, simulateKeystroke: true }],
	]);
	await key(field, { key: "Enter" });
	assert.equal(f.value, "a \\(1/2\\)");
});
