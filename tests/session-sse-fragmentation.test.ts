import assert from "node:assert/strict";
import { test } from "node:test";
import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, type ToolResultMessage } from "@earendil-works/pi-ai";
import { sseEvents } from "../components/session-core.ts";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";

const encoder = new TextEncoder();
const encode = (text: string) => encoder.encode(text);
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const doneFrame = "data: [DONE]\n\n";
const empty = new Uint8Array();
function reader(chunks: Iterable<Uint8Array>) {
	const iterator = chunks[Symbol.iterator]();
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			const next = iterator.next();
			if (next.done) controller.close();
			else controller.enqueue(next.value);
		},
	}).getReader();
}

function* oneByteAtATime(bytes: Uint8Array) {
	for (let i = 0; i < bytes.length; i++) yield bytes.subarray(i, i + 1);
}

async function collect(chunks: Iterable<Uint8Array>) {
	const events: unknown[] = [];
	const stream = reader(chunks);
	try {
		const next = sseEvents(stream);
		for (;;) {
			const item = await next.next();
			if (item.done) return { events, done: item.value };
			events.push(item.value);
		}
	} finally {
		await stream.cancel();
		stream.releaseLock();
	}
}

test("decodes the same events at every two-chunk split, including UTF-8 bytes and the terminal LF pair", async () => {
	const first = { type: "message_update", text: "Größe 測定 🙂\n\n" };
	const second = { type: "turn-settled" };
	const bytes = encode("\ufeff: hello\n" + frame(first) + "\n: keepalive\n\n" + frame(second) + doneFrame + "data: invalid JSON\n\n");
	for (let i = 0; i <= bytes.length; i++) {
		assert.deepEqual(await collect([bytes.subarray(0, i), empty, bytes.subarray(i)]), { events: [first, second], done: true }, `split at byte ${i}`);
	}
	assert.deepEqual(await collect(oneByteAtATime(bytes)), { events: [first, second], done: true });
});

test("keeps the existing LF framing, first data line, malformed JSON and EOF distinctions", async () => {
	const event = { type: "test" };
	const bytes = encode(`event: arbitrary\r\ndata: ${JSON.stringify(event)}\r\ndata: unparsed\n\n${doneFrame}`);
	assert.deepEqual(await collect(oneByteAtATime(bytes)), { events: [event], done: true });
	assert.deepEqual(await collect([encode("data: [DONE]\r\n\r\n")]), { events: [], done: false });
	assert.deepEqual(await collect([encode(frame(event) + "data: [DONE]\n")]), { events: [event], done: false });
	await assert.rejects(collect([encode("data: not JSON\n"), encode("\n")]), SyntaxError);
	const failure = new DOMException("Connection aborted", "AbortError");
	const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.error(failure); } }).getReader();
	await assert.rejects(sseEvents(stream).next(), err => err instanceof Error && !(err instanceof SyntaxError) && err.cause === failure);
	stream.releaseLock();
});

test("parses a fragmented image-bearing tool snapshot from the real turn stream", async () => {
	const result: ToolResultMessage = {
		role: "toolResult",
		toolCallId: "image",
		toolName: "read",
		content: [{ type: "image", data: "aGlq".repeat(262_144), mimeType: "image/png" }],
		isError: false,
		timestamp: 1,
	};
	const last = fauxAssistantMessage("The course diagram is ready.");
	const messages = [result, last];
	const events: AgentEvent[] = [
		{ type: "agent_start" },
		{ type: "message_end", message: result },
		{ type: "turn_end", message: last, toolResults: [result] },
		{ type: "agent_end", messages },
	];
	let listener: (event: AgentEvent) => void;
	const agent = {
		state: { messages },
		subscribe(fn: typeof listener) { listener = fn; return () => {}; },
		async continue() { await Promise.resolve(); for (const event of events) listener(event); },
	} as unknown as Agent;
	const handle = runPiTurn({ agent, onFinish: () => {} });
	const bytes = new Uint8Array(await new Response(handle.subscribe()).arrayBuffer());
	const chunks = Array.from({ length: Math.ceil(bytes.length / 16_384) }, (_, i) => bytes.subarray(i * 16_384, (i + 1) * 16_384));
	assert.deepEqual(await collect(chunks), { events, done: true });
});

test("reassembles a megabyte frame one byte at a time", async () => {
	const event = { type: "message_end", data: "aGlq".repeat(262_144), label: "Größe 測定 🙂" };
	const bytes = encode(frame(event) + doneFrame);
	assert.deepEqual(await collect(oneByteAtATime(bytes)), { events: [event], done: true });
});

test("aborting after the first event does not become an ordinary incomplete EOF", async () => {
	const controller = new AbortController();
	const event = { type: "message_end" };
	const stream = new ReadableStream<Uint8Array>({
		start(streamController) {
			streamController.enqueue(encode(frame(event)));
			streamController.enqueue(encode("data: partial"));
			controller.signal.addEventListener("abort", () => streamController.error(controller.signal.reason), { once: true });
		},
	}).getReader();
	const events = sseEvents(stream);
	try {
		assert.deepEqual(await events.next(), { value: event, done: false });
		controller.abort();
		await assert.rejects(events.next(), err => err instanceof Error && !(err instanceof SyntaxError) && err.cause === controller.signal.reason);
	} finally {
		stream.releaseLock();
	}
});
