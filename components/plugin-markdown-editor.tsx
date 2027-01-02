"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { PluginMarkdownEditorProps } from "@/src/core";
import type { EditorOptions, mountEditor } from "./markdown-editor/editor";

type EditorModule = { mountEditor: typeof mountEditor };
let loaded: EditorModule | undefined;
let loading: Promise<EditorModule> | undefined;
/** CodeMirror and the Markdown parser load with the first editor, not the page. */
function loadEditor(): EditorModule | Promise<EditorModule> {
	return loaded ?? (loading ??= import("./markdown-editor/editor").then(editor => loaded = editor, error => { loading = undefined; throw error; }));
}

interface Host extends Pick<EditorOptions, "signal" | "registerTab"> {
	ui: Parameters<typeof mountEditor>[1];
	eligible(element: HTMLElement): boolean;
	onChange(text: string): void;
	report(error: unknown): void;
}

/** Keeps the text, and any focus or scroll request, while the editor loads.
 * Text goes straight to the editor, not through React: a delayed render could
 * otherwise replace what the learner typed after the plugin's update. */
export function createMarkdownEditor(host: Host, props: PluginMarkdownEditorProps, load: () => EditorModule | Promise<EditorModule> = loadEditor) {
	let current = props;
	let text = props.value;
	let root: HTMLElement | undefined;
	let editor: ReturnType<typeof mountEditor> | undefined;
	let toEnd = false;
	let focusRequest: AbortController | undefined;
	const cancelFocus = () => { focusRequest?.abort(); focusRequest = undefined; };
	const cancelEnd = () => { toEnd = false; };
	// Scroll only if the learner can see it and has not taken over meanwhile.
	const takeEnd = () => {
		const scroll = toEnd && !!root?.isConnected && !root.closest("[hidden]");
		toEnd = false;
		return scroll;
	};
	host.signal.addEventListener("abort", cancelFocus, { once: true });
	const focus = () => { if (editor && root && !current.disabled && host.eligible(root)) editor.focus(); };
	return {
		attach(element: HTMLElement, onFail: () => void) {
			const lifetime = new AbortController();
			root = element;
			for (const type of ["pointerdown", "wheel", "keydown", "click", "beforeinput", "input", "compositionstart"]) {
				element.addEventListener(type, cancelEnd, { capture: true, passive: true, signal: lifetime.signal });
			}
			const open = (module: EditorModule) => {
				if (lifetime.signal.aborted || host.signal.aborted) return;
				editor = module.mountEditor(element, host.ui, { text, settings: current, signal: host.signal, registerTab: host.registerTab,
					onEdit(next) { text = next; host.onChange(next); } });
				if (toEnd) editor.scrollToEnd(takeEnd);
				if (focusRequest) { cancelFocus(); focus(); }
			};
			const fail = (error: unknown) => {
				if (lifetime.signal.aborted || host.signal.aborted) return;
				cancelFocus();
				onFail();
				host.report(error);
			};
			try {
				const module = load();
				if (module instanceof Promise) void module.then(open).catch(fail);
				else open(module);
			} catch (error) { fail(error); }
			return () => { lifetime.abort(); editor?.dispose(); editor = undefined; root = undefined; };
		},
		update(next: Partial<PluginMarkdownEditorProps>) {
			if (host.signal.aborted) return;
			current = { ...current, ...next };
			if (current.disabled) cancelFocus();
			editor?.configure(current);
			// Other updates keep what the learner typed, even if the plugin never
			// passed it back.
			if ("value" in next) { text = current.value; editor?.setText(text); }
		},
		focus(doc: Document) {
			cancelFocus();
			if (host.signal.aborted || current.disabled) return;
			if (editor) { focus(); return; }
			focusRequest = new AbortController();
			const options = { capture: true, signal: focusRequest.signal };
			for (const type of ["pointerdown", "keydown", "beforeinput", "compositionstart"]) doc.addEventListener(type, cancelFocus, options);
			doc.defaultView?.addEventListener("blur", cancelFocus, { signal: focusRequest.signal });
		},
		scrollToEnd() {
			if (host.signal.aborted) return;
			toEnd = true;
			editor?.scrollToEnd(takeEnd);
		},
	};
}

export function PluginMarkdownEditor({ editor }: { editor: ReturnType<typeof createMarkdownEditor> }) {
	const root = useRef<HTMLDivElement>(null);
	const [failed, setFailed] = useState(false);
	useLayoutEffect(() => editor.attach(root.current!, () => setFailed(true)), [editor]);
	return <>
		<div ref={root} className="lh-md-editor" hidden={failed} />
		{failed && <p role="alert" className="text-sm text-destructive">Couldn’t load the editor. Reload LearnHarness to try again.</p>}
	</>;
}
