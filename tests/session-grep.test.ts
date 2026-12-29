import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SessionGrepHit } from "../src/core/session-evidence.ts";
import { createGrepSessionsTool } from "../src/agent/tools/grep-sessions.ts";
import { cuedCheck, legacyRecall, incompleteChecks, dismissedPractice, pluginCheck, pluginPractice } from "./helpers/session-query-fixtures.ts";

const data = await mkdtemp(path.join(tmpdir(), "lh-session-grep-"));
process.env.LH_DATA_DIR = data;
const { grepSavedSessions: grep, querySavedSessions: sql } = await import("../src/server/session-query/evidence.ts");
test.after(() => rm(data, { recursive: true, force: true }));
const chats = path.join(data, "chats");
await mkdir(chats);
const save = (record: ChatRecord) => writeFile(path.join(chats, `${record.id}.json`), JSON.stringify(record));
const user = (index: number, content: string): LhMessage => ({ id: `m_${index}`, timestamp: index, role: "user", content });
const tool = createGrepSessionsTool(grep);

const latePhrase = "Distance travelled [not displacement]";
const longAnswer = "🙂This is my first paragraph. ".repeat(90) + `\n\n${latePhrase}: add the lengths.\n\n` + "This is the next paragraph. ".repeat(50);
const first = { ...legacyRecall, id: "chat_aaa_first", messages: legacyRecall.messages.map(m =>
	m.role === "toolResult" ? { ...m, details: { ...(m.details as object), note: longAnswer, other: "other: a separate hypothesis" } } : m) };
const originalThread = cuedCheck.sideChats![0]!;
const second = { ...cuedCheck, sideChats: [originalThread, { ...originalThread, id: "thread_later", messages: [
	{ ...originalThread.messages[0]!, id: "later_ask", text: "A different side thread" },
	{ ...originalThread.messages[1]!, id: "later_pending", text: "Unsaved partial side message", pending: true },
] }] };
const fixtures = [second, first, incompleteChecks, dismissedPractice, pluginCheck, pluginPractice];
for (const record of fixtures) await save(record);
await writeFile(path.join(chats, "chat_000_bad.json"), "not a session");

const whereRow = (hit: SessionGrepHit) => `session_id='${hit.session_id}' AND message_index=${hit.message_index} AND ` + (
	hit.table === "events" ? `part_index=${hit.part_index}` : `thread_id='${hit.thread_id}'`
);

test("grep finds a distant match in saved thinking and SQL slices the intended row and follows its pose link", async () => {
	const { content, details } = await tool.execute("fixture", { pattern: latePhrase, literal: true, context: 1 });
	assert.equal(content[0]?.type, "text");
	assert.equal(content[0].text, JSON.stringify(details));
	const result = details as Awaited<ReturnType<typeof grep>>;
	assert.equal(result.hits.length, 1);
	const [hit] = result.hits;
	assert.ok(hit && hit.table === "events");
	assert.deepEqual([hit.title, hit.session_id, hit.message_index, hit.part_index, hit.field], [first.title, first.id, 2, 0, "thinking"]);
	assert.ok(hit.offset && hit.offset > 2500);
	assert.equal(hit.offset, Array.from(longAnswer.slice(0, longAnswer.indexOf(latePhrase))).length + 1);
	assert.match(hit.snippet, /first paragraph\. \n\nDistance travelled \[not displacement\]: add the lengths\.\n\nThis is the next paragraph/);
	assert.equal(Array.from(hit.snippet).length, 500);
	assert.deepEqual(hit.context?.map(row => [row.relative, row.message_index]), [[-1, 1], [1, 3]]);
	assert.deepEqual(result.truncated, { hits: false, excerpts: true, bytes: false });
	assert.deepEqual(result.coverage, { sessions: fixtures.length, skipped: 1, complete: false, scanFinished: true });
	const found = await sql(`WITH a AS (SELECT * FROM events WHERE ${whereRow(hit)})
		SELECT substr(a.thinking,${hit.offset},${latePhrase.length}), q.text
		FROM a JOIN events q ON q.session_id=a.session_id AND q.message_index=a.pose_message_index AND q.part_index=a.pose_part_index`);
	assert.deepEqual(found.rows, [[latePhrase, "Why does the chain rule multiply derivatives?"]]);
});

