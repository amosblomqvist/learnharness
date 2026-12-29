import { pluginMountScope } from "./plugin-content-scope";

const editors = new WeakMap<HTMLElement, { live(): boolean; route(event: KeyboardEvent): boolean }>();
const textInputTypes = new Set(["text", "search", "tel", "url", "email", "password", "number"]);

function isEditable(editor: HTMLElement): boolean {
	return !editor.matches("[readonly], [aria-readonly='true']") && (
		editor.matches("textarea") ||
		(editor.matches("input") && textInputTypes.has((editor as HTMLInputElement).type || "text")) ||
		(editor.isContentEditable && editor.matches("[contenteditable=''], [contenteditable='true' i], [contenteditable='plaintext-only' i]"))
	);
}

export function registerEditorTabHandler(editor: HTMLElement, handle: (event: KeyboardEvent) => boolean, options: {
	signal: AbortSignal; activation: AbortSignal; eligible(): boolean; report(error: unknown): void;
}): { dispose(): void } {
	if (options.signal.aborted || options.activation.aborted) return { dispose() {} };
	const mount = editor?.nodeType === 1 ? pluginMountScope(editor) : undefined;
	if (!mount || mount.activation !== options.activation || !editor.isConnected || !isEditable(editor) || typeof handle !== "function") {
		throw new TypeError("Editor Tab handling requires a connected editable node in this plugin's mount and a callback.");
	}
	if (mount.signal.aborted) return { dispose() {} };
	if (editors.get(editor)?.live()) throw new Error("This editor already has a Tab handler.");

	const lifetime = AbortSignal.any([options.signal, options.activation, mount.signal]);
	const doc = editor.ownerDocument;
	const removed = (mutations: MutationRecord[]) => mutations.some(mutation =>
		Array.from(mutation.removedNodes).some(node => node.contains(editor)));
	const observer = new MutationObserver(mutations => { if (removed(mutations) || !inMount()) dispose(); });
	const inMount = () => editor.ownerDocument === doc && editor.isConnected && pluginMountScope(editor) === mount;
	const dispose = () => {
		if (editors.get(editor) !== entry) return;
		editors.delete(editor);
		observer.disconnect();
		lifetime.removeEventListener("abort", dispose);
	};
	const entry = {
		live() {
			// Check pending removal records too, so a same-task reattachment
			// cannot revive a handler before the observer callback runs.
			if (lifetime.aborted || !inMount() || removed(observer.takeRecords())) { dispose(); return false; }
			return editors.get(editor) === entry;
		},
		route(event: KeyboardEvent) {
			if (!entry.live() || doc.activeElement !== editor || !isEditable(editor) || !options.eligible()) return false;
			try { return handle(event) === true; }
			catch (error) { options.report(error); return true; }
		},
	};
	editors.set(editor, entry);
	observer.observe(doc, { childList: true, subtree: true });
	lifetime.addEventListener("abort", dispose, { once: true });
	return { dispose };
}

const toolbarTabs = new Set<(event: KeyboardEvent) => boolean>();
/** Only visible local actions can claim Tab from their own focus origin. */
export function ownToolbarTab(next: (event: KeyboardEvent) => boolean): () => void {
	toolbarTabs.add(next);
	return () => { toolbarTabs.delete(next); };
}
export function claimToolbarTab(event: KeyboardEvent): boolean {
	for (const claim of toolbarTabs) if (claim(event)) return true;
	return false;
}

export function claimEditorTab(event: KeyboardEvent): boolean {
	// Use the original target, never a containing panel/editor wrapper.
	return editors.get(event.target as HTMLElement)?.route(event) === true;
}
