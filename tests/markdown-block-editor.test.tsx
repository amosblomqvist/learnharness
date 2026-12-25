/**
 * Inline editing of Markdown blocks (components/markdown-block-editor.tsx +
 * the md-blocks wiring): pencils only under an enabled MarkdownEditContext,
 * per-kind document-order indices, save/cancel/keyboard flows, and the
 * Mermaid-error pencil. DOM fixture mirrors markdown-copy.test.tsx
 * (linkedom globals + createRoot + act).
 */

import React, { act } from "react";
(globalThis as { React?: typeof React }).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { MarkdownCode, MarkdownDisplayOnlyContext } from "../components/md-blocks.tsx";
import {
	MarkdownEditContext,
	type MarkdownBlockEditTarget,
	type MarkdownEditContextValue,
} from "../components/markdown-block-editor.tsx";

const { window, document } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
// React DOM caches its `'oninput' in document` feature check at import time
// (before these globals exist), so its focus-tracking onChange polyfill stays
// engaged: keydown on a text field then crashes unless a focusin registered
// an active element — and linkedom has neither focusin nor attachEvent.
// Stub both (dictation-picker stubs focus/scrollIntoView the same way) and
// dispatch focusin from the keydown helper below.
for (const name of ["attachEvent", "detachEvent"] as const) {
	const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
	proto[name] ??= function () {};
}

/** linkedom keeps a React textarea's initial value in defaultValue (browsers
 *  initialize .value from it); read whichever the harness populated. */
function editorValue(ta: HTMLTextAreaElement): string {
	return ta.value || ta.defaultValue;
}

/** keydown through the repo's dictation-picker pattern: linkedom's
 *  KeyboardEvent init does not carry key/ctrlKey into React handlers. The
 *  focusin first registers the textarea as React's polyfill active element
 *  (see the attachEvent stub above) — without it React crashes on keydown. */
async function keydown(ta: HTMLTextAreaElement, init: { key: string; ctrlKey?: boolean; metaKey?: boolean }): Promise<void> {
	await act(async () => {
		ta.dispatchEvent(new window.Event("focusin", { bubbles: true }));
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, init);
		ta.dispatchEvent(event);
	});
}

interface SaveCall {
	target: MarkdownBlockEditTarget;
	next: string;
}

interface EditorFixture {
	host: HTMLElement;
	calls: SaveCall[];
	render: (node: React.ReactNode) => Promise<void>;
	editButtons: () => HTMLButtonElement[];
	openEdit: (index?: number) => Promise<HTMLTextAreaElement>;
	setInput: (ta: HTMLTextAreaElement, value: string) => Promise<void>;
	clickSave: () => Promise<void>;
	clickCancel: () => Promise<void>;
}

