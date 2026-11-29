import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { MessageContent, MessageResponse } from "../components/ai-elements/message.tsx";
import { MathDisplay } from "../components/md-blocks.tsx";

(globalThis as { React?: typeof React }).React = React;
const { window, document } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });

test("display equation Copy writes the TeX from the rendered formula, including legacy markup", async () => {
	const writes: string[] = [];
	const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		value: { clipboard: { writeText: async (text: string) => { writes.push(text); } } },
	});
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const tex = String.raw`\int_0^1 x^2\,dx = \frac{1}{3}`;
	try {
		await act(async () => root.render(<MessageResponse>{`$$\n${tex}\n$$`}</MessageResponse>));
		assert.equal(host.querySelector("annotation"), null, "the current renderer does not need MathML");
		const copy = () => host.querySelector<HTMLButtonElement>('button[aria-label="Copy equation source"]')!.click();
		await act(async () => copy());
		assert.deepEqual(writes, [tex]);

		await act(async () => root.render(<MathDisplay className="katex-display">
			<span className="katex" dangerouslySetInnerHTML={{ __html: '<math><semantics><annotation encoding="application/x-tex">legacy TeX</annotation></semantics></math>' }} />
		</MathDisplay>));
		await act(async () => copy());
		assert.deepEqual(writes, [tex, "legacy TeX"]);
	} finally {
		await act(async () => root.unmount());
		host.remove();
		Object.defineProperty(globalThis, "navigator", previous);
	}
});

test("MessageContent copy exposes MathML for prose, table cells, and display math, then restores DOM", async () => {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const previousSelection = Object.getOwnPropertyDescriptor(document, "getSelection");
	const markdown = [
		"Read $x^2$ in prose.",
		"",
		"| Term | Formula |",
		"| --- | --- |",
		"| Sum | $a^2 + b^2$ |",
		"",
		"$$",
		String.raw`\int_0^1 x^2\,dx`,
		"$$",
	].join("\n");
	try {
		await act(async () =>
			root.render(
				<MessageContent>
					<MessageResponse mode="static">{markdown}</MessageResponse>
				</MessageContent>
			)
		);
		const formulas = [...host.querySelectorAll<HTMLElement>(".katex[data-tex]")];
		assert.equal(formulas.length, 3, "expected prose, table, and display formulas");
		const range = {
			intersectsNode: (node: Node) => formulas.some((formula) => formula === node || formula.contains(node)),
		} as Range;
		Object.defineProperty(document, "getSelection", {
			configurable: true,
			value: () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => range }),
		});
		const copyEvent = new window.Event("copy", { bubbles: true, cancelable: true });
		Object.defineProperty(copyEvent, "clipboardData", {
			value: { setData() {}, getData() { return ""; } },
		});
		host.querySelector(".lh-prose")!.dispatchEvent(copyEvent);

		assert.ok(formulas[0]!.querySelector(".katex-mathml math msup"), "prose inline math exposes MathML");
		assert.equal(formulas[0]!.querySelector(".katex-mathml math")?.getAttribute("display"), null);
		assert.ok(host.querySelector("table td .katex .katex-mathml math"), "table cell math exposes MathML");
		assert.equal(formulas[1]!.querySelector(".katex-mathml math")?.getAttribute("display"), null);
		assert.equal(formulas[2]!.querySelector(".katex-mathml math")?.getAttribute("display"), "block");
		for (const formula of formulas) {
			assert.equal(formula.querySelector<HTMLElement>(".katex-html")!.style.display, "none");
		}

		await new Promise((resolve) => window.setTimeout(resolve, 10));
		for (const formula of formulas) {
			assert.equal(formula.querySelector(".katex-mathml"), null, "temporary MathML is removed after copy");
			assert.notEqual(formula.querySelector<HTMLElement>(".katex-html")!.style.display, "none");
		}
	} finally {
		await act(async () => root.unmount());
		host.remove();
		if (previousSelection) Object.defineProperty(document, "getSelection", previousSelection);
		else Reflect.deleteProperty(document, "getSelection");
	}
});
