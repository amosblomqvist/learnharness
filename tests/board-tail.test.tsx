/**
 * The end of the board's document (owner, 2026-11-29): the history, then one
 * empty column of breathing room, then the question's column, then the plan as
 * one picture. The order of the blocks IS the order of the columns — the CSS
 * gives each block a column of its own — so the order is what this proves.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { BoardTail } = await import("../components/board-tail.tsx");

const question = <div data-testid="board-question-column">question</div>;
const plan = <div data-testid="board-plan">plan</div>;

/** The test ids in document order. */
function order(html: string): string[] {
	return [...html.matchAll(/data-testid="([^"]+)"/g)].map(match => match[1]!);
}

describe("the end of the board's document", () => {
	it("history, breathing room, question, plan — in that order", () => {
		const html = renderToStaticMarkup(
			<BoardTail question={question} plan={plan}>
				<p data-testid="history-tail">history</p>
			</BoardTail>,
		);
		assert.deepEqual(order(html), [
			"history-tail",
			"board-blank-column",
			"board-question-column",
			"board-plan-column",
			"board-plan",
		]);
	});

	it("no plan: the question keeps its column and nothing is added beside it", () => {
		const html = renderToStaticMarkup(<BoardTail question={question} />);
		assert.deepEqual(order(html), ["board-question-column"]);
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

	it("the breathing column is silent: no text, hidden from the reader", () => {
		const html = renderToStaticMarkup(<BoardTail question={question} plan={plan} />);
		assert.match(html, /<div data-testid="board-blank-column" aria-hidden="true"><\/div>/);
	});
});
