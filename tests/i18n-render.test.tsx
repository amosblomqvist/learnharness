import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as ReactDOMClient from "react-dom/client";
import { flushSync } from "react-dom";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { I18nProvider, useLanguageOptions, useT } from "../components/i18n.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import type { LanguageOption, PartialMessages } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
(globalThis as Record<string, unknown>).window = dom.window;
(globalThis as Record<string, unknown>).document = dom.document;
(globalThis as Record<string, unknown>).CustomEvent = dom.window.CustomEvent;

const fakeRouter = {
	back() {},
	forward() {},
	refresh() {},
	push() {},
	replace() {},
	prefetch() {},
} as unknown as React.ContextType<typeof AppRouterContext>;

function Probe() {
	const { t, format, languageId } = useT();
	const options = useLanguageOptions();

	return (
		<p>
			<span id="restart">{t("updateBanner.restart")}</span>
			<span id="hint">{t("updateBanner.restartHint")}</span>
			<span id="number">{format.number(1234.5)}</span>
			<span id="language">{languageId}</span>
			<span id="options">{options.map((option) => option.id).join(",")}</span>
		</p>
	);
}

interface ProviderInput {
	languageId: string;
	messages: PartialMessages | null;
}

function renderProbe(provider: ProviderInput | null) {
	const languageOptions: LanguageOption[] = [{ id: "en", label: "English", coverage: 1 }];
	const probe =
		provider === null ? (
			<Probe />
		) : (
			<AppRouterContext.Provider value={fakeRouter}>
				<I18nProvider
					languageId={provider.languageId}
					messages={provider.messages}
					languageOptions={languageOptions}
				>
					<Probe />
				</I18nProvider>
			</AppRouterContext.Provider>
		);
	const html = renderToStaticMarkup(probe);

	return parseHTML(`<html><body>${html}</body></html>`).document;
}

function readText(document: Document, id: string): string | null {
	return document.getElementById(id)?.textContent ?? null;
}

describe("useT without a provider", () => {
	it("translates to English", () => {
		const document = renderProbe(null);

		assert.equal(readText(document, "restart"), "Restart");
	});

	it("reports the default language and its option", () => {
		const document = renderProbe(null);

		assert.equal(readText(document, "language"), "en");
		assert.equal(readText(document, "options"), "en");
	});
});

describe("I18nProvider", () => {
	const spanish = { updateBanner: { restart: "Reiniciar" } };

	it("shows the translated message", () => {
		const document = renderProbe({ languageId: "es", messages: spanish });

		assert.equal(readText(document, "restart"), "Reiniciar");
	});

	it("falls back to English for keys the translation lacks", () => {
		const document = renderProbe({ languageId: "es", messages: spanish });

		assert.equal(readText(document, "hint"), "— restart to finish installing.");
	});

	it("shows English when there are no messages", () => {
		const document = renderProbe({ languageId: "en", messages: null });

		assert.equal(readText(document, "restart"), "Restart");
	});

	it("formats numbers for its language", () => {
		const document = renderProbe({ languageId: "es", messages: spanish });

		assert.equal(readText(document, "number"), new Intl.NumberFormat("es").format(1234.5));
	});

	it("exposes the language id and options", () => {
		const document = renderProbe({ languageId: "es", messages: spanish });

		assert.equal(readText(document, "language"), "es");
		assert.equal(readText(document, "options"), "en");
	});
});

describe("I18nProvider settings refresh", () => {
	function mountProvider() {
		let refreshCount = 0;
		const countingRouter = {
			...fakeRouter,
			refresh() {
				refreshCount += 1;
			},
		} as unknown as React.ContextType<typeof AppRouterContext>;
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		const root = ReactDOMClient.createRoot(host as unknown as Element);
		flushSync(() => {
			root.render(
				<AppRouterContext.Provider value={countingRouter}>
					<I18nProvider languageId="en" messages={null} languageOptions={[]}>
						<Probe />
					</I18nProvider>
				</AppRouterContext.Provider>,
			);
		});

		return {
			getRefreshCount: () => refreshCount,
			unmount() {
				flushSync(() => root.unmount());
				host.remove();
			},
		};
	}

	it("refreshes the router once when the general settings are saved", async () => {
		const provider = mountProvider();
		try {
			await new Promise((resolve) => setTimeout(resolve, 0));

			notifySettingsSaved("general");

			assert.equal(provider.getRefreshCount(), 1);
		} finally {
			provider.unmount();
		}
	});

	it("does not refresh the router when another section is saved", async () => {
		const provider = mountProvider();
		try {
			await new Promise((resolve) => setTimeout(resolve, 0));

			notifySettingsSaved("appearance");

			assert.equal(provider.getRefreshCount(), 0);
		} finally {
			provider.unmount();
		}
	});
});
