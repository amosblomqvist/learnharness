import "./helpers/early-document.ts";
import React, { act, type ReactNode } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { DictationBar, useDictation, type Dictation } from "../components/dictation.tsx";
import { DictationNotice } from "../components/dictation-notice.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import { SideThreadBody } from "../components/side-thread.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import type { DictationEngineId, DictationSettings } from "../src/core/index.ts";

const router = { bfcacheId: "dictation-feedback", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

const byTest = <T extends HTMLElement = HTMLElement>(id: string, root: ParentNode = document) => root.querySelector<T>(`[data-testid="${id}"]`)!;
const notice = (root: ParentNode = document) => byTest("dictation-error-notice", root);
const mic = () => byTest("dictation-toggle", document.querySelector("#main")!);
const field = () => document.querySelector<HTMLTextAreaElement>("#main textarea")!;
const setup = () => byTest("dictation-setup-dialog");
const done = () => byTest<HTMLButtonElement>("dictation-setup-done");

async function fixture(options: { engine?: DictationEngineId | null; side?: "panel"; blankDeepgramEnv?: boolean;
	openMic?: () => Promise<MediaStream>; wrap?: (composer: ReactNode) => ReactNode; confirm?: () => Promise<void> } = {}) {
	const engine = options.engine === undefined ? "custom" : options.engine;
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const state = { captures: 0, downloads: 0, cancels: 0, model: "missing" as "missing" | "downloading" | "ready",
		keys: new Set(options.blankDeepgramEnv ? ["DEEPGRAM_API_KEY"] : []), effectiveDeepgramKey: options.blankDeepgramEnv ? false : undefined as boolean | undefined };
	let section: DictationSettings = { ...(engine ? { engine } : {}), ...(engine === "custom" ? { customBaseUrl: "http://fixture.invalid/v1", customModel: "fixture" } : {}) };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => {
			state.captures++;
			if (options.openMic) return options.openMic();
			throw new DOMException("fixture", "NotAllowedError");
		} } },
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			const saved = () => ({ settings: { version: 1, dictation: section }, dictationEngine: section.engine ?? null, deepgramKeyPresent: state.effectiveDeepgramKey ?? state.keys.has("DEEPGRAM_API_KEY") });
			if (url === "/api/settings") { await options.confirm?.(); return Response.json(saved()); }
			if (url === "/api/settings/dictation") { section = JSON.parse(String(init?.body)) as DictationSettings; return Response.json(saved()); }
			if (url === "/api/keys") return Response.json({ keys: [...state.keys].map(id => ({ id, present: true, source: options.blankDeepgramEnv ? "env" : "file", masked: "…test (8 chars)", info: null, shadowedByEnv: false })), providers: [] });
			if (url.startsWith("/api/keys/")) {
				const id = url.split("/").at(-1)!;
				if (init?.method === "PUT") state.keys.add(id); else state.keys.delete(id);
				return Response.json({});
			}
			if (url === "/api/stt/token") return state.keys.has("DEEPGRAM_API_KEY") ? Response.json({ token: "fixture" }) : Response.json({}, { status: 503 });
			if (url === "/api/stt/local/model") {
				if (init?.method === "POST") { state.downloads++; state.model = "downloading"; }
				else { state.cancels++; state.model = "missing"; }
			}
			if (url.startsWith("/api/stt/local")) return Response.json({ model: { state: state.model, receivedBytes: 2, totalBytes: 10 } });
			if (url === "/api/stt/custom-key") return Response.json({ keyPresent: false });
			throw new Error(`Unexpected request: ${url}`);
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const restoreModal = installModalDom(dom);
	restore = () => {
		restoreModal();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	};
	function Harness() {
		const core = useDictation({ append: () => {} });
		const main = core.destinationId === "main";
		const shown: Dictation = { ...core, phase: main ? core.phase : "idle", active: main && core.active,
			error: main ? core.error : null, setupRequest: main ? core.setupRequest : null };
		return <>
			<div id="main" data-dictation-scope="">
				<DictationNotice {...shown} /><textarea aria-label="Draft" defaultValue="Keep the draft" /><DictationBar dictation={shown} />
			</div>
			<button type="button" id="elsewhere">Other control</button>
			{options.side && <SideThreadBody
				state={{ threadId: "t", segmentId: "s", messages: [], answering: false, streamText: "", mode: options.side, anchor: { kind: "composer" }, restored: false }}
				draft="Side draft" onDraftChange={() => {}} onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}}
				dictation={{ phase: "idle", active: false, blocked: false, error: main ? null : core.error, setupRequest: main ? null : core.setupRequest,
					levelRef: core.levelRef, clearError: core.clearError, toggle: () => core.toggleFor({ id: "side:t", append: () => {} }), finish: async () => {} }} />}
		</>;
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); };
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await act(async () => { root.render(<AppRouterContext.Provider value={router}><InteractionLayersProvider>
		{options.wrap ? options.wrap(<Harness />) : <Harness />}
	</InteractionLayersProvider></AppRouterContext.Provider>); });
	// The settings store is shared across mounts; confirm this fixture's persisted engine.
	await act(async () => { notifySettingsSaved("dictation"); });
	await settle();
	return { state, settle };
}

