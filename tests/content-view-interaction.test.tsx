import React, { act, useRef, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ChainTableOverlay } from "../components/chain-table.tsx";
import { MermaidOverlay, type TikzFocus } from "../components/session-overlay.tsx";
import { PlanPopup } from "../components/plan-block.tsx";
import { HostDialog } from "../components/host-dialog.tsx";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
const restoreDom = installModalDom(dom);
after(restoreDom);
dom.window.HTMLInputElement.prototype.select = function () {};
const nativeClick = dom.window.HTMLInputElement.prototype.click;
dom.window.HTMLInputElement.prototype.click = function () { if (this.type === "checkbox") this.checked = !this.checked; nativeClick.call(this); };
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
let controller: InteractionLayersController;
function Probe() { controller = useInteractionLayers(); return null; }
const directory = { organization: { version: 1, folders: [], placements: {} },
	sources: [{ id: "note", kind: "notes", label: "A note", createdAt: "now" }] };
async function mount(children: React.ReactNode) {
	document.body.focus();
	globalThis.fetch = async () => Response.json(directory);
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => { root!.render(<InteractionLayersProvider><Probe />
		<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
			<button data-testid="sidebar">Sidebar</button>{children}
		</ServerEventsProvider>
	</InteractionLayersProvider>); });
}
afterEach(async () => {
	await act(async () => { root?.unmount(); }); root = undefined;
	// Flush FocusScope's delayed unmount event while fixture CustomEvent is installed.
	await new Promise(resolve => setTimeout(resolve, 5));
	host?.remove(); globalThis.fetch = originalFetch;
});
async function escape(target: Element = document.body) {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "key", { value: "Escape" });
	await act(async () => { target.dispatchEvent(event); }); return event;
}
async function click(id: string) {
	const target = document.querySelector<HTMLElement>(`[data-testid="${id}"]`); assert.ok(target, id);
	await act(async () => { target.click(); });
}
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"></svg>';

it("the TikZ cover returns focus only after dismissal to an eligible opener", async () => {
	const signal = new AbortController();
	const copiedSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	function Harness() {
		const [tikz, setTikz] = useState<TikzFocus | null>(null);
		return <>
			<button data-testid="tikz-opener" type="button" onClick={({ currentTarget: opener }) => {
				setTikz({ instance: 1, svg: copiedSvg, width: 960, height: 480, signal: signal.signal, opener });
			}}>Expand diagram</button>
			{tikz && <MermaidOverlay tikz={tikz} onClose={() => setTikz(null)} />}
		</>;
	}
	await mount(<Harness />);
	const opener = document.querySelector<HTMLElement>('[data-testid="tikz-opener"]')!;
	const overlay = () => document.querySelector<HTMLElement>('[data-testid="mermaid-overlay"]');
	opener.focus();
	await click("tikz-opener");
	const frame = overlay()!;
	assert.equal(document.activeElement, frame);
	assert.ok(frame.contains(copiedSvg), "the captured SVG is shown in the cover");
	assert.equal((await escape(frame)).defaultPrevented, true);
	assert.equal(overlay(), null);
	assert.equal(document.activeElement, opener);

	await click("tikz-opener");
	assert.ok(overlay());
	await act(async () => signal.abort());
	assert.equal(overlay(), null);
	assert.notEqual(document.activeElement, opener, "retirement is not a user dismissal");
});
for (const kind of ["chains", "diagram", "plan"] as const) {
	it(`${kind} retains content-area bounds, sidebar eligibility and its existing focus policy`, async () => {
		let closes = 0;
		const close = () => { closes++; };
		await mount(kind === "chains" ? <ChainTableOverlay open nodes={[]} chains={[]} sessions={{}} fileSources={{}} onClose={close} />
			: kind === "diagram" ? <MermaidOverlay svg={svg} onClose={close} /> : <PlanPopup messages={[]} onClose={close} />);
		const layer = controller.getTopLayer()!;
		assert.equal(layer.kind, "view"); assert.equal(controller.getActiveModal(), null);
		const frame = layer.rootRef.current!;
		assert.equal(frame.hasAttribute("data-page-surface-frame"), true);
		assert.match(frame.className, /absolute inset-0 z-40/);
		assert.match(frame.className, /bg-background\/80/); assert.match(frame.className, /backdrop-blur-sm/);
		assert.equal(frame.hasAttribute("aria-modal"), false);
		assert.equal(frame.getAttribute("role"), kind === "chains" ? null : "region");
		const sidebar = document.querySelector<HTMLElement>('[data-testid="sidebar"]')!;
		assert.equal(controller.isElementEligible(sidebar), true);
		assert.equal(sidebar.closest("[inert], [aria-hidden='true']"), null);
		if (kind !== "chains") assert.equal(document.activeElement, document.body, "views introduce no modal initial-focus default");
		sidebar.focus(); assert.equal(document.activeElement, sidebar, "no focus containment");
		const event = await escape(sidebar);
		assert.equal(event.defaultPrevented, true); assert.equal(closes, 1);
		const closeButtons = frame.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"],button[aria-label="Close chains"]');
		assert.equal(closeButtons.length, 1, "only one host close per cover");
		const button = closeButtons[0]!;
		assert.equal(button.getAttribute("data-variant"), "ghost");
		assert.equal(button.getAttribute("data-size"), "icon-xs");
		assert.ok(button.querySelector('svg.lucide-x[aria-hidden="true"]'));
		if (kind === "chains") {
			assert.equal(button.getAttribute("title"), "Close chains");
			assert.equal(button.closest("header")?.lastElementChild, button, "close remains at the end of the native TopBar");
			assert.equal(button.hasAttribute("data-page-surface-corner-close"), false);
		} else {
			assert.equal(button.parentElement, frame);
			assert.match(button.className, /absolute right-2 top-2/);
		}
		await act(async () => { (frame.firstElementChild as HTMLElement).click(); });
		assert.equal(closes, 1, "content itself never dismisses the view");
		await act(async () => { frame.click(); });
		assert.equal(closes, 1, "clicking the frame never dismisses a content view");
		const beforeClick = closes;
		await act(async () => { button.click(); });
		assert.equal(closes, beforeClick + 1, "the one close control invokes the supplied callback once");
	});
}