async function withEditor(
	run: (fx: EditorFixture) => Promise<void>,
	opts: { failWith?: string; enabled?: boolean; displayOnly?: boolean; provider?: boolean } = {},
): Promise<void> {
	const calls: SaveCall[] = [];
	const contextValue: MarkdownEditContextValue = {
		enabled: opts.enabled ?? true,
		async saveEdit(target, nextSource) {
			calls.push({ target, next: nextSource });
			if (opts.failWith) throw new Error(opts.failWith);
		},
	};
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const fx: EditorFixture = {
		host,
		calls,
		render: async (node) => {
			const wrapped = opts.provider === false ? node : (
				<MarkdownEditContext.Provider value={contextValue}>{node}</MarkdownEditContext.Provider>
			);
			const finalNode = opts.displayOnly ? (
				<MarkdownDisplayOnlyContext.Provider value={true}>{wrapped}</MarkdownDisplayOnlyContext.Provider>
			) : wrapped;
			await act(async () => root.render(finalNode));
		},
		editButtons: () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="md-edit"]')],
		openEdit: async (index = 0) => {
			const button = fx.editButtons()[index];
			assert.ok(button, `edit button ${index} exists`);
			await act(async () => button.click());
			const ta = host.querySelector<HTMLTextAreaElement>('[data-testid="md-edit-input"]');
			assert.ok(ta, "editor textarea opens");
			return ta;
		},
		setInput: async (ta, value) => {
			await act(async () => {
				// React tracks the controlled value; the prototype setter
				// bypasses its tracker so the input event reads as a change.
				const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
				setter.call(ta, value);
				ta.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
		},
		clickSave: async () => {
			const button = host.querySelector<HTMLButtonElement>('[data-testid="md-edit-save"]');
			assert.ok(button, "save button exists");
			await act(async () => button.click());
		},
		clickCancel: async () => {
			const button = host.querySelector<HTMLButtonElement>('[data-testid="md-edit-cancel"]');
			assert.ok(button, "cancel button exists");
			await act(async () => button.click());
		},
	};
	try {
		await run(fx);
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
}

const mixedDoc = [
	"```js",
	"const a = 1;",
	"```",
	"",
	"Inline $x^2$ here.",
	"",
	"```mermaid",
	"graph TD",
	"A --> B",
	"```",
	"",
	"$$",
	String.raw`\int_0^1 x\,dx`,
	"$$",
	"",
	"```py",
	"print(2)",
	"```",
	"",
	String.raw`Again $y^3$ and $$z$$ inline.`,
	"",
	"```mermaid",
	"graph LR",
	"C --> D",
	"```",
	"",
	"$$",
	String.raw`e^{i\pi} + 1 = 0`,
	"$$",
].join("\n");

describe("affordance gating", () => {
	it("pencils appear for code, mermaid, display math and inline math — never inline code", async () => {
		await withEditor(async ({ host, render, editButtons }) => {
			await render(<MessageResponse mode="static">{`${mixedDoc}\n\nA \`term\` here.`}</MessageResponse>);
			const buttons = editButtons();
			assert.equal(buttons.length, 9, "one pencil per editable block (inline code excluded)");
			assert.deepEqual(
				buttons.map((b) => b.getAttribute("aria-label")),
				[
					"Edit code source",
					"Edit equation source",
					"Edit diagram source",
					"Edit equation source",
					"Edit code source",
					"Edit equation source",
					"Edit equation source",
					"Edit diagram source",
					"Edit equation source",
				],
			);
			// Copy corners are untouched by the pencil's arrival (inline math never had one).
			assert.equal(host.querySelectorAll('[data-testid="md-copy"]').length, 6, "2 code + 2 mermaid + 2 display copy corners");
			assert.ok(host.querySelector('[data-testid="md-code"]'));
			assert.ok(host.querySelector('[data-testid="md-mermaid"]'));
			assert.ok(host.querySelector('[data-testid="md-math"]'));
		});
	});

	it("no pencils without a provider — read-only markup unchanged", async () => {
		await withEditor(async ({ host, render, editButtons }) => {
			await render(<MessageResponse mode="static">{mixedDoc}</MessageResponse>);
			assert.equal(editButtons().length, 0);
			assert.equal(host.querySelector("[data-testid='md-edit-input']"), null);
			assert.ok(host.querySelectorAll('[data-testid="md-copy"]').length > 0, "copy corners still mount");
			assert.equal(host.querySelectorAll("[data-lh-block-kind]").length, 0, "stamps never reach the DOM");
		}, { provider: false });
	});

	it("no pencils when the context is disabled, and none under display-only", async () => {
		await withEditor(async ({ render, editButtons }) => {
			await render(<MessageResponse mode="static">{mixedDoc}</MessageResponse>);
			assert.equal(editButtons().length, 0, "enabled=false hides every pencil");
		}, { enabled: false });
		await withEditor(async ({ host, render, editButtons }) => {
			await render(<MessageResponse mode="static">{mixedDoc}</MessageResponse>);
			assert.equal(editButtons().length, 0, "display-only hides pencils");
			assert.equal(host.querySelectorAll('[data-testid="md-copy"]').length, 0, "display-only also hides copy, as before");
		}, { displayOnly: true });
	});

	it("passive code never gets a pencil, even with a stamped node", async () => {
		await withEditor(async ({ host, render, editButtons }) => {
			const node = {
				type: "element",
				tagName: "code",
				properties: { className: ["language-js"], dataLhBlockKind: "code", dataLhBlockIndex: "0" },
				children: [{ type: "text", value: "const a = 1;\n" }],
			} as never;
			await render(<MarkdownCode passive data-block="true" className="language-js" node={node}>const a = 1{"\n"}</MarkdownCode>);
			assert.equal(editButtons().length, 0, "passive fence: no pencil");
			assert.equal(host.querySelector('[data-testid="md-code"]') !== null, true, "passive fence still renders its fallback");
		});
	});

	it("a still-streaming (incomplete) fence hides its pencil", async () => {
		await withEditor(async ({ render, editButtons }) => {
			await render(<MessageResponse streaming>{"```js\nconst a = 1;"}</MessageResponse>);
			assert.equal(editButtons().length, 0, "unclosed fence: no edit affordance mid-stream");
		});
	});
});

describe("editing flow", () => {
	it("opens prefilled with the normalized source and saves through the context", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput, clickSave }) => {
			await render(<MessageResponse mode="static">{"```js\nconst a = 1;\n```"}</MessageResponse>);
			const ta = await openEdit();
			assert.equal(editorValue(ta), "const a = 1;", "prefill strips the single trailing LF");
			const save = host.querySelector<HTMLButtonElement>('[data-testid="md-edit-save"]')!;
			assert.equal(save.disabled, true, "unchanged source cannot save");
			await setInput(ta, "const a = 2;");
			assert.equal(save.disabled, false, "changed source enables save");
			await clickSave();
			assert.deepEqual(calls, [{
				target: { kind: "code", index: 0, source: "const a = 1;" },
				next: "const a = 2;",
			}]);
			assert.equal(host.querySelector('[data-testid="md-edit-input"]'), null, "editor closes after a resolved save");
		});
	});

	it("Cancel closes without calling saveEdit", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput, clickCancel }) => {
			await render(<MessageResponse mode="static">{"$$\nx^2\n$$"}</MessageResponse>);
			const ta = await openEdit();
			assert.equal(editorValue(ta), "x^2");
			await setInput(ta, "y^2");
			await clickCancel();
			assert.deepEqual(calls, []);
			assert.equal(host.querySelector('[data-testid="md-edit-input"]'), null, "cancel restores the rendered block");
			assert.ok(host.querySelector('[data-testid="md-math"]'), "display math back after cancel");
		});
	});

	it("a rejected save keeps the editor open with the API error inline", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput, clickSave }) => {
			await render(<MessageResponse mode="static">{"```js\nconst a = 1;\n```"}</MessageResponse>);
			const ta = await openEdit();
			await setInput(ta, "const a = 2;");
			await clickSave();
			assert.equal(calls.length, 1, "the save was attempted");
			assert.ok(host.querySelector('[data-testid="md-edit-input"]'), "editor stays open after rejection");
			const alert = host.querySelector('[role="alert"]');
			assert.ok(alert?.textContent?.includes("disk full"), "API error shown inline");
		}, { failWith: "disk full" });
	});

	it("Ctrl+Enter and Cmd+Enter save; Escape cancels", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput }) => {
			await render(<MessageResponse mode="static">{"```js\nconst a = 1;\n```\n\n```js\nconst b = 2;\n```"}</MessageResponse>);

			let ta = await openEdit(0);
			await setInput(ta, "const a = 10;");
			await keydown(ta, { key: "Enter", ctrlKey: true });
			assert.deepEqual(calls.map((c) => c.next), ["const a = 10;"], "Ctrl+Enter saved");
			assert.equal(host.querySelector('[data-testid="md-edit-input"]'), null);

			ta = await openEdit(1);
			await setInput(ta, "const b = 20;");
			await keydown(ta, { key: "Enter", metaKey: true });
			assert.deepEqual(calls.map((c) => c.next), ["const a = 10;", "const b = 20;"], "Cmd+Enter saved");

			ta = await openEdit(0);
			await setInput(ta, "const a = 99;");
			await keydown(ta, { key: "Escape" });
			assert.equal(calls.length, 2, "Escape cancelled without saving");
			assert.equal(host.querySelector('[data-testid="md-edit-input"]'), null, "Escape closed the editor");
		});
	});

	it("emptying code is allowed; emptying math is blocked with a validation message", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput, clickSave }) => {
			await render(<MessageResponse mode="static">{"```js\nconst a = 1;\n```\n\nValue $x^2$ done."}</MessageResponse>);
			let ta = await openEdit(0);
			await setInput(ta, "");
			await clickSave();
			assert.deepEqual(calls, [{ target: { kind: "code", index: 0, source: "const a = 1;" }, next: "" }], "empty code fence saves");

			ta = await openEdit(1);
			await setInput(ta, "   ");
			const save = host.querySelector<HTMLButtonElement>('[data-testid="md-edit-save"]')!;
			assert.equal(save.disabled, true, "whitespace-only math cannot save");
			assert.ok(host.querySelector('[role="alert"]')?.textContent?.includes("can't be empty"), "validation message shown");
			assert.equal(calls.length, 1, "no math save attempted");
		});
	});
});

