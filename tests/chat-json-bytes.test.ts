/**
 * Hanson's fork: a chat's file bytes with the bytes of its big (image) messages reused between
 * saves (src/store/chat-json.ts). The file must stay exactly what JSON.stringify(record, null, "\t")
 * writes, and a message changed in any way must be serialised again.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it, mock } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-json-bytes-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
const { serializeChat } = await import("../src/store/chat-json.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { PATHS } = await import("../config.ts");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const plain = (record: unknown) => Buffer.from(JSON.stringify(record, null, "\t"), "utf-8");
const image = (seed: string, size = 300) => ({ type: "image", data: seed.repeat(Math.ceil(size / seed.length)).slice(0, size), mimeType: "image/png" });

/** A small deterministic generator, so a failure names its seed. */
function rng(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}
const TRICKY = ["", "plain", "line\nbreak", "tab\there", 'quote " and \\ backslash', "\u0000 nul", "\u2028\u2029 separators", "émoji 🎉 𝒳", "</script>", "\ud83d lone surrogate", "x".repeat(40), "\n\t\t", '"\\u0000lh-big-message-', "{}", "[]"];

function randomValue(next: () => number, depth: number): unknown {
	const pick = next();
	if (depth > 3 || pick < 0.3) return TRICKY[Math.floor(next() * TRICKY.length)];
	if (pick < 0.4) return Math.floor(next() * 1e6) / (next() < 0.5 ? 1 : 1000);
	if (pick < 0.45) return next() < 0.5;
	if (pick < 0.5) return null;
	if (pick < 0.55) return undefined;
	if (pick < 0.6) return new Date(Math.floor(next() * 2e12));
	if (pick < 0.8) return Array.from({ length: Math.floor(next() * 4) }, () => randomValue(next, depth + 1));
	const keys = ["a", "text", "2", "10", "content", "data", "näme", "", "nested"];
	return Object.fromEntries(Array.from({ length: Math.floor(next() * 5) }, () => [keys[Math.floor(next() * keys.length)], randomValue(next, depth + 1)]));
}

function randomMessage(next: () => number): unknown {
	const pick = next();
	if (pick < 0.1) return randomValue(next, 0); // not even a message
	const blocks = Array.from({ length: Math.floor(next() * 4) }, () =>
		next() < 0.5 ? image(TRICKY[3 + Math.floor(next() * 4)] || "A", 1 + Math.floor(next() * 500)) : { type: "text", text: TRICKY[Math.floor(next() * TRICKY.length)], extra: randomValue(next, 2) });
	return { role: next() < 0.5 ? "toolResult" : "user", content: next() < 0.1 ? "just a string" : blocks, details: randomValue(next, 1), timestamp: Math.floor(next() * 1e12) };
}

it("the bytes are exactly JSON.stringify(record, null, \"\\t\"), for 400 random records, on a first save and on saves that reuse", () => {
	for (let seed = 1; seed <= 400; seed++) {
		const next = rng(seed);
		const messages = Array.from({ length: Math.floor(next() * 8) }, () => randomMessage(next));
		const record = { id: "chat_x", title: TRICKY[seed % TRICKY.length], messages, tree: randomValue(next, 1), version: 1 };
		const first = serializeChat(record);
		if (!first) continue; // nothing big: the store uses JSON.stringify itself
		assert.ok(first.bytes.equals(plain(record)), `seed ${seed}: first save`);
		// The store keeps the bytes on its own copies (what JSON gives back), then saves those again with more messages.
		const owned = JSON.parse(JSON.stringify(record)) as { messages: unknown[] };
		first.keep(owned.messages);
		const grown = { ...owned, messages: [...owned.messages, randomMessage(next), ...(next() < 0.5 ? [owned.messages[0]] : [])] };
		const second = serializeChat(grown);
		if (second) assert.ok(second.bytes.equals(plain(grown)), `seed ${seed}: a save that reuses`);
	}
});

