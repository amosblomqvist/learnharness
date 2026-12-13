/**
 * Bidi display fix (components/md-bidi.ts): text blocks carry dir="auto" so
 * Hebrew paragraphs/list items/headings take their own direction; code stays
 * untouched.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message.tsx";

function render(md: string) {
	const html = renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
	return parseHTML(`<div id="r">${html}</div>`).document.getElementById("r")!;
}

describe("rehypeBidi", () => {
	it("marks paragraphs, lists, items and headings dir=auto", () => {
		const root = render("# כותרת\n\nפסקה בעברית עם $x^2$ בתוכה.\n\n1. פריט ראשון\n2. second item\n\n- נקודה");
		for (const sel of ["h1", "p", "ol", "ul", "li"]) {
			const els = [...root.querySelectorAll(sel)];
			assert.ok(els.length > 0, sel);
			for (const el of els) assert.equal(el.getAttribute("dir"), "auto", sel);
		}
	});

	it("leaves code blocks alone", () => {
		const root = render("```js\nconst a = 1;\n```\n\nטקסט `inline`");
		for (const el of root.querySelectorAll("pre, code")) assert.equal(el.getAttribute("dir"), null);
	});
});
