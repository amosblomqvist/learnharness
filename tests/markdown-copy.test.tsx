import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { MathDisplay } from "../components/md-blocks.tsx";

(globalThis as { React?: typeof React }).React = React;
const { window, document } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });

async function withCopy(run: (fixture: {
	host: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	copy: (label: string) => Promise<string>;
}) => Promise<void>) {
	const writes: string[] = [];
	const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		value: { clipboard: { writeText: async (text: string) => { writes.push(text); } } },
	});
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	try {
		await run({ host,
			render: node => act(async () => root.render(node)),
			async copy(label) {
				const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
				assert.ok(button);
				const count = writes.length;
				await act(async () => button.click());
				assert.equal(writes.length, count + 1);
				return writes[count]!;
			},
		});
	} finally {
		await act(async () => root.unmount());
		host.remove();
		Object.defineProperty(globalThis, "navigator", previous);
	}
}

test("display equation copies pasteable display Markdown, including from legacy MathML", async () => {
	await withCopy(async ({ host, render, copy }) => {
		const tex = String.raw`\int_0^1 x^2\,dx = \frac{1}{3}`;
		const markdown = `$$\n${tex}\n$$`;
		await render(<MessageResponse>{markdown}</MessageResponse>);
		assert.equal(host.querySelector("annotation"), null, "the current renderer does not need MathML");
		const copied = await copy("Copy equation source");
		assert.equal(copied, markdown);
		await render(<MessageResponse>{copied}</MessageResponse>);
		assert.ok(host.querySelector(".katex-display"));

		await render(<MathDisplay className="katex-display">
			<span className="katex" dangerouslySetInnerHTML={{ __html: '<math><semantics><annotation encoding="application/x-tex">legacy TeX</annotation></semantics></math>' }} />
		</MathDisplay>);
		assert.equal(await copy("Copy equation source"), "$$\nlegacy TeX\n$$");
	});
});

test("Mermaid copies its whole fence, including info-string meta", async () => {
	await withCopy(async ({ host, render, copy }) => {
		const markdown = '```mermaid title="Proof chart"\nflowchart LR\nAlpha --> Beta\n```';
		await render(<MessageResponse>{markdown}</MessageResponse>);
		const copied = await copy("Copy diagram source");
		assert.equal(copied, markdown);
		await render(<MessageResponse>{copied}</MessageResponse>);
		assert.ok(host.querySelector('[data-testid="md-mermaid"] svg.pele'));
	});
});

test("Mermaid recovery keeps the authored fence for Copy and selection", async () => {
	await withCopy(async ({ host, render, copy }) => {
		const markdown = "```mermaid\nsequenceDiagram\n  K->>K: containerd: pull the image; CNI: assign an IP\n```";
		await render(<MessageResponse>{markdown}</MessageResponse>);
		const chart = host.querySelector('[data-testid="md-mermaid"]');
		assert.ok(chart);
		assert.ok(chart.querySelector("svg.pele-sequence"));
		assert.equal(chart.getAttribute("data-selection-markdown"), markdown);
		assert.equal(await copy("Copy diagram source"), markdown);
	});
});

test("table copy writes GFM, while ordinary code copy still writes just the code", async () => {
	await withCopy(async ({ render, copy }) => {
		const table = "| A | B |\n| :--- | ---: |\n| `f()` | **bold** and $x^2$ |";
		await render(<MessageResponse>{`${table}\n\n\`\`\`js startLine=3\nconst n = 1;\n\`\`\``}</MessageResponse>);
		assert.equal(await copy("Copy table"), table);
		assert.equal(await copy("Copy code"), "const n = 1;\n");
	});
});
