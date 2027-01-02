import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Home } from "../components/home.tsx";
import { DraftShell } from "../components/new-session.tsx";
import { Chat } from "../components/chat.tsx";
import { PluginStandardComposer } from "../components/plugin-composer.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { rightPanelLayouts } from "../components/right-panel-layout.ts";
import { NATIVE_SIDE_PANEL_IDENTITY } from "../components/right-panel-state.ts";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import type { LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const error = "Fixture transcription failed";
class AudioGraph {
	state = "running"; destination = {};
	audioWorklet = { addModule: async () => {} };
	createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
}
class Worklet {
	static current: Worklet;
	failFlush = false;
	constructor() { Worklet.current = this; }
	port = {
		onmessage: (_event: { data: unknown }) => {},
		postMessage: (message: { type: string }) => {
			if (message.type === "flush") {
				if (this.failFlush) throw new Error("fixture port unavailable");
				this.port.onmessage({ data: { type: "audio", buffer: new Int16Array([1, 2]) } });
				this.port.onmessage({ data: { type: "flushed" } });
			}
		},
	};
	connect() {} disconnect() {}
}
const lesson: LhMessage[] = [{
	id: "question", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1,
	stopReason: "toolUse", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	content: [{ type: "text", text: "Synthetic lesson." }, { type: "toolCall", id: "pending", name: "recall", arguments: { question: "Explain the result", correctAnswer: "Fixture" } }],
}];

async function fixture(pathname: string, component: React.ReactNode, messages = lesson, sessionKind?: () => unknown) {
	let rejectClip: ((response: Response) => void) | undefined;
	let uploads = 0, posts = 0, preparations = 0;
	const f = await mountPluginChrome({ activate(ctx) {
		ctx.registerSubmissionInterceptor({ id: "observe", intercept() { preparations++; return null; } });
	} }, component, {
		pathname,
		prepareDom(dom) {
			const values = new Map<string, string>();
			const previous = new Map<string, PropertyDescriptor | undefined>();
			for (const [key, value] of Object.entries({
				AudioContext: AudioGraph, AudioWorkletNode: Worklet, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
				DOMRect: class {
					constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
					get left() { return this.x; } get right() { return this.x + this.width; }
					get top() { return this.y; } get bottom() { return this.y + this.height; }
				},
				navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
				location: new URL(`http://fixture${pathname}`),
				localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) },
			})) {
				previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
				Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
			}
			Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(dom.window.HTMLElement.prototype, "animate", { configurable: true, value: () => ({ cancel() {}, finished: Promise.resolve() }) });
			return () => { for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/settings") return Response.json({ settings: { version: 1, dictation: { engine: "parakeet" } }, dictationEngine: "parakeet" });
			if (url === "/api/stt/local") return Response.json({ model: { state: "ready" } });
			if (url === "/api/stt/transcribe/parakeet") { uploads++; return new Promise<Response>(resolve => { rejectClip = resolve; }); }
			if (init?.method === "POST") { posts++; return Response.json({ message: "Unexpected POST" }, { status: 500 }); }
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/chats/one") return Response.json({ id: "one", messages, sessionKind: sessionKind?.() });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [], answering: {} });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			if (url === "/api/chats") return Response.json({ chats: [] });
			if (url === "/api/graph") return Response.json({ propositions: [], chains: [], sessions: [] });
			if (url === "/api/graph/costs") return Response.json(null);
			throw new Error(`Unexpected fixture request: ${url}`);
		},
	});
	await act(async () => { notifySettingsSaved("dictation"); });
	return { ...f, uploads: () => uploads, posts: () => posts, preparations: () => preparations,
		async settle(response = Response.json({ message: error }, { status: 502 })) {
			assert.ok(rejectClip, "continuation must first finish the actual recording");
			await act(async () => { rejectClip!(response); });
			rejectClip = undefined;
		},
		async dictate() {
			await f.click(f.document.querySelector<HTMLElement>('[data-testid="dictation-toggle"]')!);
			assert.ok(f.document.querySelector('[data-testid="dictation-bar"]'), "recording started");
		},
	};
}
function field(selector = "[data-file-path-input]") { return document.querySelector<HTMLElement>(selector)!; }
async function type(text: string, selector?: string) {
	await act(async () => { const editor = field(selector); editor.textContent = text; editor.dispatchEvent(new window.Event("input", { bubbles: true })); });
}
function expectFailure() { assert.equal(document.querySelector('[data-testid="dictation-error-notice"] [role="alert"]')?.textContent, error); }
async function submitForm(button: HTMLButtonElement) {
	assert.equal(button.disabled, false);
	await act(async () => { button.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
}

test("Home aborts pending session creation and retains the typed draft on failed speech", async () => {
	const f = await fixture("/", <Home initialConfigured={false} rendering={false} />);
	try {
		await type("typed topic"); await f.dictate();
		await act(async () => { field().dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })); });
		await f.settle(); expectFailure();
		assert.equal(field().textContent, "typed topic"); assert.equal(f.posts(), 0);
		assert.equal(document.querySelector('[role="dialog"]'), null, "no intercepted setup navigation either");
	} finally { await f.close(); }
});

