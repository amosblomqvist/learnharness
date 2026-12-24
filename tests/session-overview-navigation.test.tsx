import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message";
import { resolveOverviewTarget } from "../components/session-navigation";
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
});
