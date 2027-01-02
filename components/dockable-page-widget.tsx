"use client";

import { useSyncExternalStore } from "react";
import { FloatingPinButton } from "./floating-window";
import { isInteractionElementVisible, type InteractionLayer } from "./interaction-layers";
import type { SurfaceBoundary } from "./plugin-surface-targets";
import type { PanelIntent } from "./right-panel-layout";

let serial = 0;
const subscribeEmpty = () => () => {};
const off = () => false;

function moveConnected(node: HTMLElement, destination: HTMLElement) {
	const move = (destination as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void }).moveBefore;
	// Use a normal move only when the primitive is absent, not when a stale
	// or otherwise invalid state-preserving move throws.
	if (typeof move === "function") move.call(destination, node, null);
	else destination.appendChild(node);
}

/** Private to page widgets. The moving node is a portal target, never a DOM
 * element React expects to remove from its JSX parent. */
export function createDockablePageWidget({ boundary, target, original, signal, opener, title, close, report, unpinLabel, expirePopups, memory, onDockChange }: {
	boundary: SurfaceBoundary;
	target: HTMLElement;
	original: HTMLElement;
	signal: AbortSignal;
	opener: HTMLElement | null;
	title(): string;
	close(): void;
	report(error: unknown): void;
	unpinLabel?: string;
	expirePopups?: (roots: readonly HTMLElement[]) => void;
	memory?: { pinned(): PanelIntent; unpinned(): PanelIntent | undefined };
	onDockChange?: (docked: boolean) => void;
}) {
	const panel = boundary.rightPanel;
	const slot = panel?.region.querySelector<HTMLElement>("[data-right-panel-mounts]");
	if (!panel || !slot) return undefined;
	const controller = boundary.controller, doc = target.ownerDocument;
	const id = `pinned-widget-${++serial}`;
	const listeners = new Set<() => void>();
	let entry: HTMLElement | null = null;
	let disposed = false, moving = false;
	let remembered: HTMLElement | null = null;
	let restore: ((fallback: () => void) => void) | undefined;
	const live = () => !disposed && !signal.aborted && !boundary.signal.aborted && original.isConnected && slot.isConnected &&
		panel.getPageLifetime() === boundary.signal && panel.region.parentElement === boundary.frame && panel.region.contains(slot) &&
		boundary.body.contains(original);
	const remember = (event: FocusEvent) => {
		const element = event.target as HTMLElement | null;
		if (element?.closest && !element.closest("[data-page-widget-pin], [data-page-surface-corner-close], [data-floating-window-close]")) remembered = element;
	};
	target.addEventListener("focusin", remember);

	const captureChildRetirement = () => {
		const layers = controller.getSnapshot();
		const anchorsInside = (layer: InteractionLayer, seen = new Set<InteractionLayer>()): boolean => {
			if (seen.has(layer)) return false;
			seen.add(layer);
			const anchor = layer.anchorRef?.current;
			if (anchor && target.contains(anchor)) return true;
			const owner = controller.ownerOf(anchor ?? null) ?? (layer.ownerId ? controller.getLayer(layer.ownerId) : undefined);
			return !!owner && anchorsInside(owner, seen);
		};
		const children = layers.filter(layer => (layer.kind === "popup" || layer.rootRef.current?.hasAttribute("data-plugin-knowledge-picker-pane")) && anchorsInside(layer));
		const roots = children.flatMap(layer => layer.rootRef.current ?? []);
		return () => {
			expirePopups?.([target, ...roots]);
			for (const layer of children.reverse()) if (controller.getLayer(layer.id) === layer) controller.requestClose(layer.id, "dismiss");
		};
	};
	const capture = () => {
		const active = doc.activeElement as HTMLElement | null;
		const revision = controller.getFocusRevision();
		const knownLayers = controller.getSnapshot();
		const inside = !!active && target.contains(active);
		const candidate = inside && !active?.closest("[data-page-widget-pin]") ? active : remembered;
		const field = inside && (active?.tagName === "TEXTAREA" || active?.tagName === "INPUT") ? active as HTMLTextAreaElement | HTMLInputElement : null;
		const textRange = field && field.selectionStart !== null && field.selectionEnd !== null
			? [field.selectionStart, field.selectionEnd, field.selectionDirection ?? undefined] as const : undefined;
		const selection = inside && active?.isContentEditable ? doc.getSelection?.() : null;
		const endpoints = selection?.anchorNode && selection.focusNode && active?.contains(selection.anchorNode) && active.contains(selection.focusNode)
			? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset] as const : undefined;
		const scroll = [target, ...target.querySelectorAll<HTMLElement>("*")].flatMap(element => element.scrollTop || element.scrollLeft
			? [{ element, x: element.scrollLeft, y: element.scrollTop }] : []);
		return (fallback: () => void) => {
			if (!live()) return;
			const now = doc.activeElement;
			const authority = !controller.getActiveModal() && controller.getFocusRevision() === revision &&
				(now === active || now === doc.body || !now) &&
				!controller.getSnapshot().some(layer => !knownLayers.includes(layer) && !target.contains(layer.rootRef.current));
			if (authority) {
				if (candidate && target.contains(candidate) && controller.isElementEligible(candidate)) {
					if (candidate !== now) candidate.focus({ preventScroll: true });
				} else fallback();
				if (active && doc.activeElement === active && controller.isElementEligible(active)) {
					if (field && textRange) {
						try { field.setSelectionRange(...textRange); } catch { /* The field type changed. */ }
					} else if (endpoints && selection && active.contains(endpoints[0]) && active.contains(endpoints[2])) {
						// Chromium can keep focus but collapse the DOM Selection. Do
						// not touch other editors' selections or iframe ranges.
						try { selection.setBaseAndExtent(...endpoints); } catch { /* Endpoints changed during the move. */ }
					}
				}
			}
			for (const { element, x, y } of scroll) if (target.contains(element)) { element.scrollLeft = x; element.scrollTop = y; }
		};
	};
	const emit = () => { for (const listener of listeners) listener(); };
	const canMove = (pin: boolean) => live() && !controller.getActiveModal() && (pin
		? !entry && panel.canPresentPin(boundary.signal) && target.parentElement === original && isInteractionElementVisible(target)
		: !!entry && panel.isShown(id) && target.parentElement === entry);
	const createRoot = () => {
		const root = doc.createElement("div");
		root.tabIndex = -1;
		root.className = "relative flex min-h-0 min-w-0 flex-1 flex-col outline-none";
		return root;
	};
	const describe = (root: HTMLElement) => ({ id, title: title(), root, opener, close, unpinLabel, unpin: () => transition(false) });
	const transition = (pin: boolean) => {
		if (moving || !canMove(pin)) return;
		moving = true;
		try {
			const finish = capture();
			const retireChildren = captureChildRetirement();
			if (pin) {
				const root = createRoot();
				const intent = memory?.pinned();
				// moveBefore needs a connected destination. Until the move succeeds
				// the empty staging node has no box and isn't a right-panel entry.
				root.style.display = "contents";
				slot.append(root);
				try {
					if (!panel.attachPin(describe(root), boundary.signal, () => {
						if (!canMove(true) || root.parentElement !== slot) return false;
						moveConnected(target, root);
						if (!live() || target.parentElement !== root || root.parentElement !== slot) return false;
						root.style.removeProperty("display");
						root.dataset.rightPanelEntry = "";
						entry = root;
						return true;
					}, intent)) return;
				} finally { if (entry !== root) root.remove(); }
			} else {
				const root = entry!;
				moveConnected(target, original);
				if (!live()) return;
				entry = null;
				panel.releasePin(id, memory?.pinned().id, memory?.unpinned());
				root.remove();
			}
			onDockChange?.(pin);
			retireChildren();
			if (!live()) return;
			restore = finish;
			emit();
		} catch (error) { report(error); }
		finally { moving = false; }
	};
	const mountInPanel = () => {
		if (!live() || entry || target.parentNode) return;
		const root = createRoot();
		root.dataset.rightPanelEntry = "";
		root.append(target);
		slot.append(root);
		entry = root;
		return describe(root);
	};
	return {
		getSnapshot: () => !!entry,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		subscribeCapacity: panel.subscribe,
		available: () => live() && panel.canPresentPin(boundary.signal),
		pin: () => transition(true),
		/** Open straight into the panel, or select the tab if already mounted.
		 * There is no inline instance to move on first Open. */
		openPanel() {
			if (!live() || controller.getActiveModal()) return false;
			if (!entry) {
				const fresh = mountInPanel();
				if (!fresh) return false;
				const intent = memory?.pinned();
				if (intent) panel.attachRemembered(fresh, intent, true);
				else panel.add(fresh);
				emit();
			}
			panel.revealEntry(id);
			return true;
		},
		/** Restore straight into the tab (even while narrow or hidden). No
		 * intermediate cover, live move, selection, or focus handoff. */
		attachRestored(intent: PanelIntent) {
			const fresh = mountInPanel();
			if (!fresh) return false;
			panel.attachRemembered(fresh, intent, false);
			return true;
		},
		updateTitle(next: string) { if (entry) panel.update(id, next); },
		restoreFocus(focusOriginal: () => void) {
			const next = restore; restore = undefined;
			next?.(() => {
				if (!entry) focusOriginal();
				else if (controller.isElementEligible(entry)) entry.focus({ preventScroll: true });
			});
		},
		dispose() {
			if (disposed) return;
			disposed = true; restore = undefined;
			target.removeEventListener("focusin", remember);
			if (entry) {
				panel.remove(id, !boundary.signal.aborted);
				entry.remove(); entry = null;
			}
		},
	};
}

export type DockablePageWidget = NonNullable<ReturnType<typeof createDockablePageWidget>>;
export const useWidgetDocked = (dock?: DockablePageWidget) => useSyncExternalStore(dock?.subscribe ?? subscribeEmpty, dock?.getSnapshot ?? off, off);

export function PageWidgetPin({ dock, title, corner = false }: { dock: DockablePageWidget; title: string; corner?: boolean }) {
	const available = useSyncExternalStore(dock.subscribeCapacity, dock.available, off);
	// In a window, don't inherit transition-all's animated visibility: the pin couldn't take focus as the window appears.
	return <FloatingPinButton preserveFocus unavailable={!available} label={`Pin ${title} to right panel`} title={available ? "Pin to side" : "Not enough room for the right panel"}
		data-page-widget-pin="" data-page-surface-corner-pin={corner ? "" : undefined} className={corner ? "absolute top-2 z-10" : "transition-[color,background-color,border-color,opacity,box-shadow]"} onClick={dock.pin} />;
}
