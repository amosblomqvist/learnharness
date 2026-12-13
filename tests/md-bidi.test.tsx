/**
/**
 * Bidi display fix (components/md-bidi.ts): text blocks, lists, quotes and
 * tables carry a direction from their first strong letter (code and math
 * skipped); code stays untouched.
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
	it("gives Hebrew blocks dir=rtl, including containers whose children all carry dir", () => {
		const root = render("# כותרת\n\nפסקה בעברית עם $x^2$ בתוכה.\n\n1. פריט ראשון\n2. פריט שני\n   - תת־פריט\n\n> ציטוט\n\n| א | ב |\n|---|---|\n| 1 | 2 |");
		for (const sel of ["h1", "p", "ol", "ul", "li", "blockquote", "table", "th"]) {
			const els = [...root.querySelectorAll(sel)];
			assert.ok(els.length > 0, sel);
			for (const el of els) assert.equal(el.getAttribute("dir"), "rtl", sel);
		}
	});

	it("keeps English blocks ltr and lets a Hebrew sentence opening with math stay rtl", () => {
		const root = render("English paragraph.\n\n- first\n- second\n\n$x^2$ זו נוסחה בתחילת משפט בעברית.");
		const ps = [...root.querySelectorAll("p")];
		assert.equal(ps[0]!.getAttribute("dir"), "ltr");
		assert.equal(root.querySelector("ul")!.getAttribute("dir"), "ltr");
		assert.equal(ps[ps.length - 1]!.getAttribute("dir"), "rtl");
	});

	it("treats a Hebrew sentence that opens with a Latin term as rtl, by word majority", () => {
		const root = render("ATP ו-NADPH מניעים את המחזור בשלב השני של התהליך.\n\nThe word שלום appears once in this English sentence.");
		const ps = [...root.querySelectorAll("p")];
		assert.equal(ps[0]!.getAttribute("dir"), "rtl");
		assert.equal(ps[1]!.getAttribute("dir"), "ltr");
	});

	it("leaves code blocks alone", () => {
		const root = render("```js\nconst a = 1;\n```\n\nטקסט `inline`");
		for (const el of root.querySelectorAll("pre, code")) assert.equal(el.getAttribute("dir"), null);
	});
});
