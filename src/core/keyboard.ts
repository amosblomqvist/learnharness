/**
 * Keyboard shortcuts (shortcut wave, 2026-09-17) — the single source of truth
 * for every app action that has a binding. This module is PURE (no React, no
 * window access at module scope beyond the guarded helpers) so it can render
 * a cheat sheet, match events, and — at the settings milestone — drive a
 * user-editable key map without touching any component.
 *
 * Design (owner-approved plan):
 * - Tab is DEAD: browser tab-focus navigation is abandoned entirely. Tab
 *   does nothing; Shift+Tab alone cycles the thinking level.
 * - Esc is a layered dismiss: topmost popover (each popover stopPropagation's
 *   its own Esc) → dictation stop → abort in-flight turn.
 * - The key map persists overrides in localStorage (`lh:keymap`, overrides
 *   only) merged over DEFAULT_BINDINGS — the settings wave adds the editor.
 *   The desktop app also keeps them in a device file (saved-shortcuts.ts).
 *
 * Binding strings are normalized, cross-platform:
 *   "mod+d"    — mod = ⌘ on macOS, Ctrl elsewhere (both are accepted live)
 *   "shift+tab", "alt+arrowdown", "mod+shift+f", "?", "f2", "escape"
 * Order is fixed: mod, alt, shift, then the key.
 */

export type KeyAction =
	| "toggle-dictation"
	| "open-model-picker"
	| "cycle-thinking"
	| "toggle-sidebar"
	| "toggle-right-panel"
	| "close-right-panel-tab"
	| "sessions-search"
	| "jump-graph"
	| "new-session"
	| "rename-session"
	| "cheat-sheet"
	| "find"
	| "question-focus"
	| "question-next-row"
	| "question-prev-row"
	| "question-pick-row"
	| "question-pick-number"
	| "question-submit"
	| "open-settings"
	| "toggle-user-thinking"
	| "toggle-why"
	| "toggle-agent-thinking"
	| "open-session-structure"
	| "toggle-question-thread"
	| "focus-panel-left"
	| "focus-panel-right"
	| "scroll-up"
	| "scroll-down"
	| "scroll-half-up"
	| "scroll-half-down";

/** Where Settings and the cheat sheet group an action. The dispatcher and
 *  mounted surfaces enforce each action's runtime scope. */
export type KeyScope = "global" | "chat" | "graph" | "right-panel";

export interface KeyActionDef {
	id: KeyAction;
	/** Cheat-sheet label. */
	label: string;
	scope: KeyScope;
	/** "" = unbound until the user assigns a key in Settings → Keyboard. */
	binding: string;
	/** Display-only (cheat sheet) — contextual keys a SURFACE owns (the
	 *  question dock's row machine); never dispatched from the registry,
	 *  so they can't leak to pages where the surface isn't mounted. */
	displayOnly?: boolean;
}

