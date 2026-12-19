import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { DEFAULT_THEME, FACTORY_SETTINGS, resolveSettings, sanitizeUserSettings, type AppearanceSettings, type QuestionAnswerData } from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";
import { AppearanceProvider, resolveAppearance } from "../components/settings/appearance.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { sessionFindRanges } from "../components/session-find-dom.ts";
import { AnsweredCard } from "../components/answered-card.tsx";
import { ThinkingBlock } from "../components/thinking-block.tsx";

(globalThis as Record<string, unknown>).React = React;

const FACTORY = { userThinking: true, why: false, agentThinking: false, answer: false };

it("factory: your thinking expanded and the other disclosures collapsed, on both resolution paths", () => {
	assert.deepEqual(FACTORY_SETTINGS.appearance.expandByDefault, FACTORY);
	for (const appearance of [undefined, {}, { proseFontSize: 20 }, { expandByDefault: {} }]) {
		assert.deepEqual(resolveSettings({ version: 1, appearance }).appearance.expandByDefault, FACTORY);
		assert.deepEqual(resolveAppearance(appearance).expandByDefault, FACTORY);
	}
	assert.deepEqual(resolveSettings(null).appearance.expandByDefault, FACTORY);
});

it("each stored kind overrides only itself", () => {
	const appearance = { expandByDefault: { why: true } };
	const expected = { ...FACTORY, why: true };
	assert.deepEqual(resolveSettings({ version: 1, appearance }).appearance.expandByDefault, expected);
	assert.deepEqual(resolveAppearance(appearance).expandByDefault, expected);
	const all = { userThinking: false, why: true, agentThinking: true, answer: true };
	assert.deepEqual(resolveSettings({ version: 1, appearance: { expandByDefault: all } }).appearance.expandByDefault, all);
	for (const answer of [true, false]) {
		const appearance = { expandByDefault: { answer } };
		assert.deepEqual(resolveSettings({ version: 1, appearance }).appearance.expandByDefault, { ...FACTORY, answer });
		assert.deepEqual(resolveAppearance(appearance).expandByDefault, { ...FACTORY, answer });
	}
});

it("the sanitizer keeps known kinds with boolean values and drops everything else", () => {
	const record = sanitizeUserSettings({
		version: 1,
		appearance: { proseFontSize: 20, expandByDefault: { why: true, agentThinking: "yes", userThinking: null, planThinking: true, answer: true } },
	});
	assert.deepEqual(record?.appearance, { proseFontSize: 20, expandByDefault: { why: true, answer: true } });
	assert.deepEqual(resolveSettings(record).appearance.expandByDefault, { ...FACTORY, why: true, answer: true });
	assert.deepEqual(sanitizeUserSettings({ version: 1, appearance: { expandByDefault: { answer: false } } })?.appearance,
		{ expandByDefault: { answer: false } });
	for (const expandByDefault of [null, true, "why", ["why"]]) {
		const dropped = sanitizeUserSettings({ version: 1, appearance: { proseFontSize: 20, expandByDefault } });
		assert.deepEqual(dropped?.appearance, { proseFontSize: 20 }, JSON.stringify(expandByDefault));
	}
	for (const answer of ["true", 0, null]) {
		const dropped = sanitizeUserSettings({ version: 1, appearance: { expandByDefault: { answer, why: true } } });
		assert.deepEqual(dropped?.appearance?.expandByDefault, { why: true }, JSON.stringify(answer));
	}
});

it("the appearance PUT accepts per-kind booleans and rejects unknown kinds and non-booleans", () => {
	for (const answer of [true, false]) {
		const body = { fontFamily: "Georgia", expandByDefault: { userThinking: false, why: true, agentThinking: true, answer } };
		const parsed = parseAppearanceSettingsBody(body);
		assert.ok(parsed.ok);
		assert.deepEqual(parsed.settings, body);
	}
	for (const expandByDefault of [null, true, [], { planThinking: true }, { why: "true" }, { why: null }, { answer: "true" }, { answer: 0 }, { answer: null }]) {
		assert.equal(parseAppearanceSettingsBody({ expandByDefault }).ok, false, JSON.stringify(expandByDefault));
	}
});

