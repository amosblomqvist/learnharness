import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AgentSection } from "../components/settings/agent-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import type { AgentSettings } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

/** Mount the section with no search key saved, over one canned /api/search body. */
async function withAgentSection(
	search: unknown,
	agent: AgentSettings | undefined,
	run: (written: () => AgentSettings | undefined) => Promise<void>,
) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { innerWidth: 1280, innerHeight: 800 });
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const bodies: Record<string, unknown> = {
		"/api/search": search,
		"/api/keys": { keys: [] },
		"/api/models": { models: [], slots: { strong: null, cheap: null, vision: null } },
		"/api/settings/prompts": { prober: [], teacher: [], practice: [] },
	};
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
		fetch: async (url: string) => {
			assert.ok(url in bodies, `unexpected request: ${url}`);
			return new Response(JSON.stringify(bodies[url]));
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	let written: AgentSettings | undefined;
	try {
		await act(async () => root.render(<InteractionLayersProvider><AgentSection agent={agent} models={undefined} graph={undefined} compaction={undefined}
			onSectionChange={(next) => { written = next; return true; }} onModelsChange={() => {}} onCompactionChange={() => true} /></InteractionLayersProvider>));
		await run(() => written);
	} finally {
		act(() => root.unmount());
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
}

const engineTrigger = () => document.querySelector<HTMLButtonElement>('[data-testid="search-engine-trigger"]')!;
const engineOptions = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid^="engine-option-"]')];

for (const { readiness, mark } of [{ readiness: "ready", mark: "✓ available" }, { readiness: "blocked", mark: "· unavailable" }] as const) {
it(`a researcher model that can run it offers OpenAI Search last, marked "${mark}", with no key anywhere`, () => withAgentSection(
	{ available: false, engine: null, reason: "No search engine is configured.", keyless: { "openai-search": readiness } },
	undefined,
	async (written) => {
		assert.ok(!engineTrigger().hasAttribute("disabled"));
		await act(async () => engineTrigger().click());
		const option = engineOptions().at(-1)!;
		assert.equal(option.getAttribute("data-testid"), "engine-option-openai-search");
		assert.equal(option.textContent, `OpenAI Search${mark}`);
		act(() => option.click());
		assert.deepEqual(written()?.search, { engine: "openai-search" });
	},
));
}

it("OpenAI Search stays listed while it is the saved choice, so a researcher that can no longer run it can be switched away from", () => withAgentSection(
	{ available: false, engine: null, reason: "not an OpenAI model", keyless: { "openai-search": "unsupported" } },
	{ search: { engine: "openai-search" } },
	async (written) => {
		assert.ok(!engineTrigger().hasAttribute("disabled"));
		await act(async () => engineTrigger().click());
		assert.equal(engineOptions().at(-1)!.textContent, "OpenAI Search· unavailable");
		act(() => document.querySelector<HTMLButtonElement>('[data-testid="engine-option-auto"]')!.click());
		assert.equal(written()?.search, undefined);
	},
));