describe("deterministic indices", () => {
	it("per-kind document-order indices across a mixed document with duplicates", async () => {
		await withEditor(async ({ render, calls, openEdit, setInput, clickSave }) => {
			await render(<MessageResponse mode="static">{mixedDoc}</MessageResponse>);
			const expected: { kind: string; index: number; source: string }[] = [
				{ kind: "code", index: 0, source: "const a = 1;" },
				{ kind: "inline-math", index: 0, source: "x^2" },
				{ kind: "mermaid", index: 0, source: "graph TD\nA --> B" },
				{ kind: "display-math", index: 0, source: String.raw`\int_0^1 x\,dx` },
				{ kind: "code", index: 1, source: "print(2)" },
				{ kind: "inline-math", index: 1, source: "y^3" },
				{ kind: "inline-math", index: 2, source: "z" },
				{ kind: "mermaid", index: 1, source: "graph LR\nC --> D" },
				{ kind: "display-math", index: 1, source: String.raw`e^{i\pi} + 1 = 0` },
			];
			for (let i = 0; i < expected.length; i++) {
				const ta = await openEdit(i);
				assert.equal(editorValue(ta), expected[i]!.source, `block ${i} prefill`);
				await setInput(ta, `${expected[i]!.source} `);
				await clickSave();
			}
			assert.deepEqual(
				calls,
				expected.map((e) => ({ target: e, next: `${e.source} ` })),
			);
		});
	});

	it("inline math saves as inline-math inside an inline wrapper — never display", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput, clickSave }) => {
			await render(<MessageResponse mode="static">{"The value $x^2$ matters."}</MessageResponse>);
			assert.equal(host.querySelector('[data-testid="md-math"]'), null, "inline math gets no display wrapper");
			assert.ok(host.querySelector(".katex[data-tex]"), "KaTeX output intact");
			const inlineWrapper = host.querySelector(".katex")!.parentElement!;
			assert.ok(inlineWrapper.className.includes("relative"), "the wrapper anchors the absolutely positioned pencil");
			assert.ok(!inlineWrapper.className.includes("inline-block"), "non-editing inline math keeps the paragraph's inline flow");
			const ta = await openEdit();
			assert.equal(editorValue(ta), "x^2");
			await setInput(ta, "y^2");
			await clickSave();
			assert.deepEqual(calls, [{
				target: { kind: "inline-math", index: 0, source: "x^2" },
				next: "y^2",
			}]);
			assert.equal(host.querySelector('[data-testid="md-math"]'), null, "saving does not convert to display math");
		});
	});
});