it("pans from a linked Plan node without following the click at the end of the drag", async () => {
	const messages = [{ parts: [{ type: "tool-plan_init", state: "output-available",
		output: { ok: true, tree: { nodes: [{ id: "a", title: "Alpha" }], edges: [], version: 1 } },
	}] }];
	const href = "#message-teaching";
	let followed: string | undefined;
	function LinkedPlan() {
		const [open, setOpen] = useState(true);
		return open && <PlanPopup messages={messages} onClose={() => setOpen(false)}
			nodeLink={() => ({ href, label: "Go to teaching step" })}
			onFollowNode={target => { followed = target; setOpen(false); }} />;
	}
	await mount(<LinkedPlan />);
	const popup = () => document.querySelector('[data-testid="plan-popup"]');
	const viewport = popup()!.querySelector('[data-plan-viewport]')!;
	const graph = viewport.firstElementChild as HTMLElement;
	const link = graph.querySelector("a")!;
	const node = link.querySelector("[data-testid=plan-node-a] rect")!;
	// Linkedom doesn't implement capture or synthesize the pointer's click.
	Object.assign(viewport, { setPointerCapture() {} });
	Object.assign(link, { setPointerCapture() {} });
	const fire = async (type: string, x: number, detail = 0) => {
		const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, { button: 0, pointerId: 1, clientX: x, clientY: 10, detail });
		await act(async () => { node.dispatchEvent(event); });
	};

	const fit = graph.style.transform;
	await act(async () => { popup()!.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click(); });
	const zoomed = graph.style.transform;
	assert.notEqual(zoomed, fit, "zooming above fit enables panning");
	await fire("pointerdown", 10);
	await fire("pointermove", 32);
	await fire("pointerup", 32);
	await fire("click", 32, 1);
	assert.notEqual(graph.style.transform, zoomed, "dragging the linked node pans the canvas");
	assert.ok(popup(), "the synthesized click after a drag does not close Plan");
	assert.equal(followed, undefined);

	await fire("pointerdown", 32);
	await fire("pointerup", 32);
	await fire("click", 32, 1);
	assert.equal(followed, href, "a stationary click still follows the link");
	assert.equal(popup(), null);
});

it("a linked Plan node tolerates pointer jitter: a wobbling press still follows the link", async () => {
	const messages = [{ parts: [{ type: "tool-plan_init", state: "output-available",
		output: { ok: true, tree: { nodes: [{ id: "a", title: "Alpha" }], edges: [], version: 1 } },
	}] }];
	const href = "#message-teaching";
	let followed: string | undefined;
	function LinkedPlan() {
		const [open, setOpen] = useState(true);
		return open && <PlanPopup messages={messages} onClose={() => setOpen(false)}
			nodeLink={() => ({ href, label: "Go to teaching step" })}
			onFollowNode={target => { followed = target; setOpen(false); }} />;
	}
	await mount(<LinkedPlan />);
	const popup = () => document.querySelector('[data-testid="plan-popup"]');
	const viewport = popup()!.querySelector('[data-plan-viewport]')!;
	const node = viewport.querySelector("[data-testid=plan-node-a] rect")!;
	Object.assign(viewport, { setPointerCapture() {} });
	Object.assign(node.closest("a")!, { setPointerCapture() {} });
	const fire = async (type: string, x: number, detail = 0) => {
		const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, { button: 0, pointerId: 1, clientX: x, clientY: 10, detail });
		await act(async () => { node.dispatchEvent(event); });
	};
	await fire("pointerdown", 10);
	await fire("pointermove", 11);
	await fire("pointerup", 11);
	await fire("click", 11, 1);
	assert.equal(followed, href, "a 1px wobble is hand jitter, not a pan: the link still follows");
	assert.equal(popup(), null);
});

