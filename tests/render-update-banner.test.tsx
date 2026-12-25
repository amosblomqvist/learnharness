/**
 * Update-banner render tests (Wave C, 2026-10-10): the banner is a pure
 * function of the shell's observational status — hidden without a bridge
 * or snapshot/event, visible with the downloaded
 * status, Restart wired to the bridge. The subscribe effect only runs
 * client-side, so the SSR pass pins the hidden state; the pushed state is
 * exercised by mounting with the bridge stubbed (classic-JSX shim as in
 * render-sidebar.test.tsx).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it, afterEach } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as ReactDOMClient from "react-dom/client";
import { flushSync } from "react-dom";
import { parseHTML } from "linkedom";
import UpdateBanner from "../components/update-banner.tsx";
import type { UpdateState } from "../components/settings/update-settings.tsx";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { I18nProvider } from "../components/i18n.tsx";
import type { LanguageOption, PartialMessages } from "../src/core/index.ts";

// linkedom as the DOM for the interactive pass (first createRoot test in
// the repo — the banner's push→render→click flow needs real effects).
// The window.lh bridge type is declared globally by components/sidebar.tsx.
const dom = parseHTML("<html><body></body></html>");
(globalThis as Record<string, unknown>).window = dom.window;
(globalThis as Record<string, unknown>).document = dom.document;

describe("update banner (Wave C)", () => {
	afterEach(() => {
		delete (window as { lh?: unknown }).lh;
	});

	it("renders nothing with no bridge (browser / SSR)", () => {
		const html = renderToStaticMarkup(<UpdateBanner />);
		assert.equal(html, "");
	});

	it("renders nothing when the bridge exists but no status has arrived", () => {
		const listeners: Array<(s: UpdateState) => void> = [];
		(window as { lh?: unknown }).lh = {
			onUpdateStatus: (cb: (s: UpdateState) => void) => {
				listeners.push(cb);
				return () => {};
			},
			installUpdate: () => {},
		};
		const html = renderToStaticMarkup(<UpdateBanner />);
		assert.equal(html, "");
		void listeners;
	});

	it("shows the version + Restart once the downloaded push arrives, and Restart installs", async () => {
		let pushed: ((s: UpdateState) => void) | null = null;
		let installed = 0;
		(window as { lh?: unknown }).lh = {
			onUpdateStatus: (cb: (s: UpdateState) => void) => {
				pushed = cb;
				return () => {};
			},
			installUpdate: () => {
				installed += 1;
			},
		};
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = ReactDOMClient.createRoot(host);
		flushSync(() => root.render(<UpdateBanner />));
		assert.equal(host.innerHTML, "", "hidden before the push");

		await new Promise((r) => setTimeout(r, 0));
		flushSync(() => pushed?.({ status: "downloaded", version: "0.3.1", revision: 1 }));
		assert.ok(host.innerHTML.includes("0.3.1"), "the version renders");
		assert.ok(host.innerHTML.includes("Restart"), "the restart affordance renders");

		const button = host.querySelector<HTMLButtonElement>("[data-testid='update-banner'] button");
		assert.ok(button, "restart button exists");
		button!.click();
		assert.equal(installed, 1, "Restart asks the shell to quit-and-install");
		root.unmount();
		host.remove();
	});
});

const fakeRouter = {
	back() {},
	forward() {},
	refresh() {},
	push() {},
	replace() {},
	prefetch() {},
} as unknown as React.ContextType<typeof AppRouterContext>;

const spanishBanner: PartialMessages = {
	updateBanner: {
		readyVersion: "LearnHarness {version} está listo",
		restartHint: "— reinicia para terminar la instalación.",
		restart: "Reiniciar",
		dismiss: "Descartar la notificación de actualización",
	},
};

const spanishOptions: LanguageOption[] = [{ id: "es", label: "Español", coverage: 1 }];

function mountBanner(status: UpdateState, tree: React.ReactElement) {
	let pushed: ((s: UpdateState) => void) | null = null;
	(window as { lh?: unknown }).lh = {
		onUpdateStatus: (cb: (s: UpdateState) => void) => {
			pushed = cb;
			return () => {};
		},
		installUpdate: () => {},
	};
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = ReactDOMClient.createRoot(host);
	flushSync(() => root.render(tree));

	return {
		host,
		async push() {
			await new Promise((r) => setTimeout(r, 0));
			flushSync(() => pushed?.(status));
		},
		unmount() {
			root.unmount();
			host.remove();
		},
	};
}

describe("update banner translation", () => {
	afterEach(() => {
		delete (window as { lh?: unknown }).lh;
	});

	it("shows the translated title, restart label and dismiss label", async () => {
		const tree = (
			<AppRouterContext.Provider value={fakeRouter}>
				<I18nProvider languageId="es" messages={spanishBanner} languageOptions={spanishOptions}>
					<UpdateBanner />
				</I18nProvider>
			</AppRouterContext.Provider>
		);
		const banner = mountBanner({ status: "downloaded", version: "1.2.3", revision: 1 }, tree);

		await banner.push();

		const html = banner.host.innerHTML;
		assert.ok(html.includes("LearnHarness 1.2.3 está listo"), "translated title");
		assert.ok(html.includes("Reiniciar"), "translated restart");
		assert.ok(html.includes('aria-label="Descartar la notificación de actualización"'));
		banner.unmount();
	});

	it("reads the unknown-version title in English without a version or provider", async () => {
		const banner = mountBanner(
			{ status: "downloaded", version: null, revision: 1 },
			<UpdateBanner />,
		);

		await banner.push();

		const text = banner.host.textContent ?? "";
		assert.ok(text.includes("LearnHarness update is ready"));
		assert.ok(!text.includes("{version}"), "no unresolved placeholder");
		assert.ok(!text.includes("updateBanner."), "no raw message key");
		banner.unmount();
	});

	it("reads the unknown-version title for an empty version without a provider", async () => {
		const banner = mountBanner(
			{ status: "downloaded", version: "", revision: 1 },
			<UpdateBanner />,
		);

		await banner.push();

		const text = banner.host.textContent ?? "";
		assert.ok(text.includes("LearnHarness update is ready"));
		banner.unmount();
	});
});
