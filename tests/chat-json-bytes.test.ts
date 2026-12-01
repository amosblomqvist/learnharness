/**
 * Hanson's fork: a chat's file bytes with the bytes of its big (image) messages reused between
 * saves (src/store/chat-json.ts). The file must stay exactly what JSON.stringify(record, null, "\t")
 * writes, for any record, and a message changed in any way must be serialised again.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it, mock } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-json-bytes-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
const { serializeChat, CHAT_JSON_LIMITS } = await import("../src/store/chat-json.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { PATHS } = await import("../config.ts");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const LOW = { bigBlockChars: 1, longStringChars: 8 };
const plain = (record: unknown) => Buffer.from(JSON.stringify(record, null, "\t"), "utf-8");
const image = (seed: string, size = 300) => ({ type: "image", data: seed.repeat(Math.ceil(size / seed.length)).slice(0, size), mimeType: "image/png" });
/** What the store holds after a read or a write: plain data out of JSON.parse. */
const stored = <T>(value: T): T => { const text = JSON.stringify(value); return (text === undefined ? null : JSON.parse(text)) as T; };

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

it("the bytes are exactly JSON.stringify(record, null, \"\\t\"), for 400 random records, saved three times as the store would", () => {
	let reusedSaves = 0;
	for (let seed = 1; seed <= 400; seed++) {
		const next = rng(seed);
		const limits = seed % 2 ? LOW : { bigBlockChars: 200, longStringChars: 64 };
		// The store's cached record: plain data. Each save adds messages handed in from outside (any shape).
		let cached = stored({ id: "chat_x", title: TRICKY[seed % TRICKY.length], messages: Array.from({ length: Math.floor(next() * 8) }, () => randomMessage(next)), tree: randomValue(next, 1), version: 1 });
		for (let save = 0; save < 3; save++) {
			const record = { ...cached, messages: [...cached.messages, randomMessage(next), ...(next() < 0.3 && cached.messages.length ? [cached.messages[0]] : [])], updatedAt: `t${save}` };
			const bytes = serializeChat(record, cached.messages, limits);
			if (bytes) {
				reusedSaves++;
				assert.ok(bytes.equals(plain(record)), `seed ${seed}, save ${save}`);
			}
			cached = { ...stored(record), messages: record.messages.map((message, index) => (index < cached.messages.length ? message : stored(message) ?? null)) };
		}
	}
	assert.ok(reusedSaves > 300, `the fast path ran in ${reusedSaves} saves`);
});

it("an unchanged big message is not serialised again; one changed in place, in any way, is", () => {
	const big = stored({ role: "toolResult", toolName: "read", content: [{ type: "text", text: "page 1" }, image("QUJD", 5000)], isError: false }) as { role: string; content: Record<string, unknown>[]; isError: boolean };
	const owned = [stored({ role: "user", content: "hello" }), big];
	const record = { id: "chat_y", messages: owned };
	assert.ok(serializeChat(record, owned, LOW));
	const realStringify = JSON.stringify;
	const reserialised = () => {
		let count = 0;
		const spy = mock.method(JSON, "stringify", ((value: unknown, ...rest: unknown[]) => {
			if (value === big && rest[1] === "\t") count++;
			return (realStringify as (...args: unknown[]) => string)(value, ...rest);
		}) as typeof JSON.stringify);
		// Under test the parity check also serialises the whole record: count only the message on its own.
		try {
			const bytes = serializeChat(record, owned, LOW);
			assert.ok(bytes?.equals(Buffer.from(realStringify(record, null, "\t"))));
		} finally {
			spy.mock.restore();
		}
		return count;
	};
	assert.equal(reserialised(), 0, "unchanged: its bytes are reused");
	const changes: [string, () => void][] = [
		["a small field", () => { big.isError = true; }],
		["a new field", () => { (big as Record<string, unknown>).note = "x"; }],
		["the image, same length", () => { big.content[1]!.data = "WFla".repeat(1250); }],
		["the image, other length", () => { big.content[1]!.data = "QUJD".repeat(10); }],
		["a block added", () => { big.content.push({ type: "text", text: "more" }); }],
		["a block's text", () => { big.content[0]!.text = "page 2"; }],
		["key order", () => { const { role, ...others } = big; for (const key of Object.keys(big)) delete (big as Record<string, unknown>)[key]; Object.assign(big, others, { role }); }],
		["two long strings swapped", () => { Object.assign(big, { a: "A".repeat(100), b: "B".repeat(100) }); reserialised(); Object.assign(big, { a: "B".repeat(100), b: "A".repeat(100) }); }],
	];
	for (const [what, change] of changes) {
		change();
		assert.equal(reserialised(), 1, `${what}: serialised again`);
		assert.equal(reserialised(), 0, `${what}: and then reused`);
	}
});

