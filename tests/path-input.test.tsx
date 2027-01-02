import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { PathInput, INSERT_CITATION_EVENT, INSERT_FILE_PATHS_EVENT, UPDATE_CITATION_EVENT } from "../components/path-input.tsx";
import {
	PATH_CARET_ATTRIBUTE, PATH_SOURCE_ATTRIBUTE, PathInputHistory, adjacentPathRange, atomicPathRange,
	insertCitation, insertFilePaths, normalizePathEdit, normalizePathInputValue, pathInputOffset, pathInputPoint, pathInputStaticRange, readPathInput,
	readNativePathInputChips, readPathSelection, renderPathInput, replacePathSelection, restorePathSelection,
} from "../components/path-input-dom.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";
import { serializeCitation } from "../src/core/citations.ts";
import { SlashCommandsProvider, type SlashCommand } from "../components/slash-commands.tsx";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { ownPluginQuestionKeys } from "../components/plugin-question-keys.ts";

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
	root.replaceChildren(root.ownerDocument.createElement("br"), root.ownerDocument.createTextNode(" "));
	assert.equal(readPathInput(root), "\n ");
	root.innerHTML = "<br><br>";
	assert.equal(readPathInput(root), "\n\n");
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
async function fixture(initial: string, singleLine = false, commands?: readonly SlashCommand[]) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div><button id='elsewhere'></button></body></html>");
	Object.assign(win, { innerWidth: 1200, innerHeight: 800 });
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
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
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({ React, window: win, document: doc, HTMLElement: win.HTMLElement, Element: win.Element, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const reactRoot = createRoot(doc.getElementById("root")!);
	const ref = React.createRef<HTMLDivElement>();
	let value = initial;
	let shownCommands = commands;
	const writes: string[] = [];
	let keys = 0;
	let controller: InteractionLayersController | undefined;
	function Capture({ children }: { children: React.ReactNode }) {
		controller = useInteractionLayers();
		return children;
	}
	function draw() {
		const field = <PathInput ref={ref} singleLine={singleLine} value={value} aria-controls="caller-control"
			onValueChange={(next) => { writes.push(next); value = next; draw(); }} onKeyDown={() => { keys++; }} />;
		reactRoot.render(shownCommands ? <InteractionLayersProvider><Capture><SlashCommandsProvider commands={shownCommands}>{field}</SlashCommandsProvider></Capture></InteractionLayersProvider> : field);
	}
	await act(async () => { draw(); });
	cleanup = async () => {
		await act(async () => { reactRoot.unmount(); });
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	const root = ref.current!;
	root.focus();
	if (commands) await act(async () => { root.dispatchEvent(new win.Event("focusin", { bubbles: true })); });
	function select(anchor: number, focus = anchor) {
		restorePathSelection(root, { anchor, focus });
		doc.dispatchEvent(new win.Event("selectionchange"));
	}
	async function event(type: string, properties: Record<string, unknown> = {}) {
		const event = new win.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, properties);
		await act(async () => {
			// linkedom skips the browser's window capture phase.
			if (controller && type === "keydown") {
				Object.assign(event, { target: root });
				let stopped = false;
				const stop = event.stopPropagation.bind(event);
				event.stopPropagation = () => { stopped = true; stop(); };
				controller.captureKeyDown(event as KeyboardEvent);
				if (stopped) return;
			}
			root.dispatchEvent(event);
		});
		return event;
	}
	return {
		root, doc, select, event, writes, selection, controller,
		get value() { return value; }, get keys() { return keys; },
		async provideCommands(next: readonly SlashCommand[]) { await act(async () => { shownCommands = next; draw(); }); },
		async external(next: string) { await act(async () => { value = next; draw(); }); },
		async nativeText(next: string, inputType = "insertText") {
			await event("beforeinput", { inputType, isComposing: false });
			root.replaceChildren(doc.createTextNode(next));
			select(next.length);
			await event("input", { inputType });
		},
	};
}

function testCommands(actions: string[]): SlashCommand[] {
	return [
		{ id: "plan", description: "Open the session plan", disabled: true, disabledReason: "No session plan yet.", run: () => actions.push("plan") },
		{ id: "side", description: "Open a side conversation", run: () => actions.push("side") },
		{ id: "next", description: "Start the next practice problem", run: () => actions.push("next") },
	];
}

test("slash listbox stays anchored to the focused editor and consumes arrows, completion and execution", async () => {
	const actions: string[] = [];
	const f = await fixture(" \t/ ", false, testCommands(actions));
	const list = f.doc.getElementById(f.root.getAttribute("aria-controls")!)!;
	assert.equal(list.getAttribute("role"), "listbox");
	assert.equal(list.parentElement, f.doc.body, "menu escapes the editor's scrolling box");
	assert.equal(f.root.getAttribute("role"), "combobox");
	assert.equal(f.root.getAttribute("aria-expanded"), "true");
	assert.match(list.querySelector('[aria-disabled="true"]')?.textContent ?? "", /No session plan yet/);
	const activeOption = () => f.doc.getElementById(f.root.getAttribute("aria-activedescendant")!)?.textContent;
	assert.match(activeOption() ?? "", /^\/side/);
	assert.equal((await f.event("keydown", { key: "ArrowDown" })).defaultPrevented, true);
	assert.match(activeOption() ?? "", /^\/next/);
	assert.equal((await f.event("keydown", { key: "ArrowDown" })).defaultPrevented, true);
	assert.match(activeOption() ?? "", /^\/side/, "arrow wrapping skips disabled commands");
	assert.equal((await f.event("keydown", { key: "Tab" })).defaultPrevented, true);
	assert.equal(f.value, " \t/side ");
	assert.deepEqual(actions, []);
	assert.equal((await f.event("keydown", { key: "Enter", altKey: true })).defaultPrevented, true);
	assert.equal(f.value, " \t/side ", "Alt+Enter cannot fall through as a literal submission");
	assert.deepEqual(actions, []);
	assert.equal((await f.event("keydown", { key: "Enter", ctrlKey: true })).defaultPrevented, true);
	assert.deepEqual(actions, ["side"]);
	assert.equal(f.value, " \t ");
	assert.equal(f.keys, 0, "the field's ordinary submit handler did not see any claimed key");
	assert.equal(f.doc.activeElement, f.root);
	assert.equal(f.root.getAttribute("aria-controls"), "caller-control");
	assert.equal(f.root.getAttribute("role"), "textbox");
	assert.equal(f.doc.querySelector('[role="listbox"]'), null);
	assert.equal((await f.event("keydown", { key: "Enter", repeat: true })).defaultPrevented, true);
	assert.equal(f.keys, 0, "holding Enter cannot submit through the newly exposed field");
	assert.equal((await f.event("keydown", { key: "Enter" })).defaultPrevented, false);
	assert.equal(f.keys, 1, "a separate Enter press uses the editor normally");
	await f.event("keydown", { key: "z", ctrlKey: true });
	assert.equal(f.value, " \t/side ", "the same editor history can restore the consumed query");
});

test("plugin aliases use the existing menu and leave the token untouched when live admission fails", async () => {
	let admitted = false;
	let invocations = 0;
	let predicates = 0;
	const commands: SlashCommand[] = [{
		id: "preview", description: "<Open preview>",
		disabledWhen: () => { predicates++; return false; },
		invoke(consume) { if (admitted && consume()) invocations++; },
	}];
	const f = await fixture("/preview", false, commands);
	const list = f.doc.getElementById(f.root.getAttribute("aria-controls")!)!;
	assert.equal(list.querySelector("open"), null, "plugin labels are rendered as ordinary text");
	assert.match(list.textContent ?? "", /<Open preview>/);
	assert.equal((await f.event("keydown", { key: "Enter" })).defaultPrevented, true);
	assert.equal(f.value, "/preview");
	assert.equal(invocations, 0);
	admitted = true;
	assert.equal((await f.event("keydown", { key: "Enter" })).defaultPrevented, true);
	assert.equal(f.value, "");
	assert.equal(invocations, 1);
	for (const text of ["Please open /preview", "\\/preview", "/preview the next topic", "/somethingunknown"]) {
		const checked = predicates;
		await f.nativeText(text);
		assert.equal(f.doc.querySelector('[role="listbox"]'), null);
		assert.equal(predicates, checked, "predicates are not evaluated for ordinary input");
		assert.equal((await f.event("keydown", { key: "Enter" })).defaultPrevented, false);
		assert.equal(f.value, text);
	}
	assert.equal(invocations, 1);
});

test("the slash list reopens after Backspace leaves a browser placeholder beside empty text", async () => {
	const f = await fixture("", false, testCommands([]));
	const slash = f.doc.createTextNode("/");
	await f.event("beforeinput", { inputType: "insertText" });
	f.root.prepend(slash);
	f.select(1);
	await f.event("input", { inputType: "insertText" });
	assert.ok(f.doc.querySelector('[role="listbox"]'));

	await f.event("beforeinput", { inputType: "deleteContentBackward" });
	slash.replaceWith(f.doc.createElement("br"));
	f.select(0);
	await f.event("input", { inputType: "deleteContentBackward" });
	assert.equal(f.value, "");
	assert.equal(f.root.dataset.empty, "true");
	assert.equal(f.doc.querySelector('[role="listbox"]'), null);

	await f.nativeText("/");
	assert.ok(f.doc.querySelector('[role="listbox"]'));
	await f.event("keydown", { key: "Enter", shiftKey: true });
	await f.event("beforeinput", { inputType: "insertLineBreak" });
	assert.equal(f.value, "/\n");
	assert.equal(f.doc.querySelector('[role="listbox"]'), null);
});

test("slash keys take precedence over capture-time plugin and popup actions only while eligible", async () => {
	const actions: string[] = [];
	const f = await fixture("/s", false, testCommands(actions));
	const controller = f.controller!;
	let cycles = 0;
	let submits = 0;
	let popupCloses = 0;
	const releaseKeys = ownPluginQuestionKeys({
		eligible: () => true, card: () => false, contains: () => false, key: () => "pass",
		submit: () => { submits++; }, cycle: () => { cycles++; },
	});
	const blocker = f.doc.createElement("aside");
	f.doc.body.append(blocker);
	let releasePopup = () => {};
	let releaseBlocker = () => {};
	try {
		await act(async () => { releasePopup = controller.register({ id: "popup", kind: "popup", rootRef: { current: f.root.parentElement }, onClose: () => { popupCloses++; return "closed"; } }); });
		await f.event("keydown", { key: "Tab" });
		assert.equal(f.value, "/side");
		assert.equal(cycles, 0);
		await f.event("keydown", { key: "Escape" });
		assert.equal(f.doc.querySelector('[role="listbox"]'), null);
		assert.equal(popupCloses, 0);
		assert.equal(f.keys, 0);
		assert.equal(f.value, "/side");
		await f.nativeText("/S");
		await f.event("keydown", { key: "Enter", metaKey: true });
		assert.deepEqual(actions, ["side"]);
		assert.equal(submits, 0);
		await f.nativeText("/ne");
		const blockedOption = f.doc.querySelector<HTMLElement>('[role="option"]')!;
		await act(async () => { releaseBlocker = controller.register({ id: "modal", kind: "modal", rootRef: { current: blocker } }); });
		assert.equal(f.doc.querySelector('[role="listbox"]'), null);
		await act(async () => { blockedOption.click(); });
		await f.event("keydown", { key: "Enter" });
		assert.deepEqual(actions, ["side"]);
		assert.equal(f.value, "/ne");
	} finally {
		releaseKeys();
		await act(async () => { releaseBlocker(); releasePopup(); });
	}
});

test("an unknown slash token, surrounding prose and IME respect ordinary editor ownership", async () => {
	const actions: string[] = [];
	const f = await fixture("/unknown", false, testCommands(actions));
	assert.equal(f.doc.querySelector('[role="listbox"]'), null);
	assert.equal((await f.event("keydown", { key: "Enter" })).defaultPrevented, false);
	assert.equal(f.keys, 1);
	for (const source of ["Try /side", "/side please", "/a/b", "`/side`", "//side", "\n/side", "/side\n"]) {
		await f.nativeText(source);
		assert.equal(f.doc.querySelector('[role="listbox"]'), null, source);
	}
	await f.nativeText("/s");
	assert.ok(f.doc.querySelector('[role="listbox"]'));
	await f.event("compositionstart");
	assert.equal(f.doc.querySelector('[role="listbox"]'), null);
	await f.event("keydown", { key: "Enter", keyCode: 229 });
	assert.deepEqual(actions, []);
	await f.event("compositionend");
	assert.ok(f.doc.querySelector('[role="listbox"]'));
	await f.event("keydown", { key: "Enter", shiftKey: true });
	await f.event("beforeinput", { inputType: "insertLineBreak" });
	assert.equal(f.value, "/s\n");
	assert.equal(f.doc.querySelector('[role="listbox"]'), null, "newline does not immediately reopen the dismissed list");
});

test("clicking an enabled command removes only its query, and disabled rows cannot execute", async () => {
	const actions: string[] = [];
	const f = await fixture("/pl", false, testCommands(actions));
	await act(async () => { f.doc.querySelector<HTMLElement>('[role="option"]')!.click(); });
	assert.equal((await f.event("keydown", { key: "Enter" })).defaultPrevented, true);
	assert.equal(f.value, "/pl");
	assert.deepEqual(actions, []);
	await f.nativeText(" /NEXT\t");
	await act(async () => { f.doc.querySelector<HTMLElement>('[role="option"]')!.click(); });
	assert.equal(f.value, " \t");
	assert.deepEqual(actions, ["next"]);
});

test("an already focused field opens its slash list when the provider supplies commands", async () => {
	const f = await fixture("/s", false, []);
	assert.equal(f.doc.querySelector('[role="listbox"]'), null);
	await f.provideCommands(testCommands([]));
	assert.ok(f.doc.querySelector('[role="listbox"]'));
	assert.equal(f.doc.activeElement, f.root);
});

test("single-line and unprovided PathInputs keep slash text as ordinary input", async () => {
	const f = await fixture("/side", true, testCommands([]));
	assert.equal(f.doc.querySelector('[role="listbox"]'), null);
	assert.equal((await f.event("keydown", { key: "Enter" })).defaultPrevented, false);
	assert.equal(f.keys, 1);
	assert.match(renderToStaticMarkup(<PathInput value="/side" onValueChange={() => {}} />), /role="textbox"/);
});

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

test("text-only repaints edit only the changed range of existing nodes, keeping spelling marks", () => {
	// Chromium drops spelling marks on replaced text nodes and on whole-data
	// assignment, but keeps them outside a ranged replaceData (#1033).
	const root = editor();
	const [chip] = renderPathInput(root, "Thiss is `/notes.pdf` misspeled");
	const [first, host, last] = Array.from(root.childNodes);
	const edits: unknown[][] = [];
	const replaceData = (first as Text).replaceData.bind(first);
	(first as Text).replaceData = (offset: number, count: number, data: string) => { edits.push([offset, count, data]); replaceData(offset, count, data); };

	const [moved] = renderPathInput(root, "Thiss is not `/notes.pdf` misspeled\n");
	assert.deepEqual(edits, [[9, 0, "not "]]);
	assert.ok(root.childNodes[0] === first && root.childNodes[1] === host && root.childNodes[2] === last, "text nodes and chip host survive");
	assert.ok(moved?.host === chip?.host);
	assert.deepEqual([moved?.token.start, moved?.token.end], [13, 25]);
	assert.equal(root.querySelectorAll(`[${PATH_CARET_ATTRIBUTE}]`).length, 1, "a trailing newline adds the caret placeholder");
	assert.equal(readPathInput(root), "Thiss is not `/notes.pdf` misspeled\n");

	renderPathInput(root, "Thiss `/notes.pdf` misspeled");
	assert.deepEqual(edits[1], [6, 7, ""]);
	assert.equal(root.querySelector(`[${PATH_CARET_ATTRIBUTE}]`), null);
	assert.equal(readPathInput(root), "Thiss `/notes.pdf` misspeled");

	renderPathInput(root, "Thiss misspeled");
	assert.ok(root.firstChild !== first, "a changed chip sequence still rebuilds");
	assert.equal(root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}]`), null);
	assert.equal(readPathInput(root), "Thiss misspeled");

	// Native editing can leave a run split across adjacent text nodes.
	const split = editor();
	const [ab, cd] = [split.ownerDocument.createTextNode("ab"), split.ownerDocument.createTextNode("cd")];
	split.replaceChildren(ab, cd);
	renderPathInput(split, "ad");
	assert.ok(split.childNodes[0] === ab && split.childNodes[1] === cd, "a split run is edited in place");
	assert.deepEqual([ab.data, cd.data], ["a", "d"]);
	renderPathInput(split, "a-d");
	assert.deepEqual([ab.data, cd.data], ["a-", "d"]);

	// A browser-made copy of a chip host (e.g. a drag clone) is never adopted.
	const cloned = editor();
	const [original] = renderPathInput(cloned, "a `/notes.pdf` b");
	const copy = original!.host.cloneNode(true) as HTMLElement;
	cloned.replaceChild(copy, original!.host);
	const [fresh] = renderPathInput(cloned, "a `/notes.pdf` bc");
	assert.ok(fresh?.host !== copy && cloned.contains(fresh!.host), "a foreign host forces a rebuild");
	assert.equal(readPathInput(cloned), "a `/notes.pdf` bc");
});

test("Enter after typing into an empty composer keeps the browser-created text node", async () => {
	// Chromium types beside the empty boundary node rather than into it.
	const f = await fixture("");
	await f.event("beforeinput", { inputType: "insertText", isComposing: false });
	const typed = f.doc.createTextNode("Thiss is misspeled");
	f.root.prepend(typed);
	Object.assign(f.selection, { anchorNode: typed, anchorOffset: typed.length, focusNode: typed, focusOffset: typed.length });
	await f.event("input", { inputType: "insertText" });
	assert.equal(f.root.childNodes.length, 2, "the native split survives typing");
	await f.event("beforeinput", { inputType: "insertLineBreak", isComposing: false });
	assert.equal(f.value, "Thiss is misspeled\n");
	assert.ok(f.root.firstChild === typed, "Enter edits the typed node instead of replacing it");
	assert.equal(f.root.childNodes.length, 2, "the empty boundary node is dropped; only the caret placeholder follows");
	assert.equal(readPathInput(f.root), "Thiss is misspeled\n");
});

test("Enter, paste, word deletion and undo keep the composer's text nodes, chip and caret", async () => {
	const initial = "Thiss `/notes.pdf` is misspeled";
	const f = await fixture(initial);
	const first = f.root.firstChild;
	const chip = f.root.querySelector(`[${PATH_SOURCE_ATTRIBUTE}]`)!;
	const text = f.root.lastChild as Text;
	function assertEdit(value: string) {
		assert.equal(f.value, value);
		assert.equal(readPathInput(f.root), value);
		assert.ok(f.root.childNodes[0] === first && f.root.childNodes[1] === chip && f.root.childNodes[2] === text, "the existing text nodes and chip survive");
		assert.deepEqual(readPathSelection(f.root), { anchor: value.length, focus: value.length });
	}
	f.select(initial.length);
	await f.event("beforeinput", { inputType: "insertLineBreak", isComposing: false });
	assertEdit(`${initial}\n`);
	assert.equal(f.root.querySelectorAll(`[${PATH_CARET_ATTRIBUTE}]`).length, 1);

	await f.event("paste", { clipboardData: { getData: (type: string) => type === "text/plain" ? "pasted" : "" } });
	assertEdit(`${initial}\npasted`);
	assert.equal(f.root.querySelector(`[${PATH_CARET_ATTRIBUTE}]`), null);

	await f.event("beforeinput", {
		inputType: "deleteWordBackward", isComposing: false,
		getTargetRanges: () => [{ startContainer: text, startOffset: text.length - "pasted".length, endContainer: text, endOffset: text.length }],
	});
	assertEdit(`${initial}\n`);
	assert.equal(f.root.querySelectorAll(`[${PATH_CARET_ATTRIBUTE}]`).length, 1);

	await f.event("keydown", { key: "z", metaKey: true });
	assertEdit(`${initial}\npasted`);
	assert.equal(f.root.querySelector(`[${PATH_CARET_ATTRIBUTE}]`), null);
});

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
