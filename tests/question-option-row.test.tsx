import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownCode, MarkdownTable, MathDisplay } from "../components/md-blocks.tsx";
import { QuestionOptionRow } from "../components/question-option-presentation.tsx";

(globalThis as { React?: typeof React }).React = React;

const count = (html: string, tag: string) => html.match(new RegExp(`<${tag}[\\s>]`, "g"))?.length ?? 0;

const codeBlock = () => <MarkdownCode {...{ "data-block": "" }} className="language-bash">{"echo hello-option\n"}</MarkdownCode>;
const table = () => <MarkdownTable><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></MarkdownTable>;
const math = () => <MathDisplay className="katex-display"><span className="katex">x^2</span></MathDisplay>;

const inRow = (child: React.ReactNode) => renderToStaticMarkup(
	<QuestionOptionRow multiple={false} selected={false}>{child}</QuestionOptionRow>,
);

test("a block code fence in an option row renders no nested button", () => {
	const html = inRow(codeBlock());
	assert.equal(count(html, "button"), 1, html);
	assert.ok(html.includes("hello-option"), html);
	assert.ok(!html.includes('aria-label="Copy code"'), html);
});

test("a table in an option row renders no nested button", () => {
	const html = inRow(table());
	assert.equal(count(html, "button"), 1, html);
	assert.ok(!html.includes('aria-label="Copy table"'), html);
});

test("display math in an option row renders no nested button", () => {
	const html = inRow(math());
	assert.equal(count(html, "button"), 1, html);
	assert.ok(!html.includes('aria-label="Copy equation source"'), html);
});

test("outside an option row the same blocks keep their copy buttons", () => {
	assert.ok(renderToStaticMarkup(codeBlock()).includes('aria-label="Copy code"'));
	assert.ok(renderToStaticMarkup(table()).includes('aria-label="Copy table"'));
	assert.ok(renderToStaticMarkup(math()).includes('aria-label="Copy equation source"'));
});