test("side locators resolve in SQL; context stays in its own thread and delivery copies do not hit", async () => {
	const result = await grep({ pattern: "output of the inner function", context: 2 });
	assert.equal(result.hits.length, 1);
	const [hit] = result.hits;
	assert.ok(hit && hit.table === "side_messages");
	assert.deepEqual([hit.session_id, hit.thread_id, hit.message_index, hit.field, hit.snippet],
		[second.id, originalThread.id, 1, "text", originalThread.messages[1]!.text]);
	assert.deepEqual(hit.context?.map(row => [row.table, row.relative, row.message_index]), [["side_messages", -1, 0]]);
	assert.deepEqual((await sql(`SELECT text FROM side_messages WHERE ${whereRow(hit)}`)).rows, [[hit.snippet]]);
	const other = await grep({ pattern: "A different side thread", context: 2 });
	assert.deepEqual(other.hits[0]?.context, [], "neither the previous thread nor a pending reply is context");
});

test("decoded display labels return exact JSON entry locators, not matches on keys or values of hidden properties", async () => {
	const result = await grep({ pattern: "units convert in sequence", session_id: second.id });
	assert.deepEqual(result.coverage, { sessions: 1, skipped: 0, complete: true, scanFinished: true });
	assert.deepEqual(result.hits.map(hit => [hit.message_index, hit.field, "entry_index" in hit && hit.entry_index]), [
		[3, "options_json", 0], [4, "options_json", 1], [4, "choices_json", 0],
	]);
	for (const hit of result.hits) {
		assert.ok("entry_index" in hit);
		assert.equal(hit.offset, undefined);
		const label = await sql(`SELECT json_extract(${hit.field}, '$[${hit.entry_index}].label') FROM events WHERE ${whereRow(hit)}`);
		assert.deepEqual(label.rows, [[hit.snippet]]);
	}
	const both = await grep({ pattern: "The (units|rates)", session_id: second.id });
	assert.deepEqual(both.hits.filter(hit => hit.field === "options_json").map(hit => [hit.message_index, "entry_index" in hit && hit.entry_index]), [[3, 0], [4, 0]]);
});

test("matches prose fields independently and omits titles, private keys, pending messages, summaries and opaque plugin data", async () => {
	const none = await grep({ pattern: "opaque|Pending commitment|never revealed|Internal diagram|Internal plugin|Internal practice diagram|Unsaved partial|Synthetic summary|Lesson: composing rates|Private model scratchpad|\\\"label\\\":|\\bproduct\\b", ignoreCase: true });
	assert.deepEqual(none.hits, []);
	assert.equal(none.coverage.complete, false, "a malformed record prevents a clean global no-hit result");
	assert.equal(none.coverage.scanFinished, true);
	const separate = await grep({ pattern: "separate hypothesis[\\s\\S]*Distance travelled", session_id: first.id });
	assert.deepEqual(separate.hits, []);
	assert.equal(separate.coverage.complete, true);
	const result = await grep({ pattern: "nonzero|one unit in common|natural|separate hypothesis|intermediate units cancel|placeholder with the inner expression" });
	assert.deepEqual(result.hits.map(hit => hit.field), ["other_text", "context", "reading_thinking", "reveal_text", "text"]);
});

