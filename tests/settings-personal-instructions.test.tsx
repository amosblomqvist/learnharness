import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AgentSection } from "../components/settings/agent-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";

type Call = { method: string; url: string; body?: unknown };

/** Mounts the real AgentSection with a stubbed fetch and returns the
 *  request log plus a responder hook for the personal-instructions routes. */
async function mountAgentSection(respondPut: (body: { text: string }) => Response | Promise<Response>, loaded = "Be brief.", respondGet?: () => Response) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { innerWidth: 1280, innerHeight: 800 });
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const calls: Call[] = [];
	const fixed: Record<string, unknown> = {
		"/api/search": { available: false, engine: null, reason: "x" },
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
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/personal-instructions") {
				if (init?.method === "PUT") {
					const body = JSON.parse(String(init.body)) as { text: string };
					calls.push({ method: "PUT", url, body });
					return respondPut(body);
				}
				calls.push({ method: "GET", url });
				return respondGet ? respondGet() : Response.json({ text: loaded });
			}
			return new Response(JSON.stringify(fixed[url] ?? {}));
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	await act(async () => root.render(<InteractionLayersProvider><AgentSection agent={undefined} models={undefined} graph={undefined} compaction={undefined}
		isSettingsSaving={() => false}
		onSectionChange={() => true} onModelsChange={() => {}} onCompactionChange={() => true} /></InteractionLayersProvider>));
	const cleanup = () => {
		act(() => root.unmount());
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	};
	return { dom, calls, cleanup };
}

const editor = () => document.querySelector<HTMLTextAreaElement>('[data-testid="personal-instructions-editor"]')!;
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
const status = () => document.querySelector('[data-testid="group-personal-instructions"] [role="status"]')?.textContent ?? "";

/** Types into the editor the way a browser would. linkedom has no `oninput`
 *  support, so React runs its focusin/keyup input polyfill: focus the field,
 *  set the value through the prototype setter (bypassing React's value
 *  tracker), then fire keyup so React sees the change. */
async function typeInto(dom: ReturnType<typeof parseHTML>, text: string) {
	const textarea = editor();
	Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
	await act(async () => {
		textarea.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
		textarea.dispatchEvent(new dom.window.Event("keyup", { bubbles: true }));
	});
}

it("personal instructions load: GET is issued and the editor shows the returned text", async () => {
	const { calls, cleanup } = await mountAgentSection(() => Response.json({ text: "x" }), "Answer in Italian.");
	try {
		assert.ok(calls.some((c) => c.method === "GET" && c.url === "/api/personal-instructions"));
		assert.equal(editor().value, "Answer in Italian.");
		assert.equal(editor().disabled, false);
		assert.equal(button("Save").disabled, true, "clean editor cannot save");
	} finally {
		cleanup();
	}
});

it("edit then save: typing dirties the editor, PUT carries the typed text, and success cleans it", async () => {
	const { dom, calls, cleanup } = await mountAgentSection((body) => Response.json({ text: body.text }));
	try {
		await typeInto(dom, "Answer in Italian. Keep it short.");
		assert.equal(button("Save").disabled, false, "edited editor can save");
		assert.equal(button("Discard").disabled, false);
		await act(async () => button("Save").click());
		const put = calls.find((c) => c.method === "PUT");
		assert.ok(put, "PUT was issued");
		assert.equal(put.url, "/api/personal-instructions");
		assert.deepEqual(put.body, { text: "Answer in Italian. Keep it short." });
		assert.equal(status(), "Saved");
		assert.equal(editor().value, "Answer in Italian. Keep it short.");
		assert.equal(button("Save").disabled, true, "saved editor is clean");
		assert.equal(button("Discard").disabled, true);
	} finally {
		cleanup();
	}
});

it("discard restores the loaded text and leaves the editor clean", async () => {
	const { dom, calls, cleanup } = await mountAgentSection(() => Response.json({ text: "unused" }), "Loaded text.");
	try {
		await typeInto(dom, "Unsaved draft.");
		assert.equal(button("Discard").disabled, false);
		await act(async () => button("Discard").click());
		assert.equal(editor().value, "Loaded text.");
		assert.equal(button("Save").disabled, true);
		assert.equal(calls.some((c) => c.method === "PUT"), false, "discard does not write");
	} finally {
		cleanup();
	}
});

it("a 400 from PUT shows a visible error and keeps the edited text", async () => {
	const { dom, cleanup } = await mountAgentSection(() => Response.json({ error: "Personal instructions exceed 32 KiB." }, { status: 400 }));
	try {
		await typeInto(dom, "Too long draft.");
		await act(async () => button("Save").click());
		assert.equal(status(), "Personal instructions exceed 32 KiB.");
		assert.equal(editor().value, "Too long draft.", "edited text is kept");
		assert.equal(button("Save").disabled, false, "still dirty, so save can be retried");
	} finally {
		cleanup();
	}
});

it("a network rejection on PUT shows a visible error and keeps the edited text", async () => {
	const { dom, cleanup } = await mountAgentSection(() => { throw new TypeError("Failed to fetch"); });
	try {
		await typeInto(dom, "Offline draft.");
		await act(async () => button("Save").click());
		assert.equal(status(), "Failed to fetch");
		assert.equal(editor().value, "Offline draft.", "edited text is kept");
		assert.equal(button("Save").disabled, false);
	} finally {
		cleanup();
	}
});

it("a failed load keeps the editor and Save disabled, shows the error, and Retry recovers", async () => {
	let fail = true;
	const { calls, cleanup } = await mountAgentSection(() => Response.json({ text: "x" }), "Recovered text.", () => (fail ? new Response("no", { status: 500 }) : Response.json({ text: "Recovered text." })));
	try {
		assert.equal(editor().disabled, true);
		assert.equal(button("Save").disabled, true);
		assert.match(status(), /Load failed: 500/);
		fail = false;
		const before = calls.filter((c) => c.method === "GET").length;
		await act(async () => button("Retry").click());
		assert.equal(editor().disabled, false);
		assert.equal(editor().value, "Recovered text.");
		assert.equal(button("Retry"), undefined);
		assert.equal(calls.filter((c) => c.method === "GET").length, before + 1);
		assert.equal(calls.some((c) => c.method === "PUT"), false);
	} finally {
		cleanup();
	}
});

it("the counter counts UTF-8 bytes and an over-limit draft cannot be saved", async () => {
	const { dom, calls, cleanup } = await mountAgentSection(() => Response.json({ text: "x" }), "");
	try {
		const counter = () => document.querySelector('[data-testid="personal-instructions-counter"]')!.textContent;
		await typeInto(dom, "è");
		assert.equal(counter(), "2 / 32,768 bytes");
		await typeInto(dom, "€".repeat(10923));
		assert.equal(counter(), "32,769 / 32,768 bytes");
		assert.equal(button("Save").disabled, true, "over the byte limit");
		await typeInto(dom, "€".repeat(10922));
		assert.equal(button("Save").disabled, false);
		assert.equal(calls.some((c) => c.method === "PUT"), false);
	} finally {
		cleanup();
	}
});
