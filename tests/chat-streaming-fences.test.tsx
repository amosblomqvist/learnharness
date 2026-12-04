import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "../components/chat.tsx";
import { applyExpandByDefault, toggleAllDisclosures } from "../components/disclosure-store.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginCodeBlockProps } from "../src/core/plugins.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (content: unknown[], stopReason = "stop") => ({ role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, usage, stopReason, content });
const frame = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);

/** Production Chat, reattaching to a running turn (the resume path, not a
 * POST), with a fixture renderer for ```lesson fences. */
async function resumedChat(saved: LhMessage) {
	const mounts: Pick<PluginCodeBlockProps, "source" | "incomplete">[] = [];
	let push!: (event: unknown) => void, close!: () => void;
	const body = new ReadableStream<Uint8Array>({ start(controller) {
		push = event => controller.enqueue(frame(event));
		close = () => { controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n")); controller.close(); };
	} });
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	const restoreObserver = () => { if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver"); };
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>>;
	try {
		fixture = await mountPluginChrome({ activate(ctx) {
			ctx.registerCodeBlock({ language: "lesson", mount(container, block) {
				mounts.push({ source: block.source.trim(), incomplete: block.incomplete });
				container.textContent = `lesson: ${block.source}`;
			} });
		} }, <Chat chatId="one" title="Streaming fences" initialMessages={[saved]} initiallyInFlight />, {
			pathname: "/chat/one", prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const saved = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]]
					.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				const values = new Map<string, string>();
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			}, fetch: async input => {
				const url = String(input);
				if (url === "/api/chats/one/stream") return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
				if (url === "/api/chats/one") return Response.json({ id: "one", messages: [saved] });
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url.startsWith("/api/jobs")) return Response.json({ jobs: [], turnInFlight: true });
				return Response.json({});
			},
		});
	} catch (error) { restoreObserver(); throw error; }
	const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
	return {
		mounts, push, settle, document: fixture.document,
		async finish() {
			try {
				push({ type: "agent_end", messages: [] });
				close();
				await settle();
			} finally { await fixture.close(); restoreObserver(); }
		},
	};
}

// Only the message still streaming tells Markdown its trailing fence is unfinished.
test("only the streaming message's open fence is incomplete; it compiles once the message ends", async () => {
	// A settled message (stopped mid-fence) keeps compiling as complete source.
	const stopped = { ...assistant([{ type: "text", text: "Stopped early:\n\n```lesson\nsaved half" }], "aborted"), id: "stopped" } as unknown as LhMessage;
	const { mounts, push, settle, document, finish } = await resumedChat(stopped);
	try {
		await settle();
		assert.deepEqual(mounts, [{ source: "saved half", incomplete: false }], "a settled message is never animating");
		mounts.length = 0;

		push({ type: "agent_start" });
		push({ type: "message_start", message: assistant([{ type: "text", text: "Diagram:\n\n```lesson\n\\usepackage{circ" }]) });
		await settle();
		const open = assistant([{ type: "text", text: "Diagram:\n\n```lesson\n\\usepackage{circuitikz}" }]);
		push({ type: "message_update", message: open });
		await settle();
		assert.ok(mounts.length > 0, "the streaming fence reaches the plugin renderer");
		assert.ok(mounts.every(mount => mount.incomplete), `partial fences stay incomplete while streaming: ${JSON.stringify(mounts)}`);
		mounts.length = 0;

		// The server flushes the last update before the boundary, so message_end
		// usually repeats it verbatim: only the ended message finishes the fence.
		push({ type: "message_end", message: open });
		await settle();
		assert.deepEqual(mounts.at(-1), { source: "\\usepackage{circuitikz}", incomplete: false }, "the ended message compiles its fence, though its text did not change");
		mounts.length = 0;

		// Mermaid keeps its own waiting placeholder while its message streams.
		// (Before the send_to_user step: text after delivered prose is a recap and folds into thinking.)
		const busyMermaid = () => document.querySelectorAll('[data-testid="md-mermaid"][aria-busy="true"]').length;
		push({ type: "message_start", message: assistant([{ type: "text", text: "Flow:\n\n```mermaid\ngraph TD\nA-->" }]) });
		await settle();
		assert.equal(busyMermaid(), 1);
		const flow = assistant([{ type: "text", text: "Flow:\n\n```mermaid\ngraph TD\nA-->B" }]);
		push({ type: "message_update", message: flow });
		await settle();
		assert.equal(busyMermaid(), 1, "still streaming, still waiting");
		push({ type: "message_end", message: flow });
		await settle();
		assert.equal(busyMermaid(), 0, "an ended message no longer waits, though its text did not change");
		assert.ok(document.querySelector('[data-testid="md-mermaid"]'), "the chart (or its readable error) replaces the placeholder");

		// send_to_user prose streams as tool arguments but renders as a text part.
		const sent = (message: string) => assistant([{ type: "toolCall", id: "send-1", name: "send_to_user", arguments: { message } }], "toolUse");
		push({ type: "message_start", message: sent("Sent:\n\n```lesson\n\\draw (0,0) --") });
		await settle();
		const sentOpen = sent("Sent:\n\n```lesson\n\\draw (0,0) -- (1,0);");
		push({ type: "message_update", message: sentOpen });
		await settle();
		const drawn = () => mounts.filter(mount => mount.source.startsWith("\\draw"));
		assert.ok(drawn().length > 0, "the send_to_user fence reaches the plugin renderer");
		assert.ok(drawn().every(mount => mount.incomplete), `a streaming send_to_user fence stays incomplete: ${JSON.stringify(mounts)}`);
		push({ type: "message_end", message: sentOpen });
		await settle();
		assert.deepEqual(drawn().at(-1), { source: "\\draw (0,0) -- (1,0);", incomplete: false }, "the ended send_to_user message compiles its fence");
	} finally {
		await finish();
	}
});

