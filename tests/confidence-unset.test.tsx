import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";
import { AppearanceProvider, resolveAppearance } from "../components/settings/appearance.tsx";
import { AppearanceSection } from "../components/settings/appearance-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import {
	buildAnswer,
	compactAnswerForModel,
	CONFIDENCE_STOPS,
	DEFAULT_CONFIDENCE_INDEX,
	DEFAULT_THEME,
	FACTORY_SETTINGS,
	resolveSettings,
	sanitizeUserSettings,
	type AppearanceSettings,
	type QuestionAnswerData,
	type QuestionData,
	type QuestionFormDraft,
	type QuizToolInput,
} from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";

const dom = parseHTML("<html><body></body></html>");
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
// Linkedom has no oninput property, which makes React's change plugin fall
// back to its legacy polyfill; declare it before loading react-dom/client.
(dom.document as unknown as Record<string, unknown>).oninput = null;
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});
const { createRoot } = await import("react-dom/client");

function quizData(): QuestionData {
	return {
		id: "q1",
		kind: "quiz",
		question: "Which planet is closest to the Sun?",
		mode: "single-select",
		options: [
			{ label: "Mercury", value: "mercury" },
			{ label: "Venus", value: "venus" },
		],
		correctIndices: [0],
		explanation: "Mercury orbits closest.",
		createdAt: "2026-01-01T00:00:00Z",
	};
}

test("startConfidenceUnset: default false, sanitized, parsed and resolved", () => {
	assert.equal(FACTORY_SETTINGS.appearance.startConfidenceUnset, false);
	for (const appearance of [undefined, {}, { proseFontSize: 20 }]) {
		assert.equal(resolveSettings({ version: 1, appearance }).appearance.startConfidenceUnset, false);
		assert.equal(resolveAppearance(appearance).startConfidenceUnset, false);
	}
	const on = { startConfidenceUnset: true };
	assert.deepEqual(parseAppearanceSettingsBody(on), { ok: true, settings: on });
	assert.deepEqual(parseAppearanceSettingsBody({ startConfidenceUnset: false }), { ok: true, settings: { startConfidenceUnset: false } });
	const record = sanitizeUserSettings({ version: 1, appearance: on });
	assert.deepEqual(record?.appearance, on);
	assert.equal(resolveSettings(record).appearance.startConfidenceUnset, true);
	assert.equal(resolveAppearance(on).startConfidenceUnset, true);
	for (const value of [null, "true", 0, 1]) {
		const parsed = parseAppearanceSettingsBody({ startConfidenceUnset: value });
		assert.equal(parsed.ok, false, JSON.stringify(value));
		if (!parsed.ok) assert.match(parsed.error, /startConfidenceUnset must be a boolean/);
		const dropped = sanitizeUserSettings({ version: 1, appearance: { startConfidenceUnset: value } });
		assert.deepEqual(dropped?.appearance, {});
		assert.equal(resolveSettings(dropped).appearance.startConfidenceUnset, false);
	}
});

test("unset confidence is omitted from the answer record and model payload", () => {
	const draft: QuestionFormDraft = {
		selection: { selected: new Set([0]), otherSelected: false, dontKnow: false },
		thinking: "",
		other: "",
		text: "",
		confidenceIndex: null,
	};
	assert.equal(draft.confidenceIndex, null);
	const answer = buildAnswer(quizData(), { values: ["mercury"] });
	assert.equal(answer.confidence, undefined);
	assert.equal("confidence" in answer, false);
	assert.equal("confidence" in compactAnswerForModel(answer), false);
	// A picked 50 still records and sends as a real coin flip.
	const picked = buildAnswer(quizData(), { values: ["mercury"], confidence: 50 });
	assert.equal(picked.confidence, 50);
	assert.equal(compactAnswerForModel(picked).confidence, 50);
});

function input(): QuizToolInput {
	return {
		type: "check",
		nodeId: "n1",
		question: "Pick yes",
		options: [
			{ label: "Yes", value: "yes" },
			{ label: "No", value: "no" },
		],
		correctAnswer: "yes",
		explanation: "Yes is correct.",
	};
}