describe("failed math editing", () => {
	it("a broken display formula edits as display-math without shifting later display or inline indices", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput, clickSave }) => {
			const doc = "$$\n\\frac{\n$$\n\nA valid $x^2$ inline.\n\n$$\ny^2\n$$";
			await render(<MessageResponse mode="static">{doc}</MessageResponse>);
			assert.equal(host.querySelectorAll('[data-testid="md-math"]').length, 2, "both display formulas get the block wrapper");

			let ta = await openEdit(0);
			assert.equal(editorValue(ta), "\\frac{", "the failed display formula is prefilled from its stamped source");
			await setInput(ta, "\\frac{1}{2}");
			await clickSave();
			assert.deepEqual(calls[0], {
				target: { kind: "display-math", index: 0, source: "\\frac{" },
				next: "\\frac{1}{2}",
			});

			ta = await openEdit(1);
			assert.equal(editorValue(ta), "x^2");
			await setInput(ta, "y^2");
			await clickSave();
			assert.deepEqual(calls[1]?.target, { kind: "inline-math", index: 0, source: "x^2" }, "the broken display formula consumed no inline index");

			ta = await openEdit(2);
			assert.equal(editorValue(ta), "y^2");
			await setInput(ta, "z^2");
			await clickSave();
			assert.deepEqual(calls[2]?.target, { kind: "display-math", index: 1, source: "y^2" }, "the broken display formula consumed display index 0");
		});
	});

	it("a broken inline formula is editable as inline-math with its source prefilled", async () => {
		await withEditor(async ({ render, calls, openEdit, setInput, clickSave }) => {
			await render(<MessageResponse mode="static">{"Before $\\notacommand{$ after."}</MessageResponse>);
			const ta = await openEdit(0);
			assert.equal(editorValue(ta), "\\notacommand{", "the failed inline formula is prefilled from its stamped source");
			await setInput(ta, "\\unknowncommand");
			await clickSave();
			assert.deepEqual(calls, [{
				target: { kind: "inline-math", index: 0, source: "\\notacommand{" },
				next: "\\unknowncommand",
			}]);
		});
	});
});