test("DraftShell aborts pending send on provider failure and allows an explicit new send", async () => {
	const sent: string[] = [];
	function Draft() { const [text, setText] = useState("typed topic"); return <DraftShell busy={false} text={text} onChange={setText} onSend={() => { sent.push(text); }} />; }
	const f = await fixture("/chat/new", <Draft />);
	try {
		await f.dictate(); const send = () => document.querySelector<HTMLButtonElement>('[aria-label="Send"]')!;
		await submitForm(send()); assert.deepEqual(sent, []); await f.settle(); expectFailure();
		assert.equal(field().textContent, "typed topic"); assert.deepEqual(sent, []);
		await submitForm(send()); assert.deepEqual(sent, ["typed topic"]);
	} finally { await f.close(); }
});

test("DraftShell retains salvaged speech without implicitly sending an incomplete recording", async () => {
	const sent: string[] = [];
	function Draft() { const [text, setText] = useState("typed topic"); return <DraftShell busy={false} text={text} onChange={setText} onSend={() => { sent.push(text); }} />; }
	const f = await fixture("/chat/new", <Draft />);
	try {
		await f.dictate();
		Worklet.current.port.onmessage({ data: { type: "audio", buffer: new Int16Array([1, 2]) } });
		Worklet.current.failFlush = true;
		const send = () => document.querySelector<HTMLButtonElement>('[aria-label="Send"]')!;
		await submitForm(send());
		await f.settle(Response.json({ text: "salvaged words" }));
		assert.equal(field().textContent, "typed topic salvaged words");
		assert.match(document.querySelector('[data-testid="dictation-error-notice"] [role="alert"]')?.textContent ?? "", /Audio capture did not finish/);
		assert.deepEqual(sent, []);
		await submitForm(send());
		assert.deepEqual(sent, ["typed topic salvaged words"]);
	} finally { await f.close(); }
});

test("Chat answer preparation aborts before interceptors and releases reservation on failed speech", async () => {
	const f = await fixture("/chat/one", <Chat chatId="one" title="Synthetic lesson" initialMessages={lesson} />);
	try {
		const selector = '[data-testid="answer-field"] [data-file-path-input]';
		await type("typed answer", selector); await f.dictate();
		const submit = () => document.querySelector<HTMLButtonElement>('[type="submit"]')!;
		await submitForm(submit()); await f.settle(); expectFailure();
		assert.equal(field(selector).textContent, "typed answer"); assert.equal(f.posts(), 0); assert.equal(f.preparations(), 0);
		assert.equal(submit().disabled, false);
		await submitForm(submit()); assert.equal(f.preparations(), 1, "retry may reserve a new attempt");
	} finally { await f.close(); }
});