export const KEYBOARD_ACTIONS: readonly KeyActionDef[] = [
	{ id: "toggle-dictation", label: "Toggle dictation", scope: "global", binding: "mod+d" },
	{ id: "open-settings", label: "Open settings", scope: "global", binding: "mod+," },
	{ id: "open-model-picker", label: "Model selector", scope: "chat", binding: "mod+k" },
	{ id: "cycle-thinking", label: "Cycle thinking level", scope: "chat", binding: "shift+tab" },
	{ id: "toggle-sidebar", label: "Toggle sessions sidebar", scope: "global", binding: "mod+b" },
	{ id: "toggle-right-panel", label: "Toggle right panel", scope: "global", binding: "mod+shift+b" },
	{ id: "close-right-panel-tab", label: "Close right panel tab", scope: "right-panel", binding: "mod+w" },
	{ id: "sessions-search", label: "Search sessions", scope: "global", binding: "mod+shift+f" },
	{ id: "focus-panel-left", label: "Focus the panel to the left", scope: "global", binding: "alt+arrowleft" },
	{ id: "focus-panel-right", label: "Focus the panel to the right", scope: "global", binding: "alt+arrowright" },
	{ id: "scroll-up", label: "Scroll up", scope: "global", binding: "" },
	{ id: "scroll-down", label: "Scroll down", scope: "global", binding: "" },
	{ id: "scroll-half-up", label: "Scroll up half a page", scope: "global", binding: "" },
	{ id: "scroll-half-down", label: "Scroll down half a page", scope: "global", binding: "" },
	// (The Alt+↑/↓/↵ session cycle was RETIRED, owner 2026-10-10: barely
	// used, felt laggy. Session navigation lives IN the search now — ↑/↓
	// walk the filtered list, Enter opens (first match when nothing
	// walked) — see sidebar.tsx's search input.)
	{ id: "jump-graph", label: "Graph view", scope: "global", binding: "mod+g" },
	{ id: "new-session", label: "New session", scope: "global", binding: "mod+n" },
	{ id: "rename-session", label: "Rename session", scope: "chat", binding: "f2" },
	{ id: "toggle-user-thinking", label: "Toggle all your thinking", scope: "chat", binding: "mod+t" },
	{ id: "toggle-why", label: "Toggle all Why", scope: "chat", binding: "mod+y" },
	{ id: "toggle-agent-thinking", label: "Toggle all agent thinking", scope: "chat", binding: "" },
	{ id: "open-session-structure", label: "Open Session Structure", scope: "chat", binding: "" },
	{ id: "toggle-question-thread", label: "Question · ask for a nudge (side thread)", scope: "chat", binding: "mod+j" },
	// Mod+F is surface-scoped: graph node search and session text Find share
	// one action/binding. Only the currently mounted surface listens.
	{ id: "find", label: "Find", scope: "global", binding: "mod+f" },
	{ id: "cheat-sheet", label: "Shortcut cheat sheet", scope: "global", binding: "?" },
	// The question dock's row machine (wave B) — displayOnly: the dock owns
	// the keys while a question is expanded; the registry never dispatches
	// them, so bare arrows stay free everywhere else.
	{ id: "question-focus", label: "Question · focus thinking ↔ rows", scope: "chat", binding: "tab", displayOnly: true },
	// (The model-menu entries — "walk results" ↑/↓, "pick result" ↵ — were
	// REMOVED, owner 2026-10-10: obvious in-field menu navigation, never
	// dispatched, never rebindable — not settings material. The menu's own
	// arrow machine (menu-shell.tsx) is unchanged.)
	{ id: "question-next-row", label: "Question · next row", scope: "chat", binding: "arrowdown", displayOnly: true },
	{ id: "question-prev-row", label: "Question · previous row", scope: "chat", binding: "arrowup", displayOnly: true },
	{ id: "question-pick-row", label: "Question · pick row", scope: "chat", binding: "space", displayOnly: true },
	{ id: "question-pick-number", label: "Question · select row by number", scope: "chat", binding: "1–9", displayOnly: true },
	{ id: "question-submit", label: "Question · submit outside text fields", scope: "chat", binding: "enter", displayOnly: true },
];

export type KeymapAction = KeyAction | `plugin:${string}:${string}`;
export type KeymapOverrides = Partial<Record<KeymapAction, string>>;
export const KEYMAP_CHANGED_EVENT = "lh:keymap-changed";
const STORAGE_KEY = "lh:keymap";

/** localStorage overrides ({actionId: binding}), read on every call; the
 *  settings editor writes this key. Guarded: SSR and a corrupt/absent store
 *  both fall back to defaults. */
export function loadOverrides(): KeymapOverrides {
	if (typeof window === "undefined") return {};
	try {
		const raw = window.localStorage.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as KeymapOverrides;
		if (parsed && typeof parsed === "object") return parsed;
	} catch {
		/* corrupt store = defaults */
	}
	return {};
}

/** Write the full overrides map ({actionId: binding}) — the settings
 *  editor's rebind/reset persistence. Guarded: SSR no-ops. An empty
 *  map clears the store entirely (all-defaults). */
export function saveOverrides(overrides: KeymapOverrides): void {
	if (typeof window === "undefined") return;
	try {
		if (Object.keys(overrides).length) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
		else window.localStorage.removeItem(STORAGE_KEY);
	} catch {
		/* storage unavailable = overrides don't persist, defaults keep working */
	}
	window.dispatchEvent?.(new window.Event(KEYMAP_CHANGED_EVENT));
}

/** The live key map: defaults with user overrides applied. */
export function effectiveKeymap(): Map<string, KeyAction> {
	const overrides = loadOverrides();
	const map = new Map<string, KeyAction>();
	// Saved keys go in last: a default, such as a newly added one, never takes
	// a key the learner chose for something else.
	for (const saved of [false, true]) for (const def of KEYBOARD_ACTIONS) {
		if (def.displayOnly) continue; // surface-owned, never dispatched
		if ((overrides[def.id] !== undefined) !== saved) continue;
		const binding = overrides[def.id] ?? def.binding;
		if (typeof binding === "string" && binding) map.set(binding, def.id);
	}
	return map;
}