it("only the store's own plain messages take part: anything else comes out exactly as JSON.stringify writes it, or is left to it", () => {
	const M = () => stored({ role: "toolResult", content: [image("QUJD", 70000)] });
	const check = (what: string, record: object, owned: unknown[]) => {
		for (const limits of [LOW, CHAT_JSON_LIMITS]) {
			const bytes = serializeChat(record, owned, limits);
			if (bytes) assert.ok(bytes.equals(plain(record)), what);
		}
	};
	const own = M();
	// Messages from outside the store, of shapes saved data never has.
	const withGetter = { role: "toolResult", content: [image("QUJD", 70000)], get note() { return "computed"; } };
	const withToJson = { role: "toolResult", content: [image("QUJD", 70000)], toJSON(key: string) { return { role: "x", slot: key }; } };
	const throwing = { role: "toolResult", content: [{ data: "x" }, Object.defineProperty({}, "data", { get() { throw new Error("never read by JSON"); } }), image("QUJD", 70000)] };
	check("a getter message", { messages: [own, withGetter] }, [own]);
	check("a toJSON message", { messages: [withToJson, own, withToJson] }, [own]);
	check("a hidden getter that throws", { messages: [own, throwing] }, [own]);
	assert.equal(serializeChat({ messages: [withGetter, withToJson, throwing] }, [], CHAT_JSON_LIMITS), undefined, "nothing of the store's: left to the plain serialiser");
	// A message list or record that is not an ordinary array or object.
	const customMap = [own];
	(customMap as unknown as { map: unknown }).map = (f: (m: unknown, i: number) => unknown) => [{ [String(f(own, 0))]: 1 }];
	check("a list with its own map", { messages: customMap }, [own]);
	const listToJson = Object.assign([own], { toJSON: () => [] });
	assert.equal(serializeChat({ messages: listToJson }, [own], LOW), undefined, "a list with toJSON");
	class Subclassed extends Array<unknown> {}
	assert.equal(serializeChat({ messages: Subclassed.from([own]) }, [own], LOW), undefined, "an Array subclass");
	assert.equal(serializeChat(Object.create({ messages: [own] }) as object, [own], LOW), undefined, "inherited messages");
	assert.equal(serializeChat(Object.defineProperty({}, "messages", { value: [own], enumerable: false }), [own], LOW), undefined, "hidden messages");
	assert.equal(serializeChat(Object.defineProperty({}, "messages", { get: () => [own], enumerable: true }), [own], LOW), undefined, "a messages getter");
	assert.equal(serializeChat({ messages: [own], toJSON: () => ({}) }, [own], LOW), undefined, "a record with toJSON");
	assert.equal(serializeChat(new (class Record { messages = [own]; })(), [own], LOW), undefined, "a class instance");
	// A caller's message whose serialiser rewrites the list while the record is being written.
	const replacement = { role: "toolResult", toolCallId: "new", content: [] };
	const rewriting: unknown[] = [];
	rewriting.push({ role: "user", toJSON() { rewriting[1] = replacement; return { first: true }; } }, own);
	for (const limits of [LOW, CHAT_JSON_LIMITS]) {
		rewriting[1] = own;
		assert.equal(serializeChat({ messages: rewriting }, [own], limits), undefined, "the list changed underneath: left to the plain serialiser");
	}
	// One of the store's own messages that someone changed against the rules (they are frozen only under test).
	const tampered = M() as Record<string, unknown>;
	tampered.toJSON = (key: string) => ({ key });
	check("a toJSON attached to a stored message", { messages: [own, tampered] }, [own, tampered]);
	const booby = stored({ role: "toolResult", content: [{ data: "x" }, {}, image("QUJD", 70000)] }) as { content: object[] };
	Object.defineProperty(booby.content[1]!, "data", { get() { throw new Error("never read by JSON"); } });
	check("a hidden throwing getter attached to a stored message", { messages: [booby] }, [booby]);
	assert.doesNotThrow(() => serializeChat({ messages: [booby] }, [booby], CHAT_JSON_LIMITS));
	// Sparse lists and odd elements keep JSON's own treatment.
	const sparse = [own, , undefined, () => 1, Symbol("s"), own];
	check("holes, undefined, functions and symbols", { messages: sparse }, [own]);
	// Text that looks like a stand-in is only text.
	check("look-alike text", { messages: [own, "\u0000lh-big-message-0", { "\u0000lh-big-message-1": 1 }], tree: ["\u0000lh-big-message-0"] }, [own]);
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
		for (let turn = 0; turn < 4; turn++) {
			const now = chatStore.getChat(chat.id)!;
			chatStore.saveMessages(chat.id, [...now.messages, { role: "user", content: `more ${turn}`, timestamp: 10 + turn }] as never);
		}
	} finally {
		spy.mock.restore();
	}
	assert.equal(imageSerialised, 1, "the image message was serialised on its own once in 4 saves, then reused");
	const onDisk = fs.readFileSync(file, "utf-8");
	assert.equal(onDisk, JSON.stringify(JSON.parse(onDisk), null, "\t"), "the file is plain tab-indented JSON, as always");
	const back = chatStore.getChat(chat.id)!;
	assert.equal(back.messages.length, 6);
	assert.deepEqual(back.messages[1], read);
	// A cold read (another process, or after a restart) gives the same record.
	assert.deepEqual(JSON.parse(onDisk).messages, back.messages);
});
