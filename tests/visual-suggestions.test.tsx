import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { visualSuggestions } from "../src/core/visual-suggestions.ts";
import { TutorVisualSuggestions } from "../components/tutor-visual-suggestions.tsx";

const tag = "<visualize>Show how a shear preserves area.</visualize>";
test("only standalone tutor tags outside code, comments, and HTML containers are suggestions", () => {
 assert.equal(visualSuggestions("An explanation.\n\n" + tag)[0]?.text, "Show how a shear preserves area.");
 for (const text of ["`"+tag+"`", "```xml\n"+tag+"\n```", "~~~\n"+tag+"\n~~~", "    "+tag, "prefix "+tag, "<!--\n"+tag+"\n-->", "<div>\n"+tag+"\n</div>", "> "+tag, "<visualize></visualize>"]) assert.deepEqual(visualSuggestions(text), [], text);
});
test("unfinished streamed tags have no active request", () => {
 assert.equal(visualSuggestions("An explanation.\n\n<visualize>Show a grid", true)[0]?.pending, true);
 assert.deepEqual(visualSuggestions("```\n<visualize>Show a grid", true), []);
});
test("rendering a suggestion never invokes generation; only settled prose shows its button", () => {
 let calls = 0;
 const render = (streaming: boolean, settled: boolean) => renderToStaticMarkup(<TutorVisualSuggestions text={"Area stays constant.\n\n"+tag} streaming={streaming} settled={settled} messageId="m" onVisualize={() => { calls++; }} isBusy={() => false} />);
 const html = render(false, true);
 assert.match(html, /Visualize:/); assert.match(html, /data-visual-suggestion/);
 assert.doesNotMatch(html, /&lt;visualize&gt;/);
 assert.doesNotMatch(render(true, false), /<button/);
 assert.doesNotMatch(render(false, false), /<button/);
 assert.equal(calls, 0);
});