// Thinking renders through the same Markdown: while its block still streams,
// a half-written fence in it shows source instead of compiling on every delta.
test("a streaming thinking block's open fence is incomplete; it compiles once the block stops streaming", async () => {
	// Every thinking block starts open, so its Markdown mounts.
	toggleAllDisclosures("agentThinking", false);
	// A settled thinking block (followed by its answer) compiles as complete source.
	const earlier = { ...assistant([{ type: "thinking", thinking: "Earlier:\n\n```lesson\nsaved half" }, { type: "text", text: "Done." }]), id: "earlier" } as unknown as LhMessage;
	const fixture = await resumedChat(earlier).catch(error => { applyExpandByDefault("agentThinking", false); throw error; });
	const { mounts, push, settle, document, finish } = fixture;
	try {
		await settle();
		assert.deepEqual(mounts, [{ source: "saved half", incomplete: false }], "a settled thinking block is never animating");
		mounts.length = 0;

		push({ type: "agent_start" });
		push({ type: "message_start", message: assistant([{ type: "thinking", thinking: "Plan:\n\n```lesson\n\\usepackage{circ" }]) });
		await settle();
		const thinking = { type: "thinking", thinking: "Plan:\n\n```lesson\n\\usepackage{circuitikz}" };
		push({ type: "message_update", message: assistant([thinking]) });
		await settle();
		assert.ok(mounts.length > 0, "the thinking fence reaches the plugin renderer");
		assert.ok(mounts.every(mount => mount.incomplete), `partial fences in thinking stay incomplete while it streams: ${JSON.stringify(mounts)}`);
		mounts.length = 0;

		// The answer starts: the thinking block is no longer streaming, so its fence compiles.
		const answered = assistant([thinking, { type: "text", text: "Answer." }]);
		push({ type: "message_update", message: answered });
		await settle();
		assert.deepEqual(mounts.at(-1), { source: "\\usepackage{circuitikz}", incomplete: false }, "the finished thinking block compiles its fence, though its text did not change");
		push({ type: "message_end", message: answered });
		await settle();

		// Mermaid in thinking keeps its waiting placeholder while the block streams.
		const busyMermaid = () => document.querySelectorAll('[data-testid="md-mermaid"][aria-busy="true"]').length;
		const flow = { type: "thinking", thinking: "Flow:\n\n```mermaid\ngraph TD\nA-->B" };
		push({ type: "message_start", message: assistant([flow]) });
		await settle();
		assert.equal(busyMermaid(), 1, "streaming thinking, still waiting");
		push({ type: "message_update", message: assistant([flow, { type: "text", text: "Answer." }]) });
		await settle();
		assert.equal(busyMermaid(), 0, "finished thinking no longer waits, though its text did not change");
	} finally {
		// Back to the setting once nothing is mounted to follow it.
		try { await finish(); } finally { applyExpandByDefault("agentThinking", false); }
	}
});