const click = (element: HTMLElement) => act(async () => { assert.ok(element); element.click(); });
const shortcut = () => act(async () => { window.dispatchEvent(new window.CustomEvent("lh:kbd-toggle-dictation")); });
async function type(element: HTMLInputElement, value: string) {
	await act(async () => {
		element.focus();
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(element, value);
		element.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
}
test("a setup key editor folds on Escape without saving; saving later refreshes Done", async () => {
	const f = await fixture({ engine: "openai" });
	await click(mic()); await f.settle();
	assert.equal(done().disabled, true);
	const row = () => byTest("dictation-key-openai-row");
	const input = () => byTest<HTMLInputElement>("dictation-key-openai-input");
	await click(row()); await type(input(), "fixture-key");
	await act(async () => input().dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" })));
	assert.ok(setup()); assert.equal(input(), null); assert.equal(document.activeElement, row());
	assert.equal(f.state.keys.size, 0);
	await click(row()); assert.equal(input().value, "fixture-key");
	await click(byTest("dictation-key-openai-save")); await f.settle();
	assert.equal(done().disabled, false);
	assert.equal(f.state.captures, 0);
});

test("a blank effective Deepgram key cannot enable Done just because inventory reports it present", async () => {
	const f = await fixture({ engine: "deepgram", blankDeepgramEnv: true });
	await click(mic()); await f.settle();
	assert.equal(done().disabled, true); assert.equal(f.state.captures, 0);
	f.state.effectiveDeepgramKey = true;
	await act(async () => notifySettingsSaved("keys")); await f.settle();
	assert.equal(done().disabled, false);
});

test("Parakeet download survives dismissal; reentry shows its progress and eventual readiness", async () => {
	const f = await fixture({ engine: "parakeet" });
	await click(mic()); await f.settle();
	const download = [...setup().querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Download")!;
	await click(download); await f.settle(); assert.equal(f.state.downloads, 1);
	assert.ok(setup().querySelector("progress")); assert.equal(done().disabled, true);
	await click(byTest("dictation-setup-dialog-close")); await f.settle();
	assert.equal(setup(), null); assert.equal(f.state.cancels, 0); assert.equal(document.activeElement, field());
	await click(mic()); await f.settle(); assert.ok(setup().querySelector("progress"));
	f.state.model = "ready";
	await act(async () => { await new Promise(resolve => setTimeout(resolve, 1050)); });
	assert.equal(done().disabled, false); await click(done());
	assert.equal(f.state.captures, 0);
});

test("a late setup error does not open a dialog after focus moves to another control", async () => {
	let thenConfirm: (() => void) | undefined;
	let hold = false;
	const f = await fixture({ engine: null, confirm: () => hold ? new Promise(resolve => { thenConfirm = resolve; }) : Promise.resolve() });
	hold = true; field().focus(); await shortcut();
	assert.ok(thenConfirm); document.querySelector<HTMLElement>("#elsewhere")!.focus();
	await act(async () => { thenConfirm!(); }); await f.settle();
	assert.equal(setup(), null); assert.equal(notice(), null); assert.equal(f.state.captures, 0);
	assert.equal(document.activeElement?.id, "elsewhere");
});

test("a recording elsewhere reports on the mic that was pressed, not the last one used", async () => {
	let hold = false;
	function OtherMic() {
		const other = useDictation({ append: () => {}, destination: "explicit" });
		return <button type="button" id="other" onClick={other.toggle}>Other</button>;
	}
	const f = await fixture({ side: "panel", wrap: composer => <>{composer}<OtherMic /></>,
		openMic: () => hold ? new Promise(() => {}) : Promise.reject(new DOMException("denied", "NotAllowedError")) });
	await click(byTest("side-dictation-toggle")); await f.settle();
	assert.match(notice(byTest("side-thread")).textContent ?? "", /Microphone permission denied/);
	assert.equal(notice(document.querySelector("#main")!), null);
	hold = true;
	await click(document.querySelector<HTMLElement>("#other")!); await f.settle();
	await click(mic()); await f.settle();
	assert.match(notice(document.querySelector("#main")!).textContent ?? "", /Dictation is active elsewhere/);
	assert.equal(notice(byTest("side-thread")), null);
});
