import { PuzzleIcon } from "lucide-react";
import type { PluginSelection, PluginSelectionAction } from "@/src/core";
import type { FrontendPlugin } from "./plugin-manager";
import type { CapturedSelection } from "./selection-text";
import type { SelectionAction, SelectionActionIcon } from "./selection-toolbar";

export interface SelectionSession {
	sessionId: string;
	kind: "teaching" | "practice";
}
/** Runs a plugin action under its plugin's activation (PluginFrontendManager.runSelectionAction).
 *  Returns false only when the action keeps the toolbar open. */
export type PluginSelectionRunner = (pluginId: string, action: PluginSelectionAction, selection: PluginSelection) => boolean;

/** The frozen Selection a plugin receives: no live page range. */
export function toPluginSelection(capture: CapturedSelection, { sessionId, kind }: SelectionSession): PluginSelection {
	const { text, start, end, prefix, suffix } = capture.selector;
	return Object.freeze({
		text,
		source: Object.freeze({ kind: "message" as const, messageId: capture.messageId }),
		selector: Object.freeze({ start, end, prefix, suffix }),
		sessionId, kind,
	});
}

// Keyed by the registered (frozen) action, so rebuilding the list on every
// plugin publish keeps the same icon component and logs a broken predicate once.
const icons = new WeakMap<PluginSelectionAction, SelectionActionIcon>();
const logged = new WeakSet<PluginSelectionAction>();

/** Trusted plugin SVG, rendered like plugin chrome's ActionIcon. */
function pluginIcon(action: PluginSelectionAction): SelectionActionIcon {
	const svg = action.icon;
	if (!svg) return PuzzleIcon;
	let icon = icons.get(action);
	if (!icon) {
		icon = function PluginSelectionIcon({ className }) {
			return <span aria-hidden="true" className={`inline-flex shrink-0 items-center justify-center [&>svg]:size-full ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: svg }} />;
		};
		icons.set(action, icon);
	}
	return icon;
}

/** Wrap a plugin's action in the toolbar's entry type. Predicates fail closed
 *  (a throw hides the button); only a nonempty string disables it. */
function adaptPluginSelectionAction(pluginId: string, action: PluginSelectionAction, session: SelectionSession, run: PluginSelectionRunner): SelectionAction {
	const guarded = <T,>(read: () => T): { ok: true; value: T } | { ok: false } => {
		try { return { ok: true, value: read() }; } catch (error) {
			if (!logged.has(action)) {
				logged.add(action);
				console.error(`Plugin ${pluginId} selection action ${action.id} failed`, error);
			}
			return { ok: false };
		}
	};
	const disabled = (capture: CapturedSelection) => guarded(() => {
		const label: unknown = action.disabledLabel?.(toPluginSelection(capture, session));
		return typeof label === "string" && label.trim() ? label : null;
	});
	return {
		id: action.id,
		owner: { pluginId },
		label: action.label,
		ariaLabel: action.ariaLabel ?? action.label,
		icon: pluginIcon(action),
		disabledLabel: (capture) => { const label = disabled(capture); return label.ok ? label.value : null; },
		visible: (capture) => {
			const shown = guarded(() => action.visible?.(toPluginSelection(capture, session)) ?? true);
			return shown.ok && shown.value === true && disabled(capture).ok;
		},
		onSelect: (capture) => run(pluginId, action, toPluginSelection(capture, session)),
	};
}

/** The one list the selection toolbar renders, in toolbar order: core actions
 *  (Cite, Ask, which keep the host-only live selection), then each active
 *  plugin's actions in plugin order and registration order. */
export function selectionActionsFor({ core, plugins, sessionId, kind, run }: {
	core: readonly SelectionAction[];
	plugins: readonly FrontendPlugin[];
	run: PluginSelectionRunner;
} & SelectionSession): SelectionAction[] {
	const session = { sessionId, kind };
	return [
		...core,
		...plugins.flatMap((plugin) => plugin.info.enabled && plugin.phase === "active"
			? plugin.selectionActions.map((action) => adaptPluginSelectionAction(plugin.info.id, action, session, run))
			: []),
	];
}
