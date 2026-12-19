import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { DictationBar, type Dictation } from "../components/dictation.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

function fakeDictation(overrides: Partial<Dictation> = {}): Dictation {
	return {
		phase: "idle", destinationId: "main", toggleFor() {}, finishFor: async () => {},
		error: null, levelRef: { current: 0 }, active: false, toggle() {}, stop() {},
		finish: async () => {}, cancel() {}, clearError() {}, ...overrides,
	};
}

test("DictationBar hides only when idle and errorless with showButton off; active and error states stay visible", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	let section: Record<string, unknown> | undefined;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent,
		ResizeObserver: class { observe() {} disconnect() {} },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => {
			assert.equal(url, "/api/settings");
			return Response.json({ settings: { version: 1, ...(section === undefined ? {} : { dictation: section }) }, dictationEngine: "deepgram" });
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	};
	try {
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.getElementById("root")!);
		dispose = async () => { await act(async () => { root.unmount(); }); };
		const render = async (dictation: Dictation) => {
			await act(async () => { root.render(<DictationBar dictation={dictation} />); });
		};
		const refresh = async (next: Record<string, unknown>) => {
			section = next;
			await act(async () => {
				notifySettingsSaved("dictation");
				await new Promise(resolve => setTimeout(resolve, 0));
			});
		};
		const toggle = () => document.querySelector('[data-testid="dictation-toggle"]');
		const bar = () => document.querySelector('[data-testid="dictation-bar"]');

		await render(fakeDictation());
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
		assert.ok(toggle(), "unset showButton keeps the button visible");
		assert.equal(toggle()!.getAttribute("aria-label"), "Dictate");

		await refresh({ language: "pl" });
		assert.ok(toggle(), "absent showButton defaults to visible");

		await refresh({ showButton: false });
		assert.equal(toggle(), null, "idle and errorless hides the button");
		assert.equal(bar(), null);

		await render(fakeDictation({ phase: "recording", active: true }));
		assert.ok(bar(), "recording bar stays visible");
		assert.ok(toggle(), "Stop button stays visible");
		assert.equal(toggle()!.getAttribute("aria-label"), "Stop dictation");

		await render(fakeDictation({ error: "Microphone permission denied" }));
		assert.equal(bar(), null);
		assert.equal(toggle()?.getAttribute("aria-label"), "Dictation failed: Microphone permission denied");

		await render(fakeDictation());
		assert.equal(toggle(), null);

		await refresh({ showButton: true });
		assert.equal(toggle()?.getAttribute("aria-label"), "Dictate", "turning the setting back on restores the button");
	} finally {
		await dispose?.();
		dispose = undefined;
	}
});