test("native check reveal via click, reading input or bare Enter aborts on failed speech", async () => {
	const messages: LhMessage[] = [
		{ ...lesson[0]!, id: "probe", content: [{ type: "toolCall", id: "done", name: "probe_done", arguments: {} }] } as LhMessage,
		{ id: "done-result", role: "toolResult", toolCallId: "done", toolName: "probe_done", content: [{ type: "text", text: "Done" }], details: { ok: true }, isError: false, timestamp: 2 },
		{ ...lesson[0]!, content: [{ type: "text", text: "Synthetic lesson." }, { type: "toolCall", id: "pending", name: "explain", arguments: { type: "check", nodeId: "node", question: "Explain the result", correctAnswer: "Fixture" } }] } as LhMessage,
	];
	const f = await fixture("/chat/one", <Chat chatId="one" title="Synthetic lesson" initialMessages={messages} />, messages);
	try {
		const selector = '[data-testid="reading-thinking-field"] [data-file-path-input]';
		const reveal = () => document.querySelector<HTMLElement>('[data-testid="teach-check-reveal"]')!;
		const enter = (target: HTMLElement) => act(async () => { target.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })); });
		assert.ok(reveal()); await type("existing reading", selector);
		for (const action of [() => f.click(reveal()), () => enter(field(selector)), () => enter(document.body)]) {
			await f.dictate(); await action(); await f.settle(); expectFailure();
			assert.ok(reveal(), "check remains unrevealed"); assert.equal(field(selector).textContent, "existing reading");
		}
		await f.click(reveal()); assert.equal(reveal(), null, "explicit retry reveals the check");
	} finally { await f.close(); }
});

test("Plugin standard composer keeps its draft and does not report transcription as a plugin callback failure", async () => {
	const sent: string[] = [], reported: unknown[] = [];
	function Draft() { const [value, setValue] = useState("typed message"); return <PluginStandardComposer composer={{ value, onChange: setValue, onSend: () => { sent.push(value); } }} dictation={{ onTranscript: setValue }} model={{ value: undefined, onChange() {} }} thinking={{ model: undefined, value: "off", onChange() {} }} onError={error => reported.push(error)} />; }
	const f = await fixture("/plugins/fixture/overview", <Draft />);
	try {
		await f.dictate(); const send = () => document.querySelector<HTMLButtonElement>('[aria-label="Send"]')!;
		await submitForm(send()); await f.settle(); expectFailure();
		assert.equal(field('[role="textbox"]').textContent, "typed message"); assert.deepEqual(sent, []); assert.deepEqual(reported, []);
		await submitForm(send()); assert.deepEqual(sent, ["typed message"]);
	} finally { await f.close(); }
});

test("PluginStandardComposer latches in-flight send during async dictation.finish() and releases latch afterward (PH-5)", async () => {
	const sent: string[] = [], reported: unknown[] = [];
	function Draft() {
		const [value, setValue] = useState("typed message");
		return <PluginStandardComposer
			composer={{ value, onChange: setValue, onSend: () => { sent.push(value); } }}
			dictation={{ onTranscript: text => setValue(prev => `${prev} ${text}`) }}
			model={{ value: undefined, onChange() {} }}
			thinking={{ model: undefined, value: "off", onChange() {} }}
			onError={error => reported.push(error)}
		/>;
	}
	const f = await fixture("/plugins/fixture/overview", <Draft />);
	try {
		await f.dictate();
		const send = () => document.querySelector<HTMLButtonElement>('[aria-label="Send"]')!;
		// Rapid double-submit while dictation.finish() is awaiting batch transcription.
		await submitForm(send());
		await submitForm(send());
		assert.deepEqual(sent, []);
		await f.settle(Response.json({ text: "spoken tail" }));
		assert.equal(sent.length, 1, "double submit during stopping must invoke onSend once");
		assert.deepEqual(reported, []);
		// Latch must be released in finally so subsequent sends work normally.
		await submitForm(send());
		assert.equal(sent.length, 2);
	} finally { await f.close(); }
});

