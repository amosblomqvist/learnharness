import React, { act, useRef, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { Quote } from "lucide-react";
import { SelectionToolbar } from "../components/selection-toolbar.tsx";
import { nativeSelectionAction, selectionActionsFor } from "../components/selection-action-registry.ts";
import { usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { usePlugins } from "../components/plugins.tsx";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";
import { waitForPluginIcon } from "./helpers/plugin-icon.ts";
import type { PluginFrontendContext, PluginSelection } from "../src/core/plugins.ts";
import type { parseHTML } from "linkedom";

/** Linkedom supplies actual markup/events, not browser Selection geometry.
 * This shim models offsets in the test's text nodes, never captures preset
 * DTOs: the real captureSelection/readSourceText path still runs. */
function selectionDom(dom: ReturnType<typeof parseHTML>) {
	const doc = dom.document;
	const rect = { left: 4, top: 4, right: 20, bottom: 16, width: 16, height: 12, x: 4, y: 4, toJSON() {} };
	const range = (start?: Node, from = 0, end = start, to = from) => ({
		startContainer: start!, startOffset: from, endContainer: end!, endOffset: to,
		get commonAncestorContainer() { return this.startContainer === this.endContainer ? this.startContainer : doc.body; },
		cloneRange() { return range(this.startContainer, this.startOffset, this.endContainer, this.endOffset); },
		intersectsNode(node: Node) { return node === this.startContainer || node.contains(this.startContainer) || node === this.endContainer || node.contains(this.endContainer); },
		setStart(node: Node, offset: number) { this.startContainer = node; this.startOffset = offset; },
		setEnd(node: Node, offset: number) { this.endContainer = node; this.endOffset = offset; },
		selectNodeContents(node: Node) { this.setStart(node, 0); this.setEnd(node, node.textContent?.length ?? 0); },
		toString() { return this.startContainer.textContent?.slice(this.startOffset, this.endOffset) ?? ""; },
		getBoundingClientRect() { return rect; }, getClientRects() { return [rect]; },
	});
	let selected: ReturnType<typeof range> | null = null;
	const selection = { get rangeCount() { return selected ? 1 : 0; }, get isCollapsed() { return !selected; }, getRangeAt() { return selected!; }, removeAllRanges() { selected = null; } };
	Object.assign(dom.window, { getSelection: () => selection });
	Object.defineProperty(doc, "createRange", { configurable: true, value: () => range() }); // installModalDom defines it read-only
	const old = globalThis.getComputedStyle;
	const style = (element: Element) => ({ ...old(element), overflowX: "visible", overflowY: "visible", userSelect: "text" });
	Object.assign(globalThis, { getComputedStyle: style, NodeFilter: { ...globalThis.NodeFilter, SHOW_TEXT: 4 } });
	Object.assign(dom.window, { getComputedStyle: style });
	return { select(node: Node, from: number, to: number, end = node) { selected = range(node, from, end, to); }, clear: () => { selected = null; }, selected: () => selected?.toString() ?? "" };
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