it("an unchanged big message is not serialised again; one changed in place, in any way, is", () => {
	const big = { role: "toolResult", toolName: "read", content: [{ type: "text", text: "page 1" }, image("QUJD", 5000)], isError: false };
	const record = { id: "chat_y", messages: [{ role: "user", content: "hello" }, big] };
	serializeChat(record)!.keep(record.messages);
	const realStringify = JSON.stringify;
	const reserialised = () => {
		let count = 0;
		const spy = mock.method(JSON, "stringify", ((value: unknown, ...rest: unknown[]) => {
			if (value === big && rest[1] === "\t") count++;
			return (realStringify as (...args: unknown[]) => string)(value, ...rest);
		}) as typeof JSON.stringify);
		// Under test the parity check also serialises the whole record: count only the message on its own.
		try {
			const out = serializeChat(record)!;
			assert.ok(out.bytes.equals(Buffer.from(realStringify(record, null, "\t"))));
			out.keep(record.messages);
		} finally {
			spy.mock.restore();
		}
		return count;
	};
	assert.equal(reserialised(), 0, "unchanged: its bytes are reused");
	const changes: [string, () => void][] = [
		["a small field", () => { big.isError = true; }],
		["a new field", () => { (big as Record<string, unknown>).note = "x"; }],
		["the image, same length", () => { (big.content[1] as { data: string }).data = "WFla".repeat(1250); }],
		["the image, other length", () => { (big.content[1] as { data: string }).data = "QUJD".repeat(10); }],
		["a block added", () => { big.content.push({ type: "text", text: "more" }); }],
		["a block's text", () => { (big.content[0] as { text: string }).text = "page 2"; }],
		["key order", () => { const { role, ...others } = big; for (const key of Object.keys(big)) delete (big as Record<string, unknown>)[key]; Object.assign(big, others, { role }); }],
	];
	for (const [what, change] of changes) {
		change();
		assert.equal(reserialised(), 1, `${what}: serialised again`);
		assert.equal(reserialised(), 0, `${what}: and then reused`);
	}
});

it("through the store: a chat with an image message saves the same file as before, and its later saves reuse the image's bytes", () => {
	const chat = chatStore.createChat("With an image");
	const file = path.join(PATHS.chats, `${chat.id}.json`);
	const read = { role: "toolResult", toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "Page 3" }, image("aGVsbG8=", 20000)], isError: false, timestamp: 2 };
	chatStore.saveMessages(chat.id, [{ role: "user", content: "read it", timestamp: 1 }, read] as never);
	const realStringify = JSON.stringify;
	let imageSerialised = 0;
	const spy = mock.method(JSON, "stringify", ((value: unknown, ...rest: unknown[]) => {
		if (rest[1] === "\t" && value !== null && typeof value === "object" && (value as { toolName?: string }).toolName === "read") imageSerialised++;
		return (realStringify as (...args: unknown[]) => string)(value, ...rest);
	}) as typeof JSON.stringify);
	try {
		for (let turn = 0; turn < 3; turn++) {
			const now = chatStore.getChat(chat.id)!;
			chatStore.saveMessages(chat.id, [...now.messages, { role: "user", content: `more ${turn}`, timestamp: 10 + turn }] as never);
		}
	} finally {
		spy.mock.restore();
	}
	assert.ok(imageSerialised <= 1, `the image message was serialised on its own ${imageSerialised} times in 3 saves (at most the first)`);
	const onDisk = fs.readFileSync(file, "utf-8");
	assert.equal(onDisk, JSON.stringify(JSON.parse(onDisk), null, "\t"), "the file is plain tab-indented JSON, as always");
	const back = chatStore.getChat(chat.id)!;
	assert.equal(back.messages.length, 5);
	assert.deepEqual(back.messages[1], read);
	// A cold read (another process, or after a restart) gives the same record.
	assert.deepEqual(JSON.parse(onDisk).messages, back.messages);
});
