import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import { readSourceText, sourceElements } from "../components/selection-text.ts";
import type { LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

async function withStreamingTranscript(messages: LhMessage[], check: (document: Document, emit: (event: object) => Promise<void>) => Promise<void>) {
	let writer!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
	const emit = async (event: object) => {
		await act(async () => { writer.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)); });
	};
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		// Exercise the live cards and the step rules inside the disclosure.
		const chat = <AppearanceProvider initialTheme={DEFAULT_THEME} initialAppearance={{ expandByDefault: { agentThinking: true } }}>
			<Chat chatId="one" title="Markdown fixture" initialMessages={messages} initiallyInFlight />
		</AppearanceProvider>;
		fixture = await mountPluginChrome({ activate() {} }, chat, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const saved = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]]
					.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				const values = new Map<string, string>();
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async input => {
				const url = String(input);
				if (url === "/api/themes") return Response.json({ themes: [DEFAULT_THEME] });
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/one") return Response.json({ id: "one", messages });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: true });
				if (url === "/api/chats/one/stream") return new Response(stream);
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		await check(fixture.document, emit);
	} finally {
		await fixture?.close();
		// The fixture unmount detaches the consume; unblock the synthetic reader.
		try { writer.close(); } catch { /* already cancelled by the reader */ }
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
}

test("the real transcript repairs only the arriving Markdown part, and finishes it before the turn settles", async () => {
	const previous: LhMessage = { ...fauxAssistantMessage("before **literal"), id: "previous" };
	await withStreamingTranscript([previous], async (document, emit) => {
		const frame = (type: string, message: LhMessage) => emit({ type, message });
		const source = () => sourceElements(document, "active");
		const partial = { ...fauxAssistantMessage("a **bold"), id: "active" };
		assert.equal(readSourceText(sourceElements(document, "previous")).text, "before **literal");
		await frame("message_start", partial);
		assert.equal(source()[0]?.querySelector("strong")?.textContent, "bold");
		assert.equal(readSourceText(sourceElements(document, "previous")).text, "before **literal");

		// Provider-native reasoning may follow prose, but the transcript puts it above prose.
		const thinking = { ...partial, content: [...partial.content, { type: "thinking" as const, thinking: "One more thought" }] };
		await frame("message_update", thinking);
		assert.equal(readSourceText(source()).text, "a **bold", "the preceding prose is already complete");
		assert.match(document.body.textContent ?? "", /Thinking\.\.\./);

		const output = { ...thinking, stopReason: "toolUse" as const, content: [...thinking.content, fauxToolCall("send_to_user", { message: "next **emphasis" }, { id: "send" })] };
		await frame("message_update", output);
		assert.equal(source()[0]?.querySelector("strong"), null);
		assert.equal(source()[1]?.querySelector("strong")?.textContent, "emphasis");
		await frame("message_end", output);
		// No [DONE] or canonical GET yet: this is the same native-source wrapper.
		assert.equal(source()[1]?.querySelector("strong"), null);
		assert.equal(readSourceText(source()).text, "a **bold\nnext **emphasis");
	});
});

const toolStep = (toolName: string) => ({
	...fauxAssistantMessage([fauxToolCall(toolName, {}, { id: `call-${toolName}` })], { stopReason: "toolUse" }), id: `step-${toolName}`,
});
const settledTool: LhMessage[] = [toolStep("ls"), {
	id: "result-ls", role: "toolResult", toolName: "ls", toolCallId: "call-ls", content: [fauxText("fixture.txt")], details: null, isError: false, timestamp: 2,
}];
const earlierProse: LhMessage[] = [{ ...fauxAssistantMessage("Fixture prose"), id: "earlier-prose" }];
const countDividers = (document: Document) => document.querySelectorAll('[data-session-find-root] [data-slot="separator"]').length;
const reportExecution = (toolName: string, isError: boolean) => ({
	type: "tool_execution_end", toolName, toolCallId: `call-${toolName}`, isError,
	result: { content: [fauxText(isError ? "Invalid fixture input" : "Accepted")], details: isError ? null : { ok: true } },
});

