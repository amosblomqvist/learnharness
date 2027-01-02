import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, type ImageContent } from "@earendil-works/pi-ai";
import { SessionModel } from "../components/session-core.ts";
import { parseSessionSeed, serializeSessionSeed } from "../components/session-seed.ts";
import { bindStoredReadContents, storedReadContent, toolResultImages } from "../components/stored-read-images.ts";
import { projectView } from "../src/core/view.ts";
import { newAnswerResult, pendingQuestionOf, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { dismissedAnswer } from "../src/core/question-core.ts";
import { packSessionMessages, SESSION_VIEW_MEDIA_TYPE, unpackSessionMessages } from "../src/core/session-view-messages.ts";

const image = (data: string): ImageContent => ({ type: "image", mimeType: "image/png", data });
const answer = { ...dismissedAnswer("ask", "Why?"), dismissed: false, text: "Because" };

test("session images round-trip in content order without changing other blocks or replay", () => {
	const [a, b, c] = [image("YWJj"), image("ZGVm"), image("Z2hp")] as const;
	const result = newAnswerResult("call", "ask_user_question", {
		...answer, images: { answer: [a], thinking: [b], readingThinking: [c] },
	});
	const unmatched = { ...a, mimeType: "image/gif" };
	const extra = { ...b, note: "preserve" };
	result.content.push(unmatched, extra, c);
	const plugin = {
		...result, id: "plugin-result", toolName: "plugin_code",
		lhQuestionOccurrence: { messageId: "pose", contentIndex: 0, toolCallId: "call", toolName: "plugin_code" },
	};
	const other = { ...result, id: "unrelated", toolName: "read_file" };
	const before = JSON.stringify([result, plugin, other]);
	const packed = packSessionMessages([result, plugin, other]);
	for (const item of packed.slice(0, 2)) {
		assert.ok(item.role === "toolResult");
		assert.deepEqual(item.content.filter(block => typeof block === "number"), [0, 1, 2, 2]);
		assert.deepEqual(item.content.slice(-3, -1), [unmatched, extra]);
	}
	assert.equal(packed[2], other);
	assert.equal(JSON.stringify([result, plugin, other]), before);
	const restored = unpackSessionMessages(JSON.parse(JSON.stringify(packed)));
	assert.deepEqual(restored, JSON.parse(before));
	assert.deepEqual(toLlmMessages(restored), toLlmMessages(JSON.parse(before)));
	assert.throws(() => unpackSessionMessages([{ ...result, content: [99] }]), /Missing session image/);
});

function legacyTranscript(): LhMessage[] {
	// Persisted errors can predate native blocks. Submission images would
	// normally make these results eligible for packing.
	const base = {
		role: "toolResult", toolName: "ask_user_question", isError: true, timestamp: 1,
		details: { images: { answer: [image("YWJj")] } },
	};
	const pose = (id: string) => ({
		...fauxAssistantMessage([fauxToolCall(base.toolName, { question: "Why?", mode: "text" }, { id })], { stopReason: "toolUse" }),
		id: `pose-${id}`,
	});
	return JSON.parse(JSON.stringify([
		pose("old-text"), { ...base, id: "legacy-text", toolCallId: "old-text", content: "old result" },
		pose("old-missing"), { ...base, id: "legacy-missing", toolCallId: "old-missing" },
	]));
}

test("initial session load preserves legacy string and missing tool-result content", () => {
	const seed = { messages: legacyTranscript(), jobs: [], modelDisplay: {} };
	const json = serializeSessionSeed(seed);
	assert.deepEqual(JSON.parse(json), seed);
	const restored = parseSessionSeed(json);
	assert.deepEqual(restored, seed);
	const model = new SessionModel({ chatId: "legacy", initialMessages: restored.messages });
	const errors = model.getState().messages.flatMap(row => row.parts).filter(part => part.state === "output-error");
	assert.deepEqual(errors.map(part => part.errorText), ["The tool call failed.", "The tool call failed."]);
});

test("the JSON page seed sends a submitted image once and restores the native transcript", () => {
	const data = Buffer.alloc(512 * 1024, 17).toString("base64");
	const result = newAnswerResult("call", "ask_user_question", { ...answer, images: { answer: [image(data)] } });
	const seed = { messages: [result], jobs: [], modelDisplay: {} };
	const json = serializeSessionSeed(seed);
	assert.equal(json.split(data).length - 1, 1);
	assert.deepEqual(parseSessionSeed(json), JSON.parse(JSON.stringify(seed)));
});

test("byte-identical PNG/GIF submissions pack only against their own MIME in either order", () => {
	const data = Buffer.alloc(512 * 1024, 17).toString("base64");
	const png = image(data);
	const gif: ImageContent = { ...png, mimeType: "image/gif" };
	for (const order of [[png, gif], [gif, png]]) {
		const result = newAnswerResult("call", "ask_user_question", {
			...answer, images: { answer: order, thinking: [order[0]!] },
		});
		const original = JSON.stringify([result]);
		const packed = packSessionMessages([result]);
		const item = packed[0]!;
		assert.ok(item.role === "toolResult");
		const refs = item.content.filter((block): block is number => typeof block === "number");
		assert.equal(refs.length, 3, "both MIME types and the repeated channel must be references");
		const details = [...order, order[0]!];
		assert.deepEqual(refs.map(index => details[index]!.mimeType), [
			order[0]!.mimeType, order[1]!.mimeType, order[0]!.mimeType,
		]);
		assert.deepEqual(unpackSessionMessages(JSON.parse(JSON.stringify(packed))), JSON.parse(original));
		assert.equal(JSON.stringify([result]), original);
	}
});

test("a stored READ preview remains bound to its own result after a packed session reload", () => {
	const png = image("YWJj");
	const call = { ...fauxAssistantMessage([fauxToolCall("read", { path: "example.png" }, { id: "read1" })], { stopReason: "toolUse" }), id: "read-pose" } as LhMessage;
	const read = { id: "read-result", role: "toolResult", toolCallId: "read1", toolName: "read", isError: false, timestamp: 2, content: [png], details: null } satisfies LhMessage;
	const submission = newAnswerResult("answer", "ask_user_question", { ...answer, images: { answer: [png] } });
	const native = unpackSessionMessages(JSON.parse(JSON.stringify(packSessionMessages([call, read, submission]))));
	const view = projectView(native);
	bindStoredReadContents(view, native);
	const part = view.flatMap(row => row.parts).find(part => part.type === "tool-read");
	assert.ok(part);
	assert.deepEqual(toolResultImages(storedReadContent(part)), [png]);
});

test("only the opted-in refresh sends one copy per MIME; adoption restores the same pending question", async t => {
	const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-image-"));
	t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
	process.env.LH_DATA_DIR = scratch;
	process.env.LH_AUTH_FILE = path.join(scratch, "empty-auth.json");
	fs.writeFileSync(process.env.LH_AUTH_FILE, "{}", { mode: 0o600 });
	const { chatStore } = await import("../src/store/chats.ts");
	const { GET } = await import("../app/api/chats/[id]/route.ts");
	const { id } = chatStore.createChat("synthetic image");
	const data = Buffer.alloc(512 * 1024, 17).toString("base64");
	const pose = (call: string): LhMessage => ({
		...fauxAssistantMessage([fauxToolCall("ask_user_question", { question: "Why?", mode: "text" }, { id: call })], { stopReason: "toolUse" }),
		id: `pose-${call}`,
	}) as LhMessage;
	const png = image(data);
	const gif: ImageContent = { ...png, mimeType: "image/gif" };
	const result = newAnswerResult("answered", "ask_user_question", { ...answer, images: { answer: [gif, png] } });
	chatStore.saveMessages(id, [...legacyTranscript(), pose("answered"), result, pose("pending")]);
	const file = path.join(scratch, "chats", `${id}.json`);
	const before = fs.readFileSync(file, "utf8");
	const read = (req: Request) => GET(req, { params: Promise.resolve({ id }) });
	const ordinary = await read(new Request(`http://localhost/api/chats/${id}`));
	const full = await ordinary.text();
	assert.equal(full.split(data).length - 1, 4);
	const original = JSON.parse(full);
	assert.deepEqual(original.messages, chatStore.getChat(id)!.messages);
	const model = new SessionModel({ chatId: id, initialMessages: [], fetch: async (url, init) => {
		const response = await read(new Request(`http://localhost${url}`, init));
		assert.equal(response.headers.get("content-type"), SESSION_VIEW_MEDIA_TYPE);
		assert.equal(response.headers.get("vary"), "Accept");
		const view = await response.clone().text();
		assert.equal(view.split(data).length - 1, 2);
		assert.ok(Buffer.byteLength(full) - Buffer.byteLength(view) >= 2 * data.length);
		return response;
	} });
	const record = await model.readRecord();
	assert.deepEqual(record, original);
	assert.deepEqual(model.getState().nativeMessages, original.messages);
	assert.equal(pendingQuestionOf(model.getState().nativeMessages)?.toolCallId, "pending");
	assert.equal(fs.readFileSync(file, "utf8"), before);
});


test("packed replay preserves a submitted turn and restores the saved image once idle", async () => {
	const png = image("YWJj");
	const saved = newAnswerResult("call", "ask_user_question", { ...answer, images: { answer: [png] } });
	const messages = packSessionMessages([saved]);
	let finish!: (response: Response) => void;
	const post = new Promise<Response>(resolve => { finish = resolve; });
	const model = new SessionModel({ chatId: "fixture", initialMessages: [], fetch: async (url, init) => {
		if (url === "/api/chat") return post;
		assert.equal(url, "/api/chats/fixture");
		assert.equal(new Headers(init?.headers).get("Accept"), SESSION_VIEW_MEDIA_TYPE);
		return Response.json({ messages });
	} });
	const sending = model.send({ type: "text", text: "still submitting" });
	try {
		assert.equal(model.getState().status, "submitted");
		assert.equal(await model.readRecord({ adoption: "replay" }), undefined);
		assert.equal(model.getState().messages.at(-1)?.parts[0]?.text, "still submitting");
	} finally {
		finish(new Response("fixture: declined", { status: 400 }));
		await sending;
	}
	const replay = await model.readRecord({ adoption: "replay" });
	assert.deepEqual(replay?.messages, JSON.parse(JSON.stringify([saved])));
});