it("a child popup owns one Escape; a refusing child consumes it without closing the content view", async () => {
	let closes = 0, popupCloses = 0;
	await mount(<PlanPopup messages={[]} onClose={() => { closes++; }} />);
	const view = controller.getTopLayer()!;
	const popup = document.createElement("div"); document.body.append(popup);
	let unregister = () => {};
	try {
		await act(async () => { unregister = controller.register({ id: "child", kind: "popup", ownerId: view.id,
			rootRef: { current: popup }, onClose: () => { popupCloses++; unregister(); return "closed"; } }); });
		await escape(popup);
		assert.equal(popupCloses, 1); assert.equal(closes, 0);
		await escape(); assert.equal(closes, 1);
		await act(async () => { unregister = controller.register({ id: "busy-child", kind: "popup", ownerId: view.id,
			rootRef: { current: popup }, onClose: () => "blocked" }); });
		assert.equal((await escape()).defaultPrevented, true); assert.equal(closes, 1);
	} finally { await act(async () => { unregister(); }); popup.remove(); }
});

it("a target's claimed Escape remains leaf-owned, and explicit view close controls keep their action", async () => {
	let closes = 0;
	await mount(<MermaidOverlay svg={svg} onClose={() => { closes++; }} />);
	const frame = controller.getTopLayer()!.rootRef.current!;
	const editor = document.createElement("input"); frame.append(editor);
	editor.addEventListener("keydown", event => controller.claimEscape(event));
	assert.equal((await escape(editor)).defaultPrevented, true); assert.equal(closes, 0);
	await click("mermaid-overlay-close"); assert.equal(closes, 1);
});

it("Chains source deletion is a logically owned child and busy Escape never closes either surface", async () => {
	let closes = 0, finishDelete: (() => void) | undefined;
	await mount(<ChainTableOverlay open nodes={[]} chains={[]} sessions={{}} fileSources={{}} onClose={() => { closes++; }} />);
	const viewId = controller.getTopLayer()!.id;
	await click("cluster-checkbox-note"); await click("chain-delete");
	assert.equal(controller.getTopLayer()!.kind, "modal");
	assert.equal(controller.getTopLayer()!.ownerId, viewId, "body-portaled child retains view lifetime ownership");
	globalThis.fetch = async (_url, init) => {
		if (init?.method === "DELETE") await new Promise<void>(resolve => { finishDelete = resolve; });
		return Response.json(directory);
	};
	await click("source-delete-confirm");
	assert.ok(finishDelete);
	assert.equal((await escape()).defaultPrevented, true);
	assert.ok(document.querySelector('[data-testid="delete-source-dialog"]')); assert.equal(closes, 0);
	await act(async () => { finishDelete!(); });
	assert.equal(document.querySelector('[data-testid="delete-source-dialog"]'), null); assert.equal(closes, 0);
	await escape(); assert.equal(closes, 1);
});

it("the full-window picker opts out of duplicate view ownership and inherits the modal owner", async () => {
	let closes = 0;
	function Picker() {
		const [open, setOpen] = useState(true);
		const headingRef = useRef<HTMLHeadingElement>(null);
		return <HostDialog open={open} headingRef={headingRef} onClose={() => { closes++; setOpen(false); return "closed"; }}>
			<h2 ref={headingRef}>Picker</h2>
			<ChainTableOverlay open registerInteraction={false} nodes={[]} chains={[]} sessions={{}} fileSources={{}} onClose={() => { closes++; setOpen(false); }} />
		</HostDialog>;
	}
	await mount(<Picker />);
	assert.equal(controller.getSnapshot().length, 1, "one surface, one registration");
	assert.equal(controller.getTopLayer()!.kind, "modal");
	const close = document.querySelector('[data-testid="chain-table-close"]');
	assert.equal(close?.getAttribute("data-size"), "icon-xs");
	assert.equal(close?.closest("header")?.lastElementChild, close);
	assert.equal(document.querySelectorAll('[data-page-surface-corner-close]').length, 0);
	const modalId = controller.getTopLayer()!.id;
	await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:kbd-find")); });
	const search = document.querySelector<HTMLElement>('[data-testid="chain-table-search"]')!;
	assert.equal(document.activeElement === search, true, "picker-owned Find is not blocked by its own dialog");
	const down = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(down, "key", { value: "ArrowDown" });
	await act(async () => { search.dispatchEvent(down); });
	assert.equal(down.defaultPrevented, true);
	assert.ok(document.querySelector("[data-chain-nav-active]"), "picker-owned arrow navigation remains active");
	await click("cluster-checkbox-note"); await click("chain-delete");
	assert.equal(controller.getTopLayer()!.ownerId, modalId, "no phantom view owner between picker and confirmation");
	await escape(); assert.equal(closes, 0);
	await escape(); assert.equal(closes, 1); assert.equal(controller.getSnapshot().length, 0);
});
