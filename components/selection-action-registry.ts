import type { LucideIcon } from "lucide-react";
import { isNativeSessionKind, parsePluginKindId, type ChatKind, type PluginSelection, type PluginSessionShape, type PluginSurfaceTarget } from "@/src/core";
import type { FrontendPlugin, PluginFrontendManager, SelectionActionAvailability } from "./plugin-manager";
import { findCurrentSurfaceBoundary, findSurfaceBoundary, type SurfaceBoundary } from "./plugin-surface-targets";
import { selectionToMarkdown } from "./selection-markdown";
import { selectionScopeCurrent, type CapturedSelection, type SessionSelection } from "./selection-text";
import { NATIVE_SIDE_PANEL } from "./right-panel-state";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/** The single host toolbar entry. Only native adapters receive a live range;
 * plugin adapters project it to the detached public selection before callbacks. */
export interface SelectionAction {
	key: string;
	name: string;
	ariaLabel?: string;
	icon?: LucideIcon | string;
	pluginIcon?: string;
	availability(capture: SessionSelection): SelectionActionAvailability | null;
	/** Synchronous admission. True dismisses the matching selection. */
	invoke(capture: SessionSelection, isCurrent?: () => boolean): boolean;
}

/** Native actions have the same availability/admission contract. Their private
 * callbacks can still target the composer or use Ask's actual range anchor. */
export function nativeSelectionAction({ id, visible, disabledLabel, onSelect, ...chrome }: {
	id: string; name: string; ariaLabel?: string; icon: LucideIcon;
	visible?: (capture: CapturedSelection) => boolean;
	disabledLabel?: (capture: CapturedSelection) => string | null;
	onSelect: (capture: CapturedSelection) => boolean;
}): SelectionAction {
	const availability = (capture: SessionSelection) => !("range" in capture) || capture.scope || (visible && !visible(capture)) ? null : { disabledLabel: disabledLabel?.(capture) ?? null, busy: false };
	return { ...chrome, key: `core/${id}`, availability, invoke: capture => {
		const state = availability(capture);
		return "range" in capture && !!state && !state.disabledLabel && onSelect(capture);
	} };
}

interface SelectionPage {
	sessionId: string;
	kind: "teaching" | "practice";
	surfaceTarget: PluginSurfaceTarget | undefined;
}

/** A scope may live in the body's native content or its exact active native
 * companion, never in another retained tab or in arbitrary app chrome. */
export function selectionCaptureEligible(capture: SessionSelection, boundary: SurfaceBoundary): boolean {
	const element = capture.viewport as HTMLElement;
	if (findCurrentSurfaceBoundary(element.ownerDocument) !== boundary ||
		!isInteractionScopeEligible(element, boundary.controller)) return false;
	const scope = capture.scope;
	if (scope && (scope.root !== element || !selectionScopeCurrent(scope))) return false;
	if (boundary.body.contains(element)) return true;
	const panel = boundary.rightPanel?.getSnapshot();
	return scope?.source.kind === "side-message" && !!panel?.visible && panel.active === NATIVE_SIDE_PANEL &&
		panel.entries.some(entry => entry.id === NATIVE_SIDE_PANEL && entry.root.contains(element));
}

/** The exact page-instance target, never a lookup of whichever page is active
 * after a callback awaits. Only the manager adds plugin/registration lifetime. */
function pageSelection(capture: SessionSelection, page: SelectionPage): PluginSelection | undefined {
	const boundary = findSurfaceBoundary(page.surfaceTarget);
	if (!boundary || !selectionCaptureEligible(capture, boundary) ||
		(capture.scope && capture.scope.sessionId !== page.sessionId) ||
		("range" in capture && (!capture.viewport.contains(capture.range.startContainer) || !capture.viewport.contains(capture.range.endContainer)))) return;
	const { text, start, end, prefix, suffix } = capture.selector;
	return { text, source: capture.scope?.source ?? { kind: "message", messageId: capture.messageId }, selector: { start, end, prefix, suffix },
		sessionId: page.sessionId, kind: page.kind, surfaceTarget: boundary.target, signal: boundary.signal };
}

/** Native entries first, then enabled active plugins in host/registration order.
 * Registration identity (including a replacement of the same ID) is preserved
 * all the way through the toolbar click to the manager's admission check. */
export function selectionActionsFor(core: readonly SelectionAction[], plugins: readonly FrontendPlugin[], manager: PluginFrontendManager | null, { sessionId, sessionKindId, shape, surfaceTarget }: Omit<SelectionPage, "kind"> & { sessionKindId?: ChatKind; shape: PluginSessionShape }): SelectionAction[] {
	// Free sessions have no plugin selection actions; Cite and Ask still work.
	if (!manager || shape === "free") return [...core];
	const native = isNativeSessionKind(sessionKindId);
	const kindOwner = parsePluginKindId(sessionKindId)?.pluginId;
	// A saved kind that is neither native nor a valid plugin kind has no known owner.
	if (!native && !kindOwner) return [...core];
	const page: SelectionPage = { sessionId, kind: shape, surfaceTarget };
	return [...core, ...plugins.flatMap(plugin => {
		if (!plugin.info.enabled || plugin.phase !== "active") return [];
		// In another plugin's session kind an action appears only if it opted in.
		const offered = native || kindOwner === plugin.info.id ? plugin.selectionActions
			: plugin.selectionActions.filter(({ action }) => action.otherPluginSessions === true);
		return offered.map(registration => {
			const { action, key } = registration;
			return {
				key, name: action.name, ariaLabel: action.ariaLabel, icon: action.icon, pluginIcon: plugin.info.manifest?.icon,
				availability(capture: SessionSelection) {
					const selection = pageSelection(capture, page);
					return selection ? manager.selectionActionAvailability(plugin.info.id, registration, selection) : null;
				},
				invoke(capture: SessionSelection, isCurrent?: () => boolean) {
					const selection = pageSelection(capture, page);
					if (!selection) return false;
					return manager.tryRunSelectionAction(plugin.info.id, registration, selection, () => {
						const boundary = findSurfaceBoundary(selection.surfaceTarget);
						return boundary && selectionCaptureEligible(capture, boundary)
							? selectionToMarkdown(capture) : undefined;
					}, capture.scope ? () => !!pageSelection(capture, page) && isCurrent?.() !== false : undefined);
				},
			};
		});
	})];
}
