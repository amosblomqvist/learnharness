/** RU client-path render guard (i18n wave, graph-view increment). The
 *  component seam (useT) resolves through next-intl's NextIntlClientProvider
 *  in the real app; the no-provider fallback (translateEn) is pinned
 *  elsewhere (graph-view-i18n.test.ts). THIS file pins the OTHER half: under
 *  a ru provider the graph view's chrome renders RUSSIAN, including the
 *  cost panel's plural unpriced forms and the abbreviated token suffixes.
 *
 *  The provider carries a timeZone prop so use-intl does not log its
 *  one-time ENVIRONMENT_FALLBACK warning (no global default configured) —
 *  the app's provider sets none, the warning is benign, but a quiet test
 *  output is a better drift signal. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { NextIntlClientProvider } from "next-intl";
import ru from "../messages/ru.json";
import { GraphEmptyState, GraphCostControl } from "../components/graph-view.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { graphCostSummary as foldGraphCostSummary, type CostSummaryInput } from "../src/core/cost-summary.ts";
const graphCostSummary = (input: CostSummaryInput) => foldGraphCostSummary(input, () => null);

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true, localStorage: { getItem: () => null, setItem() {} } });

let root: Root | undefined, host: HTMLDivElement | undefined;
async function mountRu(children: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(
		<NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
			<InteractionLayersProvider>{children}</InteractionLayersProvider>
		</NextIntlClientProvider>
	));
}

test("graph-view empty state renders RU under the ru provider", async () => {
	await mountRu(<GraphEmptyState />);
	const text = document.body.textContent ?? "";
	assert.ok(text.includes("\u0413\u0440\u0430\u0444 \u0437\u043d\u0430\u043d\u0438\u0439"), "heading 'Граф знаний'");
	assert.ok(text.includes("\u041d\u0430\u0447\u043d\u0438\u0442\u0435"), "'Начните сессию...'");
	assert.ok(!text.includes("Knowledge graph"), "the EN heading is gone under the ru provider");
});

test("graph-view cost panel renders RU unpriced tokens under the ru provider", async () => {
	const step = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 };
	const unknown = { model: "unknown:missing", steps: [step] };
	const costs = graphCostSummary({ chats: [{ title: "Scratch", extractions: [{ startedAt: 1, at: "2026-10-24T00:00:00Z", durationMs: 1, stages: { extractor: unknown, auditor: unknown } }] }], sources: [] });
	await mountRu(<GraphCostControl costs={costs} />);
	await act(async () => { document.querySelector("button")!.click(); });
	const text = document.body.textContent ?? "";
	assert.ok(text.includes("\u043d\u0435\u0443\u0447\u0442\u0451\u043d\u043d"), "RU 'неучтённый'");
	assert.ok(text.includes("\u0432\u0445."), "RU token suffix 'вх.'");
	assert.ok(text.includes("\u0432\u044b\u0445."), "RU token suffix 'вых.'");
});