test("live plan_init, its hidden ACK, and the next plain tool don't flash a divider", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const plan = toolStep("plan_init");
		const livePlan = '[data-testid="live-tool-card"][data-tool="plan_init"]';
		await emit({ type: "message_start", message: plan });
		assert.ok(document.querySelector(livePlan));
		assert.equal(countDividers(document), 0, "while receiving plan arguments");
		await emit({ type: "message_end", message: plan });
		await emit(reportExecution("plan_init", false));
		assert.equal(document.querySelector(livePlan), null);
		assert.equal(countDividers(document), 0, "after the plan ACK");
		await emit({ type: "message_start", message: toolStep("read") });
		assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="read"]'));
		assert.equal(countDividers(document), 0, "when the next plain tool appears");
	});
});

test("the rule after prose survives a plan ACK without adding another rule before the next plain tool", async () => {
	await withStreamingTranscript(earlierProse, async (document, emit) => {
		const plan = toolStep("plan_init");
		const livePlan = '[data-testid="live-tool-card"][data-tool="plan_init"]';
		await emit({ type: "message_start", message: plan });
		assert.ok(document.querySelector(livePlan));
		assert.equal(countDividers(document), 1, "while receiving plan arguments");
		await emit({ type: "message_end", message: plan });
		await emit(reportExecution("plan_init", false));
		assert.equal(document.querySelector(livePlan), null);
		assert.equal(countDividers(document), 1, "after the plan ACK");
		await emit({ type: "message_start", message: toolStep("read") });
		assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="read"]'));
		assert.equal(countDividers(document), 1, "when the next plain tool appears");
	});
});

test("Retrying replaces a plain live tool trace without introducing a divider", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const read = toolStep("read");
		await emit({ type: "message_start", message: read });
		assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="read"]'));
		assert.equal(countDividers(document), 0);
		await emit({ type: "message_end", message: read });
		await emit(reportExecution("read", true));
		assert.equal(document.querySelector('[data-testid="tool-retry"]')?.textContent?.trim(), "Retrying…");
		assert.equal(countDividers(document), 0, "after a plain tool fails");
		await emit({ type: "message_start", message: toolStep("find") });
		assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="find"]'));
		assert.equal(countDividers(document), 0, "when the next plain tool appears");
	});
});

test("a divider can change when a special live tool becomes a plain retry trace", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const probe = toolStep("probe_done");
		const liveProbe = '[data-testid="live-tool-card"][data-tool="probe_done"]';
		await emit({ type: "message_start", message: { ...probe, content: [] } });
		assert.equal(countDividers(document), 0, "while the Thinking row is empty");
		await emit({ type: "message_update", message: probe });
		assert.ok(document.querySelector(liveProbe));
		assert.equal(countDividers(document), 1, "when the special card appears");
		await emit({ type: "message_end", message: probe });
		assert.equal(countDividers(document), 1, "while the tool is executing");
		await emit(reportExecution("probe_done", true));
		assert.equal(document.querySelector(liveProbe), null);
		assert.equal(document.querySelector('[data-testid="tool-retry"]')?.textContent?.trim(), "Retrying…");
		assert.equal(countDividers(document), 0, "when the special card becomes a plain retry trace");
	});
});

for (const previous of ["plain tool", "prose"] as const) {
	test(`an empty Thinking row after ${previous} has the same divider as the plain tool that replaces it`, async () => {
		const history = previous === "plain tool" ? settledTool : earlierProse;
		const separators = previous === "plain tool" ? 0 : 1;
		await withStreamingTranscript(history, async (document, emit) => {
			const read = toolStep("read");
			const placeholder = '[data-slot="collapsible-trigger"]';
			await emit({ type: "message_start", message: { ...read, content: [] } });
			const trigger = document.querySelector(placeholder);
			assert.match(trigger?.textContent ?? "", /Thinking/);
			assert.equal(countDividers(document), separators, "while the Thinking row is empty");
			await emit({ type: "message_update", message: read });
			assert.equal(document.querySelectorAll(placeholder).length, 1);
			assert.equal(document.querySelector(placeholder), trigger, "the same disclosure now holds the live tool");
			assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="read"]'));
			assert.equal(countDividers(document), separators, "when the tool replaces the placeholder");
			await emit({ type: "message_end", message: read });
			await emit(reportExecution("read", false));
			assert.ok(document.querySelector('[data-testid="tool-call-card"][data-tool="read"]'));
			assert.equal(countDividers(document), separators, "after the tool finishes");
		});
	});
}

