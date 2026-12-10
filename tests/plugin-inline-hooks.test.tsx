import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import {
	MessageResponse,
	messageStreamdownPlugins,
	scopedRehypePlugins,
	streamdownPlugins,
} from "../components/ai-elements/message.tsx";
import { rehypeTranscriptMath } from "../components/transcript-math.ts";
import { Reasoning, ReasoningContent } from "../components/ai-elements/reasoning.tsx";
import { HostMarkdown } from "../components/host-markdown.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { attachInlineDecoratorEvents } from "../components/inline-decorator-events.ts";
import { getActiveInlineDecoratorSource, setActiveInlineDecoratorSource } from "../components/md-inline-decorators.ts";
import { CatalogReadmeMarkdown, PassiveMarkdown } from "../components/passive-markdown.tsx";
import { PluginFrontendManager, type PluginHost } from "../components/plugin-manager.ts";
import { PluginManagerContext, PluginsProvider } from "../components/plugins.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { QuestionPreview } from "../components/question-preview.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { createPluginUiStore, PluginUiHost } from "../components/plugin-ui-host.tsx";
import { SelectionToolbar } from "../components/selection-toolbar.tsx";
import { captureSelection, readSourceText, selectorFromBoundaries } from "../components/selection-text.ts";
import { SideThreadBody } from "../components/side-thread.tsx";
import { buildPluginSideChatOpenArgs, sideThreadReducer, type SideThreadState } from "../components/use-side-thread.ts";
import { parseSideAskInput, serializeCitation, SIDE_QUESTION_MAX_CHARS, SIDE_QUOTE_MAX_CHARS, type AskToolInput, type LhMessage, type PluginFrontendContext, type PluginFrontendModule, type PluginInfo, type PluginInlineDecoratorEvent, type PluginInlineDecoratorScope, type PluginSurfaceTarget, type QuizToolInput } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

const tick = async () => {
	for (let i = 0; i < 12; i++) await Promise.resolve();
};

function pluginInfo(id = "glossary-fixture", overrides: Partial<PluginInfo> = {}): PluginInfo {
	return {
		id,
		origin: "community",
		enabled: true,
		status: "active",
		revision: "rev-1",
		manifest: {
			apiVersion: 1,
			id,
			name: `Plugin ${id}`,
			version: "1.0.0",
			minAppVersion: "0.8.0",
			main: "main.js",
		},
		...overrides,
	};
}

function makeManager(frontend: PluginFrontendModule, overrides: Partial<PluginHost> = {}) {
	let currentPath = "/chat/chat-1";
	const host: PluginHost = {
		fetch: async () => Response.json({ plugins: [], directory: "/tmp/plugins" }),
		importModule: async () => frontend,
		pathname: () => currentPath,
		navigate: (path) => {
			currentPath = path;
		},
		...overrides,
	};
	return {
		manager: new PluginFrontendManager(host),
		setPath(next: string) {
			currentPath = next;
		},
	};
}

async function withDom<T>(run: (dom: ReturnType<typeof parseHTML>) => Promise<T>): Promise<T> {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const globals = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		Text: dom.window.Text,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		SVGElement: dom.window.SVGElement,
		ShadowRoot: dom.window.ShadowRoot,
		MouseEvent: dom.window.MouseEvent,
		KeyboardEvent: dom.window.KeyboardEvent,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		FocusEvent: dom.window.FocusEvent ?? dom.window.Event,
		PointerEvent: dom.window.PointerEvent ?? dom.window.MouseEvent,
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	const restoreModal = installModalDom(dom);
	try {
		return await run(dom);
	} finally {
		setActiveInlineDecoratorSource(null);
		restoreModal();
		for (const [k, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, k, desc);
			else Reflect.deleteProperty(globalThis, k);
		}
	}
}

