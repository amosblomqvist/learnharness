"use client";

import { Component, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { PluginButtonProps, PluginDialogProps, PluginDockableWidgetOptions, PluginFloatingWindowProps, PluginMenuProps, PluginPopoverProps, PluginSidePanelProps, PluginSideQuestionProps, PluginSurfaceProps, PluginSurfaceTarget, PluginUi, PluginFocusableWidgetHandle, PluginWidgetHandle, PluginWidgetOptions } from "@/src/core";
import { PluginToggle, PluginSelect, PluginSlider, PluginSegmentedControl, PluginCheckbox, PluginInput, PluginTextarea, PluginDisclosure,
	PluginOptionList, PluginAnsweredOptions, PluginConfidencePicker, PluginConfidenceReadout, PluginWidgetFocus,
	validateToggle, validateSelect, validateSlider, validateCheckbox, validateInput, validateTextarea, validateMarkdownEditor, validateDisclosure,
	validateOptionList, validateAnsweredOptions, validateConfidencePicker, validateConfidenceReadout } from "./plugin-ui-controls";
import type { Dictation } from "@/components/dictation";
import { PluginComposer, PluginDictation, PluginStandardComposer } from "@/components/plugin-composer";
import { PluginModelPicker, PluginThinkingPicker } from "@/components/plugin-model-picker";
import { PluginKnowledgePicker } from "@/components/plugin-knowledge-picker";
import { PluginSettingsRows } from "@/components/plugin-settings-rows";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { validateBadge } from "./plugin-badge";
import { PluginWorkerResultSurface } from "@/components/plugin-worker-result";
import { HostMarkdown } from "@/components/host-markdown";
import { highlightPluginCode } from "@/components/code-highlighting";
import { PluginTree, validatePluginTree } from "@/components/plugin-tree";
import { PluginMarkdownEditor, createMarkdownEditor } from "./plugin-markdown-editor";
import { MenuShell } from "@/components/menu-shell";
import { AnchoredPopover } from "./anchored-popover";
import { anchorContentScope, bindPluginContentScope, pluginMountScope, topBarItemScope } from "./plugin-content-scope";
import { registerEditorTabHandler } from "./plugin-editor-tab";
import { closestThroughShadow, containsThroughShadow } from "./focus-origin";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { HostDialog } from "@/components/host-dialog";
import { findCurrentSurfaceBoundary, requireSurfaceBoundary, type SurfaceBoundary } from "./plugin-surface-targets";
import { PluginSurface } from "./plugin-surface-shell";
import { PluginFloatingWindow } from "./plugin-floating-window";
import { PluginSideQuestion, SIDE_BUTTON_TRANSITION, SIDE_QUESTION_TITLE, validateSideQuestion } from "./plugin-side-question";
import type { FloatingFrame } from "./floating-window-geometry";
import type { PanelIntent } from "./right-panel-layout";
import type { RegisteredPageWindowSource } from "./plugin-manager";
import { PageWidgetPin, createDockablePageWidget, type DockablePageWidget } from "./dockable-page-widget";
import { onRightPanelEntryHidden, type RightPanelState } from "./right-panel-state";
import { isInteractionElementVisible, useInteractionLayers, useOptionalInteractionLayers, type CloseOutcome, type CloseReason, type InteractionLayersController } from "@/components/interaction-layers";
export { PluginSettingsRows } from "@/components/plugin-settings-rows";

const openRegisteredWidget = Symbol();
export interface RegisteredWindowPresentation {
	boundary: SurfaceBoundary;
	passive: boolean;
	pinned?: PanelIntent;
	preferDocked?: boolean;
	rememberDock?(docked: boolean): void;
	frame?: FloatingFrame;
	intent(frame?: FloatingFrame): PanelIntent;
	commitFrame(frame: FloatingFrame): void;
	close(): void;
	failed(): void;
}

export interface PluginUiFactoryOptions { signal: AbortSignal; pluginId?: string; onError?: (error: unknown) => void }
interface Runtime {
	target: HTMLElement;
	signal: AbortSignal;
	activation: AbortSignal;
	report(error: unknown): void;
	dispose(): void;
	closePanel?(): void;
	beforeDispose?: { current?: () => void; byLearner?: boolean };
	dock?: DockablePageWidget;
	anchor?: HTMLElement;
	closePageWidget?(): CloseOutcome;
	onRenderError?(): void;
}
interface WidgetEntry {
	id: number;
	surface: boolean;
	target: HTMLElement;
	props: unknown;
	runtime: Runtime;
	render(props: never, runtime: Runtime): ReactNode;
}

function invoke(callback: (() => void | Promise<void>) | undefined, report: Runtime["report"]) {
	try { void Promise.resolve(callback?.()).catch(report); } catch (error) { report(error); }
}

function validateButtonColors(colors: PluginButtonProps["colors"]) {
	if (colors === undefined) return;
	const states = ["hover", "active", "focusVisible", "disabled"];
	function validate(value: unknown, path: string, root = false, focus = false) {
		if (!value || typeof value !== "object" || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
			throw new TypeError(`${path} must be a color object.`);
		}
		for (const key of Reflect.ownKeys(value)) {
			if (typeof key !== "string") throw new TypeError(`${path} has an unsupported color slot.`);
			const slot = (value as Record<string, unknown>)[key];
			if (root && states.includes(key)) {
				if (slot !== undefined) validate(slot, `${path}.${key}`, false, key === "focusVisible");
			} else if (["background", "text", "border"].includes(key) || (focus && key === "ring")) {
				if (slot !== undefined && (typeof slot !== "string" || !slot.trim() || !globalThis.CSS?.supports("color", slot))) {
					throw new TypeError(`${path}.${key} must be a valid CSS color.`);
				}
			} else throw new TypeError(`${path}.${key} is not a supported color slot.`);
		}
	}
	validate(colors, "Button colors", true);
}

function validateButton({ icon, iconOnly, label, colors }: PluginButtonProps) {
	if (icon !== undefined && typeof icon !== "string") throw new TypeError("Button icon must be SVG markup.");
	if (iconOnly !== undefined && typeof iconOnly !== "boolean") throw new TypeError("Button iconOnly must be a boolean.");
	if (iconOnly && (!icon?.trim() || typeof label !== "string" || !label.trim())) {
		throw new TypeError("Icon-only buttons require a nonblank label and icon.");
	}
	validateButtonColors(colors);
}

function validateSurfaceBackground({ background }: PluginSurfaceProps) {
	if (background !== undefined && background !== "dimmed" && background !== "opaque") {
		throw new TypeError('Surface background must be "dimmed" or "opaque".');
	}
}

function validateFloatingWindow({ title, content, onClose }: PluginFloatingWindowProps) {
	if (typeof title !== "string" || !title.trim()) throw new TypeError("Floating window title must be nonblank.");
	if (typeof content !== "function" && content?.nodeType !== 1) throw new TypeError("Floating window content must be an HTMLElement or mount callback.");
	if (onClose !== undefined && typeof onClose !== "function") throw new TypeError("Floating window onClose must be a callback.");
}

function validatePopover({ title, content, preferredSide, align, onClose }: PluginPopoverProps) {
	if (typeof title !== "string" || !title.trim()) throw new TypeError("Popover title must be nonblank.");
	if (typeof content !== "function" && content?.nodeType !== 1) throw new TypeError("Popover content must be an HTMLElement or mount callback.");
	if (preferredSide !== undefined && preferredSide !== "up" && preferredSide !== "down") throw new TypeError('Popover preferred side must be "up" or "down".');
	if (align !== undefined && align !== "left" && align !== "right") throw new TypeError('Popover alignment must be "left" or "right".');
	if (onClose !== undefined && typeof onClose !== "function") throw new TypeError("Popover onClose must be a callback.");
}

const FOCUSABLE = "button, a[href], input, select, textarea, summary, [tabindex]";
/** What a side question opens from: its anchor, or the control the anchor holds. */
const sideQuestionControl = (anchor: HTMLElement) => [anchor, ...anchor.querySelectorAll<HTMLElement>(FOCUSABLE)]
	.find(element => element.matches(FOCUSABLE) && isInteractionElementVisible(element));
const SPACE_KEYS = [" "];
const RANGE_KEYS = [...SPACE_KEYS, "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
const OPTION_KEYS = [...SPACE_KEYS, "ArrowUp", "ArrowDown",
	// A digit on a plugin's answer list must not pick an answer in another list.
	"1", "2", "3", "4", "5", "6", "7", "8", "9"];
function orderedChoiceKeys<T>(options: readonly T[], key: (option: T) => string, eligible: (option: T) => boolean, selected: (option: T) => boolean): string[] {
	const enabled = options.filter(eligible);
	return [...enabled.filter(selected), ...enabled.filter(option => !selected(option))].map(key);
}

/** Imperative plugin calls become portals in the host tree, never isolated React roots. */
export function createPluginUiStore() {
	let serial = 0;
	let snapshot: readonly WidgetEntry[] = [];
	let interactions: InteractionLayersController | null = null;
	const listeners = new Set<() => void>();
	const publish = () => { for (const listener of listeners) listener(); };
	const store = {
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		getSnapshot() { return snapshot; },
		bindInteractions(controller: InteractionLayersController | null) {
			interactions = controller;
			return () => { if (interactions === controller) interactions = null; };
		},
		mountRegisteredWindow(source: RegisteredPageWindowSource, presentation: RegisteredWindowPresentation) {
			return store.createUi({ signal: source.signal, pluginId: source.pluginId, onError: source.report })[openRegisteredWidget](source, presentation);
		},
		createUi({ signal: lifetime, pluginId, onError }: PluginUiFactoryOptions): PluginUi & {
			[openRegisteredWidget](source: RegisteredPageWindowSource, presentation: RegisteredWindowPresentation): { dispose(): void };
		} {
			const report = (error: unknown) => {
				if (lifetime.aborted) return;
				try { if (onError) onError(error); else console.error("Plugin UI failed", error); }
				catch (reportError) { console.error("Plugin UI error reporter failed", reportError); }
			};
			// Identity is this UI owner's exact element, not a plugin id or selector.
			const menus = new WeakMap<HTMLElement, { close(): boolean }>();
			const popovers = new WeakMap<HTMLElement, () => CloseOutcome>();
			function mount<Props>(container: HTMLElement, props: Props, options: PluginWidgetOptions, render: (props: Props, runtime: Runtime) => ReactNode, nativeSignal?: AbortSignal, surface = false, validate?: (props: Props) => void, contentRecords: readonly string[] = [], onMount?: (runtime: Runtime, current: () => Props) => void, admitChange?: (props: Props, value: unknown) => boolean, panel?: { state: RightPanelState; title: (props: Props) => string; onClose: (props: Props) => PluginSidePanelProps["onClose"]; signal: AbortSignal }): PluginWidgetHandle<Props> {
				const scope = new AbortController();
				const target = container.ownerDocument.createElement("div");
				target.dataset.pluginUiWidget = "";
				// Surface portal wrappers are transparent to the shared local paint stack.
				if (surface) target.style.display = "contents";
				let current = props;
				let disposed = false;
				const id = ++serial;
				const panelId = `plugin-panel-${id}`;
				const dispose = () => {
					if (disposed) return;
					disposed = true;
					runtime.beforeDispose?.current?.();
					runtime.dock?.dispose();
					lifetime.removeEventListener("abort", dispose);
					options.signal.removeEventListener("abort", dispose);
					nativeSignal?.removeEventListener("abort", dispose);
					panel?.state.remove(panelId, !panel.signal.aborted);
					scope.abort();
					snapshot = snapshot.filter((entry) => entry.id !== id);
					target.remove();
					publish();
				};
				const runtime: Runtime = { target, signal: scope.signal, activation: lifetime, report, dispose };
				if (panel) {
					let closing = false;
					runtime.closePanel = () => {
						if (closing || disposed) return;
						closing = true;
						invoke(panel.onClose(current), report);
						dispose();
					};
				}
				// Resolve callbacks from the latest controlled props, even when update()
				// happens inside an async transcript callback before React's next render.
				type CallbackPathPart = string | number | { key: string };
				function protect(value: unknown, path: CallbackPathPart[] = []): unknown {
					if (typeof value === "function" && String(path.at(-1)).startsWith("on")) {
						return (...args: unknown[]) => {
							if (scope.signal.aborted || (path.length === 1 && path[0] === "onChange" && admitChange && !admitChange(current, args[0]))) return;
							let callback: unknown = current;
							for (const part of path) {
								if (typeof part === "object") {
									callback = Array.isArray(callback) ? callback.find((item: unknown) =>
										item !== null && typeof item === "object" && "key" in item && item.key === part.key) : undefined;
								} else {
									callback = callback !== null && (typeof callback === "object" || typeof callback === "function")
										? (callback as Record<string | number, unknown>)[part] : undefined;
								}
							}
							return typeof callback === "function" ? callback(...args) : undefined;
						};
					}
					if (Array.isArray(value)) return value.map((child: unknown, index) => {
						// Rendered rows/menu items retain their identity across synchronous
						// reorders. A removed item's old control must never invoke its successor.
						const identity = child !== null && typeof child === "object" && "key" in child && typeof child.key === "string"
							? { key: child.key } : index;
						return protect(child, [...path, identity]);
					});
					if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
						// Content dictionaries have arbitrary author-defined keys. An
						// "on..." cell is a mount function, not an event callback.
						return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, contentRecords.includes(key) ? child : protect(child, [...path, key])]));
					}
					return value;
				}
				const entry = (): WidgetEntry => ({ id, surface, target, props: protect(current), runtime, render: render as WidgetEntry["render"] });
				if (lifetime.aborted || options.signal.aborted || nativeSignal?.aborted) { disposed = true; scope.abort(); }
				else {
					validate?.(current);
					onMount?.(runtime, () => current);
					if (!target.parentNode) container.append(target);
					lifetime.addEventListener("abort", dispose, { once: true });
					options.signal.addEventListener("abort", dispose, { once: true });
					nativeSignal?.addEventListener("abort", dispose, { once: true });
					snapshot = [...snapshot, entry()];
					if (panel) {
						target.className = "relative flex min-h-0 min-w-0 flex-1 flex-col outline-none";
						target.tabIndex = -1;
						target.dataset.rightPanelEntry = "";
						const opener = container.ownerDocument.activeElement;
						panel.state.add({ id: panelId, title: panel.title(current), root: target, opener: opener instanceof HTMLElement ? opener : null, close: runtime.closePanel! });
					}
					publish();
				}
				return {
					update(next) {
						if (disposed) return;
						const updated = { ...current, ...next };
						validate?.(updated);
						current = updated;
						if (runtime.dock && "title" in updated && typeof updated.title === "string") runtime.dock.updateTitle(updated.title);
						panel?.state.update(panelId, panel.title(current));
						snapshot = snapshot.map((item) => item.id === id ? entry() : item);
						publish();
					},
					dispose,
				};
			}
			function openPageWidget<Props extends PluginFloatingWindowProps & Pick<PluginSurfaceProps, "background">>(kind: "cover" | "floating" | "side-question", targetOrProps: PluginSurfaceTarget | Props,
				propsOrOptions: Props | PluginDockableWidgetOptions, explicitOptions?: PluginDockableWidgetOptions, registered?: RegisteredWindowPresentation & { viewId: string }, control?: HTMLElement) {
				const options = explicitOptions ?? propsOrOptions as PluginDockableWidgetOptions;
				// An expired caller has no authority to capture or validate a page.
				if (lifetime.aborted || options.signal.aborted) return { update() {}, dispose() {} };
				const dockable = options.dockable === true;
				const props = (explicitOptions ? propsOrOptions : targetOrProps) as Props;
				const boundary = registered?.boundary ?? requireSurfaceBoundary(explicitOptions ? targetOrProps as PluginSurfaceTarget : findCurrentSurfaceBoundary(document)?.target);
				const topBarItem = control && topBarItemScope(control);
				// More is outside the page. Open from its trigger instead, and close it as an ordinary action does.
				const more = topBarItem ? boundary.controller.ownerOf(closestThroughShadow(control, "[data-plugin-top-bar-more]")) : null;
				const anchor = more?.anchorRef?.current ?? control;
				if (anchor && !containsThroughShadow(boundary.frame, anchor)) throw new Error("A side question must be opened from a control on the current page.");
				const original = kind === "cover" || anchor ? boundary.stack!.querySelector<HTMLElement>("[data-session-surface-mounts]")! : boundary.body;
				const focused = original.ownerDocument.activeElement;
				const opener = anchor && !anchor.contains(focused) ? sideQuestionControl(anchor) ?? anchor : !registered?.passive && focused instanceof HTMLElement ? focused : null;
				const beforeDispose: NonNullable<Runtime["beforeDispose"]> = {};
				const finishSideRecording: { current?: () => Promise<void> } = {};
				const anchorScope = topBarItem ? topBarItem.registration : anchor && anchorContentScope(anchor);
				let frame = registered?.frame;
				let frameReady: FloatingFrame | undefined;
				const handle = mount(original, props, options, (props, runtime) => {
					if (kind === "side-question") {
						const { title, content: _content, onClose: _onClose, background: _background, ...side } = props as unknown as PluginSideQuestionProps & PluginSurfaceProps;
						return <PluginFloatingWindow title={title} pluginId={pluginId} boundary={boundary} opener={opener} dock={runtime.dock} requestClose={runtime.closePageWidget!}
							signal={runtime.signal} beforeDispose={beforeDispose} anchor={anchor}>{(startDrag, docked) => <PluginSideQuestion {...side} title={title} anchor={anchor!} signal={runtime.signal} finishBeforeClose={finishSideRecording}
								startDrag={startDrag} docked={docked} close={runtime.closePageWidget!} report={runtime.report}
								pin={runtime.dock ? <PageWidgetPin title={title} dock={runtime.dock} className={SIDE_BUTTON_TRANSITION} /> : null} />}</PluginFloatingWindow>;
					}
					const content = <PluginContent content={props.content} runtime={runtime} className="h-full w-full" />;
					const common = { title: props.title, pluginId, viewId: registered?.viewId, boundary, opener, dock: runtime.dock, requestClose: runtime.closePageWidget! };
					return kind === "cover" ? <PluginSurface {...common} background={props.background} runtime={runtime}>{content}</PluginSurface>
						: <PluginFloatingWindow {...common} signal={runtime.signal} beforeDispose={beforeDispose} passive={registered?.passive}
							rememberedFrame={registered?.frame} onFrameReady={registered && (next => { frameReady = next; })}
							onFrameCommit={registered && (next => {
								if (runtime.signal.aborted || runtime.dock?.getSnapshot()) return;
								frame = next; registered.commitFrame(next);
							})}>{content}</PluginFloatingWindow>;
				}, anchorScope ? AbortSignal.any([boundary.signal, anchorScope]) : boundary.signal, true, props => {
					if (kind === "side-question") validateSideQuestion(props as unknown as PluginSideQuestionProps);
					else if (kind === "floating") validateFloatingWindow(props);
					else {
						validateSurfaceBackground(props);
						if (dockable && (typeof props.title !== "string" || !props.title.trim())) throw new TypeError("Dockable surface title must be nonblank.");
					}
				}, [], (runtime, current) => {
					runtime.beforeDispose = beforeDispose;
					runtime.onRenderError = registered?.failed;
					if (anchor) {
						// A plugin may remove or move the control without ending its mount.
						const observer = new MutationObserver(() => {
							// Moving a top-bar item to or from More, as pinning can, isn't the plugin removing it.
							if (topBarItem?.mount.aborted) { observer.disconnect(); return; }
							if (!containsThroughShadow(boundary.frame, anchor) || (!anchor.matches(FOCUSABLE) && !anchor.querySelector(FOCUSABLE))) runtime.dispose();
						});
						for (const node of new Set([anchor.ownerDocument, anchor.getRootNode()])) observer.observe(node, { childList: true, subtree: true });
						runtime.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
					}
					let closing = false;
					const dismiss = () => {
						if (runtime.signal.aborted) return;
						beforeDispose.byLearner = true;
						invoke(current().onClose, runtime.report);
						runtime.dispose();
					};
					const close = runtime.closePageWidget = () => {
						if (runtime.signal.aborted) return "closed";
						if (closing) return anchor ? "pending" : "closed";
						closing = true;
						// A user close keeps the spoken draft. Losing the card or
						// disposing the widget still aborts immediately.
						if (finishSideRecording.current) {
							void finishSideRecording.current().then(dismiss, () => { closing = false; });
							return "pending";
						}
						dismiss();
						return "closed";
					};
					if (dockable) runtime.dock = createDockablePageWidget({ boundary, original, target: runtime.target, signal: runtime.signal,
						opener, title: () => current().title, close, report, onDockChange: registered?.rememberDock,
						memory: registered && { pinned: () => registered.intent(frame ?? frameReady), unpinned: () => kind === "floating" ? registered.intent(frame ?? frameReady) : undefined },
						expirePopups: roots => {
							for (const item of [...snapshot].reverse()) if (item.runtime.anchor && roots.some(root => root.contains(item.runtime.anchor!))) item.runtime.dispose();
						} });
					if (registered?.pinned) {
						if (!runtime.dock?.attachRestored(registered.pinned)) throw new Error("Pinned page window target is no longer active");
					} else if (registered?.preferDocked && runtime.dock?.available()) {
						runtime.dock.openPanel();
					}
				});
				if (more) boundary.controller.requestClose(more.id, "dismiss");
				return handle;
			}
			function focusable<Props extends { disabled?: boolean }>(container: HTMLElement, props: Props, options: PluginWidgetOptions,
				render: (props: Props, runtime: Runtime, current: () => Props) => ReactNode, validate: (props: Props) => void,
				selector: string, localKeys = SPACE_KEYS, choice?: { attribute: string; order(props: Props): readonly string[] }, admitValue?: (props: Props, value: unknown) => boolean): PluginFocusableWidgetHandle<Props> {
				let current = () => props;
				const focus = { current: null as (() => void) | null };
				const disabled = () => !!current().disabled;
				// Props are accepted synchronously; React may not yet have committed.
				// Resolve choice identity/order from accepted props, then find only
				// currently rendered, eligible elements with those identities.
				const orderedCandidates = choice && ((elements: HTMLElement[]) => {
					const byKey = new Map(elements.map(element => [element.getAttribute(choice.attribute), element]));
					return choice.order(current()).flatMap(key => byKey.get(key) ?? []);
				});
				const handle = mount(container, props, options, (props, runtime) => <PluginWidgetFocus target={runtime.target} selector={selector}
					orderedCandidates={orderedCandidates} localKeys={localKeys} action={focus} disabled={disabled}>{render(props, runtime, current)}</PluginWidgetFocus>,
				undefined, false, validate, [], (runtime, getCurrent) => {
					current = getCurrent;
					runtime.signal.addEventListener("abort", () => { focus.current = null; }, { once: true });
				}, (props, value) => !props.disabled && (!admitValue || admitValue(props, value)));
				return { ...handle, focus() { focus.current?.(); } };
			}
			const mountMarkdown: PluginUi["mountMarkdown"] = (target, props, options) => mount(target, props, options, props => <HostMarkdown text={props.text} />);
			const highlightCode: PluginUi["highlightCode"] = (props, options) => highlightPluginCode(props, options, lifetime);
			return {
				[openRegisteredWidget]: (source, presentation) => openPageWidget(source.presentation === "surface" ? "cover" : "floating", {
					title: source.title, background: source.background, onClose: presentation.close,
					content: (container: HTMLElement) => source.mount(container, presentation.boundary.readPanelContext!, () => presentation.failed()),
				}, { signal: source.signal, dockable: source.dockable }, undefined, { ...presentation, viewId: source.id }),
				registerEditorTabHandler: (editor, handle, { signal }) => registerEditorTabHandler(editor, handle, {
					signal, activation: lifetime, report, eligible: () => !!interactions && isInteractionScopeEligible(editor, interactions),
				}),
				mountModelPicker: (target, props, options) => mount(target, props, options, (props, runtime) => <PluginModelPicker {...props} onError={runtime.report} />),
				mountThinkingPicker: (target, props, options) => mount(target, props, options, (props, runtime) => <PluginThinkingPicker {...props} onError={runtime.report} />),
				mountKnowledgePicker: (target, props, options) => mount(target, props, options, (props, runtime) => <PluginKnowledgePicker {...props} signal={runtime.signal} onError={runtime.report} />),
				mountComposer: (target, props, options) => mount(target, props, options, (props, runtime) => <PluginComposer {...props} onError={runtime.report} />),
				mountStandardComposer: (target, props, options) => mount(target, props, options, (props, runtime) => <PluginStandardComposer {...props} signal={runtime.signal} onError={runtime.report} />),
				mountDictation: (target, props, options) => {
					const actions: { current: Dictation | null } = { current: null };
					const handle = mount(target, props, options, (props, runtime) => <PluginDictation {...props} actionRef={actions} signal={runtime.signal} onError={runtime.report} />);
					return { ...handle,
						toggle: () => { if (!lifetime.aborted && !options.signal.aborted && !target.closest("[data-right-panel][hidden], [data-right-panel-entry][hidden]")) actions.current?.toggle(); },
						cancel: () => actions.current?.cancel(),
						finish: () => actions.current?.finish() ?? Promise.resolve(),
						dispose: () => { actions.current?.cancel(); actions.current = null; handle.dispose(); },
					};
				},
				mountButton: (target, props, options) => mount(target, props, options, (props, runtime) => <Button type="button"
					variant={props.variant} colors={props.colors} size={props.size} disabled={props.disabled} title={props.title}
					aria-label={props.iconOnly ? props.label : undefined} onClick={() => invoke(props.onClick, runtime.report)}>
					{props.icon && <span data-slot="button-icon" aria-hidden="true" className="inline-flex shrink-0 items-center justify-center" dangerouslySetInnerHTML={{ __html: props.icon }} />}
					{!props.iconOnly && props.label}
				</Button>, undefined, false, validateButton),
				mountBadge: (target, props, options) => mount(target, props, options, props => <StatusBadge {...props} />, undefined, false, validateBadge),
				mountToggle: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginToggle {...props} report={runtime.report} />, validateToggle, 'button[role="switch"]'),
				mountSelect: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginSelect {...props} report={runtime.report} />, validateSelect, "button[data-thin-select]", RANGE_KEYS, undefined, (props, value) => props.options.some(option => option.value === value && !option.disabled)),
				mountSlider: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginSlider {...props} report={runtime.report} />, validateSlider, 'input[type="range"]', RANGE_KEYS),
				mountSegmentedControl: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginSegmentedControl {...props} report={runtime.report} />, validateSelect, 'button[role="radio"]', RANGE_KEYS, { attribute: "data-option-value", order: props => orderedChoiceKeys(props.options, option => option.value, option => !option.disabled, option => option.value === props.value) }, (props, value) => props.options.some(option => option.value === value && !option.disabled)),
				mountCheckbox: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginCheckbox {...props} report={runtime.report} />, validateCheckbox, 'input[type="checkbox"]'),
				mountInput: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginInput {...props} report={runtime.report} />, validateInput, "input"),
				mountTextarea: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginTextarea {...props} report={runtime.report} />, validateTextarea, "textarea"),
				mountDisclosure: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginDisclosure {...props} report={runtime.report}
					renderContent={content => <PluginContent content={content} runtime={runtime} />} />, validateDisclosure, 'button[data-plugin-disclosure-trigger]'),
				mountOptionList: (target, props, options) => focusable(target, props, options, (props, runtime, current) => <PluginOptionList props={props}
					current={current} report={runtime.report} renderContent={content => <PluginContent content={content} runtime={runtime} />} />,
					validateOptionList, 'button[data-plugin-choice]', OPTION_KEYS, { attribute: "data-plugin-choice", order: props => orderedChoiceKeys(props.options, option => option.key, option => !option.disabled, option => props.selected.includes(option.key)) }),
				mountAnsweredOptions: (target, props, options) => mount(target, props, options, (props, runtime) => <PluginAnsweredOptions {...props}
					renderContent={content => <PluginContent content={content} runtime={runtime} />} />, undefined, false, validateAnsweredOptions),
				mountConfidencePicker: (target, props, options) => focusable(target, props, options, (props, runtime) => <PluginConfidencePicker {...props} report={runtime.report} />, validateConfidencePicker, 'input[type="range"]', RANGE_KEYS),
				mountConfidenceReadout: (target, props, options) => mount(target, props, options, props => <PluginConfidenceReadout {...props} />, undefined, false, validateConfidenceReadout),
				mountSettingsRows: (target, props, options) => mount(target, props, options, (schema, runtime) => <PluginSettingsRows schema={schema} onError={runtime.report} />),
				mountMarkdown,
				mountMarkdownEditor: (target, props, options) => {
					let editor: ReturnType<typeof createMarkdownEditor> | undefined;
					const handle = mount(target, props, options, () => editor && <PluginMarkdownEditor editor={editor} />, undefined, false, validateMarkdownEditor, [], (runtime, current) => {
						runtime.target.className = "lh-md-editor-widget";
						const eligible = (element: HTMLElement) => isInteractionScopeEligible(element, interactions);
						editor = createMarkdownEditor({
							ui: { mountMarkdown, highlightCode }, signal: runtime.signal, report: runtime.report, eligible,
							onChange(text) { if (!runtime.signal.aborted && !current().disabled) invoke(() => current().onChange(text), runtime.report); },
							// Outside this plugin's own mounts, Tab stays with the host.
							registerTab: (element, handle) => pluginMountScope(element)?.activation === lifetime
								? registerEditorTabHandler(element, handle, { signal: runtime.signal, activation: lifetime, report: runtime.report, eligible: () => !!interactions && eligible(element) }) : undefined,
						}, props);
					});
					return { ...handle,
						// Rejects invalid props before the editor sees them.
						update(next) { handle.update(next); editor?.update(next); },
						focus() { editor?.focus(target.ownerDocument); },
						scrollToEnd() { editor?.scrollToEnd(); },
					};
				},
				highlightCode,
				mountTree: (target, tree, options) => mount(target, tree, options, (tree, runtime) => <PluginTree {...tree} signal={runtime.signal} onError={runtime.report}
					renderContent={content => <PluginContent content={content} runtime={runtime} />} />, undefined, false, validatePluginTree, ["cells"]),
				mountWorkerResult: (target, props, options) => mount(target, props, options, (props, runtime) => <PluginWorkerResultSurface label={props.label} status={props.status} text={props.text} presentation={props.presentation}>
					{props.content && <PluginContent content={props.content} runtime={runtime} />}
				</PluginWorkerResultSurface>),
				openMenu: (anchor, props, options) => {
					// A menu is an anchored interactive child, not another visual stack
					// sibling. It cannot outlive its surface and reportal to the body.
					if (lifetime.aborted || options.signal.aborted || !anchor.isConnected || anchor.closest("[data-right-panel][hidden], [data-right-panel-entry][hidden]")) return { update() {}, dispose() {} };
					const existing = menus.get(anchor);
					if (existing) { existing.close(); return { update() {}, dispose() {} }; }
					const owner = [...snapshot].reverse().find(entry => (entry.surface || entry.target.hasAttribute("data-right-panel-entry")) && entry.target.contains(anchor));
					let closeMenu = () => false;
					return mount(anchor.ownerDocument.body, props, options, (props, runtime) => <PluginMenu anchor={anchor} {...props} runtime={runtime} closeMenu={closeMenu} />, owner?.runtime.signal, false, undefined, [], (runtime, current) => {
						runtime.anchor = anchor;
						let closing = false;
						const forget = () => { if (menus.get(anchor) === menu) menus.delete(anchor); };
						const menu = { close() {
							if (closing || runtime.signal.aborted) return false;
							closing = true;
							// Release before callbacks: reentrant opens own a fresh entry, and
							// disposing this old widget must not erase their registration.
							forget();
							invoke(current().onClose, runtime.report);
							runtime.dispose();
							return true;
						} };
						closeMenu = menu.close;
						menus.set(anchor, menu); // Before publish, including synchronous subscribers.
						const detachPanel = onRightPanelEntryHidden(anchor, runtime.dispose);
						runtime.signal.addEventListener("abort", () => { forget(); detachPanel?.(); }, { once: true });
					});
				},
				openPopover: (anchor, props, options) => {
					if (lifetime.aborted || options.signal.aborted || !isInteractionElementVisible(anchor)) return { update() {}, dispose() {} };
					const existing = popovers.get(anchor);
					if (existing) { existing(); return { update() {}, dispose() {} }; }
					const doc = anchor.ownerDocument;
					const owner = interactions ? interactions.ownerOf(anchor) : undefined;
					const modal = interactions?.getActiveModal();
					if (modal && !(owner && interactions?.belongsTo(owner.id, modal.id))) return { update() {}, dispose() {} };
					const boundary = findCurrentSurfaceBoundary(doc);
					const scopes = [boundary?.frame.contains(anchor) ? boundary.signal : undefined, anchorContentScope(anchor)]
						.filter((signal): signal is AbortSignal => !!signal);
					const originSignal = scopes.length > 1 ? AbortSignal.any(scopes) : scopes[0];
					const opener = anchor.contains(doc.activeElement) ? doc.activeElement as HTMLElement : anchor;
					const anchorRef = { current: anchor };
					let close: () => CloseOutcome = () => "closed";
					return mount(doc.body, props, options, (props, runtime) => <AnchoredPopover anchorRef={anchorRef}
						owner={owner} opener={opener} title={props.title} preferredSide={props.preferredSide} align={props.align}
						onClose={close} onExpire={runtime.dispose} followAnchor returnFocus testid="plugin-popover"
						className="w-max rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-xl">
						<PluginContent content={props.content} runtime={runtime} />
					</AnchoredPopover>, originSignal, false, validatePopover, [], (runtime, current) => {
						runtime.anchor = anchor;
						const forget = () => { if (popovers.get(anchor) === close) popovers.delete(anchor); };
						close = () => {
							if (runtime.signal.aborted || popovers.get(anchor) !== close) return "closed";
							forget();
							invoke(current().onClose, runtime.report);
							runtime.dispose();
							return "closed";
						};
						popovers.set(anchor, close);
						const detachPanel = onRightPanelEntryHidden(anchor, runtime.dispose);
						runtime.signal.addEventListener("abort", () => { forget(); detachPanel?.(); }, { once: true });
					});
				},
				openDialog: (props, options) => {
					const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
					return mount(document.body, props, options, (props, runtime) => <PluginDialog {...props} opener={opener} runtime={runtime} />);
				},
				openSurface: (...args: [PluginSurfaceProps, PluginDockableWidgetOptions] | [PluginSurfaceTarget, PluginSurfaceProps, PluginDockableWidgetOptions]) =>
					openPageWidget<PluginSurfaceProps>("cover", args[0], args[1], args[2]),
				openFloatingWindow: (...args: [PluginFloatingWindowProps, PluginDockableWidgetOptions] | [PluginSurfaceTarget, PluginFloatingWindowProps, PluginDockableWidgetOptions]) =>
					openPageWidget<PluginFloatingWindowProps>("floating", args[0], args[1], args[2]),
				openSideQuestion: (anchor, props, options) => {
					if (lifetime.aborted || options.signal.aborted || !isInteractionElementVisible(anchor) || !sideQuestionControl(anchor)) return { update() {}, dispose() {} };
					const handle = openPageWidget<PluginSideQuestionProps & PluginFloatingWindowProps>("side-question",
						{ ...props, title: props.title ?? SIDE_QUESTION_TITLE, content: () => {} }, options, undefined, undefined, anchor);
					return { ...handle, update: next => handle.update("title" in next ? { ...next, title: next.title ?? SIDE_QUESTION_TITLE } : next as Partial<PluginFloatingWindowProps>) };
				},
				openSidePanel: (targetOrProps: PluginSurfaceTarget | PluginSidePanelProps, propsOrOptions: PluginSidePanelProps | PluginWidgetOptions, explicitOptions?: PluginWidgetOptions) => {
					const options = explicitOptions ?? propsOrOptions as PluginWidgetOptions;
					if (lifetime.aborted || options.signal.aborted) return { update() {}, dispose() {} };
					const props = (explicitOptions ? propsOrOptions : targetOrProps) as PluginSidePanelProps;
					const boundary = requireSurfaceBoundary(explicitOptions ? targetOrProps as PluginSurfaceTarget : findCurrentSurfaceBoundary(document)?.target);
					const panel = boundary.rightPanel;
					const slot = panel?.region.querySelector<HTMLElement>("[data-right-panel-mounts]");
					if (!panel || !slot?.isConnected) throw new Error("Right panel target is no longer active");
					return mount(slot, props, options, (props, runtime) => <div role="region" aria-label={props.title} data-plugin-shortcut-owner={pluginId}
						className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
						<div className="min-h-0 flex-1 overflow-auto"><PluginContent content={props.content} runtime={runtime} className="h-full w-full" /></div>
					</div>, boundary.signal, false, props => {
						if (typeof props.title !== "string" || !props.title.trim()) throw new TypeError("Side panel title must be nonblank.");
					}, [], undefined, undefined, { state: panel, title: props => props.title, onClose: props => props.onClose, signal: boundary.signal });
				},
			};
		},
	};
	return store;
}
export type PluginUiStore = ReturnType<typeof createPluginUiStore>;

