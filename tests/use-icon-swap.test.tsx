import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { useIconSwap } from "../components/use-icon-swap.ts";

function Probe({ on }: { on: boolean }) {
	const swap = useIconSwap(on);
	return <i className={swap ? "lh-icon-swap" : undefined} />;
}

it("applies the swap class only after the state has changed since mount", async () => {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
	const host = dom.document.getElementById("root")!;
	const root = createRoot(host);
	const swapping = () => host.querySelector("i")?.classList.contains("lh-icon-swap") ?? false;

	await act(async () => root.render(<Probe on={false} />));
	assert.equal(swapping(), false);
	await act(async () => root.render(<Probe on={true} />));
	assert.equal(swapping(), true);
	await act(async () => root.render(<Probe on={false} />));
	assert.equal(swapping(), true);
	await act(async () => root.unmount());
});
