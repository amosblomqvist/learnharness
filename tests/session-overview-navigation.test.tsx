import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message";
import { resolveOverviewTarget, revealOverviewTarget } from "../components/session-navigation";
import { readOverviewText } from "../components/session-overview-text";

describe("overview jumps", () => {
	for (const mode of ["static", "streaming"] as const) {
		it(`resolves duplicate heading labels inside the exact ${mode} passage`, () => {
			const md = "## Same\n\n> ## Quoted\n\n## Same";
			const html = renderToStaticMarkup(<div data-scope="">
				<div data-session-overview-entry="other"><div className="lh-source-passage"><MessageResponse>{md}</MessageResponse></div></div>
				<div data-session-overview-entry="source"><div className="lh-source-passage"><MessageResponse mode={mode}>{md}</MessageResponse></div></div>
			</div>);
			const { document } = parseHTML(html);
			const scope = document.querySelector<HTMLElement>("[data-scope]")!;
			const row = scope.querySelector('[data-session-overview-entry="source"]')!;
			const target = resolveOverviewTarget(scope, { id: "source", heading: readOverviewText(md).headings[1]! });
			assert.equal(target, row.querySelectorAll("h2")[2]);
		});
	}

	it("falls back only to the same entry if its heading is not painted", () => {
		const { document } = parseHTML('<div id="session"><div data-session-overview-entry="card"></div></div><div data-session-overview-entry="other"></div>');
		const scope = document.getElementById("session")!;
		assert.equal(resolveOverviewTarget(scope, { id: "card", heading: { index: 0, depth: 2 } }), scope.firstElementChild);
		assert.equal(resolveOverviewTarget(scope, { id: "other" }), null);
	});

	it("mounts the exact offscreen row before resolving a repeated heading or a pending question anchor", async () => {
		const { document } = parseHTML('<main><div data-session-overview-entry="other"><div class="lh-source-passage"><div class="lh-prose"><h2>Same</h2></div></div></div></main>');
		const scope = document.querySelector("main")! as unknown as HTMLElement;
		const requested: number[] = [];
		const rows = new Map([["source", 18], ["question", 20]]);
		const virtual = { revealRow: async (index: number) => {
			requested.push(index);
			const row = document.createElement("div");
			if (index === 18) row.innerHTML = '<div data-session-overview-entry="source"><div class="lh-source-passage"><div class="lh-prose"><h2>Same</h2></div></div></div>';
			if (index === 20) row.innerHTML = '<span data-session-overview-entry="question" data-transcript-anchor=""></span>';
			scope.append(row as unknown as HTMLElement);
			return row as unknown as HTMLElement;
		} };
		const heading = await revealOverviewTarget(scope, { id: "source", heading: { index: 0, depth: 2 } }, rows, virtual);
		assert.equal(heading, scope.querySelector('[data-session-overview-entry="source"] h2'));
		const question = await revealOverviewTarget(scope, { id: "question" }, rows, virtual);
		assert.equal(question, scope.querySelector('[data-session-overview-entry="question"]'));
		assert.equal(await revealOverviewTarget(scope, { id: "missing" }, rows, virtual), null);
		assert.deepEqual(requested, [18, 20]);
	});
});
