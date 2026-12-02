import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchField } from "../components/ui/search-field.tsx";

it("the shared search box: interface type, magnifier, props on the input, clear only with text", () => {
	const empty = renderToStaticMarkup(<SearchField value="" onChange={() => {}} onClear={() => {}} placeholder="Find a claim" data-testid="q" shortcut="find" />);
	assert.match(empty, /data-slot="search-field"/);
	assert.match(empty, /font-ui text-\[13px\]/);
	assert.match(empty, /lucide-search/);
	assert.match(empty, /<input[^>]*data-testid="q"/, "test ids land on the input");
	assert.doesNotMatch(empty, /lh-input|ring-ring/, "no reading font, no bright ring");
	assert.doesNotMatch(empty, /Clear search/, "no clear button while empty");
	assert.doesNotMatch(empty, /<kbd/, "the shortcut waits for the client (rebinds, platform)");

	const filled = renderToStaticMarkup(<SearchField value="sub" onChange={() => {}} onClear={() => {}} variant="menu" />);
	assert.match(filled, /aria-label="Clear search"/);
	assert.match(filled, /h-8 w-full/, "the menu size");
});