test("a divider appears once real thinking arrives after a plain tool", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const empty = { ...fauxAssistantMessage([]), id: "thinking" };
		await emit({ type: "message_start", message: empty });
		assert.match(document.querySelector('[data-slot="collapsible-trigger"]')?.textContent ?? "", /Thinking/);
		assert.equal(countDividers(document), 0, "while the Thinking row is empty");
		const thought = { ...empty, content: [fauxThinking("First thought")] };
		await emit({ type: "message_update", message: thought });
		assert.equal(countDividers(document), 1, "after the first thinking token");
		await emit({ type: "message_end", message: thought });
		assert.equal(countDividers(document), 1, "after the reasoning finishes");
	});
});

test("the rule after prose stays as Thinking becomes a blank text frame and then prose", async () => {
	await withStreamingTranscript(earlierProse, async (document, emit) => {
		const empty = { ...fauxAssistantMessage([]), id: "next-prose" };
		const placeholder = '[data-slot="collapsible-trigger"]';
		await emit({ type: "message_start", message: empty });
		assert.match(document.querySelector(placeholder)?.textContent ?? "", /Thinking/);
		assert.equal(countDividers(document), 1, "while the Thinking row is empty");
		await emit({ type: "message_update", message: { ...empty, content: [fauxText("")] } });
		assert.equal(document.querySelector(placeholder), null);
		assert.equal(readSourceText(sourceElements(document, empty.id)).text, "");
		assert.equal(countDividers(document), 1, "while the prose part is blank");
		await emit({ type: "message_update", message: { ...empty, content: [fauxText("Next prose token")] } });
		assert.equal(readSourceText(sourceElements(document, empty.id)).text, "Next prose token");
		assert.equal(countDividers(document), 1, "after the first prose token");
	});
});

test("a blank text part does not draw a divider until prose arrives after a plain tool", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const empty = { ...fauxAssistantMessage([fauxText("")]), id: "prose" };
		await emit({ type: "message_start", message: empty });
		assert.ok(sourceElements(document, empty.id)[0], "the source passage anchor is already present");
		assert.equal(countDividers(document), 0, "while the prose row is empty");
		await emit({ type: "message_update", message: { ...empty, content: [fauxText("First prose token")] } });
		assert.equal(readSourceText(sourceElements(document, empty.id)).text, "First prose token");
		assert.equal(countDividers(document), 1, "after the first prose token");
	});
});

test("an open saved READ image survives nearby live tools, retries and a quiet abort", async () => {
	const image = { type: "image" as const, mimeType: "image/gif", data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" };
	const read = { ...toolStep("read"), content: [fauxToolCall("read", { path: "fixture.gif" }, { id: "call-read" })] };
	const saved: LhMessage = { id: "saved", role: "toolResult", toolName: "read", toolCallId: "call-read", isError: false, timestamp: 2, content: [image], details: null };
	await withStreamingTranscript([read, saved], async (document, emit) => {
		const trace = document.querySelector<HTMLDetailsElement>('[data-slot="collapsible-content"] details[data-tool="read"]')!;
		assert.ok(trace);
		assert.equal(trace.querySelector("img"), null);
		await act(async () => {
			trace.setAttribute("open", "");
			Object.defineProperty(trace, "open", { configurable: true, value: true });
			trace.dispatchEvent(new document.defaultView!.Event("toggle"));
		});
		const source = `data:image/gif;base64,${image.data}`;
		assert.equal(trace.querySelector("img")?.getAttribute("src"), source);
		for (const [tool, error] of [["ls", "Fixture failure"], ["grep", "Operation aborted"]] as const) {
			const message = toolStep(tool);
			await emit({ type: "message_start", message });
			assert.ok(document.querySelector(`[data-slot="collapsible-content"] [data-testid="live-tool-card"][data-tool="${tool}"]`));
			await emit({ type: "message_end", message });
			await emit({ ...reportExecution(tool, true), result: { content: [fauxText(error)], details: null } });
			assert.equal(document.querySelectorAll('[data-testid="tool-retry"]').length, 1, "only the ordinary failure announces a retry");
			assert.equal(document.querySelector('[data-slot="collapsible-content"] [data-testid="tool-retry"]'), null);
			assert.equal(trace.querySelector("img")?.getAttribute("src"), source);
		}
	});
});
