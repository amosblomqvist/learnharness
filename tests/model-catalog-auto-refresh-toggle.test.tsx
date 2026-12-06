import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AgentSection } from "../components/settings/agent-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import type { AgentSettings } from "../src/core/index.ts";

// #1041: the opt-in daily check lives on the Agent tab's Model catalog row.
// Turning it on saves the setting first, then checks right away.

it("the daily check toggle is off by default, saves before checking, and only checks when turned on", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const posts: string[] = [];
	const order: string[] = [];
	const emptyCatalog = { models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] };
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		navigator: globals.navigator ?? { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/models" && init?.method === "POST") {
				posts.push(url); order.push("check");
				return Response.json({ outcome: "updated", catalog: emptyCatalog });
			}
			if (url === "/api/models") return Response.json(emptyCatalog);
			if (url === "/api/search") return Response.json({ available: false, engine: null, reason: "" });
			if (url === "/api/keys") return Response.json({ keys: [] });
			if (url === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
			throw new Error(`unexpected request: ${url}`);
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	let agent: AgentSettings | undefined;
	let saveOk = true;
	const render = () => act(async () => root.render(<InteractionLayersProvider><AgentSection agent={agent} models={undefined} graph={undefined} compaction={undefined}
		onSectionChange={async (next) => { order.push("save"); if (saveOk) agent = next; return saveOk; }}
		onModelsChange={() => {}} onCompactionChange={() => true} /></InteractionLayersProvider>));
	const toggle = () => document.querySelector<HTMLButtonElement>('[data-testid="model-catalog-auto-refresh-row"] [data-testid="toggle-check-for-new-models-daily"]')!;
	try {
		await render();
		assert.equal(toggle().getAttribute("aria-checked"), "false", "absent = off");
		assert.deepEqual(posts, []);

		saveOk = false;
		await act(async () => { toggle().click(); });
		assert.deepEqual(posts, [], "a failed save does not check");

		saveOk = true; order.length = 0;
		await act(async () => { toggle().click(); });
		await render();
		assert.deepEqual(agent?.modelCatalog, { autoRefresh: true });
		assert.deepEqual(order, ["save", "check"]);
		assert.equal(toggle().getAttribute("aria-checked"), "true");
		assert.match(document.querySelector('[data-testid="model-catalog-refresh-row"] [role="status"]')!.textContent!, /Model catalog updated\./);

		await act(async () => { toggle().click(); });
		assert.deepEqual(agent?.modelCatalog, { autoRefresh: false });
		assert.equal(posts.length, 1, "turning it off does not check");
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
});