/** Which action a normalized binding fires, if any (override-aware). */
export function actionForBinding(binding: string): KeyAction | undefined {
	return effectiveKeymap().get(binding);
}

/** The effective (override-aware) binding for one action — display use. */
export function bindingForAction(id: KeyAction): string {
	const overrides = loadOverrides();
	const def = KEYBOARD_ACTIONS.find((a) => a.id === id);
	if (!def) return "";
	return displayKeyBinding(def, overrides);
}

export function displayKeyBinding(def: KeyActionDef, overrides: KeymapOverrides): string {
	// This display-only row describes the dock fallback, not the text-field
	// preference carried in that keymap entry.
	return def.id === "question-submit" ? def.binding : overrides[def.id] ?? def.binding;
}

export const SHIFT_ENTER_SUBMIT = "shift+enter";

/** Keep the existing device/keymap preference used by the fork. This
 *  display-only entry never reaches the global keyboard dispatcher. */
export function shiftEnterSubmits(overrides: KeymapOverrides = loadOverrides()): boolean {
	return overrides["question-submit"] === SHIFT_ENTER_SUBMIT;
}

/** For explicitly opted-in host multiline fields only. Modified shortcuts
 *  keep their existing behavior; the preference swaps bare Enter/Shift+Enter. */
export function isMultilineSubmit(
	e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey?: boolean; defaultPrevented?: boolean },
	shiftSubmits: boolean,
): boolean {
	if (e.key !== "Enter" || e.defaultPrevented) return false;
	if (e.metaKey || e.ctrlKey) return true;
	return Boolean(e.shiftKey) === (shiftSubmits && !e.altKey);
}

const ENTER_KEY = { name: "Enter", symbol: "↵" } as const;
const SHIFT_ENTER_KEY = { name: "Shift+Enter", symbol: "⇧↵" } as const;

/** Keep the displayed chord and the newline hint in the same order. */
export function multilineSubmitKeys(shiftSubmits: boolean) {
	return shiftSubmits
		? { submit: SHIFT_ENTER_KEY, newline: ENTER_KEY }
		: { submit: ENTER_KEY, newline: SHIFT_ENTER_KEY };
}

export function multilineSubmitHint(shiftSubmits: boolean): string {
	const { submit, newline } = multilineSubmitKeys(shiftSubmits);
	return `${submit.symbol} submits · ${newline.symbol} newline`;
}

export function multilineSubmitDescription(shiftSubmits: boolean): string {
	const { submit, newline } = multilineSubmitKeys(shiftSubmits);
	return `${submit.name} submits. ${newline.name} inserts a newline. Ctrl/Cmd+Enter also submits.`;
}

export function multilineSubmitShortcuts(shiftSubmits: boolean): string {
	return `${multilineSubmitKeys(shiftSubmits).submit.name} Control+Enter Meta+Enter`;
}

/**
 * Normalize a KeyboardEvent to a canonical binding string. Rules:
 * - mod matches BOTH meta (⌘) and ctrl — Ctrl+K works on a Mac keyboard too.
 * - a printable key ("?") bakes its shift in: "shift+/?" collapses to "?".
 * - with mod or alt held, a single non-ASCII character falls back to its
 *   physical A–Z/comma position (Russian Ctrl+"л" → mod+k). ASCII characters
 *   keep following `key`, including AZERTY/Dvorak mappings.
 */
export function eventBinding(e: KeyboardEvent): string {
	const mod = e.metaKey || e.ctrlKey;
	// A bare printable key bakes its shift into the character ("?" not
	// "shift+/"), so it returns alone. With a real modifier riding along,
	// shift is explicit (⌘⇧F = "mod+shift+f"); non-printable keys (Tab,
	// arrows) always keep their shift (Shift+Tab = "shift+tab").
	if (e.key.length === 1 && !mod && !e.altKey) return e.key.toLowerCase();
	const mods: string[] = [];
	if (mod) mods.push("mod");
	if (e.altKey) mods.push("alt");
	if (e.shiftKey) mods.push("shift");
	return [...mods, modifiedKey(e)].join("+");
}

/** The key part of a modified binding. A non-ASCII `key` (the layout's own
 *  letter) falls back to `code` — KeyK → "k", Comma → "," — the only keys the
 *  registry binds by character. */
function modifiedKey(e: KeyboardEvent): string {
	const key = e.key.toLowerCase();
	// Inspect the reported character: lowercasing can expand it (İ → i̇).
	if (e.key.length !== 1 || e.key <= "\x7f" || !(e.metaKey || e.ctrlKey || e.altKey)) return key;
	if (e.code === "Comma") return ",";
	const letter = /^Key([A-Z])$/.exec(e.code);
	return letter?.[1] ? letter[1].toLowerCase() : key;
}

