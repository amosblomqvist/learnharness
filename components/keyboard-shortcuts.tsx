"use client";

/**
 * Keyboard shortcuts — window-bubble fallback and registry dispatch.
 * Shared interaction layers own early event snapshots and dismissal:
 *
 * - Tab is DEAD: browser tab-focus navigation is abandoned by owner decision
 *   (2026-09-17). Provider capture prevents native defaults without stopping
 *   leaf handlers. Explicit field/row and thinking cycles remain scoped.
 * - Escape reaches dictation cancellation / turn abort only if no original
 *   layer or leaf editor owned it. Closing a layer never exposes this
 *   fallback to the same physical key.
 * - Global actions dispatch lh:kbd-<action> window events; surfaces that are
 *   mounted listen (the lh:chat-renamed pattern). A surface that isn't
 *   mounted simply doesn't listen — an F2 on the graph view is a no-op, not
 *   an error. Actions live in src/core/keyboard.ts (registry + persisted
 *   overrides), the ONE table the settings milestone will render as its
 *   editor.
 *
 * Dispatch runs in window bubble (its last stop), so leaf handlers get
 * first refusal. Only repeats of an already claimed press are consumed
 * earlier, in capture (held-keys.ts).
 */

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { HostDialog } from "@/components/host-dialog";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { useRouter } from "next/navigation";
import {
	actionForBinding,
	bindingForAction,
	eventBinding,
	focusKeepsKey,
	formatBinding,
	kbdEventForAction,
	KEYBOARD_ACTIONS,
	keyOrigin,
} from "@/src/core";
import { pluginQuestionKeySuppressed, composingQuestionKey } from "./plugin-question-keys";
import { closeFocusedRightPanel, cycleRightPanelTabs, rightPanelOrigin } from "./right-panel-state";
import { findCurrentSurfaceBoundary } from "./plugin-surface-targets";
import { isDictationActive } from "@/components/dictation";
import { dispatchFocusedPluginShortcut, hasLegacyInteractionForeground } from "@/components/plugin-input-focus";
import { installEnterDispatch } from "./enter-submits";
import { claimHeldKey } from "./held-keys";
import { scrollByKey } from "./key-scroll";
import { fieldKeepsKey, focusNeighbourPanel, trackPanels } from "./panel-focus";
import { dialogSignStop } from "./recording-sign";
import { useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { usePlugins } from "./plugins";
import { dispatchPluginActionShortcut, pluginShortcutScopeLabel, usePluginShortcutRows } from "./plugin-shortcuts";
import { useOptionalWorkspaces } from "@/components/workspaces";

// Re-exported for the contract pin (tests/keyboard-toggle-sidebar.test.ts):
// the dispatcher composes event names through the ONE helper — a second
// spelling here is how the ⌘B bug happened.
export { kbdEventForAction };

const isComposingKey = (event: KeyboardEvent) => composingQuestionKey(event) || event.key === "Process";

export function KeyboardShortcuts() {
	const router = useRouter();
	const [cheatOpen, setCheatOpen] = useState(false);
	const { open: openSettings } = useSettingsDialog();
	const controller = useOptionalInteractionLayers();
	const { manager } = usePlugins();
	// Mod+Shift+W opens the workspace manager. Optional: unit fixtures render
	// this dispatcher without a WorkspaceProvider — the shortcut then no-ops.
	const workspaces = useOptionalWorkspaces();

	// Router + cheat + settings state inside a ref so the keydown listener
	// (attached once) never goes stale.
	const handlersRef = useRef<{
		router: ReturnType<typeof useRouter>;
		setCheatOpen: (v: boolean) => void;
		openSettings: () => void;
		openWorkspaces: () => void;
	}>({ router, setCheatOpen, openSettings, openWorkspaces: () => workspaces?.openModal() });
	handlersRef.current = { router, setCheatOpen, openSettings, openWorkspaces: () => workspaces?.openModal() };

	useLayoutEffect(() => installEnterDispatch(window), []);
	useLayoutEffect(() => trackPanels(window), []);

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (pluginQuestionKeySuppressed(e) || isComposingKey(e)) return;
			const panel = rightPanelOrigin(e.target);
			if (panel && (panel.hidden || (e.target as Element).closest?.("[data-right-panel-entry][hidden]"))) return;
			// Provider capture already suppressed native Tab without stopping
			// target propagation. Keep the legacy unprovided fixture fallback.
			if (e.key === "Tab") {
				if (!controller) e.preventDefault();
				if (panel) {
					// Never cycle the main page's fields from a companion.
					if (!e.metaKey && !e.altKey && !controller?.getEventOwner(e)) {
						if (e.ctrlKey) cycleRightPanelTabs(e.target, e.shiftKey);
						else if (e.shiftKey && !dispatchFocusedPluginShortcut("cycle-thinking", controller))
							window.dispatchEvent(new CustomEvent("lh:kbd-cycle-thinking"));
					}
					return;
				}
				if (e.shiftKey) {
					if (!dispatchFocusedPluginShortcut("cycle-thinking", controller))
						window.dispatchEvent(new CustomEvent("lh:kbd-cycle-thinking"));
				}
				// Plain Tab cycles the active surface's text fields (owner,
				// keyboard round 2026-10-06) — forward-only, wrapping; each
				// composer-bearing page answers with its own chain. The quiz
				// dock's rows↔thinking claim stops propagation at document
				// level, so a claimed Tab never reaches this dispatch.
				else if (!e.metaKey && !e.ctrlKey && !e.altKey)
					window.dispatchEvent(new CustomEvent("lh:kbd-cycle-fields"));
				return;
			}

			if (e.key === "Escape") {
				// The provider snapshots before leaf handlers. A closed/blocked
				// original owner never exposes this fallback to the same event.
				if (e.defaultPrevented || (controller ? controller.isEscapeOwned(e) : hasLegacyInteractionForeground(document))) return;
				if (panel && closeFocusedRightPanel(e.target)) { e.preventDefault(); return; }
				// THE ONE-ESC LAW (owner, keyboard round 2026-10-06): one
				// Esc, one action, on the topmost active layer. Field-level
				// handlers claim at their element (focus in a field: the
				// field's action); every SURFACED layer (popovers, plan,
				// overlays, dialogs) claims at the DOCUMENT level, which
				// fires before this window listener — so reaching here means
				// NOTHING is surfaced and no field is focused. This chain is
				// the fallback, bottom-up: dictation (a live capture, not a
				// surface — it survives Esc that closes a plan or overlay),
				// then abort the turn (a server-side turn has no client
				// request to abort — the abort seam in Chat decides what's
				// honestly stoppable, layered by escAbortTarget).
				if (isDictationActive()) {
					e.preventDefault();
					window.dispatchEvent(new CustomEvent("lh:kbd-cancel-dictation"));
					return;
				}
				window.dispatchEvent(new CustomEvent("lh:kbd-abort-turn"));
				return;
			}

			// ── Registry dispatch. Leaf editors/rebinding keep their claims.
			if (e.defaultPrevented) return;
			// A focused plugin view's own action goes before the core one.
			if (dispatchPluginActionShortcut(e, manager, controller, { viewOnly: true })) return;
			const action = actionForBinding(eventBinding(e));
			if (!action) { dispatchPluginActionShortcut(e, manager, controller); return; }

			// Over a dialog the recording sign shows, the dictation shortcut is
			// its Stop, for whichever recording that is. It never starts one.
			const stopBySign = action === "toggle-dictation" && controller?.getActiveModal() ? dialogSignStop() : null;
			if (stopBySign) {
				if (!(e.metaKey || e.ctrlKey || e.altKey) && focusKeepsKey(e)) return;
				e.preventDefault();
				claimHeldKey(e);
				if (!e.repeat) stopBySign();
				return;
			}

			// One-key bindings: whatever is focused goes first, and nothing
			// acts behind a dialog or menu. A claimed press must not then type
			// into a field the action focuses. Tab already returned above.
			if (!(e.metaKey || e.ctrlKey || e.altKey)) {
				if (focusKeepsKey(e)) return;
				const layer = controller?.getEventOwner(e) ?? controller?.getTopLayerFor(e.target);
				// A dialog can hold a view layer of its own, on top of it.
				if (controller?.getActiveModal() || (layer && layer.kind !== "view")) return;
				e.preventDefault();
			}

			// A dialog, menu or popup owns its keys; a full-page view does not.
			const behindOverlay = () => {
				const layer = controller?.getEventOwner(e) ?? controller?.getTopLayerFor(e.target);
				return !!controller?.getActiveModal() || (!!layer && layer.kind !== "view");
			};

			// Dispatch: global commands we own run here; surface commands
			// ride the window event for the mounted surface to catch.
			switch (action) {
				case "new-session":
					handlersRef.current.router.push("/chat/new");
					break;
				case "open-settings":
					// Settings-app wave: the dialog is the surface, the URL is
					// gone — /settings redirects to the draft shell.
					handlersRef.current.openSettings();
					break;
				case "jump-graph":
					handlersRef.current.router.push("/");
					break;
				case "cheat-sheet":
					handlersRef.current.setCheatOpen(true);
					break;
				case "switch-workspace":
					handlersRef.current.openWorkspaces();
					break;
				case "toggle-sidebar":
				case "sessions-search":
					window.dispatchEvent(new CustomEvent(kbdEventForAction(action)));
					break;
				case "toggle-right-panel": {
					const state = findCurrentSurfaceBoundary(document)?.rightPanel;
					if (!state) return;
					const { entries, visible } = state.getSnapshot();
					if (!entries.length) return;
					e.preventDefault();
					if (!e.repeat) {
						if (visible) state.hide();
						else state.show();
					}
					break;
				}
				case "close-right-panel-tab": {
					const state = findCurrentSurfaceBoundary(document)?.rightPanel;
					if (e.repeat || !state || panel !== state.region || !state.hasTabFocus()) return;
					e.preventDefault();
					state.closeActive();
					break;
				}
				case "open-session-structure": {
					// This selects a companion tab, not a main-page field action.
					// A dialog, menu or popup still owns its original key.
					if (behindOverlay()) return;
					if (!window.dispatchEvent(new CustomEvent(kbdEventForAction(action), { cancelable: true }))) e.preventDefault();
					break;
				}
				case "focus-panel-left":
				case "focus-panel-right": {
					const origin = keyOrigin(e);
					if (behindOverlay() || fieldKeepsKey(e, origin)) return;
					// Claimed at the outer panel too, so a browser never goes Back.
					e.preventDefault();
					if (!e.repeat) focusNeighbourPanel(document, origin, action === "focus-panel-left" ? -1 : 1, controller);
					break;
				}
				case "scroll-up":
				case "scroll-down":
				case "scroll-half-up":
				case "scroll-half-down":
					if (behindOverlay()) return;
					e.preventDefault();
					// Not claimed as held: a half page repeats, and a scroll follows them.
					scrollByKey(e, action, keyOrigin(e), controller);
					return;
				case "toggle-why":
					if (!window.dispatchEvent(new CustomEvent(kbdEventForAction(action), { cancelable: true }))) e.preventDefault();
					break;
				case "toggle-question-thread":
					// The chat view owns it (only while a question waits); claim the
					// chord so a browser tab's own ⌘J (Downloads) never fires too.
					e.preventDefault();
					window.dispatchEvent(new CustomEvent(kbdEventForAction(action)));
					break;
				case "find":
					// The mounted surface owns Find (session text / graph nodes).
					// Claim Mod+F so Chromium's whole-window finder cannot open too.
					e.preventDefault();
					if (!panel) window.dispatchEvent(new CustomEvent(kbdEventForAction(action)));
					break;
				default:
					if (dispatchFocusedPluginShortcut(action, controller)) break;
					// Core dictation is a background-page service, not a modal
					// command: a dialog or menu stops it, a full-page view does
					// not. A foreground plugin gets its focused claim above.
					if (action === "toggle-dictation" && (controller ? !controller.isElementEligible(document.body)
						: hasLegacyInteractionForeground(document, document.body))) return;
					window.dispatchEvent(new CustomEvent(kbdEventForAction(action)));
			}
			claimHeldKey(e);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [controller, manager]);

	return <CheatSheet open={cheatOpen} onClose={() => setCheatOpen(false)} />;
}

