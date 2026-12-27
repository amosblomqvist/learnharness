import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Home } from "../components/home.tsx";
import { NewSession } from "../components/new-session.tsx";
import { Chat } from "../components/chat.tsx";
import { clearOpeningPrompt } from "../components/opening-prompt.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

// Ordinary one-pixel image. Real PathInput events and Chat submission, with
// synthetic storage, router, model catalog and wire acceptance.
const data = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const image = { type: "image", mimeType: "image/gif", data };
class Reader {
	result: string | null = null;
	onloadend?: () => void;
	readAsDataURL(file: File) { this.result = `data:${file.type};base64,${data}`; queueMicrotask(() => this.onloadend?.()); }
	abort() { this.result = null; this.onloadend?.(); }
}

for (const surface of ["Home", "New teaching", "New practice"] as const) test(`${surface}: clipboard images survive creation and use the native opening submission`, async () => {
	const home = surface === "Home";
	const kind = surface === "New practice" ? "practice" : undefined;
	const text = kind ? "" : "Read my diagram";
	const sourcePath = home ? "/" : "/chat/new";
	const chatId = "opening_fixture";
	const target = `/chat/${chatId}`;
	const writes: unknown[] = [];
	const openings: unknown[] = [];
	let refuseStorage = home;
	let reply!: (response: Response) => void;
	const session = new Map<string, string>();
	const local = new Map<string, string>();
	const store = (data: Map<string, string>, canWrite = () => true) => ({
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { if (!canWrite()) throw new Error("fixture quota refusal"); data.set(key, value); },
		removeItem: (key: string) => data.delete(key),
	});
	const overrides = { React, FileReader: Reader, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, sessionStorage: store(session, () => !refuseStorage) };
	const saved = Object.keys(overrides).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(overrides)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const model = { provider: "fixture", id: "model", name: "Fixture", input: ["text", "image"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, home ? <Home initialConfigured /> : <NewSession initialConfigured mode={kind ?? "teach"} />, {
			pathname: sourcePath,
			prepareDom(dom) {
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture${sourcePath}`) });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: store(local) });
				Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id } }])) });
				if (url === "/api/chats" && init?.method === "POST") { writes.push(JSON.parse(String(init.body))); return Response.json({ id: chatId }); }
				if (url === "/api/chat" && init?.method === "POST") {
					openings.push(JSON.parse(String(init.body)));
					return new Promise<Response>(resolve => { reply = resolve; });
				}
				if (url === `/api/chats/${chatId}`) return Response.json({ id: chatId, messages: [], turnInFlight: false });
				if (url === `/api/chats/${chatId}/side-chats`) return Response.json({ threads: [] });
				if (url === `/api/jobs?chatId=${chatId}`) return Response.json({ jobs: [], turnInFlight: false });
				if (url === "/api/graph") return Response.json({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] });
				if (url === "/api/graph/status" || url === "/api/graph/costs") return Response.json({ runs: [] });
				if (url === "/api/settings" || url.startsWith("/api/graph/")) return Response.json({});
				return new Response(null, { status: 404 });
			},
		});
		const sourceDraftKey = "lh:draft:" + (home ? "home:composer" : "new:composer");
		const storedSourceDraft = () => {
			window.dispatchEvent(new window.Event("pagehide"));
			return local.get(sourceDraftKey);
		};
		const field = () => fixture!.document.querySelector('[data-attachment-composer] [data-file-path-input]')!;
		const names = () => Array.from(fixture!.document.querySelectorAll('[data-testid="pending-images"] img')).map(img => img.getAttribute("alt"));
		const paste = async (name: string, mixedText = "") => {
			const file = new File([Buffer.from(data, "base64")], name, { type: image.mimeType });
			const event = new window.Event("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: { files: [file], items: [], getData: (type: string) => type === "text/plain" ? mixedText : "" } });
			await act(async () => field().dispatchEvent(event));
		};
		const submit = () => act(async () => field().closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		await paste("opening.gif", text);
		assert.deepEqual(names(), ["opening.gif"]);
		assert.equal(field().textContent, text);
		assert.equal(storedSourceDraft(), text || undefined);
		assert.equal(field().closest("form")!.querySelector("button[type=submit]")!.hasAttribute("disabled"), false);
		await submit();
		if (home) {
			assert.match(fixture.document.querySelector('[role="alert"]')?.textContent ?? "", /message is still here/);
			assert.deepEqual(names(), ["opening.gif"]);
			assert.equal(field().textContent, text);
			assert.equal(storedSourceDraft(), text, "failed opening handoff keeps the source draft");
			refuseStorage = false;
			await submit();
		}
		assert.equal(storedSourceDraft(), undefined, "successful opening handoff clears the source draft");
		assert.deepEqual(writes, [{ title: text, ...(kind ? { kind } : {}) }], "retry uses the existing creation; bytes do not enter /api/chats");
		assert.deepEqual([...session.values()].map(entry => JSON.parse(entry)), [{ text, attempted: true, imageCount: 1 }], "storage records the missing-image warning even for an image-only draft, never the bytes");
		const destination = <PathnameContext.Provider value={target}><Chat chatId={chatId} title="Fixture" kind={kind} initialConfigured initialMessages={[]} /></PathnameContext.Provider>;
		await fixture.render(destination);
		assert.deepEqual(openings, [{ chatId, input: { type: "text", text, images: [image] } }]);
		assert.ok(fixture.document.querySelector('[data-testid="user-message"] [data-testid="submitted-images"] img'));
		assert.deepEqual(names(), [], "the opening attachments move to the transcript before acceptance");
		assert.equal(field().textContent, "");
		assert.deepEqual([...session.values()].map(entry => JSON.parse(entry)), [{ text, attempted: true, imageCount: 1 }], "the in-flight opening is still recoverable");
		await paste("newer.gif");
		assert.deepEqual(names(), ["newer.gif"], "the opening in flight does not turn paste off");
		if (surface === "New teaching") {
			await act(async () => reply(Response.json({ ok: true })));
			assert.deepEqual(names(), ["newer.gif"], "acceptance clears only the captured opening attachments");
			assert.equal(field().textContent, "");
			return;
		}
		await act(async () => reply(new Response("The selected model does not support images. Your input has been kept.", { status: 400 })));
		assert.match(fixture.document.body.textContent ?? "", /selected model does not support images/);
		assert.deepEqual(names(), ["opening.gif", "newer.gif"]);
		assert.equal(field().textContent, text);
		if (home) {
			await fixture.render(null);
			await fixture.render(destination);
			assert.equal(openings.length, 1, "an attempted opening must not auto-replay on remount");
			assert.deepEqual(names(), ["opening.gif", "newer.gif"]);
			assert.equal(field().textContent, text);
		}
		await submit();
		assert.deepEqual(openings[1], { chatId, input: { type: "text", text, images: [image, image] } });
		await act(async () => reply(Response.json({ ok: true })));
		assert.deepEqual(names(), []);
	} finally {
		if (fixture) window.dispatchEvent(new window.Event("pagehide"));
		await fixture?.close();
		clearOpeningPrompt(chatId);
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
});