describe("fence language case", () => {
	it("a case-variant Mermaid fence is a mermaid block and keeps the following code index at 0", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput, clickSave }) => {
			await render(<MessageResponse mode="static">{"```Mermaid\ngraph TD\nA --> B\n```\n\n```js\nconst a = 1;\n```"}</MessageResponse>);
			assert.ok(host.querySelector('[data-testid="md-mermaid"] svg.pele'), "case-variant Mermaid renders as a diagram");

			let ta = await openEdit(0);
			assert.equal(editorValue(ta), "graph TD\nA --> B");
			await setInput(ta, "graph LR\nA --> C");
			await clickSave();
			assert.deepEqual(calls[0]?.target, { kind: "mermaid", index: 0, source: "graph TD\nA --> B" });

			ta = await openEdit(1);
			assert.equal(editorValue(ta), "const a = 1;");
			await setInput(ta, "const a = 2;");
			await clickSave();
			assert.deepEqual(calls[1]?.target, { kind: "code", index: 0, source: "const a = 1;" }, "the Mermaid fence consumed no code index");
		});
	});
});

describe("mermaid error editing", () => {
	it("failed diagram shows pencil + Retry; editing it saves the fixed source", async () => {
		await withEditor(async ({ host, render, calls, openEdit, setInput, clickSave }) => {
			await render(<MessageResponse mode="static">{"```mermaid\ninvalid <diagram>\n```"}</MessageResponse>);
			assert.ok(host.querySelector('[data-streamdown="mermaid-error"]'), "error panel renders");
			assert.ok(host.textContent?.includes("Diagram failed to render"));
			assert.ok(host.textContent?.includes("Show diagram source"), "source disclosure unchanged");
			const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry");
			assert.ok(retry, "Retry still present");
			await act(async () => retry!.click());
			assert.ok(host.querySelector('[data-streamdown="mermaid-error"]'), "Retry re-attempts and panel persists");

			const ta = await openEdit();
			assert.equal(editorValue(ta), "invalid <diagram>", "prefill is the normalized chart source");
			await setInput(ta, "graph TD\nA --> B");
			await clickSave();
			assert.deepEqual(calls, [{
				target: { kind: "mermaid", index: 0, source: "invalid <diagram>" },
				next: "graph TD\nA --> B",
			}]);
			assert.equal(host.querySelector('[data-testid="md-edit-input"]'), null, "editor closes after save");
		});
	});

	it("display-only failed diagram keeps no Retry and no pencil", async () => {
		await withEditor(async ({ host, render, editButtons }) => {
			await render(<MessageResponse mode="static">{"```mermaid\ninvalid <diagram>\n```"}</MessageResponse>);
			assert.ok(host.querySelector('[data-streamdown="mermaid-error"]'), "error panel renders");
			assert.equal(editButtons().length, 0, "no pencil on display-only errors");
			assert.ok(![...host.querySelectorAll("button")].some((b) => b.textContent === "Retry"), "no Retry on display-only errors");
			assert.ok(host.querySelector("pre"), "source shown directly, as before");
		}, { displayOnly: true });
	});

	it("successful mermaid editing replaces the chart in place and cancel restores it", async () => {
		await withEditor(async ({ host, render, openEdit, clickCancel }) => {
			await render(<MessageResponse mode="static">{"```mermaid\ngraph TD\nA --> B\n```"}</MessageResponse>);
			assert.ok(host.querySelector('[data-testid="md-mermaid"] svg.pele'), "chart renders first");
			const ta = await openEdit();
			assert.equal(editorValue(ta), "graph TD\nA --> B");
			assert.equal(host.querySelector('[data-testid="md-mermaid"] svg.pele'), null, "chart swapped for the editor");
			await clickCancel();
			assert.ok(host.querySelector('[data-testid="md-mermaid"] svg.pele'), "cancel restores the chart");
		});
	});
});