async function mountDock(options: {
	appearance?: AppearanceSettings;
	initialDraft?: QuestionFormDraft;
	onSubmit?: (answer: QuestionAnswerData) => void;
} = {}) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const answers: QuestionAnswerData[] = [];
	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<AppearanceProvider initialAppearance={options.appearance} initialTheme={DEFAULT_THEME}>
					<QuestionDock
						toolName="quiz"
						toolCallId="q1"
						input={input()}
						expanded
						onExpand={() => {}}
						onSubmit={(answer) => {
							answers.push(answer);
							options.onSubmit?.(answer);
						}}
						initialDraft={options.initialDraft}
						dictationClaim={false}
					/>
				</AppearanceProvider>
			</InteractionLayersProvider>,
		);
	});
	return {
		host,
		answers,
		cleanup: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

const confidenceValue = (host: HTMLElement) =>
	host.querySelector('[data-testid="confidence-value"]')?.textContent;
const confidenceSlider = (host: HTMLElement) =>
	host.querySelector<HTMLInputElement>('[data-testid="confidence-slider"]')!;
const submitButton = (host: HTMLElement) =>
	[...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Submit answer"))!;
const hint = (host: HTMLElement) => host.querySelector('[data-testid="confidence-hint"]');
const pickOption = async (host: HTMLElement, label: string) => {
	await act(async () => {
		[...host.querySelectorAll<HTMLElement>('[role="radio"]')]
			.find((row) => row.textContent?.includes(label))!
			.click();
	});
};
const submit = async (host: HTMLElement) => {
	await act(async () => {
		host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
	});
};
const press = async (key: string) => {
	await act(async () => {
		const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, {
			key,
			code: key,
			target: document.body,
			altKey: false,
			metaKey: false,
			ctrlKey: false,
			shiftKey: false,
			isComposing: false,
			repeat: false,
		});
		document.body.dispatchEvent(event);
	});
};
const slideTo = async (host: HTMLElement, value: number) => {
	await act(async () => {
		const slider = confidenceSlider(host);
		const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
		if (setValue) setValue.call(slider, String(value));
		else slider.value = String(value);
		slider.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		slider.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
};

test("setting on: starts unset, blocks submit until a stop is picked, hint disappears", async () => {
	const f = await mountDock({ appearance: { startConfidenceUnset: true } });
	try {
		assert.equal(confidenceValue(f.host), "—");
		assert.equal(confidenceSlider(f.host).getAttribute("aria-valuetext"), "Not set");
		assert.equal(hint(f.host)?.textContent, "Pick a confidence");
		await pickOption(f.host, "Yes");
		assert.equal(submitButton(f.host).disabled, true);
		await submit(f.host);
		assert.equal(f.answers.length, 0);
		await slideTo(f.host, 90);
		assert.equal(confidenceValue(f.host), "90%");
		assert.equal(confidenceSlider(f.host).getAttribute("aria-valuetext"), "90 percent");
		assert.equal(hint(f.host), null);
		assert.equal(submitButton(f.host).disabled, false);
		await submit(f.host);
		assert.equal(f.answers.length, 1);
		assert.equal(f.answers[0]?.confidence, 90);
	} finally {
		await f.cleanup();
	}
});

test("setting on: keyboard ←/→ picks the default stop first, then cycles", async () => {
	const f = await mountDock({ appearance: { startConfidenceUnset: true } });
	try {
		await pickOption(f.host, "Yes");
		assert.equal(submitButton(f.host).disabled, true);
		await press("ArrowRight");
		assert.equal(confidenceValue(f.host), "50%");
		assert.equal(f.answers.length, 0);
		await press("ArrowRight");
		assert.equal(confidenceValue(f.host), "70%");
		await press("ArrowLeft");
		assert.equal(confidenceValue(f.host), "50%");
		await press("ArrowLeft");
		assert.equal(confidenceValue(f.host), "30%");
		assert.equal(hint(f.host), null);
		assert.equal(submitButton(f.host).disabled, false);
		await submit(f.host);
		assert.equal(f.answers.at(-1)?.confidence, 30);
	} finally {
		await f.cleanup();
	}
});

test("setting on: keyboard ArrowLeft from unset also picks the default stop first", async () => {
	const f = await mountDock({ appearance: { startConfidenceUnset: true } });
	try {
		await press("ArrowLeft");
		assert.equal(confidenceValue(f.host), "50%");
		await press("ArrowLeft");
		assert.equal(confidenceValue(f.host), "30%");
	} finally {
		await f.cleanup();
	}
});

test("setting on: I don't know submits without confidence and hides the hint", async () => {
	const f = await mountDock({ appearance: { startConfidenceUnset: true } });
	try {
		await act(async () => {
			[...f.host.querySelectorAll("button")]
				.find((button) => button.textContent?.includes("I don't know"))!
				.click();
		});
		assert.equal(hint(f.host), null);
		assert.equal(confidenceValue(f.host), "—");
		assert.equal(submitButton(f.host).disabled, false);
		await submit(f.host);
		assert.equal(f.answers.length, 1);
		assert.equal(f.answers[0]?.dontKnow, true);
		assert.equal("confidence" in (f.answers[0] ?? {}), false);
	} finally {
		await f.cleanup();
	}
});

test("setting off (default): slider presets 50, no hint, submits 50", async () => {
	const f = await mountDock();
	try {
		assert.equal(confidenceValue(f.host), "50%");
		assert.equal(confidenceSlider(f.host).getAttribute("aria-valuetext"), "50 percent");
		assert.equal(confidenceSlider(f.host).value, String(CONFIDENCE_STOPS[DEFAULT_CONFIDENCE_INDEX]));
		assert.equal(hint(f.host), null);
		await pickOption(f.host, "Yes");
		assert.equal(submitButton(f.host).disabled, false);
		await submit(f.host);
		assert.equal(f.answers.at(-1)?.confidence, 50);
	} finally {
		await f.cleanup();
	}
});

test("setting on: a saved draft confidence restores; a null draft stays unset", async () => {
	const restored = await mountDock({
		appearance: { startConfidenceUnset: true },
		initialDraft: {
			selection: { selected: new Set([0]), otherSelected: false, dontKnow: false },
			thinking: "",
			other: "",
			text: "",
			confidenceIndex: 4,
		},
	});
	try {
		assert.equal(confidenceValue(restored.host), "90%");
		assert.equal(hint(restored.host), null);
		assert.equal(submitButton(restored.host).disabled, false);
		await submit(restored.host);
		assert.equal(restored.answers.at(-1)?.confidence, 90);
	} finally {
		await restored.cleanup();
	}
	const unset = await mountDock({
		appearance: { startConfidenceUnset: true },
		initialDraft: {
			selection: { selected: new Set([0]), otherSelected: false, dontKnow: false },
			thinking: "",
			other: "",
			text: "",
			confidenceIndex: null,
		},
	});
	try {
		assert.equal(confidenceValue(unset.host), "—");
		assert.equal(submitButton(unset.host).disabled, true);
	} finally {
		await unset.cleanup();
	}
});

test("AppearanceSection: Start confidence unset toggle renders off by default and writes the setting", async () => {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const writes: AppearanceSettings[] = [];
	function Panel() {
		return <AppearanceSection appearance={undefined} onSectionChange={(next) => { writes.push(next); return true; }} />;
	}
	const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Start confidence unset"]')!;
	try {
		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
						<Panel />
					</AppearanceProvider>
				</InteractionLayersProvider>,
			);
		});
		assert.ok(host.querySelector('[data-testid="row-start-confidence-unset"]'));
		assert.equal(toggle().getAttribute("aria-checked"), "false");
		assert.match(host.textContent ?? "", /Quiz answers require picking a confidence/);
		await act(async () => toggle().click());
		assert.deepEqual(writes.at(-1), { startConfidenceUnset: true });
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});
