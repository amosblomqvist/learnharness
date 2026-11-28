import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AUTH_KEYS, type AppleSpeechLocale, type AuthKeyStatus, type LocalSttStatus } from "../src/core/index.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (element: HTMLElement | null) => { assert(element); await act(async () => { element.click(); }); };
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const LOCALES: AppleSpeechLocale[] = [
	{ id: "en_US", label: "English (United States)", installed: true },
	{ id: "de_DE", label: "German (Germany)", installed: false },
];

async function fixture({ key = false } = {}) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(win, { innerWidth: 1280, innerHeight: 900 });
	win.HTMLElement.prototype.focus = function () {};
	win.HTMLElement.prototype.scrollIntoView = () => {};
	win.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 200, bottom: 230, left: 400, right: 500, width: 100, height: 30, x: 400, y: 200, toJSON() {} });
	const state = {
		locale: "en_US",
		downloading: null as number | null,
		requests: [] as string[],
		writes: [] as unknown[],
	};
	const keys: AuthKeyStatus[] = [{
		id: "DEEPGRAM_API_KEY", info: AUTH_KEYS.find((item) => item.id === "DEEPGRAM_API_KEY")!,
		present: key, masked: key ? "…test (32 chars)" : null, source: key ? "file" : "none", shadowedByEnv: false,
	}];
	const status = (): LocalSttStatus => {
		const label = LOCALES.find((item) => item.id === state.locale)!.label;
		const installed = LOCALES.find((item) => item.id === state.locale)!.installed;
		return {
			deepgramKey: key,
			engine: "apple",
			model: { state: "missing", totalBytes: 670, id: "p", label: "Parakeet v3" },
			apple: {
				...(state.downloading !== null ? { state: "downloading", fraction: state.downloading } : installed ? { state: "ready" } : { state: "missing" }),
				locale: state.locale, label, locales: LOCALES,
			} as LocalSttStatus["apple"] & object,
		};
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({
		React, window: win, document: doc, Element: win.Element, HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement, HTMLTextAreaElement: win.HTMLTextAreaElement,
		Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
		cancelAnimationFrame: clearTimeout,
		fetch: async (url: string, init?: RequestInit) => {
			state.requests.push(`${init?.method ?? "GET"} ${url}`);
			if (url === "/api/keys") return Response.json({ keys, providers: [] });
			if (url === "/api/stt/local") return Response.json(status());
			if (url === "/api/settings/appleDictation") {
				const body = JSON.parse(init!.body as string) as { locale: string };
				state.writes.push(body);
				state.locale = body.locale;
				return Response.json({ settings: { version: 1, appleDictation: body } });
			}
			if (url === "/api/stt/local/model" && init?.method === "POST") {
				state.downloading = 0;
				return Response.json(status());
			}
			return Response.json({}, { status: 404 });
		},
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	const { createRoot } = await import("react-dom/client");
	const { KeysSection } = await import("../components/settings/keys-section.tsx");
	const { fetchLocalSttStatus } = await import("../components/local-dictation.ts");
	const root = createRoot(doc.getElementById("root")!);
	await act(async () => { root.render(<InteractionLayersProvider><KeysSection /></InteractionLayersProvider>); });
	await act(async () => { await fetchLocalSttStatus(); });
	await settle();
	dispose = async () => { await act(async () => { root.unmount(); }); };
	return { state, poll: () => act(async () => { await fetchLocalSttStatus(); }) };
}

afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

test("keyless on macOS 26+: the Apple row reports status, with no Download or Remove", async () => {
	await fixture();
	const row = byTest("row-local-dictation")!;
	assert.match(row.textContent!, /On-device dictation · Apple Speech/);
	assert.match(row.textContent!, /Ready · English \(United States\)/);
	assert.equal(row.querySelector("button"), null);
	assert.equal(byTest("local-dictation-download"), null);
});

test("keyless: the language row lists Apple's locales; picking one saves it and has macOS fetch its model", async () => {
	const f = await fixture();
	assert.match(byTest("dictation-language")!.textContent!, /^English \(United States\)/);
	await click(byTest("dictation-language"));
	const options = [...document.querySelectorAll('[data-testid="dictation-language-list"] button')];
	assert.deepEqual(options.map((item) => item.getAttribute("data-testid")), ["dictation-language-en_US", "dictation-language-de_DE"]);
	assert.match(options[1]!.textContent!, /German \(Germany\)Download/, "not-installed languages are marked");
	await click(byTest("dictation-language-de_DE"));
	await settle();
	assert.deepEqual(f.state.writes, [{ locale: "de_DE" }]);
	assert.ok(f.state.requests.includes("POST /api/stt/local/model"));
	assert.equal(byTest("dictation-language-menu"), null);
	f.state.downloading = 0.42;
	await f.poll();
	assert.match(byTest("row-local-dictation")!.textContent!, /Downloading German \(Germany\) · 42%/);
});

test("with a Deepgram key, the Deepgram language row shows instead of Apple's", async () => {
	await fixture({ key: true });
	assert.match(byTest("row-local-dictation")!.textContent!, /used when no Deepgram key is set/);
	await click(byTest("dictation-language"));
	assert.equal(byTest("dictation-language-de_DE"), null);
	assert.ok(byTest("dictation-language-multi"), "the Nova-3 list");
});
