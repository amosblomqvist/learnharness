import React, { act, useCallback, useRef, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { Quote } from "lucide-react";
import { SelectionToolbar } from "../components/selection-toolbar.tsx";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { createCiteAction } from "../components/citation-actions.ts";
import { createSideQuestionActions, SideThreadBody } from "../components/side-thread.tsx";
import { CitationActionsContext } from "../components/citation-chip.tsx";
import { editorSelectionRegistration, resolveCitationRange } from "../components/selection-text.ts";
import { INSERT_CITATION_EVENT } from "../components/path-input.tsx";
import { collectCitations, createTextSelector, serializeCitation, type TutorCitation } from "../src/core/citations.ts";
import type { SideThreadOpenArgs } from "../components/use-side-thread.ts";
import { nativeSelectionAction, selectionActionsFor } from "../components/selection-action-registry.ts";
import { usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { usePlugins } from "../components/plugins.tsx";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";
import { ownPluginQuestionKeys } from "../components/plugin-question-keys.ts";
import { waitForPluginIcon } from "./helpers/plugin-icon.ts";
import type { PluginFrontendContext, PluginSelection } from "../src/core/plugins.ts";
import type { parseHTML } from "linkedom";

/** Linkedom supplies actual markup/events, not browser Selection geometry.
 * This shim models offsets in the test's text nodes, never captures preset
 * DTOs: the real captureSelection/readSourceText path still runs. */
function selectionDom(dom: ReturnType<typeof parseHTML>) {
	const doc = dom.document;
	const rect = { left: 4, top: 4, right: 20, bottom: 16, width: 16, height: 12, x: 4, y: 4, toJSON() {} };
	const range = (start?: Node, from = 0, end = start, to = from, between: Node[] = []) => ({
		startContainer: start!, startOffset: from, endContainer: end!, endOffset: to,
		get commonAncestorContainer() { return this.startContainer === this.endContainer ? this.startContainer : doc.body; },
		cloneRange() { return range(this.startContainer, this.startOffset, this.endContainer, this.endOffset, between); },
		intersectsNode(node: Node) {
			return [this.startContainer, ...between, this.endContainer].some(point => node === point || node.contains(point));
		},
		setStart(node: Node, offset: number) { this.startContainer = node; this.startOffset = offset; },
		setEnd(node: Node, offset: number) { this.endContainer = node; this.endOffset = offset; },
		setStartBefore(node: Node) { this.setStart(node.parentNode!, Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode)); },
		selectNodeContents(node: Node) { this.setStart(node, 0); this.setEnd(node, node.textContent?.length ?? 0); },
		toString() { return this.startContainer.textContent?.slice(this.startOffset, this.endOffset) ?? ""; },
		getBoundingClientRect() { return rect; }, getClientRects() { return [rect]; },
	});
	let selected: ReturnType<typeof range> | null = null;
	const selection = { get rangeCount() { return selected ? 1 : 0; }, get isCollapsed() { return !selected; }, getRangeAt() { return selected!; }, removeAllRanges() { selected = null; } };
	Object.assign(dom.window, { getSelection: () => selection });
	Object.assign(doc, { createRange: () => range() });
	const old = globalThis.getComputedStyle;
	const style = (element: Element) => ({ ...old(element), overflowX: "visible", overflowY: "visible", userSelect: "text" });
	Object.assign(globalThis, { getComputedStyle: style, NodeFilter: { ...globalThis.NodeFilter, SHOW_TEXT: 4 } });
	Object.assign(dom.window, { getComputedStyle: style });
	return { select(node: Node, from: number, to: number, end = node, ...between: Node[]) { selected = range(node, from, end, to, between); }, clear: () => { selected = null; }, selected: () => selected?.toString() ?? "" };
}

it("the real shared toolbar admits only current selection/page/action, owns local keys and closes immediately without clearing a newer selection", async () => {
	let ctx!: PluginFrontendContext, controller!: InteractionLayersController, dom!: ReturnType<typeof selectionDom>;
	let readVisible = true, readDisabled = false, resolveRun!: () => void;
	const runs: PluginSelection[] = [];
	let nativeRuns = 0, outsideKeys = 0;
	function Page({ keyName = "lesson", active = true }: { keyName?: string; active?: boolean }) {
		controller = useInteractionLayers();
		const { manager, snapshot } = usePlugins();
		const bodyRef = useRef<HTMLDivElement>(null);
		const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
		const target = usePageSurfaceBoundary({ active, viewKey: keyName, bodyRef });
		const core = [nativeSelectionAction({ id: "cite", name: "Cite", icon: Quote, onSelect() { nativeRuns++; return true; } }),
			nativeSelectionAction({ id: "ask", name: "Ask", icon: Quote, onSelect() { nativeRuns++; return true; } })];
		return <><div ref={bodyRef} hidden={!active}>
			<div ref={setViewport} tabIndex={-1} data-testid="transcript"><p data-learner-passage="">Learner text</p><p data-source-message-id="m1">Alpha beta gamma</p><p data-source-message-id="m2">Another message</p><p data-source-message-id="c_live">Streaming</p></div>
			<SelectionToolbar viewport={viewport} pageTarget={target} actions={selectionActionsFor(core, snapshot.plugins, manager, { sessionId: "lesson", kind: "teaching", surfaceTarget: target })} />
		</div><aside data-right-panel=""><button data-testid="panel-control" onKeyDown={() => { outsideKeys++; }}>Panel</button></aside></>;
	}
	const f = await mountPluginChrome({ activate(value) {
		ctx = value;
		ctx.registerSelectionAction({ id: "read", name: "Read aloud", visible: () => readVisible, disabledLabel: () => readDisabled ? "Shorten selection" : null,
			run(selection) { runs.push(selection); return new Promise<void>(resolve => { resolveRun = resolve; }); } });
		ctx.registerSelectionAction({ id: "never", name: "Disabled", icon: '<svg data-selection-icon="true" />', disabledLabel: () => "Unavailable", run() { assert.fail("disabled"); } });
	}}, <Page />, { pathname: "/chat/lesson", prepareDom: value => { dom = selectionDom(value); },
		catalogFetch: async () => { const info = pluginInfo(); return Response.json({ plugins: [{ ...info, manifest: { ...info.manifest!, icon: "book-open" } }], directory: "/in-memory-plugins" }); } });
	const toolbar = () => f.document.querySelector<HTMLElement>('[data-testid="selection-toolbar"]');
	const buttons = () => [...(toolbar()?.querySelectorAll("button") ?? [])] as HTMLButtonElement[];
	const text = (id = "m1") => f.document.querySelector(`[data-source-message-id="${id}"]`)!.firstChild!;
	async function show(start = 0, end = 5, id = "m1") {
		await act(async () => {
			dom.select(text(id), start, end);
			f.document.dispatchEvent(new window.Event("selectionchange"));
			await new Promise(resolve => setTimeout(resolve, 20));
		});
	}
	async function key(target: EventTarget, value: string, extra: Partial<KeyboardEvent> = {}) {
		const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: value, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, ...extra });
		await act(async () => { controller.captureKeyDown(event as KeyboardEvent); target.dispatchEvent(event); });
		return event;
	}
	try {
		await show();
		assert.deepEqual(buttons().map(button => button.textContent), ["Cite", "Ask", "Read aloud", "Unavailable"]);
		assert.ok(await waitForPluginIcon(() => buttons()[2]?.querySelector(".lucide-book-open")), "selection actions inherit the owner's manifest icon");
		assert.ok(buttons()[0]?.querySelector(".lucide-quote"), "native icon is unchanged");
		assert.ok(buttons()[3]?.querySelector("[data-selection-icon]"), "explicit selection SVG wins over the manifest icon");
		const transcript = f.document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
		const tab = await key(transcript, "Tab");
		assert.ok(tab.defaultPrevented, "provider prevents native Tab");
		assert.ok(f.document.activeElement === buttons()[0], "explicit toolbar binding still enters visible selection actions");
		await key(buttons()[0]!, "End"); assert.ok(f.document.activeElement === buttons()[2], "disabled final button skipped");
		await key(buttons()[2]!, "ArrowLeft"); assert.ok(f.document.activeElement === buttons()[1]);
		await key(buttons()[1]!, "Home"); assert.ok(f.document.activeElement === buttons()[0]);
		const escape = await key(buttons()[0]!, "Escape");
		assert.ok(!toolbar()); assert.ok(escape.defaultPrevented && controller.isEscapeOwned(escape as KeyboardEvent), "same Escape cannot abort/dictate on background");
		assert.equal(nativeRuns, 0);

		await show();
		const panel = f.document.querySelector<HTMLElement>('[data-testid="panel-control"]')!;
		await key(panel, "Tab"); await key(panel, "Tab", { shiftKey: true });
		assert.equal(outsideKeys, 2, "panel keys not intercepted by toolbar");
		assert.ok(f.document.activeElement !== buttons()[0]);
		const displayed = buttons()[2]!;
		readDisabled = true;
		await f.click(displayed);
		assert.equal(runs.length, 0); assert.equal(buttons()[2]?.textContent, "Shorten selection");
		readDisabled = false; await act(async () => ctx.refreshActions());
		assert.equal(buttons()[2]?.disabled, false);
		readVisible = false; await f.click(buttons()[2]!);
		assert.equal(runs.length, 0); assert.deepEqual(buttons().map(button => button.textContent), ["Cite", "Ask", "Unavailable"]);
		readVisible = true; await act(async () => ctx.refreshActions());
		const old = buttons()[2]!;
		// Selection changes *before* its queued selectionchange is processed.
		dom.select(text(), 6, 10);
		await f.click(old); assert.equal(runs.length, 0); assert.equal(dom.selected(), "beta"); assert.ok(!toolbar());

		await show(6, 10);
		await f.click(buttons()[2]!);
		assert.ok(!toolbar()); assert.equal(dom.selected(), ""); assert.equal(runs[0]?.text, "beta"); assert.equal(runs[0]?.signal.aborted, false);
		await show(0, 5);
		assert.ok(buttons()[2]?.disabled); assert.equal(buttons()[2]?.getAttribute("aria-busy"), "true");
		await act(async () => resolveRun());
		assert.equal(dom.selected(), "Alpha", "old run settlement never clears a new selection");
		assert.equal(buttons()[2]?.disabled, false);
		const stale = buttons()[2]!;
		const covering = f.document.createElement("div"); f.document.body.append(covering);
		let retire!: () => void;
		await act(async () => { retire = controller.register({ id: "cover", kind: "modal", ownerId: null, rootRef: { current: covering }, onClose: () => "blocked" }); });
		assert.ok(!toolbar());
		await f.click(stale); assert.equal(runs.length, 1);
		assert.equal(runs[0]!.signal.aborted, false, "coverage does not expire invocation page");
		await act(async () => retire()); covering.remove();
		await show(0, 5, "c_live"); assert.ok(!toolbar(), "live streaming text never offers source actions");
		await act(async () => {
			dom.select(text(), 0, 5, text("m2"));
			f.document.dispatchEvent(new window.Event("selectionchange"));
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		assert.ok(!toolbar(), "a selection crossing native message identities is ineligible");
		await act(async () => {
			dom.select(f.document.querySelector('[data-learner-passage]')!.firstChild!, 0, 5, text());
			f.document.dispatchEvent(new window.Event("selectionchange"));
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		assert.ok(!toolbar(), "a learner-to-tutor selection is not a single tutor passage");
		await show(0, 5);
		const sourceEscape = await key(transcript, "Escape");
		assert.ok(!toolbar() && sourceEscape.defaultPrevented && controller.isEscapeOwned(sourceEscape as KeyboardEvent));
		await show(0, 5);
		await f.render(<Page keyName="other" active={false} />);
		assert.ok(!toolbar()); assert.equal(runs[0]!.signal.aborted, true);
		await f.render(<Page keyName="lesson" />);
		assert.ok(!toolbar(), "re-entering retained page never revives prior toolbar");
	} finally { await f.close(); }
});

it("passes the same pasteable block Markdown and selector to real Ask, Cite and plugin actions", async () => {
	const table = "| Key | Value |\n| --- | --- |\n| entry | **highlight** |";
	const diagram = "```mermaid title=source\nflowchart LR\nAlpha --> Beta\n```";
	const plugin = "```lesson title=source\nfirst line\n```";
	const markdown = ["Opening", table, diagram, plugin, "Ending"].join("\n\n");
	const wanted = ["ening", table, diagram, plugin, "Ending"].join("\n\n");
	let dom!: ReturnType<typeof selectionDom>;
	let passage: SideThreadOpenArgs["passage"];
	let cited: ReturnType<typeof collectCitations>[number]["citation"] | undefined;
	let pluginRun: PluginSelection | undefined;
	const shown: Array<Range | null> = [];
	function Page({ saved = [] }: { saved?: TutorCitation[] }) {
		const { manager, snapshot } = usePlugins();
		const bodyRef = useRef<HTMLDivElement>(null);
		const composer = useRef<HTMLDivElement>(null);
		const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
		const target = usePageSurfaceBoundary({ active: true, viewKey: "lesson", bodyRef });
		const core = [createCiteAction({ chatId: "lesson", composer: () => composer.current, openEditor() {} }),
			...createSideQuestionActions({ open(args) { passage = args.passage; } })];
		return <div ref={bodyRef}>
			<div ref={setViewport} tabIndex={-1}><div data-source-message-id="m1"><MessageResponse>{markdown}</MessageResponse></div></div>
			<div ref={composer} id="citation-composer" />
			<SelectionToolbar viewport={viewport} pageTarget={target} actions={selectionActionsFor(core, snapshot.plugins, manager, { sessionId: "lesson", kind: "teaching", surfaceTarget: target })} />
			{saved.length > 0 && <CitationActionsContext.Provider value={{ openSource: citation => shown.push(resolveCitationRange(viewport!, citation.messageId, citation)) }}>
				<SideThreadBody state={{ threadId: "side", segmentId: "m1", answering: false, streamText: "", mode: "panel", anchor: { kind: "composer" }, messages: [
					{ id: "question", role: "user", text: "Why?", at: "", quotes: saved.map(q => q.text), quoteCitations: saved.map(serializeCitation) },
				] }} onAsk={async () => false} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}} />
			</CitationActionsContext.Provider>}
		</div>;
	}
	const f = await mountPluginChrome({ activate(ctx) {
		ctx.registerCodeBlock({ language: "lesson", mount(container) { container.textContent = "Plugin preview"; } });
		ctx.registerSelectionAction({ id: "save", name: "Save selection", run(selection) { pluginRun = selection; } });
	} }, <Page />, { pathname: "/chat/lesson", prepareDom: value => { dom = selectionDom(value); } });
	try {
		const composer = f.document.querySelector("#citation-composer")!;
		composer.addEventListener(INSERT_CITATION_EVENT, event => { cited = collectCitations((event as CustomEvent).detail.link)[0]?.citation; });
		const message = f.document.querySelector('[data-source-message-id="m1"]')!;
		const cell = message.querySelector("td strong")!.firstChild!;
		const prose = (value: string) => [...message.querySelectorAll("p")].find(p => p.textContent === value)!.firstChild!;
		const mermaid = message.querySelector('[data-testid="md-mermaid"]')!;
		const mounted = message.querySelector('[data-plugin-renderer="Plugin code block (lesson)"]')!;
		for (const name of ["Ask", "Cite", "Save selection"]) {
			await act(async () => {
				dom.select(prose("Opening"), 2, 6, prose("Ending"), cell, mermaid, mounted);
				f.document.dispatchEvent(new window.Event("selectionchange"));
				await new Promise(resolve => setTimeout(resolve, 20));
			});
			const button = [...f.document.querySelectorAll<HTMLButtonElement>('[data-testid="selection-toolbar"] button')].find(button => button.textContent === name);
			assert.ok(button, name);
			await f.click(button);
		}
		assert.ok(passage && cited && pluginRun);
		assert.equal(passage.text, wanted);
		assert.equal(cited.text, wanted);
		assert.equal(pluginRun.text, wanted);
		assert.equal(pluginRun.markdown, wanted);
		const { start, end: stop, prefix, suffix } = cited;
		assert.deepEqual(passage.selector, { start, end: stop, prefix, suffix });
		assert.deepEqual(pluginRun.selector, passage.selector);
		assert.equal(start, 2);
		assert.equal(prefix, "Op");
		assert.equal(suffix, "");
		const legacyText = ["Opening", "Key", "Value", "entry", "highlight", "Plugin preview", "Ending"].join("\n");
		const idx = legacyText.indexOf("highlight");
		const legacy = { version: 1 as const, chatId: "lesson", messageId: "m1", ...createTextSelector(legacyText, idx, idx + 4)! };
		await f.render(<Page saved={[legacy, cited]} />);
		const links = [...f.document.querySelectorAll<HTMLButtonElement>('[data-testid="side-passage-link"]')];
		assert.deepEqual(links.map(link => link.title), ["Show in the lesson", "Show in the lesson"]);
		for (const link of links) await f.click(link);
		assert.deepEqual(shown.map(range => range && [range.startContainer, range.startOffset, range.endContainer, range.endOffset]), [
			[cell, 0, cell, 4], [prose("Opening"), 2, prose("Ending"), 6],
		]);
		await f.render(<div id="pasted"><MessageResponse>{pluginRun.text}</MessageResponse></div>);
		const pasted = f.document.querySelector("#pasted")!;
		assert.ok(pasted.querySelector("table td strong"));
		assert.ok(pasted.querySelector('[data-testid="md-mermaid"] svg.pele'));
		assert.equal(pasted.querySelector("[data-plugin-renderer]")?.textContent, "Plugin preview");
	} finally { await f.close(); }
});

it("a selected editor fragment uses the shared toolbar without cycling or submitting the question", async () => {
	let context: ReturnType<ReturnType<typeof editorSelectionRegistration>>;
	let controller!: InteractionLayersController;
	const runs: PluginSelection[] = [];
	let nativePredicateCalls = 0, cycles = 0, submits = 0;
	let text = "first";
	function Page() {
		controller = useInteractionLayers();
		const { manager, snapshot } = usePlugins();
		const body = useRef<HTMLDivElement>(null);
		const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
		const target = usePageSurfaceBoundary({ active: true, viewKey: "lesson", bodyRef: body });
		const editorRef = useCallback((root: HTMLDivElement | null) => {
			if (!root?.parentElement) return;
			const mount = new AbortController();
			context = editorSelectionRegistration({
				container: root.parentElement, scope: { kind: "plugin-question", pluginId: "coding-questions", questionId: "q", messageId: "m" },
				sessionId: "lesson", signal: mount.signal, current: () => true,
			})(root, () => ({ text, from: 6, to: 6 + text.length, rect: { left: 3, top: 3, right: 12, bottom: 12 }, language: "js" }));
			return () => mount.abort();
		}, []);
		return <div ref={body}>
			<div ref={setViewport}><p data-source-message-id="m">Tutor prose</p></div>
			<div><div ref={editorRef} data-testid="code-editor"><div contentEditable tabIndex={0} data-testid="code-input" /></div></div>
			<SelectionToolbar viewport={viewport} pageTarget={target} actions={selectionActionsFor([
				nativeSelectionAction({ id: "cite", name: "Cite", icon: Quote, onSelect: () => assert.fail("not a tutor quote") }),
			], snapshot.plugins, manager, { sessionId: "lesson", kind: "teaching", surfaceTarget: target })} />
		</div>;
	}
	const fixture = await mountPluginChrome({ activate(ctx) {
		ctx.registerSelectionAction({ id: "legacy", name: "Legacy", visible() { nativePredicateCalls++; return true; }, run() {} });
		ctx.registerSelectionAction({ id: "notes", name: "Add to Notes", sources: ["message", "plugin-question"], run(selection) { runs.push(selection); } });
	}}, <Page />, { pathname: "/chat/lesson", prepareDom: dom => { selectionDom(dom); } });
	const releaseOwner = ownPluginQuestionKeys({
		eligible: () => true, contains: () => false, key: () => "pass", submit() { submits++; }, cycle() { cycles++; },
	});
	const toolbar = () => fixture.document.querySelector<HTMLElement>('[data-testid="selection-toolbar"]');
	const input = fixture.document.querySelector<HTMLElement>('[data-testid="code-input"]')!;
	const button = () => toolbar()?.querySelector<HTMLButtonElement>("button")!;
	const captureKey = async (target: EventTarget, key: string, ctrlKey = false) => {
		const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }),
			{ key, ctrlKey, shiftKey: false, altKey: false, metaKey: false, isComposing: false });
		Object.defineProperty(event, "target", { value: target });
		await act(async () => { controller.captureKeyDown(event as KeyboardEvent); });
		return event;
	};
	const highlight = async () => {
		await act(async () => {
			input.focus();
			context.changed();
			await new Promise(resolve => setTimeout(resolve, 20));
		});
	};
	try {
		await highlight();
		assert.equal(button()?.textContent, "Add to Notes");
		assert.equal(nativePredicateCalls, 0);
		assert.ok((await captureKey(input, "Tab")).defaultPrevented);
		assert.equal(fixture.document.activeElement, button(), "same physical Tab enters the toolbar before the dock cycles");
		assert.equal(cycles, 0);
		await captureKey(button(), "Enter", true);
		assert.equal(submits, 0);
		// If the editor's range changed after paint, the old action cannot
		// append either its own stale text or the replacement selection.
		text = "second";
		await fixture.click(button());
		assert.equal(runs.length, 0);
		assert.equal(toolbar(), null);
		await highlight();
		await fixture.click(button());
		assert.equal(runs.length, 1);
		assert.equal(runs[0]?.markdown, "\x60\x60\x60js\nsecond\n\x60\x60\x60");
		assert.deepEqual(runs[0]?.selector, { start: 6, end: 12, prefix: "", suffix: "" });
		assert.equal(submits, 0);
	} finally { releaseOwner(); await fixture.close(); }
});