/** The window event name a registry action dispatches/answers on —
 *  the ONE spelling shared by the dispatcher (keyboard-shortcuts) and
 *  every surface listener. Born from the ⌘B bug (owner interlude
 *  2026-09-25): the sidebar listened on the pre-convention name
 *  "lh:toggle-sidebar" while the dispatcher sent "lh:kbd-toggle-sidebar",
 *  so ⌘B silently did nothing. With both sides composing through this
 *  helper the mismatch is structurally impossible.
 */
export function kbdEventForAction(action: KeyAction): string {
	return `lh:kbd-${action}`;
}

/** The real origin, including a field inside a plugin's open shadow root. */
export function keyOrigin(e: KeyboardEvent): HTMLElement | null {
	return (e.composedPath?.()[0] ?? e.target) as HTMLElement | null;
}

/** Inputs that hold no text. They keep only the keys they use. */
const CONTROL_INPUTS = new Set(["checkbox", "radio", "range", "button", "submit", "reset", "image", "file", "color"]);
const SPACE_CONTROLS = "button, summary, audio, video, [role='button'], [role='checkbox'], [role='radio'], [role='switch'], input[type='checkbox'], input[type='radio'], input[type='button'], input[type='submit'], input[type='reset'], input[type='image'], input[type='file'], input[type='color']";
const SLIDERS = "input[type='range'], [role='slider']";
const RADIOS = "input[type='radio'], [role='radio']";

/** A typing surface: a text input, textarea, select or contentEditable. */
export function isTextField(target: HTMLElement): boolean {
	const tag = target.tagName;
	if (tag === "INPUT") return !CONTROL_INPUTS.has((target.getAttribute("type") ?? "").toLowerCase());
	if (tag === "TEXTAREA" || tag === "SELECT") return true;
	return target.isContentEditable;
}

/** True when the event lands in a typing surface. In one, only mod/alt combos
 *  (and Tab, which types nothing) may fire — bare keys belong to the field. */
export function isTypingSurface(e: KeyboardEvent): boolean {
	const target = keyOrigin(e);
	return !!target && isTextField(target);
}

/** Whatever is focused goes first. A press without Mod or Alt belongs to a
 *  text field; Space belongs to the button or checkbox it would activate,
 *  and arrows and paging keys to a slider. Controls that handle other keys
 *  claim them with preventDefault. */
export function focusKeepsKey(e: KeyboardEvent): boolean {
	if (e.metaKey || e.ctrlKey || e.altKey) return false;
	if (isTypingSurface(e)) return true;
	const target = keyOrigin(e);
	if (e.key === " ") return !!target?.closest?.(SPACE_CONTROLS);
	if (/^(?:Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(e.key) && target?.closest?.(SLIDERS)) return true;
	return e.key.startsWith("Arrow") && !!target?.closest?.(RADIOS);
}

/** macOS styling for binding display ("⌘D", "⇧⇥", "⌥↑"). */
export const IS_MAC =
	typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);

const MOD_GLYPH = IS_MAC ? "⌘" : "Ctrl+";
const ALT_GLYPH = IS_MAC ? "⌥" : "Alt+";
const SHIFT_GLYPH = IS_MAC ? "⇧" : "Shift+";

const KEY_GLYPH: Record<string, string> = {
	arrowup: "↑",
	arrowdown: "↓",
	arrowleft: "←",
	arrowright: "→",
	enter: "↵",
	tab: "⇥",
	escape: "Esc",
	space: "Space",
	" ": "Space",
};

/** Format a binding for display: "mod+shift+f" → "⌘⇧F". */
export function formatBinding(binding: string): string {
	if (!binding) return "";
	const glyphs: string[] = [];
	let rest = binding;
	while (true) {
		if (rest.startsWith("mod+") && rest.length > 4) {
			glyphs.push(MOD_GLYPH);
			rest = rest.slice(4);
		} else if (rest.startsWith("alt+") && rest.length > 4) {
			glyphs.push(ALT_GLYPH);
			rest = rest.slice(4);
		} else if (rest.startsWith("shift+") && rest.length > 6) {
			glyphs.push(SHIFT_GLYPH);
			rest = rest.slice(6);
		} else {
			break;
		}
	}
	const keyGlyph = KEY_GLYPH[rest] ?? rest.toUpperCase();
	return glyphs.join("") + keyGlyph;
}
