import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	actionForBinding,
	bindingForAction,
	formatBinding,
	eventBinding,
	IS_MAC,
	kbdEventForAction,
	KEYBOARD_ACTIONS,
} from "../src/core/keyboard.ts";
import { kbdEventForAction as kbdEventForActionFromUi } from "../components/keyboard-shortcuts.tsx";

/**
 * The ⌘B sidebar bug interlude (owner, 2026-09-25): ⌘B did nothing because
 * the sidebar listened on the pre-convention "lh:toggle-sidebar" while the
 * dispatcher sent "lh:kbd-toggle-sidebar". The fix is structural — both
 * sides compose the event name through the ONE helper — and these pins
 * hold the chain together: the registry maps the keypress to the action,
 * the helper spells the event, and the UI dispatcher imports the same
 * helper (not its own copy).
 */

describe("kbdEventForAction — the one spelling for action events", () => {
	it("dispatch and listen names are the helper's output", () => {
		assert.equal(kbdEventForAction("toggle-sidebar"), "lh:kbd-toggle-sidebar");
		assert.equal(kbdEventForAction("sessions-search"), "lh:kbd-sessions-search");
	});

	it("the dispatcher imports the same helper (no second spelling exists)", () => {
		assert.equal(kbdEventForActionFromUi, kbdEventForAction);
	});
});

describe("the ⌘B chain — keypress → binding → action → event", () => {
	it("dictation leaves Cmd+D free and F3 to the global TypeWhisper shortcut", () => {
		assert.equal(bindingForAction("toggle-dictation"), "");
		assert.equal(actionForBinding("mod+d"), undefined);
		assert.equal(actionForBinding("f3"), undefined);
	});
	it("mod+t is the toggle-user-thinking action (owner round, 2026-10-07)", () => {
		assert.equal(actionForBinding("mod+t"), "toggle-user-thinking");
		assert.equal(bindingForAction("toggle-user-thinking"), "mod+t");
		assert.equal(kbdEventForAction("toggle-user-thinking"), "lh:kbd-toggle-user-thinking");
	});

	it("FORK: toggle-why ships unbound (Mod+Y stays the composer's redo); toggle-agent-thinking ships unbound", () => {
		assert.equal(actionForBinding("mod+y"), undefined);
		assert.equal(bindingForAction("toggle-why"), "");
		assert.equal(kbdEventForAction("toggle-why"), "lh:kbd-toggle-why");
		assert.equal(bindingForAction("toggle-agent-thinking"), "");
		assert.equal(kbdEventForAction("toggle-agent-thinking"), "lh:kbd-toggle-agent-thinking");
		assert.equal(actionForBinding(""), undefined, "an empty binding never matches an event");
		const labels = Object.fromEntries(KEYBOARD_ACTIONS.map((a) => [a.id, [a.label, a.scope]]));
		assert.deepEqual(labels["toggle-why"], ["Toggle all Why", "chat"]);
		assert.deepEqual(labels["toggle-agent-thinking"], ["Toggle all agent thinking", "chat"]);
	});

	it("mod+b is the toggle-sidebar action", () => {
		assert.equal(actionForBinding("mod+b"), "toggle-sidebar");
		assert.equal(bindingForAction("toggle-sidebar"), "mod+b");
		assert.equal(formatBinding("mod+b"), IS_MAC ? "⌘B" : "Ctrl+B");
	});

	it("the event the chain ends in is the one the sidebar answers on", () => {
		const action = actionForBinding("mod+b");
		assert.equal(action, "toggle-sidebar");
		assert.equal(kbdEventForAction(action), "lh:kbd-toggle-sidebar");
	});
});

describe("the thinking pill suffix — ⇧⇥ via the registry", () => {
	it("shift+tab uses the platform's modifier label and maps to cycle-thinking", () => {
		assert.equal(actionForBinding("shift+tab"), "cycle-thinking");
		assert.equal(formatBinding("shift+tab"), IS_MAC ? "⇧⇥" : "Shift+⇥");
	});
});

describe("the Space bar has a name", () => {
	it("a Space binding (stored as its key, \" \") formats as Space", () => {
		assert.equal(formatBinding("alt+ "), IS_MAC ? "⌥Space" : "Alt+Space");
		assert.equal(formatBinding(" "), "Space");
	});
	it("macOS ⌥Space (a non-breaking space in `key`) is stored and shown as Space", () => {
		const binding = eventBinding({ key: "\u00a0", code: "Space", altKey: true, metaKey: false, ctrlKey: false, shiftKey: false } as KeyboardEvent);
		assert.equal(binding, "alt+ ");
		assert.equal(formatBinding(binding), IS_MAC ? "⌥Space" : "Alt+Space");
	});
});

describe("named keys keep their normal names", () => {
	it("Backspace, Delete, Home, PageUp read as named; letters and F-keys stay in capitals", () => {
		assert.equal(formatBinding("backspace"), "Backspace");
		assert.equal(formatBinding("delete"), "Delete");
		assert.equal(formatBinding("home"), "Home");
		assert.equal(formatBinding("pageup"), "PageUp");
		assert.equal(formatBinding("f2"), "F2");
		assert.equal(formatBinding("mod+k"), IS_MAC ? "⌘K" : "Ctrl+K");
		assert.equal(formatBinding(""), "");
	});
});

describe("the Alt session cycle is RETIRED (owner, 2026-10-10)", () => {
	// Barely used, felt laggy — session navigation lives IN the search
	// now (↑/↓ walk the filtered list, Enter opens; sidebar.tsx).
	it("⌥↑ / ⌥↓ / ⌥↵ bind to NOTHING — no stray action fires", () => {
		assert.equal(actionForBinding("alt+arrowup") ?? null, null);
		assert.equal(actionForBinding("alt+arrowdown") ?? null, null);
		assert.equal(actionForBinding("alt+enter") ?? null, null);
	});

	it("the actions are gone from the table (cheat sheet + settings render the registry)", () => {
		const ids = KEYBOARD_ACTIONS.map((a) => a.id as string);
		assert.ok(!ids.includes("cycle-session-prev"));
		assert.ok(!ids.includes("cycle-session-next"));
		assert.ok(!ids.includes("open-session"));
	});
});
