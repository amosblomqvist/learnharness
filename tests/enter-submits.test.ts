/**
 * enter-submits + focus-hygiene — the pointer/keyboard Enter split and the
 * transient-control blur (owner, keyboard round 2026-10-10).
 *
 * The regression this pins: clicking a transcript control (a thinking
 * toggle) left focus on its <button>; the learner's next Enter re-activated
 * the toggle instead of submitting. The law now: Enter from a
 * POINTER-focused transcript button submits (the window listener also
 * preventDefaults, suppressing the default activation underneath);
 * keyboard-focused buttons and buttons inside open overlays (menus walk
 * focus with arrows, dialogs are their own layer) keep native Enter.
 */
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { describe, it } from "node:test";
import { buttonKeepsNativeEnter, toolPayloadOwnsEnter, transcriptSummaryKeepsNativeEnter } from "../components/enter-submits.ts";
import { blurAfterPointerClick } from "../components/focus-hygiene.ts";
import { isMultilineSubmit, multilineSubmitDescription, multilineSubmitHint, multilineSubmitKeys, multilineSubmitShortcuts, shiftEnterSubmits, SHIFT_ENTER_SUBMIT } from "../src/core/keyboard.ts";

const { document } = parseHTML("<html><body></body></html>");

function buttonIn(attrs: Record<string, string>): HTMLElement {
	const host = document.createElement("div");
	for (const [k, v] of Object.entries(attrs)) host.setAttribute(k, v);
	const b = document.createElement("button");
	b.type = "button";
	host.appendChild(b);
	document.body.appendChild(host);
	return b;
}

describe("buttonKeepsNativeEnter (the pointer/keyboard Enter split)", () => {
	it("a transcript button (pointer-focused) does NOT keep native Enter — Enter submits", () => {
		const b = buttonIn({});
		assert.equal(buttonKeepsNativeEnter(b), false);
	});

	it("a keyboard-focused button keeps native Enter (:focus-visible)", () => {
		const b = buttonIn({});
		// linkedom lacks the pseudo — stub the one call the helper makes.
		(b as unknown as { matches: (sel: string) => boolean }).matches = (sel: string) =>
			sel === ":focus-visible";
		assert.equal(buttonKeepsNativeEnter(b), true);
	});

	it("buttons inside overlays keep native Enter: hand-rolled menu, Radix popper, dialog, menu role", () => {
		assert.equal(buttonKeepsNativeEnter(buttonIn({ "data-lh-menu": "" })), true);
		assert.equal(
			buttonKeepsNativeEnter(buttonIn({ "data-radix-popper-content-wrapper": "" })),
			true,
		);
		assert.equal(buttonKeepsNativeEnter(buttonIn({ role: "dialog" })), true);
		assert.equal(buttonKeepsNativeEnter(buttonIn({ role: "menu" })), true);
	});

	it("a selector engine without :focus-visible degrades to pointer-focus, never throws", () => {
		const b = buttonIn({});
		assert.doesNotThrow(() => buttonKeepsNativeEnter(b));
		assert.equal(buttonKeepsNativeEnter(b), false);
	});
});

it("a summary owns Enter only when it is a keyboard-focused host transcript disclosure", () => {
	const summary = document.createElement("summary");
	let keyboardFocus = true;
	summary.matches = selector => selector === ":focus-visible" && keyboardFocus;
	assert.equal(transcriptSummaryKeepsNativeEnter(summary), false, "not all summaries change the submit policy");
	summary.setAttribute("data-transcript-summary", "");
	assert.equal(transcriptSummaryKeepsNativeEnter(summary), true);
	keyboardFocus = false;
	assert.equal(transcriptSummaryKeepsNativeEnter(summary), false, "pointer focus still leaves Enter to the dock");
});

it("a tool payload keeps Enter away from the dock only with keyboard focus", () => {
	const region = document.createElement("div");
	let keyboardFocus = true;
	region.matches = selector => selector === ":focus-visible" && keyboardFocus;
	assert.equal(toolPayloadOwnsEnter(region), false, "ordinary focused regions do not change the submit policy");
	region.setAttribute("data-tool-payload", "");
	assert.equal(toolPayloadOwnsEnter(region), true);
	keyboardFocus = false;
	assert.equal(toolPayloadOwnsEnter(region), false, "pointer focus still leaves Enter to the dock");
});

describe("blurAfterPointerClick (focus hygiene)", () => {
	it("a POINTER click (detail > 0) blurs the transient control", () => {
		const b = buttonIn({});
		let blurred = false;
		b.blur = () => {
			blurred = true;
		};
		blurAfterPointerClick({ detail: 1, currentTarget: b });
		assert.equal(blurred, true);
	});

	it("a KEYBOARD-activated click (detail 0) keeps focus", () => {
		const b = buttonIn({});
		let blurred = false;
		b.blur = () => {
			blurred = true;
		};
		blurAfterPointerClick({ detail: 0, currentTarget: b });
		assert.equal(blurred, false);
	});
});

describe("host multiline submit keys", () => {
	const key = (flags: Partial<Parameters<typeof isMultilineSubmit>[0]> = {}) => ({
		key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, ...flags,
	});
	it("keeps Enter as the default, swapping Enter and Shift+Enter only when enabled", () => {
		assert.equal(isMultilineSubmit(key(), false), true);
		assert.equal(isMultilineSubmit(key({ shiftKey: true }), false), false);
		assert.equal(isMultilineSubmit(key(), true), false);
		assert.equal(isMultilineSubmit(key({ shiftKey: true }), true), true);
	});
	it("retains modifier shortcuts and leaves an earlier key owner alone", () => {
		for (const swapped of [false, true]) {
			assert.equal(isMultilineSubmit(key({ ctrlKey: true }), swapped), true);
			assert.equal(isMultilineSubmit(key({ metaKey: true, shiftKey: true }), swapped), true);
			assert.equal(isMultilineSubmit(key({ altKey: true }), swapped), true);
			assert.equal(isMultilineSubmit(key({ altKey: true, shiftKey: true }), swapped), false);
			assert.equal(isMultilineSubmit(key({ key: "Tab" }), swapped), false);
			assert.equal(isMultilineSubmit(key({ defaultPrevented: true, ctrlKey: true }), swapped), false);
		}
	});
	it("recognizes the existing device override and describes both modes", () => {
		assert.equal(shiftEnterSubmits({}), false);
		assert.equal(shiftEnterSubmits({ "question-submit": "mod+enter" }), false);
		assert.equal(shiftEnterSubmits({ "question-submit": SHIFT_ENTER_SUBMIT }), true);
		assert.equal(multilineSubmitHint(false), "↵ submits · ⇧↵ newline");
		assert.equal(multilineSubmitHint(true), "⇧↵ submits · ↵ newline");
		assert.equal(multilineSubmitShortcuts(false), "Enter Control+Enter Meta+Enter");
		assert.equal(multilineSubmitShortcuts(true), "Shift+Enter Control+Enter Meta+Enter");
		assert.deepEqual(multilineSubmitKeys(false), { submit: { name: "Enter", symbol: "↵" }, newline: { name: "Shift+Enter", symbol: "⇧↵" } });
		assert.deepEqual(multilineSubmitKeys(true), { submit: { name: "Shift+Enter", symbol: "⇧↵" }, newline: { name: "Enter", symbol: "↵" } });
		assert.equal(multilineSubmitDescription(false), "Enter submits. Shift+Enter inserts a newline. Ctrl/Cmd+Enter also submits.");
		assert.equal(multilineSubmitDescription(true), "Shift+Enter submits. Enter inserts a newline. Ctrl/Cmd+Enter also submits.");
	});
});