class WidgetErrorBoundary extends Component<{ children: ReactNode; runtime: Runtime }, { failed: boolean }> {
	state = { failed: false };
	static getDerivedStateFromError() { return { failed: true }; }
	componentDidCatch(error: unknown) { this.props.runtime.report(error); this.props.runtime.onRenderError?.(); this.props.runtime.dispose(); }
	render() { return this.state.failed ? null : this.props.children; }
}

function WidgetRender({ entry }: { entry: WidgetEntry }) {
	return entry.render(entry.props as never, entry.runtime);
}

export function PluginUiHost({ store }: { store: PluginUiStore }) {
	const interactions = useOptionalInteractionLayers();
	useLayoutEffect(() => store.bindInteractions(interactions), [store, interactions]);
	const entries = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
	return <>{entries.map((entry) => createPortal(
		<WidgetErrorBoundary key={entry.id} runtime={entry.runtime}><WidgetRender entry={entry} /></WidgetErrorBoundary>,
		entry.target, String(entry.id),
	))}</>;
}

function PluginMenu({ anchor, items, label, preferredSide = "down", closeMenu, runtime }: PluginMenuProps & { anchor: HTMLElement; runtime: Runtime; closeMenu(): boolean }) {
	const root = useRef<HTMLDivElement>(null);
	const anchorRef = useRef(anchor);
	const controller = useInteractionLayers();
	const close = (reason: CloseReason = "action"): CloseOutcome => {
		if (!closeMenu()) return "closed";
		const owner = controller.ownerOf(anchor);
		if (reason === "escape" && isInteractionElementVisible(anchor) && (!owner || controller.isLayerEligible(owner.id))) anchor.focus();
		return "closed";
	};
	useEffect(() => {
		const pointer = (event: PointerEvent) => {
			if (!controller.isElementEligible(root.current)) return;
			if (event.target instanceof Node && !root.current?.contains(event.target) && !anchor.contains(event.target)) close("outside");
		};
		document.addEventListener("pointerdown", pointer);
		return () => document.removeEventListener("pointerdown", pointer);
	});
	return <MenuShell anchorRef={anchorRef} testid="plugin-menu" onClose={close} preferredSide={preferredSide} menuClass="flex w-56 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl">
		<div ref={root} role="menu" aria-label={label}>{items.map((item) => <button type="button" role="menuitem" key={item.key} disabled={item.disabled}
			className="flex w-full rounded-lg px-2 py-1.5 text-left text-card-foreground transition-colors hover:bg-muted disabled:opacity-40"
			onClick={() => {
				try { void Promise.resolve(item.onSelect()).then(() => close()).catch(runtime.report); } catch (error) { runtime.report(error); }
			}}>{item.label}</button>)}</div>
	</MenuShell>;
}

