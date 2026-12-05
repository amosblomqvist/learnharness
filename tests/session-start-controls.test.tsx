import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { CoverageRing } from "../components/extraction-coverage.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ModelControl } from "../components/model-picker.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { installModalDom } from "./modal-dom.ts";

test("session controls use server seeds at mount and refresh without downloading the transcript", async () => {
	const dom = parseHTML("<html><body><div id='app'></div></body></html>");
	Object.assign(globalThis, {
		React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
		CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
	});
	installModalDom(dom);
	const originalFetch = globalThis.fetch;
	const calls: string[] = [];
	const coverage = { totalMessages: 4, coveredCount: 2, uncoveredCount: 2, coveredTokens: 10, uncoveredTokens: 10, running: false, lastFoldedAt: null };
	globalThis.fetch = async (input) => {
		const url = String(input);
		calls.push(url);
		if (url === "/api/models") return Response.json({ models: [], providers: [], slots: {} });
		if (url === "/api/settings") return Response.json({ settings: null });
		if (url === "/api/chats/chat_fixture/settings") return Response.json({ settings: { model: { provider: "openai", id: "gpt-5.1" } } });
		if (url === "/api/chats/chat_fixture?view=coverage") return Response.json({ coverage });
		throw new Error(`Unexpected fixture request ${url}`);
	};
	const root = createRoot(document.getElementById("app")!);
	try {
		await act(async () => root.render(
			<React.StrictMode>
				<InteractionLayersProvider>
					<ModelControl chatId="chat_fixture" initial={{ models: { strong: { model: { provider: "openai", id: "gpt-5" } } } }} />
					<CoverageRing chatId="chat_fixture" initial={{ graph: { enabled: true, chunkTokens: 20 }, coverage }} />
				</InteractionLayersProvider>
			</React.StrictMode>,
		));
		assert.deepEqual(calls.filter((url) => url !== "/api/models"), []);
		assert.match(document.querySelector('[data-testid="stats-model"]')?.textContent ?? "", /gpt.?5/i);
		assert.ok(document.querySelector('[data-testid="coverage-ring"]'));

		calls.length = 0;
		await act(async () => notifySettingsSaved("models"));
		assert.ok(calls.includes("/api/chats/chat_fixture/settings"));
		assert.match(document.querySelector('[data-testid="stats-model"]')?.textContent ?? "", /5\.1/);
		await act(async () => notifySettingsSaved("graph"));
		assert.ok(calls.includes("/api/chats/chat_fixture?view=coverage"));
		assert.ok(!calls.includes("/api/chats/chat_fixture"));
	} finally {
		await act(async () => root.unmount());
		globalThis.fetch = originalFetch;
	}
});