for (const cancelVia of ["global-cancel", "signal-abort"] as const) {
	test(`PluginStandardComposer never triggers onSend when dictation is cancelled mid-stop via ${cancelVia} (PH-5)`, async () => {
		const sent: string[] = [], reported: unknown[] = [];
		const scope = new AbortController();
		function Draft() {
			const [value, setValue] = useState("typed draft");
			return <PluginStandardComposer
				composer={{ value, onChange: setValue, onSend: () => { sent.push(value); } }}
				dictation={{ onTranscript: text => setValue(prev => `${prev} ${text}`) }}
				model={{ value: undefined, onChange() {} }}
				thinking={{ model: undefined, value: "off", onChange() {} }}
				onError={error => reported.push(error)}
				signal={scope.signal}
			/>;
		}
		const f = await fixture("/plugins/fixture/overview", <Draft />);
		try {
			await f.dictate();
			const send = () => document.querySelector<HTMLButtonElement>('[aria-label="Send"]')!;
			await submitForm(send());
			assert.deepEqual(sent, []);
			await act(async () => {
				if (cancelVia === "global-cancel") window.dispatchEvent(new window.CustomEvent("lh:kbd-cancel-dictation"));
				else scope.abort();
			});
			assert.deepEqual(sent, [], "cancelling dictation mid-stop must never invoke composer.onSend");
			assert.deepEqual(reported, [], "dictation cancellation must not be reported as a plugin callback failure");
			assert.equal(document.querySelector("[data-dictation-error]"), null, "explicit cancellation must not show a dictation error");
			assert.equal(field('[role="textbox"]').textContent, "typed draft");
			if (cancelVia === "global-cancel") {
				// Latch must be released so an explicit subsequent send succeeds.
				await submitForm(send());
				assert.deepEqual(sent, ["typed draft"]);
			}
		} finally { await f.close(); }
	});
}

test("side send, close and navigation leave the companion and draft intact on failed speech", async () => {
	const messages: LhMessage[] = [
		{ ...lesson[0]!, id: "earlier", content: [{ type: "text", text: "Earlier lesson." }], stopReason: "stop" } as LhMessage,
		{ role: "user", id: "learner", timestamp: 2, content: "I follow." },
		...lesson,
	];
	const f = await fixture("/chat/one", <Chat chatId="one" title="Synthetic lesson" initialMessages={messages} />, messages);
	try {
		const earlier = () => document.querySelector<HTMLElement>('[data-side-segment-id="earlier"]')!;
		const current = () => document.querySelector<HTMLElement>('[data-side-segment-id="question"]')!;
		await f.click(earlier());
		const input = () => document.querySelector<HTMLTextAreaElement>('[data-testid="side-thread-input"]')!;
		assert.ok(input());
		const mic = () => document.querySelector<HTMLElement>('[data-testid="side-dictation-toggle"]')!;
		await f.click(mic()); await f.click(mic()); await f.settle(Response.json({ text: "existing question" }));
		assert.equal(input().value, "existing question");
		const send = () => document.querySelector<HTMLElement>('[aria-label="Send side question"]')!;
		const close = () => document.querySelector<HTMLElement>('[aria-label="Close side conversation"]')!;
		for (const action of [send, close, current]) {
			await f.click(mic());
			await f.click(action()); await f.settle();
			assert.ok(input(), "companion remains open");
			assert.equal(input().value, "existing question");
			assert.match(document.querySelector('[data-testid="side-thread"]')!.textContent!, new RegExp(error));
			assert.equal(f.posts(), 0);
		}
		await f.click(close()); assert.equal(input(), null, "explicit retry closes after failure");
	} finally { await f.close(); }
});

test("losing the kind mid-recording still lets the learner finish side dictation", async () => {
	const handlers = new Map<string, (data: string) => void>();
	const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
	let available = true;
	const f = await fixture("/chat/one", <ServerEventsProvider connect={connect}><Chat chatId="one" title="Synthetic lesson" initialMessages={lesson} kind="fixture:teaching" initialShape="teaching" /></ServerEventsProvider>, lesson, () => ({ available, shape: "teaching", reason: "Kind missing" }));
	try {
		await f.click(document.querySelector<HTMLElement>('[data-side-segment-id="question"]')!);
		const mic = () => document.querySelector<HTMLElement>('[data-testid="side-dictation-toggle"]')!;
		await f.click(mic());
		available = false;
		await act(async () => handlers.get("plugins-changed")!("{}"));
		assert.match(document.querySelector('[data-testid="side-thread"]')?.textContent ?? "", /Kind missing/);
		await f.click(mic());
		await f.settle(Response.json({ text: "kept dictated words" }));
		assert.equal(document.querySelector<HTMLTextAreaElement>('[data-testid="side-thread-input"]')!.value, "kept dictated words");
		assert.equal(f.posts(), 0);
	} finally { await f.close(); }
});

