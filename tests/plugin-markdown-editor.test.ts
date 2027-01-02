import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { createMarkdownEditor } from "../components/plugin-markdown-editor";
import { leaveEditor, type EditorOptions, type EditorSettings } from "../components/markdown-editor/editor";
import { validateMarkdownEditor } from "../components/plugin-ui-controls";
import type { PluginMarkdownEditorProps } from "../src/core/plugin-ui";

/** The host side only. Editing itself is covered by Session Notes' browser test. */
function fixture(props: Partial<PluginMarkdownEditorProps> = {}) {
	const { document, window } = parseHTML("<html><body><div id='root'></div><button>Elsewhere</button></body></html>");
	const root = document.getElementById("root")! as HTMLElement;
	const lifetime = new AbortController();
	const changes: string[] = [], errors: unknown[] = [], calls: string[] = [];
	let options!: EditorOptions, takeEnd: (() => boolean) | undefined, settings!: EditorSettings;
	const module = { mountEditor: ((_container, _ui, given) => {
		options = given; settings = given.settings; calls.push(`mount ${given.text}`);
		return {
			focus() { calls.push("focus"); }, setText(text) { calls.push(`text ${text}`); },
			configure(next) { settings = next; }, scrollToEnd(take) { takeEnd = take; }, dispose() { calls.push("dispose"); },
		};
	}) as typeof import("../components/markdown-editor/editor").mountEditor };
	const ready = Promise.withResolvers<typeof module>();
	const initial: PluginMarkdownEditorProps = { label: "Answer", value: "saved", onChange() {}, ...props };
	const editor = createMarkdownEditor({
		signal: lifetime.signal, ui: {} as never, eligible: () => true, registerTab: () => undefined,
		onChange: text => { changes.push(text); }, report: error => { errors.push(error); },
	}, initial, () => ready.promise);
	let failed = false;
	const detach = editor.attach(root, () => { failed = true; });
	const fire = (target: EventTarget, type: string) => target.dispatchEvent(new window.Event(type, { bubbles: true }));
	return { document, root, editor, detach, lifetime, changes, errors, calls, fire,
		get options() { return options; }, get settings() { return settings; }, get failed() { return failed; },
		scrolls: () => !!takeEnd?.(),
		async load() { ready.resolve(module); await ready.promise; await Promise.resolve(); },
		async fail(error: Error) { ready.reject(error); await new Promise(resolve => setTimeout(resolve)); } };
}

test("updates and focus made while the editor loads apply once it is ready", async () => {
	const f = fixture();
	f.editor.update({ value: "newer", readOnly: true });
	f.editor.focus(f.document);
	assert.deepEqual(f.calls, []);
	await f.load();
	assert.deepEqual(f.calls, ["mount newer", "focus"]);
	assert.equal(f.settings.readOnly, true);
	assert.deepEqual(f.changes, [], "loading text is not an edit");
});

test("a click or key press before the editor loads keeps focus where the learner put it", async () => {
	for (const type of ["pointerdown", "keydown"]) {
		const f = fixture();
		f.editor.focus(f.document);
		f.fire(f.document.querySelector("button")!, type);
		await f.load();
		assert.deepEqual(f.calls, ["mount saved"], type);
	}
});

test("only an update that passes value replaces what the learner typed", async () => {
	const f = fixture();
	await f.load();
	f.options.onEdit("typed");
	assert.deepEqual(f.changes, ["typed"]);
	f.editor.update({ disabled: true });
	assert.equal(f.settings.disabled, true);
	assert.deepEqual(f.calls, ["mount saved"]);
	f.editor.update({ value: "saved", disabled: false });
	assert.deepEqual(f.calls, ["mount saved", "text saved"], "the same value as before still resets the text");
	assert.deepEqual(f.changes, ["typed"]);
});

test("a disabled editor does not take focus", async () => {
	const f = fixture({ disabled: true });
	f.editor.focus(f.document);
	await f.load();
	f.editor.focus(f.document);
	assert.deepEqual(f.calls, ["mount saved"]);
});

test("scrolling to the end waits for the editor, and input there or hiding it cancels", async () => {
	const f = fixture();
	f.editor.scrollToEnd();
	await f.load();
	assert.equal(f.scrolls(), true);
	assert.equal(f.scrolls(), false, "one request scrolls once");
	for (const type of ["wheel", "pointerdown", "keydown", "beforeinput"]) {
		f.editor.scrollToEnd();
		f.fire(f.root, type);
		assert.equal(f.scrolls(), false, type);
	}
	f.editor.scrollToEnd();
	f.root.parentElement!.setAttribute("hidden", "");
	assert.equal(f.scrolls(), false, "hidden");
	f.root.parentElement!.removeAttribute("hidden");
	assert.equal(f.scrolls(), false, "showing it again does not revive the request");
});

test("a failed load is shown and reported, unless the editor is already gone", async () => {
	const error = new Error("offline"), f = fixture();
	await f.fail(error);
	assert.equal(f.failed, true);
	assert.deepEqual(f.errors, [error]);
	const gone = fixture();
	gone.detach();
	await gone.fail(error);
	assert.equal(gone.failed, false);
	assert.deepEqual(gone.errors, []);
});

test("an editor removed while loading never mounts, and a mounted one is disposed", async () => {
	const f = fixture();
	f.detach();
	await f.load();
	assert.deepEqual(f.calls, []);
	const mounted = fixture();
	await mounted.load();
	mounted.detach();
	assert.deepEqual(mounted.calls, ["mount saved", "dispose"]);
});

test("Escape leaves the editor for the nearest panel or dialog, not the page", () => {
	const { document } = parseHTML("<html><body><div id='panel' tabindex='-1'><div tabindex='0'><div class='lh-md-editor'><div class='cm-editor'><div class='cm-scroller' id='scroller' tabindex='-1'><div id='editor' class='cm-content'></div></div></div></div></div></div>" +
		"<div class='lh-md-editor'><div class='cm-scroller' tabindex='-1'><div id='loose' class='cm-content'></div></div></div></body></html>");
	const focused: string[] = [];
	for (const id of ["panel", "scroller", "editor", "loose"]) {
		const element = document.getElementById(id)! as HTMLElement;
		element.focus = () => { focused.push(id); };
		element.blur = () => { focused.push(`${id} blurred`); };
	}
	for (const id of ["editor", "loose"]) {
		const editor = document.getElementById(id)! as HTMLElement;
		leaveEditor(editor, editor.closest(".lh-md-editor")! as HTMLElement);
	}
	assert.deepEqual(focused, ["panel", "loose blurred"]);
});

test("props are checked before they reach the editor", () => {
	const props = { label: "Answer", value: "", onChange() {} };
	validateMarkdownEditor(props);
	validateMarkdownEditor({ ...props, find: "Find in notes" });
	for (const bad of [{ label: " " }, { value: undefined }, { find: " " }, { find: true }, { onChange: null }]) {
		assert.throws(() => validateMarkdownEditor({ ...props, ...bad } as never), TypeError, JSON.stringify(bad));
	}
});
