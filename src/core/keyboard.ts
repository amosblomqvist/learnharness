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
 *
 * Binding strings are normalized, cross-platform:
 *   "mod+d"    — mod = ⌘ on macOS, Ctrl elsewhere (both are accepted live)
 *   "shift+tab", "alt+arrowdown", "mod+shift+f", "?", "f2", "escape"
 * Order is fixed: mod, alt, shift, then the key.
 */
import { sideQuestionsEnabled, sideTutorEnabled, WHY_DISCLOSURE_OFFERED } from "./fork-config.ts";

export type KeyAction =
	| "toggle-dictation"
	| "open-model-picker"
	| "cycle-thinking"
	| "toggle-sidebar"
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
	| "question-submit"
	| "open-settings"
	| "toggle-user-thinking"
	| "toggle-side-tutor"
	| "toggle-why"
	| "toggle-agent-thinking"
	| "toggle-question-thread";

/** Where the cheat sheet groups an action (display only — dispatch is
 *  global; a seam that isn't mounted simply no-ops). */
export type KeyScope = "global" | "chat" | "graph";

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
	{ id: "toggle-dictation", label: "Toggle dictation", scope: "global", binding: "" },
	{ id: "open-settings", label: "Open settings", scope: "global", binding: "mod+," },
	{ id: "open-model-picker", label: "Model selector", scope: "global", binding: "mod+k" },
	{ id: "cycle-thinking", label: "Cycle thinking level", scope: "global", binding: "shift+tab" },
	{ id: "toggle-sidebar", label: "Toggle chats sidebar", scope: "global", binding: "mod+b" },
	{ id: "sessions-search", label: "Search chats", scope: "global", binding: "mod+shift+f" },
	// (The Alt+↑/↓/↵ session cycle was RETIRED, owner 2026-10-10: barely
	// used, felt laggy. Session navigation lives IN the search now — ↑/↓
	// walk the filtered list, Enter opens (first match when nothing
	// walked) — see sidebar.tsx's search input.)
	{ id: "jump-graph", label: "Graph view", scope: "global", binding: "mod+g" },
	{ id: "new-session", label: "New chat", scope: "global", binding: "mod+n" },
	{ id: "rename-session", label: "Rename chat", scope: "chat", binding: "f2" },
	{ id: "toggle-user-thinking", label: "Toggle all your thinking", scope: "chat", binding: "mod+t" },
	{ id: "toggle-side-tutor", label: "Temporary side tutor", scope: "chat", binding: "mod+shift+s" },
	{ id: "toggle-why", label: "Toggle all Why", scope: "chat", binding: "mod+y" },
	{ id: "toggle-agent-thinking", label: "Toggle all agent thinking", scope: "chat", binding: "" },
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
	{ id: "question-submit", label: "Question · submit", scope: "chat", binding: "enter", displayOnly: true },
];
// FORK: only the switched-on side conversation keeps its shortcut (core/fork-config.ts).
(KEYBOARD_ACTIONS as KeyActionDef[]).splice(KEYBOARD_ACTIONS.findIndex((a) => a.id === (sideQuestionsEnabled ? "toggle-side-tutor" : "toggle-question-thread")), 1);
// FORK: answered cards have no Why block, so Toggle all Why is not offered and Mod+Y stays the composer's redo.
if (!WHY_DISCLOSURE_OFFERED) (KEYBOARD_ACTIONS as KeyActionDef[]).splice(KEYBOARD_ACTIONS.findIndex((a) => a.id === "toggle-why"), 1);

export type KeymapAction = KeyAction | `plugin:${string}:${string}`;
export type KeymapOverrides = Partial<Record<KeymapAction, string>>;
export const KEYMAP_CHANGED_EVENT = "lh:keymap-changed";
const STORAGE_KEY = "lh:keymap";

/** localStorage overrides ({actionId: binding}) — read once per module
 *  instance; the settings editor will write this key. Guarded: SSR and a
 *  corrupt/absent store both fall back to defaults. */
export function loadOverrides(): KeymapOverrides {
	if (typeof window === "undefined") return {};
	try {
		const raw = window.localStorage.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as KeymapOverrides;
		if (parsed && typeof parsed === "object") {
			for (const [id, binding] of Object.entries(parsed)) {
				if (typeof binding === "string") parsed[id as KeymapAction] = legacyBinding(binding);
			}
			return parsed;
		}
	} catch {
		/* corrupt store = defaults */
	}
	return {};
}

/** The macOS US ⌥ glyphs (plain, then with ⇧) by physical key — older
 *  builds stored ⌥/ as "alt+÷"; now the recorder names the key ("alt+/"). */
const US_ALT_GLYPHS: Record<string, string> = {
	"1": "¡⁄", "2": "™€", "3": "£‹", "4": "¢›", "5": "∞ﬁ", "6": "ﬂ", "7": "¶‡", "8": "•°", "9": "ª·", "0": "º‚",
	"-": "–—", "=": "≠±", "[": "“”", "]": "‘’", "\\": "«»", ";": "…ú", "'": "æ", ",": "≤¯", ".": "≥˘", "/": "÷¿",
	" ": "\u00a0",
};
const LEGACY_ALT_KEY = new Map(Object.entries(US_ALT_GLYPHS).flatMap(([key, glyphs]) => [...glyphs].map((g) => [g, key] as const)));

/** An ⌥ binding in an older build's spelling, rewritten as the recorder now
 *  writes it. A dead key's physical key was never stored: it can't fire, so
 *  it reads as not bound. (§ is left alone: ⌥6 once, the ISO key now.) */
