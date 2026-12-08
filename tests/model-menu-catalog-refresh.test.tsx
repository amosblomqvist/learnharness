import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import type { ModelCatalogEntry } from "../src/core/index.ts";

// #1041: a model newer than the bundled catalog (GLM-5.4 on 0.7.0) must be
// reachable from the picker's no-match state, not only from Agent settings.

const model = (id: string): ModelCatalogEntry => ({
	id, provider: "zai", name: id.toUpperCase(), contextWindow: 200_000, maxTokens: 32_000,
	cost: { input: 1, output: 3, cacheRead: 0, cacheWrite: 0 },
	input: ["text"], reasoning: true, supportedLevels: ["off", "high"],
});
const catalog = (ids: string[]) => ({ models: ids.map(model), defaults: null, rolePins: {}, slots: {}, providers: [] });

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

async function fixture(post: () => Response | Promise<Response>) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	Object.assign(doc, { oninput: null });
	win.HTMLElement.prototype.focus = function () { active = this; };
	win.HTMLElement.prototype.scrollIntoView = () => {};
	const requests: string[] = [];
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({
		React, window: win, document: doc, Element: win.Element, HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement, Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			requests.push(`${init?.method ?? "GET"} ${url}`);
			assert.equal(url, "/api/models");
			return init?.method === "POST" ? post() : Response.json(catalog(["glm-5.3"]));
		},
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const { useModelCatalog } = await import("../components/model-catalog.ts");
	const { ModelMenuList } = await import("../components/settings/model-menu.tsx");
	function Picker() {
		const { catalog: current } = useModelCatalog();
		return <ModelMenuList models={current?.models} effectiveId={undefined} onPick={() => {}} />;
	}
	const root = createRoot(doc.getElementById("root")!);
	await act(async () => { root.render(<Picker />); });
	cleanup = async () => {
		await act(async () => { root.unmount(); });
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	return { requests };
}

const q = <T extends Element>(selector: string) => document.querySelector<T>(selector);
const optionIds = () => [...document.querySelectorAll('[data-testid="model-list"] button')].map((b) => b.getAttribute("data-testid"));
async function search(value: string) {
	const input = q<HTMLInputElement>('[data-testid="model-search"]')!;
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
}

test("a no-match search offers a pi.dev refresh that surfaces the newer model in place", async () => {
	const f = await fixture(() => Response.json({ outcome: "updated", catalog: catalog(["glm-5.3", "glm-5.4"]) }));
	assert.deepEqual(optionIds(), ["model-option-glm-5_3"]);
	assert.equal(q('[data-testid="model-catalog-refresh"]'), null, "no refresh offer while results exist");

	await search("glm-5.4");
	assert.equal(optionIds().length, 0);
	assert.match(document.body.textContent!, /No models match\./);
	const button = q<HTMLButtonElement>('[data-testid="model-catalog-refresh"]')!;
	assert.equal(button.textContent!.trim(), "Check Pi for new models");

	await act(async () => { button.click(); });
	assert.ok(f.requests.includes("POST /api/models"));
	// The shared catalog republished; the open search kept its query and now matches.
	assert.equal(q<HTMLInputElement>('[data-testid="model-search"]')!.value, "glm-5.4");
	assert.deepEqual(optionIds(), ["model-option-glm-5_4"]);
});

test("a failed refresh says so and keeps the current catalog", async () => {
	await fixture(() => Response.json({}, { status: 502 }));
	await search("glm-9");
	await act(async () => { q<HTMLButtonElement>('[data-testid="model-catalog-refresh"]')!.click(); });
	assert.match(q('[role="status"]')!.textContent!, /Could not refresh\. Your current catalog is still available\./);
	await search("glm");
	assert.deepEqual(optionIds(), ["model-option-glm-5_3"]);
});
