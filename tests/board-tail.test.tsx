/**
 * The end of the board's document (owner, 2026-11-29): the history, then one
 * empty column of breathing room for the dock, then the plan as one picture.
 * The order of the blocks IS the order of the columns — the CSS gives each
 * block a column of its own — so the order is what this proves.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { BoardTail } = await import("../components/board-tail.tsx");

// The dock's column, exactly as chat.tsx builds it: a blank block of column
// height inside the column element, so the column always renders.
const question = (
	<div data-testid="board-blank-column" aria-hidden="true">
		<div data-testid="board-end-column" aria-hidden="true" style={{ height: "calc(100cqh - 2rem)" }} />
	</div>
);
const plan = <div data-testid="board-plan">plan</div>;

/** The test ids in document order. */
function order(html: string): string[] {
	return [...html.matchAll(/data-testid="([^"]+)"/g)].map(match => match[1]!);
}

describe("the end of the board's document", () => {
	it("history, breathing room, the plan's column — in that order", () => {
		const html = renderToStaticMarkup(
			<BoardTail question={question} plan={plan}>
				<p data-testid="history-tail">history</p>
			</BoardTail>,
		);
		assert.deepEqual(order(html), [
			"history-tail",
			"board-blank-column",
			"board-end-column",
			"board-plan-column",
			"board-plan",
		]);
	});

	it("no plan: the dock keeps its room and nothing is added beside it", () => {
		const html = renderToStaticMarkup(<BoardTail question={question} />);
		assert.deepEqual(order(html), ["board-blank-column", "board-end-column"]);
	});

	it("no question: the document ends at the history, plan or not", () => {
		const html = renderToStaticMarkup(
			<BoardTail plan={plan}>
				<p data-testid="history-tail">history</p>
			</BoardTail>,
		);
		// A plan with no question to sit beside is not a column of the document.
		assert.deepEqual(order(html), ["history-tail"]);
	});

	it("one column of gap, silent, holding a full-height block", () => {
		const html = renderToStaticMarkup(<BoardTail question={question} plan={plan} />);
		// The gap column carries a block of column height so the column is
		// really taken (an empty div on its own does not render one).
		assert.equal(html.match(/data-testid="board-blank-column"/g)?.length, 1);
		assert.equal(html.match(/data-testid="board-end-column"/g)?.length, 1);
	});
});
