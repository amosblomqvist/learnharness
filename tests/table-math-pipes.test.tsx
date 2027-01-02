/** GFM tables must not split math at TeX pipes: the bra-ket pipes inside
 * `$…$` in a table row used to break the row into phantom cells and leave
 * the dollars unpaired, so the formula rendered as raw text. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { escapeMathPipesForTables } from "../src/core/index.ts";

function render(text: string) {
	return parseHTML(`<html><body>${renderToStaticMarkup(<MessageResponse>{text}</MessageResponse>)}</body></html>`).document;
}
const annotations = (doc: Document) => [...doc.querySelectorAll(".katex[data-tex]")].map(node => node.getAttribute("data-tex"));

it("math pipes inside a table row no longer split the cells", () => {
	const table = [
		"| Cas | Formule | Lecture |",
		"|---|---|---|",
		"| état pur | $P(a) = \\langle a|\\psi\\rangle\\langle\\psi|a\\rangle$ | braket |",
	].join("\n");
	const doc = render(table);
	const tableNode = doc.querySelector("table");
	assert.ok(tableNode, "the row still parses as a table");
	assert.equal(tableNode.querySelectorAll("tbody tr").length, 1, "one body row, not phantom columns");
	assert.equal(tableNode.querySelectorAll("td").length, 3, "three cells");
	const annotationsList = annotations(doc);
	assert.equal(annotationsList.length, 1, "the formula tokenizes as math");
	// KaTeX eats the space after a command name when reading data-tex back,
	// so \vert a comes back as \verta.
	assert.equal(annotationsList[0], "P(a) = \\langle a\\vert\\psi\\rangle\\langle\\psi\\verta\\rangle");
	assert.equal(doc.querySelectorAll(".katex-error").length, 0);
});

it("math outside tables keeps its bare pipes untouched", () => {
	const doc = render(String.raw`$P(a) = \langle a|\psi\rangle$`);
	assert.deepEqual(annotations(doc), [String.raw`P(a) = \langle a|\psi\rangle`]);
});

it("pipes inside array column specs in table math are left alone", () => {
	const transformed = escapeMathPipesForTables([
		"| Cas | Formule |",
		"|---|---|",
		"| matrice | $\\begin{array}{|c|c|} a & b \\end{array}$ |",
	].join("\n"));
	assert.ok(transformed.includes(String.raw`\begin{array}{|c|c|}`), "column-spec pipes survive");
});

it("double-bar pipes in table math are not rewritten", () => {
	const transformed = escapeMathPipesForTables([
		"| Cas | Formule |",
		"|---|---|",
		"| norme | $\\|v\\|$ |",
	].join("\n"));
	assert.ok(transformed.includes(String.raw`\|v\|`), "escaped pipes survive");
});
