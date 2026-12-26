import type { LucideIcon } from "lucide-react";
import { isNativeSessionKind, parsePluginKindId, type ChatKind, type PluginSelection, type PluginSessionShape, type PluginSurfaceTarget } from "@/src/core";
import type { FrontendPlugin, PluginFrontendManager, SelectionActionAvailability } from "./plugin-manager";
import { findCurrentSurfaceBoundary, findSurfaceBoundary } from "./plugin-surface-targets";
import { selectionToMarkdown } from "./selection-markdown";
import type { CapturedSelection } from "./selection-text";

/** The single host toolbar entry. Only native adapters receive a live range;
 * plugin adapters project it to the detached public selection before callbacks. */
export interface SelectionAction {
	key: string;
	name: string;
	ariaLabel?: string;
	icon?: LucideIcon | string;
	pluginIcon?: string;
	availability(capture: CapturedSelection): SelectionActionAvailability | null;
	/** Synchronous admission. True dismisses the matching selection. */
	invoke(capture: CapturedSelection): boolean;
}

/** Native actions have the same availability/admission contract. Their private
 * callbacks can still target the composer or use Ask's actual range anchor. */
export function nativeSelectionAction({ id, visible, disabledLabel, onSelect, ...chrome }: {
	id: string; name: string; ariaLabel?: string; icon: LucideIcon;
	visible?: (capture: CapturedSelection) => boolean;
	disabledLabel?: (capture: CapturedSelection) => string | null;
	onSelect: (capture: CapturedSelection) => boolean;
}): SelectionAction {
	const availability = (capture: CapturedSelection) => visible && !visible(capture) ? null : { disabledLabel: disabledLabel?.(capture) ?? null, busy: false };
	return { ...chrome, key: `core/${id}`, availability, invoke: capture => {
		const state = availability(capture);
		return !!state && !state.disabledLabel && onSelect(capture);
	} };
}

interface SelectionPage {
	sessionId: string;
	kind: "teaching" | "practice";
	surfaceTarget: PluginSurfaceTarget | undefined;
}

/** The exact page-instance target, never a lookup of whichever page is active
 * after a callback awaits. Only the manager adds plugin/registration lifetime. */
function pageSelection(capture: CapturedSelection, page: SelectionPage): PluginSelection | undefined {
	const boundary = findSurfaceBoundary(page.surfaceTarget);
	if (!boundary || findCurrentSurfaceBoundary(boundary.body.ownerDocument) !== boundary ||
		!boundary.body.contains(capture.range.startContainer) || !boundary.body.contains(capture.range.endContainer)) return;
	const { text, start, end, prefix, suffix } = capture.selector;
	return { text, source: { kind: "message", messageId: capture.messageId }, selector: { start, end, prefix, suffix },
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
				availability(capture: CapturedSelection) {
					const selection = pageSelection(capture, page);
					return selection ? manager.selectionActionAvailability(plugin.info.id, registration, selection) : null;
				},
				invoke(capture: CapturedSelection) {
					const selection = pageSelection(capture, page);
					if (!selection) return false;
					return manager.tryRunSelectionAction(plugin.info.id, registration, selection, () => {
						const boundary = findSurfaceBoundary(selection.surfaceTarget);
						return boundary && boundary.body.contains(capture.viewport) && findCurrentSurfaceBoundary(boundary.body.ownerDocument) === boundary
							? selectionToMarkdown(capture) : undefined;
					});
				},
			};
		});
	})];
}