it("Start expanded: four switches that write the appearance section and apply live to mounted blocks", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const writes: AppearanceSettings[] = [];
	let storedAppearance: AppearanceSettings = { proseFontSize: 20 };
	let acknowledge!: () => void;
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (init?.method === "PUT") {
				const next = JSON.parse(String(init.body)) as AppearanceSettings;
				writes.push(next);
				if (writes.length === 1) await new Promise<void>(resolve => { acknowledge = resolve; });
				storedAppearance = next;
				return Response.json({ settings: { version: 1, appearance: storedAppearance } });
			}
			if (url === "/api/settings") return Response.json({ settings: { version: 1, appearance: storedAppearance } });
			return Response.json({ themes: [DEFAULT_THEME] });
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const answer = {
		kind: "quiz", questionText: "Which planet is closest to the Sun?",
		options: [{ index: 0, label: "Mercury" }], answers: [{ index: 0, label: "Mercury", value: "Mercury" }],
		correct: true, explanation: "Innermost orbit.", dontKnow: false, answeredAt: "2026-11-16T00:00:00.000Z",
	} as QuestionAnswerData;
	const toggle = (label: string) => document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!;
	const rowLabels = () => [...document.querySelectorAll('[data-testid^="row-expand-"]')].map(row => row.querySelector("span span")?.textContent);
	const labels = ["Your thinking", "Why explanations", "Agent thinking", "The Answer"];
	const answerCards = ["First solution.", "Second solution."].map(committed => ({
		kind: "explain", questionText: "Explain the gradient.", answers: [],
		committed, dontKnow: false, answeredAt: "2026-11-16T00:00:00.000Z",
	} satisfies QuestionAnswerData));
	const openAnswers = () => [...document.querySelectorAll('[data-testid="answered-card"] details')].map(details => details.hasAttribute("open"));
	const mountApp = (key: string) => act(async () => root.render(
		<InteractionLayersProvider key={key}><AppearanceProvider initialAppearance={storedAppearance} initialTheme={DEFAULT_THEME}>
			<SettingsDialogBody initialSection="appearance" onClose={() => {}} /><ThinkingBlock testId="thinking" text="my thought" /><AnsweredCard answer={answer} />
			<section data-session-find-root="">{answerCards.map(card => <AnsweredCard key={card.committed} answer={card} />)}</section>
		</AppearanceProvider></InteractionLayersProvider>,
	));
	try {
		await mountApp("first-load");
		assert.ok(document.body.textContent?.includes("Start expanded"));
		assert.deepEqual(rowLabels(), labels);
		assert.deepEqual(labels.map(label => toggle(label).getAttribute("aria-checked")), ["true", "false", "false", "false"]);
		assert.deepEqual(openAnswers(), [false, false]);
		assert.equal(sessionFindRanges(document.body, "First solution.").length, 0);
		assert.ok(!document.body.textContent?.includes("Innermost orbit."));

		await act(async () => toggle("Why explanations").click());
		assert.deepEqual(writes.at(-1), { proseFontSize: 20, expandByDefault: { why: true } });
		await act(async () => toggle("Your thinking").click());
		assert.equal(writes.length, 1, "the second click waits for the first acknowledgement");
		await act(async () => acknowledge());
		assert.equal(writes.length, 2);
		assert.equal(toggle("Why explanations").getAttribute("aria-checked"), "true");
		assert.deepEqual(writes.at(-1), { proseFontSize: 20, expandByDefault: { why: true, userThinking: false } });
		assert.equal(document.querySelector('[data-testid="thinking-trigger"]')?.getAttribute("aria-expanded"), "false", "the mounted row collapses live");
		assert.ok(document.body.textContent?.includes("Innermost orbit."), "the other kind is untouched");

		await act(async () => toggle("The Answer").click());
		assert.deepEqual(writes.at(-1), { proseFontSize: 20, expandByDefault: { why: true, userThinking: false, answer: true } });
		assert.equal(toggle("The Answer").getAttribute("aria-checked"), "true");
		assert.deepEqual(openAnswers(), [true, true]);
		assert.equal(sessionFindRanges(document.body, "First solution.").length, 1);

		await mountApp("saved-expanded");
		assert.equal(toggle("The Answer").getAttribute("aria-checked"), "true");
		assert.deepEqual(openAnswers(), [true, true]);

		await act(async () => toggle("The Answer").click());
		assert.deepEqual(writes.at(-1), { proseFontSize: 20, expandByDefault: { why: true, userThinking: false, answer: false } });
		assert.equal(toggle("The Answer").getAttribute("aria-checked"), "false");
		assert.deepEqual(openAnswers(), [false, false]);

		assert.equal(sessionFindRanges(document.body, "First solution.").length, 0);
		await mountApp("saved-collapsed");
		assert.equal(toggle("The Answer").getAttribute("aria-checked"), "false");
		assert.deepEqual(openAnswers(), [false, false]);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
});