test("a held side dictation close or switch cannot undo newer pin, float or hide choices", async () => {
	const messages: LhMessage[] = [
		{ ...lesson[0]!, id: "earlier", content: [{ type: "text", text: "Earlier lesson." }], stopReason: "stop" } as LhMessage,
		{ role: "user", id: "learner", timestamp: 2, content: "I follow." },
		...lesson,
	];
	const chat = <Chat chatId="one" title="Synthetic lesson" initialMessages={messages} />;
	const activity = (hidden = false) => <React.Activity mode={hidden ? "hidden" : "visible"}>{chat}</React.Activity>;
	const f = await fixture("/chat/one", activity(), messages);
	const click = async (selector: string) => { const element = document.querySelector<HTMLElement>(selector); assert.ok(element, selector); await f.click(element); };
	const layout = () => rightPanelLayouts(document).get(["session", "one"]);
	const native = (segmentId: string) => ({ id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread: { threadId: `side_${segmentId}`, segmentId } });
	const popover = () => document.querySelector('[data-testid="side-thread-popover"]');
	const dock = () => document.querySelector('[data-testid="side-thread-panel"]');
	const step = () => document.querySelector('[data-testid="side-current-step"]');
	const mic = () => click('[data-testid="side-dictation-toggle"]');
	const pin = () => click('[aria-label="Dock side conversation"]');
	const float = () => click('[aria-label="Float side conversation"]');
	const close = () => click('[aria-label="Close side conversation"]');
	const switchStep = () => click('[data-testid="side-current-step"]');
	const finish = () => f.settle(Response.json({ text: "kept words" }));
	try {
		await click('[data-side-segment-id="earlier"]');
		await mic(); await close(); // waits for transcription response
		await pin();
		assert.deepEqual(layout().entries, [native("earlier")]);
		await finish();
		assert.ok(dock(), "late floating Close must not close a newly pinned view");
		assert.deepEqual(layout().entries, [native("earlier")]);
		assert.match(document.querySelector<HTMLTextAreaElement>('[data-testid="side-thread-input"]')!.value, /kept words/);
		const serialized = localStorage.getItem("lh:right-panel-layout");
		assert.ok(serialized && !serialized.includes("kept words"), "unsent draft never enters browser layout");
		const retainedPanel = findCurrentSurfaceBoundary(document)?.rightPanel;
		await f.render(activity(true));
		assert.equal(localStorage.getItem("lh:right-panel-layout"), serialized);
		await f.render(activity());
		assert.equal(findCurrentSurfaceBoundary(document)?.rightPanel, retainedPanel, "Activity retained the same Chat instance");
		assert.ok(dock()); assert.ok(step(), "exact earlier blank dock restores instead of the current step");
		assert.deepEqual(layout().entries, [native("earlier")]);
		// React initializes the controlled textarea through defaultValue;
		// linkedom does not implement that property-to-textContent reflection.
		assert.match(document.querySelector<HTMLTextAreaElement>('[data-testid="side-thread-input"]')!.defaultValue, /kept words/, "the existing same-mount draft map survives Activity");

		await mic(); await close(); await float(); await finish();
		assert.ok(popover(), "late docked Close must not close a newly floated view");
		assert.deepEqual(layout().entries, []);

		await pin(); await mic(); await switchStep(); await float(); await finish();
		assert.ok(popover());
		assert.ok(step(), "late switch cannot change a subsequently floated conversation");
		assert.deepEqual(layout().entries, []);

		await pin(); await mic(); await switchStep();
		await click('[aria-label="Hide right panel"]');
		await finish();
		assert.ok(dock()); assert.equal(step(), null, "chosen switch may still complete within the retained dock");
		assert.deepEqual(layout().entries, [native("question")]);
		assert.equal(layout().visible, false, "identity replacement must not reveal a panel hidden while dictation settles");
		assert.equal(findCurrentSurfaceBoundary(document)?.rightPanel?.getSnapshot().visible, false);
		await click('[aria-label="Show right panel"]'); await close();
		assert.equal(dock(), null); assert.deepEqual(layout().entries, []);
		assert.equal(f.posts(), 0, "no side question or other record mutation was submitted");
	} finally { await f.close(); }
});