describe("Slice 1A core inline decorator hooks (Streamdown 2.5.0 E2E)", () => {
	it("bounds scopedRehypePlugins to 4 scopes and keeps streamdownPlugins constant", () => {
		assert.deepEqual(Object.keys(scopedRehypePlugins).sort(), [
			"practice:prompt",
			"practice:settled",
			"teaching:prompt",
			"teaching:settled",
		]);
		assert.ok(streamdownPlugins.math);
		assert.ok(streamdownPlugins.code);
		// Streamdown ProcessorCache keys plugins by function.name: keep rehypeTranscriptMath and rehypeMathNoop explicitly named and distinct
		assert.equal(rehypeTranscriptMath.name, "rehypeTranscriptMath");
		const messageMathRehype = (messageStreamdownPlugins.math as { rehypePlugin?: { name?: string } } | undefined)?.rehypePlugin;
		const defaultMathRehype = (streamdownPlugins.math as { rehypePlugin?: { name?: string } } | undefined)?.rehypePlugin;
		assert.equal(messageMathRehype?.name, "rehypeMathNoop");
		assert.notEqual(messageMathRehype, defaultMathRehype);
	});

	it("renders spans on rev 0->1, clears on settled->prompt, restores on prompt->settled, clears on stop(life), and leaves streaming & HostMarkdown undecorated", async () => {
		await withDom(async (dom) => {
			let pluginCtx!: PluginFrontendContext;
			let activeTerms = ["ATP"];
			const { manager } = makeManager({
				activate(ctx) {
					pluginCtx = ctx;
				},
			});
			const releaseSource = setActiveInlineDecoratorSource({
				getDecorators: (scope) => manager.getInlineDecorators(scope),
			});
			const root = createRoot(dom.document.getElementById("root")!);
			const host = dom.document.getElementById("root")!;

			let scope: PluginInlineDecoratorScope = "practice:settled";
			let staticRenderCount = 0;
			function TrackedStatic({ text, decorationScope }: { text: string; decorationScope: PluginInlineDecoratorScope }) {
				staticRenderCount++;
				return <MessageResponse mode="static" decorationScope={decorationScope}>{text}</MessageResponse>;
			}
			const renderAll = async () => {
				await act(async () => {
					root.render(
						<PluginManagerContext.Provider value={manager}>
							<div data-testid="settled-host">
								<TrackedStatic text={"ATP powers active transport and GTP regulates signaling. `ATP` and $ATP$.\n\n$$\nATP\n$$"} decorationScope={scope} />
							</div>
							<div data-testid="streaming-host">
								<MessageResponse streaming decorationScope="teaching:settled">ATP streaming text</MessageResponse>
							</div>
							<div data-testid="host-md">
								<HostMarkdown text="ATP inside host markdown" />
							</div>
						</PluginManagerContext.Provider>,
					);
				});
			};

			try {
				manager.reconcile([pluginInfo()]);
				await tick();
				await renderAll();

				// Initially 0 spans
				assert.equal(host.querySelectorAll('[data-testid="settled-host"] .lh-plugin-inline-decorator').length, 0);

				// Register decorator -> rev 0 -> 1 -> renders prose ATP + inline $ATP$ (skips inline code and display math!)
				await act(async () => {
					pluginCtx.registerInlineDecorator({
						id: "terms",
						match(text) {
							const out: Array<{ start: number; end: number; key: string }> = [];
							for (const term of activeTerms) {
								let from = 0;
								while (true) {
									const idx = text.indexOf(term, from);
									if (idx < 0) break;
									out.push({ start: idx, end: idx + term.length, key: term.toLowerCase() });
									from = idx + term.length;
								}
							}
							return out;
						},
					});
				});

				const settledSpans = () => [...host.querySelectorAll('[data-testid="settled-host"] .lh-plugin-inline-decorator')];
				assert.equal(settledSpans().length, 2);
				assert.deepEqual(settledSpans().map((s) => s.textContent), ["ATP", "ATP"]);
				assert.equal(settledSpans()[0]!.getAttribute("data-plugin-decorator"), "glossary-fixture/terms");
				assert.equal(settledSpans()[0]!.getAttribute("data-decorator-key"), "atp");
				assert.equal(settledSpans()[0]!.getAttribute("data-decorator-scope"), "practice:settled");
				assert.equal(settledSpans()[0]!.getAttribute("tabindex"), "0");
				assert.equal(settledSpans()[0]!.getAttribute("role"), null);
				assert.equal(settledSpans()[1]!.querySelector('.katex[data-tex="ATP"]') !== null, true);
				assert.equal(host.querySelectorAll('[data-testid="settled-host"] .katex span.lh-plugin-inline-decorator').length, 0);
				assert.equal(host.querySelectorAll('[data-testid="settled-host"] code .lh-plugin-inline-decorator').length, 0);
				assert.equal(host.querySelectorAll('[data-testid="settled-host"] .katex-display .lh-plugin-inline-decorator').length, 0);
				assert.equal(host.querySelectorAll('[data-testid="settled-host"] .lh-plugin-inline-decorator .katex-display').length, 0);

				// Streaming and HostMarkdown NEVER decorated
				assert.equal(host.querySelectorAll('[data-testid="streaming-host"] .lh-plugin-inline-decorator').length, 0);
				assert.equal(host.querySelectorAll('[data-testid="host-md"] .lh-plugin-inline-decorator').length, 0);

				// refreshInlineDecorators picks up newly added term GTP (rev 1 -> 2)
				activeTerms = ["ATP", "GTP"];
				await act(async () => {
					pluginCtx.refreshInlineDecorators();
				});
				assert.deepEqual(settledSpans().map((s) => s.textContent), ["ATP", "GTP", "ATP"]);

				// Flip practice:settled -> practice:prompt -> ZERO spans (spoiler-safe!)
				scope = "practice:prompt";
				await renderAll();
				assert.equal(settledSpans().length, 0, "prompt scope must clear all default spans immediately");

				// Flip practice:prompt -> practice:settled -> spans restored!
				scope = "practice:settled";
				await renderAll();
				assert.deepEqual(settledSpans().map((s) => s.textContent), ["ATP", "GTP", "ATP"]);

				// Unrelated snapshot update (registerView / refreshActions) does NOT re-render MessageResponse
				const rendersBefore = staticRenderCount;
				await act(async () => {
					pluginCtx.registerView({ id: "overview", name: "Overview", mount() {} });
					pluginCtx.refreshActions();
				});
				assert.equal(staticRenderCount, rendersBefore);

				// Disable plugin -> stop(life) clears decorators and bumps decoratorRevision -> 0 spans!
				await act(async () => {
					manager.reconcile([pluginInfo("glossary-fixture", { enabled: false, status: "disabled" })]);
				});
				assert.equal(settledSpans().length, 0, "disabling plugin must clear all inline spans immediately");
			} finally {
				await act(async () => root.unmount());
				releaseSource();
				await manager.dispose();
			}
		});
	});

	it("preserves exact readSourceText and captureSelection offsets across decorated spans", async () => {
		await withDom(async (dom) => {
			const viewport = dom.document.createElement("div");
			dom.document.body.appendChild(viewport);

			const plain = dom.document.createElement("div");
			plain.setAttribute("data-source-message-id", "msg-plain");
			plain.innerHTML = "<p>The enzyme ATP synthase generates ATP rapidly.</p>";

			const decorated = dom.document.createElement("div");
			decorated.setAttribute("data-source-message-id", "msg-dec");
			decorated.innerHTML =
				'<p>The enzyme <span class="lh-plugin-inline-decorator" data-plugin-decorator="g/terms" data-decorator-key="atp" data-decorator-scope="teaching:settled" tabindex="0">ATP</span> synthase generates <span class="lh-plugin-inline-decorator" data-plugin-decorator="g/terms" data-decorator-key="atp" data-decorator-scope="teaching:settled" tabindex="0">ATP</span> rapidly.</p>';

			viewport.appendChild(plain);
			viewport.appendChild(decorated);

			const plainText = readSourceText([plain]);
			const decText = readSourceText([decorated]);
			assert.equal(decText.text, plainText.text);

			// Verify selectorFromBoundaries + captureSelection starting before first decorated span and ending inside second decorated span
			const p = decorated.querySelector("p")!;
			const firstText = p.childNodes[0]!; // "The enzyme "
			const secondSpanText = p.querySelectorAll("span")[1]!.firstChild!; // "ATP"

			const directSelector = selectorFromBoundaries(
				decText.text,
				decText.chunks,
				{ node: firstText, offset: 4 },
				{ node: secondSpanText, offset: 2 },
			);
			assert.ok(directSelector);
			assert.equal(directSelector.text, "enzyme ATP synthase generates AT");

			// Faithful DOM-order Range shim for linkedom (which lacks Range.setStart/intersectsNode)
			const orderedNodes = (rootNode: Node): Node[] => {
				const list: Node[] = [];
				const walk = (n: Node) => {
					list.push(n);
					for (const c of Array.from(n.childNodes)) walk(c);
				};
				walk(rootNode);
				return list;
			};
			const makeRange = (startContainer: Node, startOffset: number, endContainer: Node, endOffset: number): Range => {
				const r = {
					startContainer,
					startOffset,
					endContainer,
					endOffset,
					cloneRange: () => makeRange(r.startContainer, r.startOffset, r.endContainer, r.endOffset),
					setStart: (n: Node, o: number) => {
						r.startContainer = n;
						r.startOffset = o;
					},
					setEnd: (n: Node, o: number) => {
						r.endContainer = n;
						r.endOffset = o;
					},
					setStartBefore: (n: Node) => {
						r.startContainer = n.parentNode!;
						r.startOffset = Array.from(n.parentNode!.childNodes).indexOf(n as ChildNode);
					},
					setEndAfter: (n: Node) => {
						r.endContainer = n.parentNode!;
						r.endOffset = Array.from(n.parentNode!.childNodes).indexOf(n as ChildNode) + 1;
					},
					intersectsNode: (n: Node) => {
						const nodes = orderedNodes(viewport);
						const a = nodes.indexOf(r.startContainer);
						const b = nodes.indexOf(r.endContainer);
						const idx = nodes.indexOf(n);
						return a >= 0 && b >= 0 && idx >= Math.min(a, b) && idx <= Math.max(a, b);
					},
				};
				return r as unknown as Range;
			};
			const range = makeRange(firstText, 4, secondSpanText, 2);
			if (!dom.window.getComputedStyle) {
				(dom.window as unknown as Record<string, unknown>).getComputedStyle = () => ({ userSelect: "text" });
			}
			const selection = {
				isCollapsed: false,
				rangeCount: 1,
				getRangeAt: () => range,
			} as unknown as Selection;

			const captured = captureSelection(viewport, selection);
			assert.ok(captured);
			assert.equal(captured.messageId, "msg-dec");
			assert.equal(captured.selector.text, "enzyme ATP synthase generates AT");
			assert.equal(captured.selector.start, plainText.text.indexOf("enzyme ATP synthase generates AT"));
			assert.equal(captured.selector.end, captured.selector.start + "enzyme ATP synthase generates AT".length);
			assert.deepEqual(captured.selector, directSelector);
		});
	});

	it("delegates hover, keyboard focus, click, Enter/Space on session root while suppressing drag-select focusin and non-collapsed click", async () => {
		await withDom(async (dom) => {
			const enters: PluginInlineDecoratorEvent[] = [];
			const leaves: PluginInlineDecoratorEvent[] = [];
			const activates: PluginInlineDecoratorEvent[] = [];

			const { manager } = makeManager({
				activate(ctx) {
					ctx.registerInlineDecorator({
						id: "terms",
						match: () => [],
						onEnter: (e) => enters.push(e),
						onLeave: (e) => leaves.push(e),
						onActivate: (e) => activates.push(e),
					});
				},
			});
			manager.reconcile([pluginInfo()]);
			await tick();

			let clock = 1_000;
			const scopeEl = dom.document.createElement("div");
			scopeEl.innerHTML =
				'<div data-source-message-id="msg-42"><p>See <span id="term" class="lh-plugin-inline-decorator" data-plugin-decorator="glossary-fixture/terms" data-decorator-key="atp" data-decorator-scope="teaching:settled" tabindex="0">ATP</span> here.</p></div>';
			dom.document.body.appendChild(scopeEl);
			const span = scopeEl.querySelector("#term") as HTMLElement;

			let collapsed = true;
			(dom.window as unknown as Record<string, unknown>).getSelection = () => ({ isCollapsed: collapsed });

			const detach = attachInlineDecoratorEvents({
				root: scopeEl,
				manager,
				controller: null,
				now: () => clock,
			});

			try {
				// 1. Mouse drag-select: pointerdown -> focusin within 300ms MUST NOT fire onEnter
				const pd = new dom.window.Event("pointerdown", { bubbles: true });
				span.dispatchEvent(pd);
				clock += 50;
				span.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
				assert.equal(enters.length, 0, "focusin during pointerdown/drag must be suppressed");

				// Non-collapsed click after drag MUST NOT fire onActivate
				collapsed = false;
				span.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
				span.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
				assert.equal(activates.length, 0, "click with active text selection must be suppressed");

				// focusin within 300ms after pointerup STILL suppressed
				clock += 100;
				span.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
				assert.equal(enters.length, 0, "focusin within 300ms of pointer interaction must be suppressed");

				// 2. Collapsed click fires onActivate with live element & sourceMessageId
				collapsed = true;
				span.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
				assert.equal(activates.length, 1);
				assert.equal(activates[0]!.element, span);
				assert.equal(activates[0]!.key, "atp");
				assert.equal(activates[0]!.matchedText, "ATP");
				assert.equal(activates[0]!.scope, "teaching:settled");
				assert.equal(activates[0]!.sourceMessageId, "msg-42");
				assert.equal(activates[0]!.element.closest("[data-source-message-id]")?.getAttribute("data-source-message-id"), "msg-42");

				// 3. Keyboard Tab focus (after keydown or >300ms) fires onEnter with inputType "keyboard"
				clock += 400;
				span.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
				assert.equal(enters.length, 1);
				assert.equal(enters[0]!.inputType, "keyboard");
				assert.equal(enters[0]!.key, "atp");

				// Enter key activates
				const enterEvt = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" });
				span.dispatchEvent(enterEvt);
				assert.equal(activates.length, 2);
				assert.equal(activates[1]!.inputType, "keyboard");
				assert.equal(enterEvt.defaultPrevented, true);

				// Space key activates
				const spaceEvt = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: " " });
				span.dispatchEvent(spaceEvt);
				assert.equal(activates.length, 3);
				assert.equal(spaceEvt.defaultPrevented, true);

				// focusout fires onLeave
				span.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
				assert.equal(leaves.length, 1);

				// 4. pointerover / pointerout fires enter / leave
				const over = Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 });
				span.dispatchEvent(over);
				assert.equal(enters.length, 2);
				assert.equal(enters[1]!.inputType, "mouse");
				const out = Object.assign(new dom.window.Event("pointerout", { bubbles: true }), { pointerType: "mouse" });
				span.dispatchEvent(out);
				assert.equal(leaves.length, 2);

				// 5. Inert ancestor makes scope ineligible -> suppresses click & enter
				scopeEl.setAttribute("inert", "");
				span.dispatchEvent(over);
				span.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
				assert.equal(enters.length, 2);
				assert.equal(activates.length, 3);

				// 6. Detaching while hovered/focused must fire onLeave so tooltips never leak on navigation
				scopeEl.removeAttribute("inert");
				span.dispatchEvent(over);
				clock += 400;
				span.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
				assert.equal(enters.length, 4);
				const leavesBeforeDetach = leaves.length;
				detach();
				assert.equal(leaves.length, leavesBeforeDetach + 2, "cleanup must emit onLeave for active hover and focus");
			} finally {
				detach();
				await manager.dispose();
			}
		});
	});

	it("recovers from stranded pointerdown via window.blur and pointermove(buttons:0), preserves keyboard focus after idle moves, and prunes detached spans with original sourceMessageId", async () => {
		await withDom(async (dom) => {
			const enters: PluginInlineDecoratorEvent[] = [];
			const leaves: PluginInlineDecoratorEvent[] = [];

			const { manager } = makeManager({
				activate(ctx) {
					ctx.registerInlineDecorator({
						id: "terms",
						match: () => [],
						onEnter: (e) => enters.push(e),
						onLeave: (e) => leaves.push(e),
					});
				},
			});
			manager.reconcile([pluginInfo()]);
			await tick();

			let clock = 10_000;
			const scopeEl = dom.document.createElement("div");
			scopeEl.innerHTML =
				'<div data-source-message-id="msg-p03"><p><span id="t1" class="lh-plugin-inline-decorator" data-plugin-decorator="glossary-fixture/terms" data-decorator-key="atp" data-decorator-scope="teaching:settled" tabindex="0">ATP</span> <span id="t2" class="lh-plugin-inline-decorator" data-plugin-decorator="glossary-fixture/terms" data-decorator-key="gtp" data-decorator-scope="teaching:settled" tabindex="0">GTP</span> <em id="plain">prose</em></p></div>';
			dom.document.body.appendChild(scopeEl);
			const t1 = scopeEl.querySelector("#t1") as HTMLElement;
			const t2 = scopeEl.querySelector("#t2") as HTMLElement;
			const plain = scopeEl.querySelector("#plain") as HTMLElement;

			// Track real MutationObserver connect/disconnect cycles on linkedom's native prototype
			const observerProto = dom.window.MutationObserver.prototype;
			const origObserve = observerProto.observe;
			const origDisconnect = observerProto.disconnect;
			const connectedInstances = new Set<object>();
			let activeObservers = 0;
			let observeCalls = 0;
			let disconnectCalls = 0;
			observerProto.observe = function (this: MutationObserver, target: Node, options?: MutationObserverInit) {
				if (!connectedInstances.has(this)) {
					connectedInstances.add(this);
					activeObservers++;
				}
				observeCalls++;
				return origObserve.call(this, target, options);
			};
			observerProto.disconnect = function (this: MutationObserver) {
				if (connectedInstances.delete(this)) {
					activeObservers--;
				}
				disconnectCalls++;
				return origDisconnect.call(this);
			};

			const detach = attachInlineDecoratorEvents({
				root: scopeEl,
				manager,
				controller: null,
				now: () => clock,
			});

			try {
				assert.equal(observeCalls, 0, "observer must stay disconnected while no hover or focus is active");

				// 1. Hover -> pointerdown without pointerup -> window.blur resets pointerDownActive and clears hover
				t1.dispatchEvent(Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
				assert.equal(enters.length, 1);
				assert.equal(activeObservers, 1);
				t1.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
				dom.window.dispatchEvent(new dom.window.Event("blur"));
				assert.equal(leaves.length, 1, "window.blur must clear active hover");
				assert.equal(leaves[0]!.sourceMessageId, "msg-p03");
				assert.equal(activeObservers, 0, "observer must disconnect once hover and focus clear");

				// Hover immediately works again (pointerDownActive was cleared by blur)
				t2.dispatchEvent(Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
				assert.equal(enters.length, 2, "hover must recover after pointerdown + window.blur");
				t2.dispatchEvent(Object.assign(new dom.window.Event("pointerout", { bubbles: true }), { pointerType: "mouse" }));
				assert.equal(leaves.length, 2);

				// 2. Stranded pointerdown (released outside window) recovers on pointermove(buttons: 0)
				t1.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
				clock += 100;
				dom.document.dispatchEvent(Object.assign(new dom.window.Event("pointermove", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
				t1.dispatchEvent(Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
				assert.equal(enters.length, 3, "hover must recover after pointermove(buttons: 0)");
				t1.dispatchEvent(Object.assign(new dom.window.Event("pointerout", { bubbles: true }), { pointerType: "mouse" }));
				assert.equal(leaves.length, 3);

				// 3. Ordinary idle pointermove(buttons: 0) without pointerdown MUST NOT bump lastPointerInteractionAt or suppress Tab focusin
				clock += 1_000;
				dom.document.dispatchEvent(Object.assign(new dom.window.Event("pointermove", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
				clock += 20;
				t1.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
				assert.equal(enters.length, 4, "idle pointermove must not suppress subsequent keyboard focusin");
				assert.equal(enters[3]!.inputType, "keyboard");

				// 4. DOM removal of hovered AND focused spans emits leave with original sourceMessageId without pointer move
				t2.dispatchEvent(Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
				assert.equal(enters.length, 5);
				assert.equal(activeObservers, 1);
				t1.remove();
				t2.remove();
				await tick();
				assert.equal(leaves.length, 5, "MutationObserver must prune both detached hovered and focused spans");
				const detachLeaves = leaves.slice(3).map((e) => [e.key, e.inputType, e.sourceMessageId]).sort();
				assert.deepEqual(detachLeaves, [
					["atp", "keyboard", "msg-p03"],
					["gtp", "mouse", "msg-p03"],
				]);
				assert.equal(activeObservers, 0, "observer must disconnect after detached spans clear");
				assert.ok(disconnectCalls >= 2);
			} finally {
				detach();
				observerProto.observe = origObserve;
				observerProto.disconnect = origDisconnect;
			}

			// 5. Fallback without MutationObserver: event-driven pruneDetached on non-decorator pointerover
			const savedDefaultView = Object.getOwnPropertyDescriptor(dom.document, "defaultView");
			Object.defineProperty(dom.document, "defaultView", { configurable: true, value: null });
			const fallbackSpan = dom.document.createElement("span");
			fallbackSpan.className = "lh-plugin-inline-decorator";
			fallbackSpan.setAttribute("data-plugin-decorator", "glossary-fixture/terms");
			fallbackSpan.setAttribute("data-decorator-key", "nad");
			fallbackSpan.setAttribute("data-decorator-scope", "teaching:settled");
			fallbackSpan.setAttribute("tabindex", "0");
			fallbackSpan.textContent = "NAD";
			scopeEl.querySelector("p")!.appendChild(fallbackSpan);

			const detachFallback = attachInlineDecoratorEvents({
				root: scopeEl,
				manager,
				controller: null,
				now: () => clock,
			});
			try {
				const leavesBefore = leaves.length;
				fallbackSpan.dispatchEvent(Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
				fallbackSpan.remove();
				plain.dispatchEvent(Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
				assert.equal(leaves.length, leavesBefore + 1, "pointerover on non-decorator must prune detached hover");
				assert.equal(leaves.at(-1)!.key, "nad");
				assert.equal(leaves.at(-1)!.sourceMessageId, "msg-p03");
			} finally {
				detachFallback();
				if (savedDefaultView) Object.defineProperty(dom.document, "defaultView", savedDefaultView);
				else Reflect.deleteProperty(dom.document, "defaultView");
				await manager.dispose();
			}
		});
	});

	it("validates registerSelectionAction SVGs, isolates throwing when/run callbacks, and reports errors via manager", async () => {
		const rejectedSvgs = [
			"<div>not svg</div>",
			"<svg><script>alert(1)</script></svg>",
			'<svg onload="alert(1)"><path d="M0 0"/></svg>',
			'<svg><a href="javascript:alert(1)"><path d="M0 0"/></a></svg>',
			'<svg><image href="data:image/svg+xml;base64,PHN2Zz4="/></svg>',
			"<svg><foreignObject><div>hi</div></foreignObject></svg>",
			'<svg><iframe src="https://evil.test"></iframe></svg>',
			'<svg><object data="x"></object></svg>',
			'<svg><embed src="x"/></svg>',
		];

		let ctxRef!: PluginFrontendContext;
		const { manager } = makeManager({
			activate(ctx) {
				ctxRef = ctx;
				ctx.registerSelectionAction({
					id: "good-action",
					label: "Glossary",
					icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 4h16"/></svg>',
					when: (sel) => sel.text.length > 0,
					run: () => true,
				});
				ctx.registerSelectionAction({
					id: "bad-when",
					label: "Broken When",
					when: () => {
						throw new Error("when exploded");
					},
					run: () => true,
				});
				ctx.registerSelectionAction({
					id: "bad-run",
					label: "Broken Run",
					run: () => {
						throw new Error("run exploded");
					},
				});
			},
		});
		manager.reconcile([pluginInfo()]);
		await tick();

		for (const badSvg of rejectedSvgs) {
			assert.throws(
				() =>
					ctxRef.registerSelectionAction({
						id: "evil",
						label: "Evil",
						icon: badSvg,
						run: () => {},
					}),
				/SVG/i,
				`Expected SVG rejection for: ${badSvg}`,
			);
		}

		const built = manager.buildSelectionActions({ sessionId: "chat-1", sessionKind: "teaching" });
		assert.equal(built.length, 3);
		const capture = {
			messageId: "m1",
			range: {} as Range,
			selector: { text: "ATP", start: 0, end: 3, prefix: "", suffix: "" },
		};

		// Good action visible and carries validated iconSvg
		assert.equal(built[0]!.visible(capture), true);
		assert.ok(built[0]!.iconSvg?.startsWith("<svg"));

		// Throwing when fails closed and reports via manager
		assert.equal(built[1]!.visible(capture), false);
		await tick();
		assert.match(manager.getSnapshot().plugins[0]!.error ?? "", /when exploded/);

		// Throwing run fails closed and reports via manager
		assert.equal(built[2]!.onSelect(capture), false);
		assert.match(manager.getSnapshot().plugins[0]!.error ?? "", /run exploded/);

		await manager.dispose();
	});

	it("routes ctx.app.openSideChat by pathname, validates segment before dictation finish, trims quote before clamping, and focuses docked side-thread after PluginSurface.dispose()", async () => {
		const assistantMessage: LhMessage = {
			id: "m-settled-1",
			role: "assistant",
			content: [{ type: "text", text: "ATP synthase produces ATP." }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
			timestamp: 1,
		};

		// 1. Pure preparation checks: trim BEFORE clamp, blank quote drop, draft clamp, cross-chat sourceMessageId rejection
		assert.equal(buildPluginSideChatOpenArgs([assistantMessage], { sourceMessageId: "other-chat-msg" }), null);
		assert.equal(buildPluginSideChatOpenArgs([], { quote: "ATP" }), null);

		const paddedQuote = `   ${"q".repeat(SIDE_QUOTE_MAX_CHARS)}   `;
		const prepared = buildPluginSideChatOpenArgs([assistantMessage], {
			quote: paddedQuote,
			draft: "d".repeat(SIDE_QUESTION_MAX_CHARS + 500),
		});
		assert.ok(prepared);
		assert.equal(prepared.passage?.text.length, SIDE_QUOTE_MAX_CHARS);
		assert.equal(prepared.passage?.text, "q".repeat(SIDE_QUOTE_MAX_CHARS));
		assert.equal(prepared.passage?.sourceMessageId, "m-settled-1");
		assert.equal(prepared.draft?.length, SIDE_QUESTION_MAX_CHARS);
		assert.deepEqual(prepared.anchor, { kind: "composer" });

		// Verify generated citation passes real server parseSideAskInput without throwing SideChatInputError!
		const serialized = serializeCitation({
			version: 1,
			chatId: "chat-1",
			messageId: prepared.passage!.sourceMessageId,
			text: prepared.passage!.text,
			start: 0,
			end: prepared.passage!.text.length,
			prefix: "",
			suffix: "",
		});
		const parsed = parseSideAskInput({
			anchor: { messageId: "m-settled-1", partId: "m-settled-1-t0", blockIndex: 0, blockText: "Teaching segment." },
			text: "Explain this",
			quotes: [prepared.passage!.text],
			quoteCitations: [serialized],
		});
		assert.equal(parsed.quotes[0], "q".repeat(SIDE_QUOTE_MAX_CHARS));

		// Blank/whitespace quote is dropped cleanly
		const blankQuote = buildPluginSideChatOpenArgs([assistantMessage], { quote: "   \n\t  ", draft: "Question?" });
		assert.ok(blankQuote);
		assert.equal(blankQuote.passage, undefined);
		assert.equal(blankQuote.draft, "Question?");

		// 2. Route-keyed bridge + dictation guard
		let ctxRef!: PluginFrontendContext;
		const { manager, setPath } = makeManager({
			activate(ctx) {
				ctxRef = ctx;
			},
		});
		manager.reconcile([pluginInfo()]);
		await tick();

		let finishForCalls = 0;
		const openedArgs: Array<ReturnType<typeof buildPluginSideChatOpenArgs>> = [];
		const unregisterBridge = manager.registerSessionSideChat("/chat/chat-1", (options) => {
			const args = buildPluginSideChatOpenArgs([assistantMessage], options);
			if (!args) return false;
			finishForCalls++;
			openedArgs.push(args);
			return true;
		});

		// Cross-chat / invalid message returns false BEFORE dictation finish
		assert.equal(ctxRef.app.openSideChat({ sourceMessageId: "foreign-msg", quote: "hi" }), false);
		assert.equal(finishForCalls, 0);

		// Different pathname (e.g., plugin overview) returns false
		setPath("/plugins/glossary-fixture/overview");
		assert.equal(ctxRef.app.openSideChat({ quote: "ATP", draft: "Why?" }), false);
		assert.equal(finishForCalls, 0);

		// Matching pathname succeeds
		setPath("/chat/chat-1");
		assert.equal(ctxRef.app.openSideChat({ quote: "  ATP  ", draft: "Explain ATP" }), true);
		assert.equal(finishForCalls, 1);
		assert.equal(openedArgs[0]?.passage?.text, "ATP");
		assert.equal(openedArgs[0]?.draft, "Explain ATP");

		unregisterBridge();
		await manager.dispose();

		// 3. Already-open docked SideThreadBody receives focus after PluginSurface.dispose() via focusNonce + queueMicrotask
		await withDom(async (dom) => {
			const store = createPluginUiStore();
			const lifetime = new AbortController();
			const ui = store.createUi({ signal: lifetime.signal });
			const root = createRoot(dom.document.getElementById("root")!);

			let surfaceTarget: PluginSurfaceTarget | undefined;
			let sideState: SideThreadState = sideThreadReducer(null, {
				type: "open",
				segmentId: "m-settled-1",
				anchor: { kind: "composer" },
			})!;
			sideState = sideThreadReducer(sideState, { type: "mode", mode: "panel" })!;
			let setExternalState!: (next: SideThreadState) => void;

			function Harness() {
				const bodyRef = useRef<HTMLDivElement>(null);
				const [state, setState] = React.useState<SideThreadState>(sideState);
				setExternalState = setState;
				surfaceTarget = usePageSurfaceBoundary({ active: true, viewKey: "chat-1", bodyRef });
				return (
					<div ref={bodyRef} className="relative flex">
						<div data-testid="main-pane">
							<button type="button" data-testid="opener">Opener</button>
							<SideThreadBody
								state={state}
								chatId="chat-1"
								draft="Explain ATP"
								onAsk={async () => true}
								onStop={() => {}}
								onExpand={() => {}}
								onFloat={() => {}}
								onClose={() => {}}
							/>
						</div>
						<SurfaceRegion target={surfaceTarget} />
					</div>
				);
			}

			try {
				await act(async () => {
					root.render(
						<InteractionLayersProvider>
							<Harness />
							<PluginUiHost store={store} />
						</InteractionLayersProvider>,
					);
				});
				const opener = dom.document.querySelector('[data-testid="opener"]') as HTMLElement;
				opener.focus();
				assert.ok(surfaceTarget);

				// Open PluginSurface covering the docked SideThreadBody (sets inert on main-pane!)
				let handle!: ReturnType<typeof ui.openSurface>;
				await act(async () => {
					handle = ui.openSurface(
						surfaceTarget!,
						{ title: "Term detail", content: (el) => { el.textContent = "Detail"; } },
						{ signal: lifetime.signal },
					);
				});
				const mainPane = dom.document.querySelector('[data-testid="main-pane"]')!;
				assert.equal(mainPane.hasAttribute("inert"), true);

				// Dispose surface AND re-open same docked side-thread in same tick!
				await act(async () => {
					handle.dispose();
					const reopened = sideThreadReducer(sideState, {
						type: "open",
						segmentId: "m-settled-1",
						anchor: { kind: "composer" },
						passage: { text: "ATP", sourceMessageId: "m-settled-1" },
					})!;
					setExternalState(reopened);
				});
				await tick();

				assert.equal(mainPane.hasAttribute("inert"), false);
				const sideInput = dom.document.querySelector('[data-testid="side-thread-input"]');
				assert.equal(dom.document.activeElement, sideInput, "already-open docked side-thread input must receive focus after PluginSurface.dispose()");
			} finally {
				lifetime.abort();
				await act(async () => root.unmount());
			}
		});
	});

	it("binds and clears the active inline decorator source via PluginsProvider and isolates throwing visible predicates in SelectionToolbar (z-[70])", async () => {
		await withDom(async (dom) => {
			// 1. PluginsProvider lifecycle binds and clears the module-level decorator source
			const prevFetch = globalThis.fetch;
			(globalThis as unknown as Record<string, unknown>).fetch = async () =>
				Response.json({ plugins: [], directory: "/tmp/plugins" });
			const notifySource: NotifySource = {
				onEvent: () => {},
				onOpen: () => {},
				close: () => {},
			};
			const router = {
				back() {},
				forward() {},
				refresh() {},
				push() {},
				replace() {},
				prefetch() {},
			};
			const root = createRoot(dom.document.getElementById("root")!);
			try {
				assert.equal(getActiveInlineDecoratorSource(), null);
				await act(async () => {
					root.render(
						<AppRouterContext.Provider value={router as never}>
							<ServerEventsProvider connect={() => notifySource}>
								<PluginsProvider>
									<div data-testid="inside-provider" />
								</PluginsProvider>
							</ServerEventsProvider>
						</AppRouterContext.Provider>,
					);
				});
				assert.ok(getActiveInlineDecoratorSource() !== null, "PluginsProvider must bind active inline decorator source on mount");

				await act(async () => root.unmount());
				await tick();
				assert.equal(getActiveInlineDecoratorSource(), null, "PluginsProvider must clear active inline decorator source on unmount");
			} finally {
				globalThis.fetch = prevFetch;
				delete (dom.window as unknown as { __lhPluginWindow?: unknown }).__lhPluginWindow;
			}

			// 2. SelectionToolbar raises z-index to z-[70] and fails closed when action.visible throws at selectionchange (line 131) & render (line 41)
			const viewport = dom.document.createElement("div");
			viewport.innerHTML = '<div data-source-message-id="msg-1"><p>ATP powers transport</p></div>';
			dom.document.body.appendChild(viewport);
			const rect = { left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 };
			viewport.getBoundingClientRect = () => rect as DOMRect;
			(dom.window as unknown as Record<string, unknown>).getComputedStyle = () => ({
				overflowX: "visible",
				overflowY: "visible",
				userSelect: "text",
			});
			(dom.window as unknown as Record<string, unknown>).innerWidth = 1024;
			(dom.window as unknown as Record<string, unknown>).innerHeight = 768;
			(dom.window as unknown as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
				cb(0);
				return 1;
			};
			(dom.window as unknown as Record<string, unknown>).cancelAnimationFrame = () => {};

			const textNode = viewport.querySelector("p")!.firstChild!;
			const fakeRange = {
				commonAncestorContainer: textNode,
				startContainer: textNode,
				startOffset: 0,
				endContainer: textNode,
				endOffset: 3,
				cloneRange: () => fakeRange,
				setStart: () => {},
				setEnd: () => {},
				setStartBefore: () => {},
				setEndAfter: () => {},
				intersectsNode: (n: Node) => n === textNode || n === viewport.firstElementChild,
				selectNodeContents: () => {},
				toString: () => "ATP",
				getBoundingClientRect: () => ({ left: 10, top: 10, right: 40, bottom: 28, width: 30, height: 18 }),
				getClientRects: () => [{ left: 10, top: 10, right: 40, bottom: 28, width: 30, height: 18 }],
			};
			(dom.document as unknown as Record<string, unknown>).createRange = () => fakeRange;
			(dom.document as unknown as Record<string, unknown>).createTreeWalker = () => ({ nextNode: () => null });
			(dom.window as unknown as Record<string, unknown>).getSelection = () => ({
				isCollapsed: false,
				rangeCount: 1,
				getRangeAt: () => fakeRange,
				removeAllRanges: () => {},
			});

			const reported: unknown[] = [];
			const toolbarRoot = createRoot(dom.document.getElementById("root")!);
			try {
				await act(async () => {
					toolbarRoot.render(
						<SelectionToolbar
							viewport={viewport}
							actions={[
								{
									id: "throwing",
									label: "Throw",
									ariaLabel: "Throw",
									visible: () => {
										throw new Error("visible crash");
									},
									onSelect: () => true,
									onError: (err) => reported.push(err),
								},
								{
									id: "safe-plugin",
									label: "Save term",
									ariaLabel: "Save term",
									iconSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
									visible: () => true,
									onSelect: () => true,
								},
							]}
						/>,
					);
				});

				await act(async () => {
					dom.document.dispatchEvent(new dom.window.Event("selectionchange"));
					await new Promise((r) => setTimeout(r, 20));
				});

				const toolbar = dom.document.querySelector('[data-testid="selection-toolbar"]');
				assert.ok(toolbar, "SelectionToolbar must still render when a sibling action's visible() throws");
				assert.ok(toolbar.getAttribute("class")?.includes("z-[70]"), "SelectionToolbar must have z-[70]");
				assert.deepEqual([...toolbar.querySelectorAll("button")].map((b) => b.textContent), ["Save term"]);
				assert.ok(toolbar.querySelector('[data-slot="selection-action-icon"] svg'), "Validated plugin SVG icon must render");
				assert.ok(reported.length >= 1, "Throwing visible() must report through onError");
			} finally {
				await act(async () => toolbarRoot.unmount());
			}
		});
	});

	it("decorates real Streamdown + rehype-katex inline and hybrid formulas while rejecting partial slices, code, display math, and broken TeX", () => {
		const terms = [
			"CO2",
			"x",
			"H+-pump",
			"β-oxidation",
			"G0-phase",
			"SA-β-gal",
			"APC/Cdc20",
			"9×2+2",
			"pH",
			"MPF",
			"Cdk1",
		];
		const release = setActiveInlineDecoratorSource({
			getDecorators: (scope) =>
				scope === "teaching:settled"
					? [
							{
								qualifiedId: "glossary/terms",
								pluginId: "glossary",
								scopes: ["teaching:settled"],
								decorator: {
									id: "terms",
									match(text) {
										const out: Array<{ start: number; end: number; key: string }> = [];
										for (const term of terms) {
											let from = 0;
											while (true) {
												const idx = text.indexOf(term, from);
												if (idx < 0) break;
												if (term === "x") {
													const prev = idx > 0 ? (text[idx - 1] ?? "") : "";
													const next = idx + 1 < text.length ? (text[idx + 1] ?? "") : "";
													if (/[A-Za-z0-9]/.test(prev) || /[A-Za-z0-9]/.test(next)) {
														from = idx + 1;
														continue;
													}
												}
												out.push({ start: idx, end: idx + term.length, key: term });
												from = idx + term.length;
											}
										}
										return out;
									},
								},
								reportError: () => {},
							},
						]
					: [],
		});

		try {
			const markdown = [
				"Gas $CO_2$, phantom $\\vphantom{X}x$, ($H^+$-pump)., $\\beta$-oxidation, $G_0$-phase, $\\text{SA-}\\beta\\text{-gal}$, $\\text{APC/Cdc20}$, $9\\times 2+2$, and $\\text{pH}$.",
				"Partial rejected: $\\text{MPF} = \\text{Cdk1} + \\text{cyclin } B$ and $5\\%\\ \\mathrm{CO_2}$ and `CO2` and $\\frac{$.",
				"$$",
				"CO_2",
				"$$",
			].join("\n\n");

			const html = renderToStaticMarkup(
				<MessageResponse mode="static" decorationScope="teaching:settled">
					{markdown}
				</MessageResponse>,
			);
			const { document } = parseHTML(`<div id="r">${html}</div>`);
			const root = document.getElementById("r")!;
			const spans = [...root.querySelectorAll(".lh-plugin-inline-decorator")];

			assert.deepEqual(
				spans.map((s) => s.getAttribute("data-decorator-key")),
				["CO2", "x", "H+-pump", "β-oxidation", "G0-phase", "SA-β-gal", "APC/Cdc20", "9×2+2", "pH"],
			);
			assert.equal(root.querySelectorAll(".katex span.lh-plugin-inline-decorator").length, 0);
			assert.equal(root.querySelectorAll(".katex-display .lh-plugin-inline-decorator").length, 0);
			assert.equal(root.querySelectorAll(".katex-error .lh-plugin-inline-decorator").length, 0);
			assert.equal(root.querySelectorAll("code .lh-plugin-inline-decorator").length, 0);
			assert.equal(root.querySelector('.lh-plugin-inline-decorator[data-decorator-key="CO2"] > .katex[data-tex="CO_2"]') !== null, true);
			assert.equal(root.querySelector('.lh-plugin-inline-decorator[data-decorator-key="H+-pump"] > .katex[data-tex="H^+"]') !== null, true);
			assert.equal(root.querySelector('.lh-nobreak > .lh-plugin-inline-decorator[data-decorator-key="H+-pump"]') !== null, true);
			assert.equal(
				[...root.querySelectorAll(".katex[data-tex]")].some(
					(el) => el.getAttribute("data-tex") === "\\text{MPF} = \\text{Cdk1} + \\text{cyclin } B",
				),
				true,
			);
		} finally {
			release();
		}
	});

	it("dispatches clean matchedText in attachInlineDecoratorEvents for KaTeX phantoms, mathml, ZWSP, NBSP, aria-hidden, and background-color:transparent", async () => {
		await withDom(async (dom) => {
			const events: Array<{ kind: string; key: string; matchedText: string }> = [];
			const { manager } = makeManager({
				activate(ctx) {
					ctx.registerInlineDecorator({
						id: "terms",
						match: () => [],
						onEnter: (e) => events.push({ kind: "enter", key: e.key, matchedText: e.matchedText }),
						onActivate: (e) => events.push({ kind: "activate", key: e.key, matchedText: e.matchedText }),
					});
				},
			});
			manager.reconcile([pluginInfo()]);
			await tick();

			const matchTerms = ["CO2", "x", "H+-pump", "MPF=Cdk1+cyclin B"];
			const release = setActiveInlineDecoratorSource({
				getDecorators: (scope) =>
					scope === "teaching:settled"
						? [
								{
									qualifiedId: "glossary-fixture/terms",
									pluginId: "glossary-fixture",
									scopes: ["teaching:settled"],
									decorator: {
										id: "terms",
										match(text) {
											const out: Array<{ start: number; end: number; key: string }> = [];
											for (const term of matchTerms) {
												const idx = text.indexOf(term);
												if (idx >= 0) out.push({ start: idx, end: idx + term.length, key: term });
											}
											return out;
										},
									},
									reportError: () => {},
								},
							]
						: [],
			});

			let renderedHtml = "";
			try {
				renderedHtml = renderToStaticMarkup(
					<MessageResponse mode="static" decorationScope="teaching:settled">
						{"See $CO_2$, $\\vphantom{X}x$, ($H^+$-pump)., and $\\text{MPF} = \\text{Cdk1} + \\text{cyclin } B$."}
					</MessageResponse>,
				);
			} finally {
				release();
			}

			const scopeEl = dom.document.createElement("div");
			scopeEl.innerHTML =
				`<div data-source-message-id="msg-katex">${renderedHtml}` +
				`<p><span id="synthetic" class="lh-plugin-inline-decorator" data-plugin-decorator="glossary-fixture/terms" data-decorator-key="synthetic-co2" data-decorator-scope="teaching:settled" tabindex="0">` +
				`<span class="katex" data-tex="\\ce{CO2}">` +
				`<span class="katex-mathml">CO2</span>` +
				`<span class="katex-html" aria-hidden="true">` +
				`<span style="background-color:transparent;">C</span>` +
				`<span style="border-color:transparent">O</span>` +
				`<span style="margin-right:0.0785em;color:transparent">X</span>` +
				`<span style="color: transparent !important;">Y</span>` +
				`<span>2\u200b</span>` +
				`</span></span>\u00a0gas</span></p></div>`;
			dom.document.body.appendChild(scopeEl);

			(dom.window as unknown as Record<string, unknown>).getSelection = () => ({ isCollapsed: true });
			let clock = 5_000;
			const detach = attachInlineDecoratorEvents({
				root: scopeEl,
				manager,
				controller: null,
				now: () => clock,
			});

			try {
				const spans = [...scopeEl.querySelectorAll<HTMLElement>(".lh-plugin-inline-decorator")];
				assert.equal(spans.length, 5);
				for (const span of spans) {
					span.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
				}
				assert.deepEqual(
					events.filter((e) => e.kind === "activate").map((e) => [e.key, e.matchedText]),
					[
						["CO2", "CO2"],
						["x", "x"],
						["H+-pump", "H+-pump"],
						["MPF=Cdk1+cyclin B", "MPF=Cdk1+cyclin B"],
						["synthetic-co2", "CO2 gas"],
					],
				);

				// Hover and keyboard focus also dispatch clean matchedText
				const phantomSpan = scopeEl.querySelector<HTMLElement>('[data-decorator-key="x"]')!;
				phantomSpan.dispatchEvent(
					Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 }),
				);
				clock += 400;
				const mpfSpan = scopeEl.querySelector<HTMLElement>('[data-decorator-key="MPF=Cdk1+cyclin B"]')!;
				mpfSpan.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
				assert.deepEqual(
					events.filter((e) => e.kind === "enter").map((e) => [e.key, e.matchedText]),
					[
						["x", "x"],
						["MPF=Cdk1+cyclin B", "MPF=Cdk1+cyclin B"],
					],
				);
			} finally {
				detach();
				await manager.dispose();
			}
		});
	});

	it("preserves byte-identical readSourceText and captureSelection parity across decorated inline and hybrid KaTeX", async () => {
		await withDom(async (dom) => {
			const markdown = "The ($H^+$-pump). drives $CO_2$ and $\\beta$-oxidation rapidly.";
			const plainHtml = renderToStaticMarkup(<MessageResponse mode="static">{markdown}</MessageResponse>);

			const release = setActiveInlineDecoratorSource({
				getDecorators: (scope) =>
					scope === "teaching:settled"
						? [
								{
									qualifiedId: "glossary/terms",
									pluginId: "glossary",
									scopes: ["teaching:settled"],
									decorator: {
										id: "terms",
										match(text) {
											const out: Array<{ start: number; end: number; key: string }> = [];
											for (const term of ["H+-pump", "CO2", "β-oxidation"]) {
												const idx = text.indexOf(term);
												if (idx >= 0) out.push({ start: idx, end: idx + term.length, key: term });
											}
											return out;
										},
									},
									reportError: () => {},
								},
							]
						: [],
			});
			let decoratedHtml = "";
			try {
				decoratedHtml = renderToStaticMarkup(
					<MessageResponse mode="static" decorationScope="teaching:settled">
						{markdown}
					</MessageResponse>,
				);
			} finally {
				release();
			}

			const viewport = dom.document.createElement("div");
			dom.document.body.appendChild(viewport);

			const plain = dom.document.createElement("div");
			plain.setAttribute("data-source-message-id", "msg-katex-plain");
			plain.innerHTML = plainHtml;

			const decorated = dom.document.createElement("div");
			decorated.setAttribute("data-source-message-id", "msg-katex-dec");
			decorated.innerHTML = decoratedHtml;

			viewport.appendChild(plain);
			viewport.appendChild(decorated);

			assert.equal(decorated.querySelectorAll(".lh-plugin-inline-decorator").length, 3);
			assert.equal(decorated.querySelectorAll(".katex span.lh-plugin-inline-decorator").length, 0);

			const plainSource = readSourceText([plain]);
			const decSource = readSourceText([decorated]);
			assert.equal(decSource.text, plainSource.text);
			assert.equal(decSource.text.includes("$H^+$-pump"), true);
			assert.equal(decSource.text.includes("$CO_2$"), true);

			const orderedNodes = (rootNode: Node): Node[] => {
				const list: Node[] = [];
				const walk = (n: Node) => {
					list.push(n);
					for (const c of Array.from(n.childNodes)) walk(c);
				};
				walk(rootNode);
				return list;
			};
			const makeRange = (startContainer: Node, startOffset: number, endContainer: Node, endOffset: number): Range => {
				const r = {
					startContainer,
					startOffset,
					endContainer,
					endOffset,
					cloneRange: () => makeRange(r.startContainer, r.startOffset, r.endContainer, r.endOffset),
					setStart: (n: Node, o: number) => {
						r.startContainer = n;
						r.startOffset = o;
					},
					setEnd: (n: Node, o: number) => {
						r.endContainer = n;
						r.endOffset = o;
					},
					setStartBefore: (n: Node) => {
						r.startContainer = n.parentNode!;
						r.startOffset = Array.from(n.parentNode!.childNodes).indexOf(n as ChildNode);
					},
					setEndAfter: (n: Node) => {
						r.endContainer = n.parentNode!;
						r.endOffset = Array.from(n.parentNode!.childNodes).indexOf(n as ChildNode) + 1;
					},
					intersectsNode: (n: Node) => {
						const nodes = orderedNodes(viewport);
						const a = nodes.indexOf(r.startContainer);
						const b = nodes.indexOf(r.endContainer);
						const idx = nodes.indexOf(n);
						return a >= 0 && b >= 0 && idx >= Math.min(a, b) && idx <= Math.max(a, b);
					},
				};
				return r as unknown as Range;
			};
			if (!dom.window.getComputedStyle) {
				(dom.window as unknown as Record<string, unknown>).getComputedStyle = () => ({ userSelect: "text" });
			}

			// Select from inside the decorated hybrid $H^+$-pump formula to the trailing word "rapidly"
			const decKatex = decorated.querySelector('.lh-plugin-inline-decorator[data-decorator-key="H+-pump"] .katex')!;
			const plainKatex = plain.querySelector('.katex[data-tex="H^+"]')!;
			const decLastText = decSource.chunks.at(-1)!.node;
			const plainLastText = plainSource.chunks.at(-1)!.node;

			const decCapture = captureSelection(viewport, {
				isCollapsed: false,
				rangeCount: 1,
				getRangeAt: () => makeRange(decKatex, 0, decLastText, decLastText.textContent!.indexOf("rapidly") + "rapidly".length),
			} as unknown as Selection);
			const plainCapture = captureSelection(viewport, {
				isCollapsed: false,
				rangeCount: 1,
				getRangeAt: () => makeRange(plainKatex, 0, plainLastText, plainLastText.textContent!.indexOf("rapidly") + "rapidly".length),
			} as unknown as Selection);

			assert.ok(decCapture);
			assert.ok(plainCapture);
			assert.deepEqual(decCapture.selector, plainCapture.selector);
		});
	});

	it("keeps QuestionPreview, PassiveMarkdown, CatalogReadmeMarkdown, and ReasoningMarkdown free of double KaTeX and decorator leaks", () => {
		const release = setActiveInlineDecoratorSource({
			getDecorators: () => [
				{
					qualifiedId: "glossary/terms",
					pluginId: "glossary",
					scopes: ["teaching:settled", "teaching:prompt", "practice:settled", "practice:prompt"],
					decorator: {
						id: "terms",
						match(text) {
							const out: Array<{ start: number; end: number; key: string }> = [];
							for (const term of ["CO2", "ATP"]) {
								const idx = text.indexOf(term);
								if (idx >= 0) out.push({ start: idx, end: idx + term.length, key: term });
							}
							return out;
						},
					},
					reportError: () => {},
				},
			],
		});

		try {
			const previewDoc = parseHTML(
				`<div id="r">${renderToStaticMarkup(<QuestionPreview>{"Compare $CO_2$ and ATP."}</QuestionPreview>)}</div>`,
			).document;
			assert.equal(previewDoc.querySelectorAll('.katex[data-tex="CO_2"]').length, 1);
			assert.equal(previewDoc.querySelectorAll(".katex .katex").length, 0);
			assert.equal(previewDoc.querySelectorAll(".lh-plugin-inline-decorator").length, 0);

			const passiveDoc = parseHTML(
				`<div id="r">${renderToStaticMarkup(<PassiveMarkdown markdown="Read $CO_2$ and ATP." />)}</div>`,
			).document;
			assert.equal(passiveDoc.querySelectorAll(".katex").length, 0);
			assert.equal(passiveDoc.querySelectorAll(".lh-plugin-inline-decorator").length, 0);

			const readmeDoc = parseHTML(
				`<div id="r">${renderToStaticMarkup(
					<CatalogReadmeMarkdown
						markdown="Read $CO_2$ and ATP."
						baseHref="https://example.com/readme.md"
						imageHref={() => undefined}
					/>,
				)}</div>`,
			).document;
			assert.equal(readmeDoc.querySelectorAll(".katex").length, 0);
			assert.equal(readmeDoc.querySelectorAll(".lh-plugin-inline-decorator").length, 0);

			const reasoningDoc = parseHTML(
				`<div id="r">${renderToStaticMarkup(
					<Reasoning open={true}>
						<ReasoningContent>{"Check $CO_2$, then ATP."}</ReasoningContent>
					</Reasoning>,
				)}</div>`,
			).document;
			assert.equal(reasoningDoc.querySelectorAll('.katex[data-tex="CO_2"]').length, 1);
			assert.equal(reasoningDoc.querySelectorAll(".katex .katex").length, 0);
			assert.equal(reasoningDoc.querySelectorAll(".lh-nobreak").length, 1);
			assert.equal(reasoningDoc.querySelectorAll(".lh-plugin-inline-decorator").length, 0);
		} finally {
			release();
		}
	});

	it("omits inline decorators inside QuestionDock option buttons while keeping question/context decorated, and ignores spans inside button/a/summary in attachInlineDecoratorEvents", async () => {
		const release = setActiveInlineDecoratorSource({
			getDecorators: (scope) =>
				scope === "teaching:prompt"
					? [
							{
								qualifiedId: "glossary/terms",
								pluginId: "glossary",
								scopes: ["teaching:prompt"],
								decorator: {
									id: "terms",
									match(text) {
										const out: Array<{ start: number; end: number; key: string }> = [];
										for (const term of ["H+-pump", "ATP"]) {
											let from = 0;
											while (true) {
												const idx = text.indexOf(term, from);
												if (idx < 0) break;
												out.push({ start: idx, end: idx + term.length, key: term });
												from = idx + term.length;
											}
										}
										return out;
									},
								},
								reportError: () => {},
							},
						]
					: [],
		});

		try {
			const quizInput = {
				question: "How does ATP drive the $H^+$-pump?",
				details: "Consider ATP hydrolysis across membranes.",
				options: [
					{ label: "ATP", value: "atp" },
					{ label: "$H^+$-pump", value: "pump" },
				],
				correctAnswer: "atp",
				explanation: "ATP powers it.",
			} as unknown as QuizToolInput;
			const quizDoc = parseHTML(
				`<div id="r">${renderToStaticMarkup(
					<QuestionDock
						toolName="quiz"
						toolCallId="q-p05"
						input={quizInput}
						expanded
						onExpand={() => {}}
						onSubmit={() => {}}
						dictationClaim={false}
					/>,
				)}</div>`,
			).document;
			const quizQuestionPart = quizDoc.querySelector("[data-question-part]")!;
			assert.deepEqual(
				[...quizQuestionPart.querySelectorAll("[data-plugin-decorator]")].map((el) => el.getAttribute("data-decorator-key")),
				["ATP", "H+-pump", "ATP"],
				"question and context must remain decorated under teaching:prompt",
			);
			const quizButtons = [...quizDoc.querySelectorAll('[data-question-options] button[role="radio"]')];
			assert.equal(quizButtons.length, 2);
			for (const btn of quizButtons) {
				assert.equal(btn.querySelectorAll("[data-plugin-decorator]").length, 0, "option button must have 0 decorator descendants");
				assert.equal(btn.querySelectorAll('[tabindex="0"]').length, 0, "option button must have 0 focusable descendants");
			}

			const askInput = {
				question: "Which ATP mechanism?",
				details: "Compare ATP options.",
				options: [
					{ label: "ATP", description: "Uses ATP and $H^+$-pump" },
					{ label: "$H^+$-pump", description: "Transports ions with ATP" },
				],
			} as unknown as AskToolInput;
			const askDoc = parseHTML(
				`<div id="r">${renderToStaticMarkup(
					<QuestionDock
						toolName="ask_user_question"
						toolCallId="a-p05"
						input={askInput}
						expanded
						onExpand={() => {}}
						onSubmit={() => {}}
						dictationClaim={false}
					/>,
				)}</div>`,
			).document;
			assert.equal(askDoc.querySelectorAll("[data-question-part] [data-plugin-decorator]").length, 2);
			const askButtons = [...askDoc.querySelectorAll('[data-question-options] button[role="radio"]')];
			assert.equal(askButtons.length, 2);
			for (const askBtn of askButtons) {
				assert.equal(askBtn.querySelectorAll("[data-plugin-decorator]").length, 0, "ask option label/description must have 0 decorator descendants");
				assert.equal(askBtn.querySelectorAll('[tabindex="0"]').length, 0);
			}
		} finally {
			release();
		}

		// Defense-in-depth: attachInlineDecoratorEvents ignores spans nested inside button, a, or summary
		await withDom(async (dom) => {
			const events: string[] = [];
			const { manager } = makeManager({
				activate(ctx) {
					ctx.registerInlineDecorator({
						id: "terms",
						match: () => [],
						onEnter: () => events.push("enter"),
						onLeave: () => events.push("leave"),
						onActivate: () => events.push("activate"),
					});
				},
			});
			manager.reconcile([pluginInfo()]);
			await tick();

			const scopeEl = dom.document.createElement("div");
			scopeEl.innerHTML = [
				'<button type="button"><span id="in-btn" class="lh-plugin-inline-decorator" data-plugin-decorator="glossary-fixture/terms" data-decorator-key="atp" data-decorator-scope="teaching:prompt" tabindex="0">ATP</span></button>',
				'<a href="#x"><span id="in-a" class="lh-plugin-inline-decorator" data-plugin-decorator="glossary-fixture/terms" data-decorator-key="atp" data-decorator-scope="teaching:prompt" tabindex="0">ATP</span></a>',
				'<details><summary><span id="in-sum" class="lh-plugin-inline-decorator" data-plugin-decorator="glossary-fixture/terms" data-decorator-key="atp" data-decorator-scope="teaching:prompt" tabindex="0">ATP</span></summary></details>',
			].join("");
			dom.document.body.appendChild(scopeEl);
			(dom.window as unknown as Record<string, unknown>).getSelection = () => ({ isCollapsed: true });

			const detach = attachInlineDecoratorEvents({ root: scopeEl, manager, controller: null, now: () => 5_000 });
			try {
				for (const id of ["#in-btn", "#in-a", "#in-sum"]) {
					const span = scopeEl.querySelector(id) as HTMLElement;
					span.dispatchEvent(Object.assign(new dom.window.Event("pointerover", { bubbles: true }), { pointerType: "mouse", buttons: 0 }));
					span.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
					span.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
					span.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" }));
					span.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: " " }));
				}
				assert.deepEqual(events, [], "spans inside button, a, or summary must never emit decorator events");
			} finally {
				detach();
				await manager.dispose();
			}
		});
	});

	it("preserves GFM alert callouts when decorators match alert keywords across hard breaks, soft newlines, same-line inline math, and nested blockquotes", () => {
		const release = setActiveInlineDecoratorSource({
			getDecorators: (scope) =>
				scope === "teaching:settled"
					? [
							{
								qualifiedId: "glossary/alerts",
								pluginId: "glossary",
								scopes: ["teaching:settled"],
								decorator: {
									id: "alerts",
									match(text) {
										const out: Array<{ start: number; end: number; key: string }> = [];
										const re = /\b(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION|ATP|H2O)\b/gi;
										let m: RegExpExecArray | null;
										while ((m = re.exec(text)) !== null) {
											out.push({ start: m.index, end: m.index + m[0].length, key: m[0].toLowerCase() });
										}
										return out;
									},
								},
								reportError: () => {},
							},
						]
					: [],
		});

		try {
			const cases: Array<{ name: string; markdown: string; kind: string; expectedKeys: string[] }> = [
				{ name: "important with body", markdown: "> [!IMPORTANT]\n> ATP is important.", kind: "important", expectedKeys: ["atp", "important"] },
				{ name: "same-line inline math", markdown: "> [!IMPORTANT] $H_2O$", kind: "important", expectedKeys: ["h2o"] },
				{ name: "same-line mhchem math callout", markdown: "> [!IMPORTANT] $\\ce{H2O}$", kind: "important", expectedKeys: [] },
				{ name: "lowercase note with trailing spaces and math", markdown: "> [!note]  \n> $H_2O$", kind: "note", expectedKeys: ["h2o"] },
				{ name: "standalone warning paragraph + second paragraph", markdown: "> [!WARNING]\n>\n> Important", kind: "warning", expectedKeys: ["important"] },
				{ name: "nested caution blockquote", markdown: "> > [!CAUTION]\n> > ATP", kind: "caution", expectedKeys: ["atp"] },
				{ name: "tip callout", markdown: "> [!TIP]\n> ATP tip", kind: "tip", expectedKeys: ["atp", "tip"] },
			];

			for (const tc of cases) {
				const html = renderToStaticMarkup(
					<MessageResponse mode="static" decorationScope="teaching:settled">
						{tc.markdown}
					</MessageResponse>,
				);
				const doc = parseHTML(`<div id="r">${html}</div>`).document;
				const callout = doc.querySelector(`[data-testid="md-callout"][data-alert-kind="${tc.kind}"]`);
				assert.ok(callout, `${tc.name}: expected md-callout with data-alert-kind="${tc.kind}"`);
				assert.equal(callout.textContent?.includes("[!"), false, `${tc.name}: literal alert marker must not leak`);
				assert.deepEqual(
					[...callout.querySelectorAll(".lh-plugin-inline-decorator")].map((el) => el.getAttribute("data-decorator-key")),
					tc.expectedKeys,
					`${tc.name}: body terms must stay decorated`,
				);
			}
		} finally {
			release();
		}
	});
});
