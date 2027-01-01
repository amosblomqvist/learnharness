import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { AppLanguageSetting, LanguageOption } from "../src/core/index.ts";
import { chooseDropdown, dropdownMenu } from "./helpers/dropdown.ts";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
	React,
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLButtonElement: dom.window.HTMLButtonElement,
	Event: dom.window.Event,
	MouseEvent: dom.window.MouseEvent,
	KeyboardEvent: dom.window.KeyboardEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});
installModalDom(dom);

const { createRoot } = await import("react-dom/client");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { I18nProvider } = await import("../components/i18n.tsx");
const { LanguageSettings } = await import("../components/settings/language-settings.tsx");

const fakeRouter = {
	back() {},
	forward() {},
	refresh() {},
	push() {},
	replace() {},
	prefetch() {},
} as unknown as React.ContextType<typeof AppRouterContext>;

interface PickerInput {
	language: AppLanguageSetting;
	languageOptions: LanguageOption[] | null;
	onLanguageChange: (next: AppLanguageSetting) => void;
}

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = null;
	host = null;
});

async function mountPicker(input: PickerInput): Promise<HTMLElement> {
	const picker = (
		<LanguageSettings language={input.language} onLanguageChange={input.onLanguageChange} />
	);
	const tree =
		input.languageOptions === null ? (
			picker
		) : (
			<AppRouterContext.Provider value={fakeRouter}>
				<I18nProvider languageId="en" messages={null} languageOptions={input.languageOptions}>
					{picker}
				</I18nProvider>
			</AppRouterContext.Provider>
		);
	const mounted = dom.document.createElement("div");
	dom.document.body.appendChild(mounted);
	host = mounted;
	root = createRoot(mounted);
	await act(async () => root?.render(<InteractionLayersProvider>{tree}</InteractionLayersProvider>));

	return mounted;
}

function mountPickerWithoutProvider(language: AppLanguageSetting): Promise<HTMLElement> {
	return mountPicker({ language, languageOptions: null, onLanguageChange: () => {} });
}

function mountPickerWithSpanish(coverage: number): Promise<HTMLElement> {
	const languageOptions = [
		{ id: "en", label: "English", coverage: 1 },
		{ id: "es", label: "Español", coverage },
	];

	return mountPicker({ language: "system", languageOptions, onLanguageChange: () => {} });
}

function getTrigger(page: HTMLElement): HTMLElement {
	const trigger = page.querySelector<HTMLElement>('[data-testid="select-language"]');
	assert.ok(trigger, "the picker renders its trigger");

	return trigger;
}

async function readOptionLabels(page: HTMLElement): Promise<string[]> {
	const trigger = getTrigger(page);
	await act(async () => trigger.click());
	const options = dropdownMenu(trigger).querySelectorAll('[role="menuitemradio"]');

	return Array.from(options).map((option) => option.querySelector("span")?.textContent ?? "");
}

describe("LanguageSettings", () => {
	it("lists System then English without a provider", async () => {
		const page = await mountPickerWithoutProvider("system");

		assert.deepEqual(await readOptionLabels(page), ["System", "English"]);
	});

	it("labels the row", async () => {
		const page = await mountPickerWithoutProvider("system");
		const row = page.querySelector('[data-testid="row-language"]');

		assert.match(row?.textContent ?? "", /Language/);
	});

	it("selects the language prop", async () => {
		const page = await mountPickerWithoutProvider("en");
		const trigger = getTrigger(page);

		await act(async () => trigger.click());
		const checked = dropdownMenu(trigger).querySelector('[aria-checked="true"]');

		assert.equal(checked?.getAttribute("value"), "en");
	});

	it("marks a language below the threshold as partially translated", async () => {
		const page = await mountPickerWithSpanish(0.4);

		assert.deepEqual(await readOptionLabels(page), [
			"System",
			"English",
			"Español (40% translated)",
		]);
	});

	it("rounds a language just below the threshold down", async () => {
		const page = await mountPickerWithSpanish(0.649);

		assert.deepEqual(await readOptionLabels(page), [
			"System",
			"English",
			"Español (64% translated)",
		]);
	});

	it("shows a language at the threshold by its label alone", async () => {
		const page = await mountPickerWithSpanish(0.65);

		assert.deepEqual(await readOptionLabels(page), ["System", "English", "Español"]);
	});

	it("reports the chosen language", async () => {
		const chosen: AppLanguageSetting[] = [];
		const page = await mountPicker({
			language: "system",
			languageOptions: null,
			onLanguageChange: (next) => chosen.push(next),
		});

		await chooseDropdown(getTrigger(page), "en");

		assert.deepEqual(chosen, ["en"]);
	});
});