function legacyBinding(binding: string): string {
	const at = binding.lastIndexOf("+");
	if (at < 0 || !/(^|\+)alt\+/.test(binding.slice(0, at + 1))) return binding;
	const key = binding.slice(at + 1);
	if (key === "dead") return "";
	const physical = LEGACY_ALT_KEY.get(key);
	return physical ? binding.slice(0, at + 1) + physical : binding;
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
	for (const def of KEYBOARD_ACTIONS) {
		if (def.displayOnly) continue; // surface-owned, never dispatched
		const binding = overrides[def.id] ?? def.binding;
		if (typeof binding === "string" && binding) map.set(binding, def.id);
	}
	return map;
}

/** Which action a normalized binding fires, if any (override-aware). */
export function actionForBinding(binding: string): KeyAction | undefined {
	const action = effectiveKeymap().get(binding);
	// Keep the previous shortcut working until the learner rebinds the action.
	return action ?? (sideTutorEnabled && binding === "mod+alt+s" && bindingForAction("toggle-side-tutor") === "mod+shift+s" ? "toggle-side-tutor" : undefined);
}

/** The effective (override-aware) binding for one action — display use. */
export function bindingForAction(id: KeyAction): string {
	const overrides = loadOverrides();
	const def = KEYBOARD_ACTIONS.find((a) => a.id === id);
	if (!def) return "";
	return overrides[id] ?? def.binding;
}

/**
 * Normalize a KeyboardEvent to a canonical binding string. Rules:
 * - mod matches BOTH meta (⌘) and ctrl — Ctrl+K works on a Mac keyboard too.
 * - a printable key ("?") bakes its shift in: "shift+/?" collapses to "?".
 * - with mod or alt held, a single non-ASCII character falls back to its
 *   physical A–Z/comma position (Russian Ctrl+"л" → mod+k). ASCII characters
 *   keep following `key`, including AZERTY/Dvorak mappings.
 */
// FORK: with alt, punctuation and digits also map by position (⌥"÷" → alt+/).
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
	return [...mods, modifiedKey(e, mod)].join("+");
}

/** The key part of a modified binding. A non-ASCII `key` (the layout's own
 *  letter) falls back to `code` — KeyK → "k", Comma → "," — the only keys the
 *  registry binds by character; with ⌥, punctuation and digits do too. */
function modifiedKey(e: KeyboardEvent, mod: boolean): string {
	// Fork: macOS Option changes event.key (⌘⌥S can report "ß" or a dead
	// key). Mod+Option letter chords use the physical letter code.
	if (mod && e.altKey && /^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
	// A dead key (⌥E, ⌥U, ⌥` on a US Mac; a layout's accent key) names no
	// character, so it binds by its physical key: ⌥E is alt+e, never alt+dead.
	if (e.key === "Dead") return deadKey(e.code);
	const key = e.key.toLowerCase();
	// Inspect the reported character: lowercasing can expand it (İ → i̇).
	if (e.key.length !== 1 || e.key <= "\x7f" || !(e.metaKey || e.ctrlKey || e.altKey)) return key;
	if (e.code === "Comma") return ",";
	if (e.code === "Space") return " "; // macOS ⌥Space reports a non-breaking space
	// ⌥ types a glyph (⌥/ is "÷", ⌥1 "¡"): name the physical key, as dead keys do.
	const physical = e.altKey ? (CODE_CHAR[e.code] ?? /^Digit(\d)$/.exec(e.code)?.[1]) : undefined;
	if (physical) return physical;
	const letter = /^Key([A-Z])$/.exec(e.code);
	return letter?.[1] ? letter[1].toLowerCase() : key;
}

/** US positions of the punctuation codes, plus readable names for the ISO
 *  and JIS keys (the Mac ISO key left of 1 reports IntlBackslash). */
const CODE_CHAR: Record<string, string> = {
	Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
	Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Space: " ",
	IntlBackslash: "§", IntlRo: "ろ",
};

function deadKey(code: string): string {
	const m = /^(?:Key|Digit)(\w)$/.exec(code);
	if (m?.[1]) return m[1].toLowerCase();
	return CODE_CHAR[code] ?? (code.toLowerCase() || "dead");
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

/** True when the event lands in a typing surface (input, textarea, or a
 *  contentEditable). In one, only mod/alt combos (and Tab, which types
 *  nothing) may fire — bare keys belong to the field (typing, caret). */
export function isTypingSurface(e: KeyboardEvent): boolean {
	const target = e.target as HTMLElement | null;
	if (!target) return false;
	const tag = target.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	return target.isContentEditable;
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
	" ": "Space", // eventBinding stores the Space bar as its key, " "
	pageup: "PageUp",
	pagedown: "PageDown",
};

/** Format a binding for display: "mod+shift+f" → "⌘⇧F". */
export function formatBinding(binding: string): string {
	const parts = binding.split("+");
	let key = parts.pop()!; // last part is always the key
	// …except the "+" key: "mod+shift++" splits to [mod, shift, "", ""].
	if (key === "" && parts.length) { parts.pop(); key = "+"; }
	const glyphs: string[] = [];
	for (const part of parts) {
		if (part === "mod") glyphs.push(MOD_GLYPH);
		else if (part === "alt") glyphs.push(ALT_GLYPH);
		else if (part === "shift") glyphs.push(SHIFT_GLYPH);
	}
	// Characters and F-keys read in capitals; named keys keep their name (Backspace).
	const keyGlyph = KEY_GLYPH[key] ?? (key.length === 1 || /^f\d+$/.test(key) ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1));
	return glyphs.join("") + keyGlyph;
}
