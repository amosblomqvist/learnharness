import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QuestionOptionRow } from "../components/question-option-presentation.tsx";
import { MarkdownCode, MarkdownTable, MathDisplay } from "../components/md-blocks.tsx";

const buttons = (html: string) => (html.match(/<button[\s>]/g) ?? []).length;
const inOption = (child: React.ReactNode) => renderToStaticMarkup(
	<QuestionOptionRow multiple={false} selected={false}>{child}</QuestionOptionRow>,
);

const codeBlock = () => <MarkdownCode className="language-bash" {...{ "data-block": "" }}>{"set -euo pipefail\n"}</MarkdownCode>;
const table = () => <MarkdownTable><thead><tr><th>Signal</th></tr></thead><tbody><tr><td>SIGTERM</td></tr></tbody></MarkdownTable>;
const math = () => <MathDisplay className="katex-display"><span className="katex">x^2</span></MathDisplay>;

test("a quiz option with a code block renders no nested button", () => {
	const html = inOption(codeBlock());
	assert.equal(buttons(html), 1, html);
	assert.match(html, /set -euo pipefail/);
});

test("a quiz option with a table renders no nested button", () => {
	const html = inOption(table());
	assert.equal(buttons(html), 1, html);
	assert.match(html, /SIGTERM/);
});

test("a quiz option with display math renders no nested button", () => {
	const html = inOption(math());
	assert.equal(buttons(html), 1, html);
});

test("the same blocks outside an option keep their copy buttons", () => {
	assert.match(renderToStaticMarkup(codeBlock()), /aria-label="Copy code"/);
	assert.match(renderToStaticMarkup(table()), /aria-label="Copy table"/);
	assert.match(renderToStaticMarkup(math()), /aria-label="Copy equation source"/);
});
