import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Quote } from "lucide-react";
import { SelectionToolbarButtons, isValidPluginSvgIcon, runSelectionAction, type SelectionAction } from "../components/selection-toolbar.tsx";
import type { CapturedSelection } from "../components/selection-text.ts";

const capture = { messageId: "m", range: {} as Range, selector: { text: "x", start: 0, end: 1, prefix: "", suffix: "" } } satisfies CapturedSelection;
const action = (over: Partial<SelectionAction>): SelectionAction => ({
	id: "a", label: "A", ariaLabel: "Do A", icon: Quote, visible: () => true, onSelect: () => true, ...over,
});
const documentFor = (node: React.ReactNode) => parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;

describe("SelectionToolbarButtons", () => {
	it("shows one button per visible action", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({}), action({ id: "b", label: "B", visible: () => false })]} onDone={() => {}} />);
		assert.deepEqual([...document.querySelectorAll("button")].map((b) => b.textContent), ["A"]);
	});

	it("renders a disabled action with its replacement label", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({ disabledLabel: () => "Shorten selection" })]} onDone={() => {}} />);
		const button = document.querySelector("button")!;
		assert.equal(button.textContent, "Shorten selection");
		assert.ok(button.hasAttribute("disabled"));
	});
});

describe("toolbar button surface", () => {
	it("is opaque in dark mode too (the outline variant's dark fill is translucent)", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({})]} onDone={() => {}} />);
		const classes = document.querySelector("button")!.getAttribute("class")!.split(/\s+/);
		assert.ok(classes.includes("dark:bg-popover"), classes.join(" "));
		assert.ok(!classes.includes("dark:bg-input/30"));
		assert.ok(!classes.includes("dark:hover:bg-input/50"));
	});
});

describe("runSelectionAction", () => {
	it("reports done only when the action handled the selection", () => {
		assert.equal(runSelectionAction(action({ onSelect: () => true }), capture), true);
		assert.equal(runSelectionAction(action({ onSelect: () => false }), capture), false);
		assert.equal(runSelectionAction(action({ disabledLabel: () => "no", onSelect: () => assert.fail("disabled") }), capture), false);
	});

	it("fails closed and reports when visible or onSelect throws", () => {
		const reported: unknown[] = [];
		const throwingVisible = action({
			id: "bad-vis",
			label: "Broken",
			visible: () => { throw new Error("vis boom"); },
			onError: (err) => reported.push(err),
		});
		const healthy = action({ id: "ok", label: "OK" });
		const doc = documentFor(<SelectionToolbarButtons capture={capture} actions={[throwingVisible, healthy]} onDone={() => {}} />);
		assert.deepEqual([...doc.querySelectorAll("button")].map((b) => b.textContent), ["OK"]);
		assert.equal(reported.length, 1);

		const throwingSelect = action({
			id: "bad-sel",
			onSelect: () => { throw new Error("select boom"); },
			onError: (err) => reported.push(err),
		});
		assert.equal(runSelectionAction(throwingSelect, capture), false);
		assert.equal(reported.length, 2);
	});
});

describe("plugin selection action SVG hardening", () => {
	it("renders safe inline SVG iconSvg and rejects dangerous SVG payloads", () => {
		const safeSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 5v14"/></svg>';
		assert.equal(isValidPluginSvgIcon(safeSvg), true);
		for (const bad of [
			"<span>not svg</span>",
			"<svg><script>alert(1)</script></svg>",
			'<svg onclick="alert(1)"><path d="M0 0"/></svg>',
			'<svg><a href="javascript:alert(1)"></a></svg>',
			'<svg><a href="https://example.com"><path d="M0 0"/></a></svg>',
			'<svg><use href="javascript&colon;alert(1)"/></svg>',
			'<svg><use href="java&tab;script&colon;alert(1)"/></svg>',
			'<svg><use href="java&newline;script&colon;alert(1)"/></svg>',
			'<svg><image href="data:image/svg+xml,abc"/></svg>',
			"<svg><foreignObject><div>x</div></foreignObject></svg>",
			'<svg><iframe src="x"></iframe></svg>',
			'<svg><object data="x"></object></svg>',
			'<svg><embed src="x"/></svg>',
		]) {
			assert.equal(isValidPluginSvgIcon(bad), false, `expected invalid: ${bad}`);
		}
		const doc = documentFor(
			<SelectionToolbarButtons
				capture={capture}
				actions={[
					action({ id: "svg-ok", label: "Safe", icon: undefined, iconSvg: safeSvg }),
					action({ id: "svg-bad", label: "Unsafe", icon: undefined, iconSvg: "<svg><script>x</script></svg>" }),
					action({ id: "svg-style", label: "Style", icon: undefined, iconSvg: "<svg><style>body{display:none}</style><path d=\"M0 0\"/></svg>" }),
				]}
				onDone={() => {}}
			/>,
		);
		const buttons = [...doc.querySelectorAll("button")];
		assert.equal(buttons.length, 3);
		assert.ok(buttons[0]!.querySelector("svg"));
		assert.equal(buttons[1]!.querySelector("svg") === null, true);
		assert.equal(buttons[1]!.querySelector("script") === null, true);
		assert.equal(buttons[2]!.querySelector("svg") === null, true);
		assert.equal(buttons[2]!.querySelector("style") === null, true);
	});
});
