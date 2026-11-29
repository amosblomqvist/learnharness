import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DictationPage, dictationStatusLine } from "../components/settings/dictation-page.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

(globalThis as Record<string, unknown>).React = React;

test("the page names the on-device model, the language and the shortcut", () => {
	const html = renderToStaticMarkup(<InteractionLayersProvider><DictationPage /></InteractionLayersProvider>);
	assert.match(html, /Whisper Large v3 Turbo/);
	assert.match(html, /data-testid="row-dictation-language"/);
	assert.match(html, /data-testid="row-dictation-shortcut"/);
	assert.match(html, /⌘D|Ctrl\+D/);
	assert.doesNotMatch(html, /Deepgram|API key/);
});

test("status lines say what the worker is doing in plain words", () => {
	assert.equal(dictationStatusLine(null), "Checking");
	assert.equal(dictationStatusLine({ model: "m", state: "ready" }), "Ready, running on this Mac");
	assert.equal(dictationStatusLine({ model: "m", state: "idle" }), "Runs on this Mac; loads when you first dictate");
	assert.equal(dictationStatusLine({ model: "m", state: "unsupported", message: "On-device dictation needs a Mac with Apple silicon." }), "On-device dictation needs a Mac with Apple silicon.");
});