test("uses JS regex by default and supports case-insensitive literals, repeated and multiline text", async () => {
	const record = { ...first, id: "chat_regex", messages: [user(0, "value [A]+\nNext paragraph.\n\nvalue [A]+"), user(1, "value AAAAA")] };
	await save(record);
	try {
		const session_id = record.id;
		const regular = await grep({ pattern: "value [A]+", session_id });
		assert.deepEqual(regular.hits.map(hit => hit.message_index), [1]);
		assert.deepEqual((await grep({ pattern: "VALUE [a]+", literal: true, session_id })).hits, []);
		const literal = await grep({ pattern: "VALUE [a]+", literal: true, ignoreCase: true, session_id });
		assert.deepEqual(literal.hits.map(hit => [hit.message_index, hit.offset]), [[0, 1]]);
		const multi = await grep({ pattern: "\\[A\\]\\+\\nNext.*paragraph", session_id });
		assert.deepEqual(multi.hits.map(hit => hit.offset), [7]);
		await assert.rejects(grep({ pattern: "[" }), /invalid grep_sessions input.*regular expression/i);
		await assert.rejects(grep({ pattern: "é".repeat(1025), literal: true }), /2048 UTF-8 bytes/);
		await assert.rejects(grep({ pattern: "x", context: 3 }), /invalid grep_sessions input.*context/i);
	} finally { await rm(path.join(chats, `${record.id}.json`)); }
});

test("plain text after an embedded NUL can still be located with the reported SQL byte offset", async () => {
	const record = { ...first, id: "chat_nul", messages: [user(0, "🙂\0phrase")] };
	await save(record);
	try {
		const { hits: [hit] } = await grep({ pattern: "phrase", session_id: record.id });
		assert.ok(hit);
		assert.equal(hit.offset, 3);
		assert.equal(hit.byte_offset, 6);
		assert.deepEqual((await sql(`SELECT CAST(substr(CAST(text AS BLOB),${hit.byte_offset},6) AS TEXT) FROM events WHERE ${whereRow(hit)}`)).rows, [["phrase"]]);
	} finally { await rm(path.join(chats, `${record.id}.json`)); }
});

test("limits keep stable first hits, distinguish caps from exact exhaustion, and bound total encoded bytes", async () => {
	const later = { ...first, id: "cap_a-z", messages: Array.from({ length: 20 }, (_, i) => user(i, "cap target")) };
	const earlier = { ...first, id: "cap_a", messages: [user(0, "cap target")] };
	const bulky = { ...first, id: "cap_a-0", messages: Array.from({ length: 24 }, (_, i) => user(i, "quoted hit " + '\"\u0001'.repeat(260) + "🙂".repeat(500))) };
	for (const record of [later, earlier, bulky]) await save(record);
	try {
		const limited = await grep({ pattern: "cap target" });
		assert.equal(limited.hits.length, 20);
		assert.equal(limited.hits[0]?.session_id, earlier.id);
		assert.deepEqual(limited.hits.slice(1).map(hit => hit.message_index), Array.from({ length: 19 }, (_, i) => i));
		assert.deepEqual(limited.coverage, { sessions: 3, skipped: 0, complete: false, scanFinished: false });
		assert.deepEqual(limited.truncated, { hits: true, excerpts: false, bytes: false });
		const exact = await grep({ pattern: "cap target", session_id: later.id, limit: 20 });
		assert.equal(exact.hits.length, 20);
		assert.equal(exact.coverage.complete, true);
		assert.equal(exact.truncated.hits, false);
		const bytes = await grep({ pattern: "quoted hit", session_id: bulky.id, limit: 100, context: 2 });
		assert.ok(bytes.hits.length > 0 && bytes.hits.length < 24);
		assert.deepEqual(bytes.truncated, { hits: false, excerpts: true, bytes: true });
		assert.deepEqual(bytes.coverage, { sessions: 1, skipped: 0, complete: false, scanFinished: false });
		assert.ok(Buffer.byteLength(JSON.stringify(bytes)) <= 32 * 1024);
	} finally { for (const record of [later, earlier, bulky]) await rm(path.join(chats, `${record.id}.json`)); }
});
