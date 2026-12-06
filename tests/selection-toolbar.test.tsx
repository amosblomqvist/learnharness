import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Quote } from "lucide-react";
import { SelectionToolbarButtons, runSelectionAction, selectionActionKey, type SelectionAction } from "../components/selection-toolbar.tsx";
import type { CapturedSelection } from "../components/selection-text.ts";
import { selectionActionsFor } from "../components/selection-action-registry.tsx";

const capture = { messageId: "m", range: {} as Range, selector: { text: "x", start: 0, end: 1, prefix: "", suffix: "" } } satisfies CapturedSelection;
const action = (over: Partial<SelectionAction>): SelectionAction => ({
	id: "a", owner: "core", label: "A", ariaLabel: "Do A", icon: Quote, visible: () => true, onSelect: () => true, ...over,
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
});

describe("selectionActionKey", () => {
	it("qualifies ids by owner so a plugin action can share a core id", () => {
		assert.equal(selectionActionKey(action({ id: "cite" })), "core/cite");
		assert.equal(selectionActionKey(action({ id: "cite", owner: { pluginId: "core" } })), "plugin/core/cite");
	});
});

describe("plugin selection action buttons", () => {
	const pluginEntry = (icon?: string) => selectionActionsFor({
		core: [], sessionId: "s", kind: "teaching", run: () => true,
		plugins: [{ info: { id: "p", origin: "community", enabled: true, status: "active", revision: "1" }, phase: "active",
			views: [], actions: [], placements: [], actionBusy: [], busy: false,
			selectionActions: [{ id: "read", label: "Read aloud", ...(icon ? { icon } : {}), run() {} }] }],
	});
	it("renders the plugin's SVG icon", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={pluginEntry('<svg data-plugin-icon="yes"></svg>')} onDone={() => {}} />);
		assert.ok(document.querySelector("button [data-plugin-icon]"));
		assert.equal(document.querySelector("button")!.textContent, "Read aloud");
	});
	it("falls back to the puzzle icon", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={pluginEntry()} onDone={() => {}} />);
		assert.ok(document.querySelector("button svg.lucide-puzzle"), document.toString());
	});
});
