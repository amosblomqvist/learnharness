import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AgentSection } from "../components/settings/agent-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";

it("prompt Save and Delete decline with a visible message while settings are saving", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { innerWidth: 1280, innerHeight: 800 });
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const segment = { path: "system-prompt.md", sourceText: "src", overrideText: "mine", enabled: true, shared: false };
	const bodies: Record<string, unknown> = {
		"/api/search": { available: false, engine: null, reason: "x" },
		"/api/keys": { keys: [] },
		"/api/models": { models: [], slots: { strong: null, cheap: null, vision: null } },
		"/api/settings/prompts": { prober: [], teacher: [segment], practice: [] },
	};
	const writes: string[] = [];
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		CustomEvent: dom.window.CustomEvent,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (init?.method === "PUT" || init?.method === "DELETE") writes.push(`${init.method} ${url}`);
			return new Response(JSON.stringify(bodies[url] ?? {}));
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	let saving = true;
	try {
		await act(async () => root.render(<InteractionLayersProvider><AgentSection agent={undefined} models={undefined} graph={undefined} compaction={undefined}
			isSettingsSaving={() => saving}
			onSectionChange={() => true} onModelsChange={() => {}} onCompactionChange={() => true} /></InteractionLayersProvider>));
		const show = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Show text")!;
		assert.ok(show);
		await act(async () => show.click());
		const del = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Delete")!;
		assert.ok(del);
		await act(async () => del.click());
		assert.deepEqual(writes, [], "Delete is a no-op while settings are saving");
		assert.match(document.querySelector('[data-testid="segment-status"]')?.textContent ?? "", /Settings is still saving/);
		saving = false;
		await act(async () => del.click());
		assert.deepEqual(writes, ["DELETE /api/settings/prompts/system-prompt.md"]);
	} finally {
		act(() => root.unmount());
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
});