/** The ? overlay — the registry rendered as a table (grouped by scope).
 *  Until the settings milestone ships an editor, this is how shortcuts
 *  stay discoverable. */
function CheatSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
	const headingId = useId();
	const { rows: pluginRows } = usePluginShortcutRows();
	const scopes = ["global", "right-panel", "chat", "graph"] as const;
	const scopeLabels: Record<(typeof scopes)[number], string> = {
		global: "Global",
		"right-panel": "Right panel",
		chat: "Chat",
		graph: "Graph view",
	};
	return (
		<HostDialog open={open} onClose={() => { onClose(); return "closed"; }} aria-labelledby={headingId}
			backdropProps={{
				"data-testid": "cheat-sheet",
				className: "fixed inset-0 z-50 flex items-center justify-center bg-black/50",
			}}
			frame={<div
				className="max-h-[80vh] w-full max-w-[36rem] overflow-y-auto rounded-xl border bg-card p-5 shadow-2xl"
				onClick={(e) => e.stopPropagation()}
			/>}
		>
				<div className="mb-4 flex items-baseline justify-between">
					<span id={headingId} role="heading" aria-level={2} className="text-sm font-medium text-card-foreground">Keyboard shortcuts</span>
					<span className="text-xs text-muted-foreground">Esc to close</span>
				</div>
				{scopes.map((scope) => {
					const actions = KEYBOARD_ACTIONS.filter((a) => a.scope === scope);
					if (actions.length === 0) return null;
					return (
						<div key={scope} className="mb-4">
							<div className="mb-1.5 text-xs uppercase tracking-widest text-muted-foreground/70">
								{scopeLabels[scope]}
							</div>
							<div className="flex flex-col gap-1">
								{actions.map((a) => {
									const binding = bindingForAction(a.id);
									return (
										<div key={a.id} className="flex items-center justify-between gap-4 text-sm">
											<span className="text-muted-foreground">{a.label}</span>
											<kbd className="rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-card-foreground">
												{binding ? formatBinding(binding) : "Unbound"}
											</kbd>
										</div>
									);
								})}
							</div>
						</div>
					);
				})}
				{[...new Set(pluginRows.map(row => row.pluginId))].map(pluginId => <div key={pluginId} className="mb-4" data-testid={`kbd-cheat-plugin-${pluginId}`}>
					<div className="mb-1.5 text-xs uppercase tracking-widest text-muted-foreground/70">{pluginRows.find(row => row.pluginId === pluginId)!.pluginName}</div>
					{pluginRows.filter(row => row.pluginId === pluginId).map(row => <div key={row.id} className="mb-1 text-sm">
						<div className="flex items-center justify-between gap-4"><span className="text-muted-foreground">{row.name}</span><kbd className="rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-card-foreground">{row.binding ? formatBinding(row.binding) : "Unbound"}</kbd></div>
						<div className="text-xs text-muted-foreground/70">{pluginShortcutScopeLabel(row)}{row.reason ? ` · Inactive: ${row.reason}` : ""}</div>
					</div>)}
				</div>)}
		</HostDialog>
	);
}