function PluginContent({ content, runtime, className }: Pick<PluginDialogProps, "content"> & { runtime: Runtime; className?: string }) {
	const root = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const scope = new AbortController();
		const unbind = bindPluginContentScope(root.current!, scope.signal, runtime.activation);
		let cleanup: void | (() => void);
		let cleaned = false;
		const dispose = () => {
			if (cleaned) return;
			cleaned = true; scope.abort();
			try { cleanup?.(); } catch (error) { runtime.report(error); }
			unbind();
			root.current?.replaceChildren();
		};
		runtime.signal.addEventListener("abort", dispose, { once: true });
		if (runtime.signal.aborted) dispose();
		else if (typeof content === "function") {
			try {
				void Promise.resolve(content(root.current!, scope.signal)).then((result) => {
					if (cleaned) { try { result?.(); } catch (error) { runtime.report(error); } }
					else cleanup = result;
				}).catch(runtime.report);
			} catch (error) { runtime.report(error); }
		} else root.current!.append(content);
		return () => { runtime.signal.removeEventListener("abort", dispose); dispose(); };
	}, [content, runtime]);
	return <div ref={root} className={className} />;
}

function PluginDialog({ title, content, onClose, runtime, opener }: PluginDialogProps & { runtime: Runtime; opener: HTMLElement | null }) {
	const controller = useInteractionLayers();
	const ownerId = useRef(controller.ownerOf(opener)?.id ?? null);
	const closing = useRef(false);
	const latestOnClose = useRef(onClose);
	latestOnClose.current = onClose;
	const close = (): CloseOutcome => {
		if (closing.current || runtime.signal.aborted) return "closed";
		closing.current = true;
		invoke(latestOnClose.current, runtime.report);
		runtime.dispose();
		return "closed";
	};
	return <HostDialog open onClose={close} ownerId={ownerId.current} aria-label={title}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm" }}
		frame={<div data-plugin-ui-dialog="" tabIndex={-1} className="relative mx-4 flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border bg-card shadow-lg outline-none" />}>
		<div data-plugin-ui-dialog-scroll="" className="min-h-0 overflow-y-auto p-5">
			<PluginContent content={content} runtime={runtime} />
		</div>
		<button type="button" aria-label="Close dialog" title="Close" onClick={close}
			className="absolute right-2 top-2 z-10 size-7 rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
			<svg viewBox="0 0 16 16" className="mx-auto size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5">
				<path d="M4 4l8 8M12 4l-8 8" />
			</svg>
		</button>
	</HostDialog>;
}
