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
 * Listeners attach at the WINDOW level (bubble's last stop) so every
 * component-level handler — popovers' own Esc, the composer's Esc — gets the
 * event first and can claim it with stopPropagation.
 */

import { useEffect, useId, useRef, useState } from "react";
import { HostDialog } from "@/components/host-dialog";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isComposing } from "@/components/ime";
import { usePathname, useRouter } from "next/navigation";
import {
	actionForBinding,
	bindingForAction,
	eventBinding,
	formatBinding,
	isTypingSurface,
	kbdEventForAction,
	KEYBOARD_ACTIONS,
} from "@/src/core";
import { pluginQuestionKeySuppressed, composingQuestionKey } from "./plugin-question-keys";
import { isDictationActive } from "@/components/dictation";
import { openModal } from "@/components/open-modal";
import { dispatchFocusedPluginShortcut, hasLegacyInteractionForeground, isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { usePlugins } from "./plugins";
import { dispatchPluginActionShortcut, pluginShortcutScopeLabel, usePluginShortcutRows } from "./plugin-shortcuts";

// Re-exported for the contract pin (tests/keyboard-toggle-sidebar.test.ts):
// the dispatcher composes event names through the ONE helper — a second
// spelling here is how the ⌘B bug happened.
export { kbdEventForAction };


const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/** Tab inside a modal: cycle its own controls, wrapping, so focus never
 *  lands on the page behind it. Exported for tests. */
export function trapTab(e: KeyboardEvent, modal: HTMLElement): void {
	e.preventDefault();
	const active = document.activeElement;
	// A portaled menu (outside the modal) keeps its own focus.
	if (active instanceof Element && active.closest("[data-lh-menu]")) return;
	const items = [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)];
	if (items.length === 0) return;
	const i = items.indexOf(active as HTMLElement);
	const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length;
	items[next]?.focus();
}

export function KeyboardShortcuts() {
	const router = useRouter();
	const pathname = usePathname();
	const tutorFocused = useRef(false);
	const [cheatOpen, setCheatOpen] = useState(false);
	const { open: openSettings } = useSettingsDialog();
	const controller = useOptionalInteractionLayers();
	const { manager } = usePlugins();

	// Router + cheat + settings state inside a ref so the keydown listener
	// (attached once) never goes stale.
	const handlersRef = useRef<{
		router: ReturnType<typeof useRouter>;
		setCheatOpen: (v: boolean) => void;
		openSettings: () => void;
		closeContext: () => void;
	}>({ router, setCheatOpen, openSettings, closeContext: () => {} });
	handlersRef.current = { router, setCheatOpen, openSettings, closeContext: () => {
		if (tutorFocused.current && document.querySelector('[data-testid="side-tutor"]')) window.dispatchEvent(new CustomEvent("lh:close-side-tutor"));
		else if (pathname !== "/") router.push("/");
		else void window.lh?.quitFromHome?.();
	} };

	useEffect(() => {
		const rememberPane = (event: Event) => {
			if (event.target instanceof Element) tutorFocused.current = !!event.target.closest('[data-testid="side-tutor"]');
		};
		document.addEventListener("pointerdown", rememberPane, true);
		document.addEventListener("focusin", rememberPane, true);
		const off = window.lh?.onCloseRequest?.(() => handlersRef.current.closeContext());
		return () => {
			document.removeEventListener("pointerdown", rememberPane, true);
			document.removeEventListener("focusin", rememberPane, true);
			off?.();
		};
	}, []);

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			// A leaf's claim. Not for Tab under the provider: its window capture
			// prevents every native Tab, so a claimed Tab stops propagation instead.
			if (e.defaultPrevented && !(controller && e.key === "Tab")) return;
			if (pluginQuestionKeySuppressed(e) || composingQuestionKey(e)) return;
			// An open modal owns the keyboard: Tab stays inside it and no
			// global shortcut acts on the page behind it.
			const modal = openModal();
			if (modal) {
				if (e.key === "Tab") trapTab(e, modal);
				return;
			}
			// ── Tab is dead (owner, 2026-09-17): the provider's capture
			// already suppressed native Tab without stopping target
			// propagation; the legacy unprovided fixture fallback prevents it here.
			if (e.key === "Tab") {
				if (!controller) e.preventDefault();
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
				if (isComposing(e)) return; // it cancels the input method's composition, nothing else
				// The provider snapshots before leaf handlers. A closed/blocked
				// original owner never exposes this fallback to the same event.
				if (e.defaultPrevented || (controller ? controller.isEscapeOwned(e) : hasLegacyInteractionForeground(document))) return;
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
			const binding = eventBinding(e);
			const action = actionForBinding(binding);
			if (!action) { dispatchPluginActionShortcut(e, manager, controller); return; }

			// The input guard: inside a typing surface only mod/alt combos
			// and F keys fire. Bare keys — "?"
			// included — pass through so the field keeps them. Tab already
			// returned above. A field mid-rename keeps F keys too: acting
			// would blur it and save the half-typed name.
			const fKey = /^(shift\+)?f\d+$/.test(binding) && !(e.target as Element | null)?.closest?.("[data-lh-rename]");
			if (isTypingSurface(e) && !(e.metaKey || e.ctrlKey || e.altKey) && !fKey) return;
			// macOS ⌥ does type (⌥/ is "÷"): a chord that fires keeps it out of the field.
			if (isTypingSurface(e) && e.altKey) e.preventDefault();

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
				case "toggle-side-tutor":
					// The mounted surface owns Find (session text / graph nodes).
					// Claim Mod+F so Chromium's whole-window finder cannot open too.
					e.preventDefault();
					window.dispatchEvent(new CustomEvent(kbdEventForAction(action)));
					break;
				default:
					if (dispatchFocusedPluginShortcut(action, controller)) break;
					// Core dictation is a background-page service, not a modal
					// command. A foreground plugin gets its focused claim above.
					if (action === "toggle-dictation" && !isInteractionScopeEligible(document.body, controller)) break;
					window.dispatchEvent(new CustomEvent(kbdEventForAction(action)));
			}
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
	const scopes = ["global", "chat", "graph"] as const;
	const scopeLabels: Record<(typeof scopes)[number], string> = {
		global: "Global",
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
				data-lh-modal
				className="max-h-[80vh] w-full max-w-[min(36rem,calc(100vw-2*max(env(safe-area-inset-left,0px),env(safe-area-inset-right,0px))))] overflow-y-auto rounded-xl border bg-card p-5 shadow-2xl"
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
