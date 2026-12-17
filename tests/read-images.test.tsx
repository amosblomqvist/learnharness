import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { ToolCallCard } from "../components/artifacts/tool-call-card.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { MermaidOverlay, SessionMermaidContext, type SessionImage } from "../components/session-overlay.tsx";
import { SessionModel } from "../components/session-core.ts";
import { newCompactionMarker } from "../src/core/compaction.ts";
import { toolResultImages } from "../src/core/tool-result-output.ts";
import { projectView, type LhViewMessage, type LhViewPart } from "../src/core/view.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { installModalDom } from "./modal-dom.ts";

Object.assign(globalThis, { React });
// Harmless 1×1 PNG and GIF, not files from a learner's session.
const png = { type: "image" as const, mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
const gif = { type: "image" as const, mimeType: "image/gif", data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" };
const content = [{ type: "text" as const, text: "Read image file [image/png]" }, png];
const block = (id: string, name: string, path: string) => ({ type: "toolCall" as const, id, name, arguments: { path } });
const assistant = (id: string, ...calls: ReturnType<typeof block>[]) => ({
	id, role: "assistant", timestamp: 1, provider: "test", model: "test", stopReason: "toolUse", content: calls,
} as unknown as LhMessage & AssistantMessage);
const call = assistant("assistant", block("read1", "read", "missing/fixtures/photo.png"));
const result = {
	id: "result", role: "toolResult", toolCallId: "read1", toolName: "read", timestamp: 2,
	content, details: null, isError: false,
} satisfies LhMessage & ToolResultMessage;
const readParts = (messages: LhViewMessage[]) => messages.flatMap(message => message.parts).filter(part => part.type === "tool-read");
const previews = (part?: LhViewPart) => toolResultImages(part?.storedReadContent);
const source = `data:${png.mimeType};base64,${png.data}`;

function trace(part: LhViewPart, key?: string | number) {
	return <ToolCallCard key={key} part={part as { type: string; state: string; toolCallId: string }} />;
}

test("legacy native READ bytes survive JSON reload and transcript compaction without changing the saved record or output", () => {
	const kept = { id: "kept", role: "user", timestamp: 3, content: "Keep the recent messages." } satisfies LhMessage;
	const record = [call, result, kept, newCompactionMarker("A synthetic summary", { firstKeptMessageId: kept.id, tokensBefore: 2500, at: "2026-01-01T00:00:00.000Z" })];
	const before = JSON.stringify(record);
	const view = projectView(record);
	const [read] = readParts(view);
	assert.deepEqual(previews(read), [png]);
	assert.equal(read!.output, null);
	assert.deepEqual(read!.result, { content, details: null, isError: false });
	assert.ok(view.some(message => message.parts.some(part => part.type === "data-compaction-cut")));
	assert.deepEqual(projectView(JSON.parse(before)), view);
	assert.equal(JSON.stringify(record), before);
	const html = renderToStaticMarkup(trace(read!));
	assert.match(html, /<details /);
	assert.doesNotMatch(html, /<img|base64,/);
});

test("READ previews follow their exact saved batch, including sequential legacy ID reuse", () => {
	const otherCall = assistant("assistant2", block("read1", "read", "missing/fixtures/other.gif"));
	const otherResult = { ...result, id: "result2", content: [gif] };
	const laterAbort = { ...assistant("abort", block("read2", "read", "missing/fixtures/unfinished.png")), stopReason: "aborted" as const };
	assert.deepEqual(readParts(projectView([call, result, otherCall, otherResult, laterAbort])).map(previews), [[png], [gif], []]);

	const siblingBatch = assistant("parallel", block("read1", "read", "one.png"), block("read2", "read", "two.gif"));
	const sibling = { ...otherResult, toolCallId: "read2" };
	assert.deepEqual(readParts(projectView([siblingBatch, sibling, result])).map(previews), [[png], [gif]], "results can arrive in either sibling order");

	const duplicate = assistant("duplicate", block("read1", "read", "one.png"), block("read1", "read", "two.gif"));
	const later = assistant("later", block("other", "ls", "missing/fixtures"));
	for (const saved of [
		[duplicate, result], [call, result, otherResult], [result, call], [call, later, result],
		[call, { ...result, toolName: "ls" }], [{ ...laterAbort, stopReason: "aborted" as const }, { ...result, toolCallId: "read2" }],
		[call, { ...result, isError: true }], [call],
	]) {
		assert.ok(readParts(projectView(saved)).every(part => previews(part).length === 0));
	}

	const nonRead = assistant("ls", block("read1", "ls", "missing/fixtures"));
	const metadata = { count: 3 };
	const listing = projectView([nonRead, { ...result, toolName: "ls", details: metadata }]).flatMap(message => message.parts).find(part => part.type === "tool-ls")!;
	assert.equal(listing.output, metadata);
	assert.deepEqual(previews(listing), []);
	const text = readParts(projectView([call, { ...result, content: [{ type: "text", text: "plain file" }], details: "plain file" }]))[0]!;
	assert.equal(text.output, "plain file");
	assert.deepEqual(previews(text), []);
});

test("successful live READs have no preview until canonical adoption; failed reconciliation never exposes the stream bytes", async () => {
	for (const saves of [true, false]) {
		let sawUnconfirmed = false;
		const model = new SessionModel({ chatId: "read-fixture", initialMessages: [], onChange() {
			const state = model.getState();
			const part = readParts(state.messages)[0];
			if (part?.state === "output-available" && state.canonicalMessages.length === 0) {
				sawUnconfirmed = true;
				assert.deepEqual(previews(part), []);
			}
		}, fetch: async (url, init) => {
			assert.equal(url, "/api/chats/read-fixture");
			assert.equal(init?.method ?? "GET", "GET");
			return saves ? Response.json({ messages: [call, result] }) : new Response("Saved record unavailable", { status: 500 });
		} });
		const events = [
			{ type: "message_end", message: call },
			{ type: "tool_execution_update", toolName: "read", toolCallId: "read1", partialResult: { content, details: null } },
			{ type: "tool_execution_end", toolName: "read", toolCallId: "read1", isError: false, result: { content, details: null } },
			{ type: "turn_end", toolResults: [result] },
		];
		await model.consumeStream(new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n"));
		assert.ok(sawUnconfirmed);
		assert.deepEqual(previews(readParts(model.getState().messages)[0]), saves ? [png] : []);
	}
});

test("only native, local raster data reaches a READ preview", () => {
	const invalid = [null, {}, { ...png, type: "text" }, { ...png, mimeType: "image/svg+xml" },
		{ ...png, mimeType: "image/png;extra" }, ...["", "ABCDE", "AAA\n", "=ABC", "file:///not-an-image", "https://invalid.test/image.png"].map(data => ({ ...png, data }))];
	assert.deepEqual(toolResultImages([...invalid, png, gif]), [png, gif]);
});

test("only the opened READ trace mounts previews and launches the shared viewer", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	const otherCall = assistant("other", block("read2", "read", "missing/fixtures/neighbor.gif"));
	const records = [call, { ...result, content: [...content, gif] }, otherCall, { ...result, id: "other-result", toolCallId: "read2", content: [gif] }];
	const reads = readParts(projectView(records));
	const filter = '[data-testid="tool-call-card"]';
	const cover = () => document.querySelector<HTMLElement>('[data-testid="mermaid-overlay"]');
	let shown: SessionImage | null = null;
	function Harness() {
		const [image, setImage] = useState<SessionImage | null>(null);
		return <InteractionLayersProvider>
			<SessionMermaidContext.Provider value={{ openFigure() {}, openMermaid() {}, openImage(value) { shown = value; setImage(value); } }}>
				{reads.map((part, i) => trace(part, i))}
				{image && <MermaidOverlay image={image} onClose={() => setImage(null)} />}
			</SessionMermaidContext.Provider>
		</InteractionLayersProvider>;
	}
	async function toggle(details: Element, open: boolean) {
		// linkedom doesn't implement the native disclosure's default action.
		await act(async () => {
			details.toggleAttribute("open", open);
			Object.defineProperty(details, "open", { configurable: true, value: open });
			details.dispatchEvent(new dom.window.Event("toggle"));
		});
	}
	async function key(target: HTMLElement, value: string) {
		const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "key", { value });
		await act(async () => { target.dispatchEvent(event); });
		return event;
	}
	try {
		await act(async () => root.render(<Harness />));
		const [read, neighbor] = document.querySelectorAll(filter);
		assert.ok(read && neighbor);
		assert.equal(document.querySelectorAll("img").length, 0);
		assert.doesNotMatch(document.body.innerHTML, /base64,/);
		await toggle(read, true);
		assert.equal(read.querySelectorAll("img").length, 2);
		assert.equal(read.querySelectorAll("details").length, 0);
		assert.equal(neighbor.querySelector("img"), null);
		assert.match(read.textContent!, /Read image file \[image\/png\]/);
		assert.equal(read.querySelector("figcaption")?.textContent, "photo.png (1)");
		const summary = read.querySelector("summary")!;
		const thumbnail = read.querySelector<HTMLButtonElement>('[aria-label="Open photo.png (1) fullscreen"]')!;
		const otherThumbnail = read.querySelector<HTMLButtonElement>('[aria-label="Open photo.png (2) fullscreen"]')!;
		assert.equal(thumbnail.querySelector("img")?.getAttribute("src"), source);
		summary.focus();
		assert.ok((await key(summary, "ArrowDown")).defaultPrevented);
		assert.equal(document.activeElement, thumbnail);
		await key(thumbnail, "ArrowDown");
		assert.equal(document.activeElement, otherThumbnail);
		await key(otherThumbnail, "ArrowUp");
		assert.equal(document.activeElement, thumbnail);
		let leakedActivation = 0;
		const waitingCheck = () => { leakedActivation++; };
		document.addEventListener("keydown", waitingCheck);
		try {
			assert.equal((await key(summary, "Enter")).defaultPrevented, false);
			assert.equal((await key(thumbnail, " ")).defaultPrevented, false);
			assert.equal(leakedActivation, 0, "native activation stays in the READ trace, not the waiting check");
		} finally { document.removeEventListener("keydown", waitingCheck); }
		await act(async () => thumbnail.click());
		assert.equal(cover(), null, "an undecoded image cannot open the viewer");
		Object.defineProperties(thumbnail.querySelector("img")!, { naturalWidth: { value: 1 }, naturalHeight: { value: 1 } });
		await act(async () => thumbnail.click());
		assert.deepEqual(shown, { src: source, width: 1, height: 1, label: "photo.png (1)", opener: thumbnail });
		assert.equal(cover()?.querySelector("img")?.getAttribute("src"), source);
		assert.equal(document.activeElement, cover());
		assert.ok((await key(cover()!, "Escape")).defaultPrevented);
		assert.equal(cover(), null);
		assert.equal(document.activeElement, thumbnail);
		await act(async () => thumbnail.click());
		await act(async () => cover()!.querySelector<HTMLButtonElement>('[data-testid="mermaid-overlay-close"]')!.click());
		assert.equal(cover(), null);
		assert.equal(document.activeElement, thumbnail);
		await toggle(read, false);
		assert.equal(document.querySelectorAll("img").length, 0);
		assert.doesNotMatch(document.body.innerHTML, /base64,/);
		await toggle(neighbor, true);
		assert.equal(read.querySelector("img"), null);
		const neighborImage = neighbor.querySelector("img")!;
		assert.equal(neighborImage.getAttribute("src"), `data:${gif.mimeType};base64,${gif.data}`);
		await act(async () => { neighborImage.dispatchEvent(new dom.window.Event("error")); });
		assert.equal(neighbor.querySelector("img"), null, "failed decode leaves no broken thumbnail control");
	} finally {
		await act(async () => root.unmount());
		restoreDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
