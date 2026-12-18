import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SessionGrepHit } from "../src/core/session-evidence.ts";
import type { SourceOrganization } from "../src/core/source-organization.ts";
import { createGrepSessionsTool } from "../src/agent/tools/grep-sessions.ts";
import { cuedCheck, legacyRecall, incompleteChecks, dismissedPractice, pluginCheck, pluginPractice } from "./helpers/session-query-fixtures.ts";

const data = await mkdtemp(path.join(tmpdir(), "lh-session-grep-"));
process.env.LH_DATA_DIR = data;
const { createSessionMemory, grepSavedSessions: grep, querySavedSessions: sql } = await import("../src/server/session-query/evidence.ts");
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

test("grep_sessions tool documents folder filtering and hit folder_path metadata", () => {
	assert.ok("folder" in tool.parameters.properties);
	assert.match(tool.description, /`folder`/);
	assert.match(tool.description, /`folder_path`/);
});

test("folder filter matches exact folder_id and NFC case-insensitive segment-boundary paths, pre-filtering excluded chats before file open", async (t) => {
	const marker = "folder-filter-sentinel";
	const bioRoot = { ...first, id: "fld_bio_root", title: "Bio Root", messages: [user(0, `${marker} root`)] };
	const bioAco = { ...first, id: "fld_bio_aco", title: "Bio Acoustics", messages: [user(0, `${marker} acoustics`)] };
	const bio2 = { ...first, id: "fld_bio_two", title: "Biophysics II", messages: [user(0, `${marker} two`)] };
	const biology = { ...first, id: "fld_biology", title: "Biology", messages: [user(0, `${marker} biology`)] };
	const cafe = { ...first, id: "fld_cafe", title: "Cafe Notes", messages: [user(0, `${marker} cafe`)] };
	const unfiled = { ...first, id: "fld_unfiled", title: "Unfiled", messages: [user(0, `${marker} unfiled`)] };
	const created = [bioRoot, bioAco, bio2, biology, cafe, unfiled];
	for (const record of created) await save(record);
	const corruptInBiology = path.join(chats, "fld_biology_corrupt.json");
	await writeFile(corruptInBiology, "{not-valid-json");

	const org: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "f_bio", name: "Biophysics", parentId: null, createdAt: "2026-09-01T00:00:00Z" },
			{ id: "f_aco", name: "Acoustics", parentId: "f_bio", createdAt: "2026-09-02T00:00:00Z" },
			{ id: "f_bio2", name: "Biophysics II", parentId: null, createdAt: "2026-09-03T00:00:00Z" },
			{ id: "f_biol", name: "Biology", parentId: null, createdAt: "2026-09-04T00:00:00Z" },
			{ id: "f_cafe", name: "Caf\u00e9", parentId: null, createdAt: "2026-09-05T00:00:00Z" },
			{ id: "f_cafe_sub", name: "Notes", parentId: "f_cafe", createdAt: "2026-09-06T00:00:00Z" },
		],
		placements: {
			[bioRoot.id]: { folderId: "f_bio" },
			[bioAco.id]: { folderId: "f_aco" },
			[bio2.id]: { folderId: "f_bio2" },
			[biology.id]: { folderId: "f_biol" },
			fld_biology_corrupt: { folderId: "f_biol" },
			[cafe.id]: { folderId: "f_cafe_sub" },
		},
	};
	const memory = createSessionMemory({ sourceOrganizationStore: { read: () => org } });

	try {
		// Segment-boundary prefix: "Biophysics" includes "Biophysics" and "Biophysics/Acoustics", excludes "Biophysics II" and "Biology"
		// Pre-filtering excludes chat_000_bad.json and fld_biology_corrupt.json -> skipped: 0, complete: true!
		const biophysics = await memory.grep({ pattern: marker, folder: "Biophysics" });
		assert.deepEqual(
			biophysics.hits.map(h => [h.session_id, h.folder_path]),
			[[bioAco.id, "Biophysics/Acoustics"], [bioRoot.id, "Biophysics"]],
		);
		assert.deepEqual(biophysics.coverage, { sessions: 2, skipped: 0, complete: true, scanFinished: true });

		// Segment boundary: "Bio" must NOT match "Biology" or "Biophysics"
		const shortPrefix = await memory.grep({ pattern: marker, folder: "Bio" });
		assert.deepEqual(shortPrefix.hits, []);
		assert.deepEqual(shortPrefix.coverage, { sessions: 0, skipped: 0, complete: true, scanFinished: true });

		// Exact folder_id match
		const exactId = await memory.grep({ pattern: marker, folder: "f_aco" });
		assert.deepEqual(exactId.hits.map(h => [h.session_id, h.folder_path]), [[bioAco.id, "Biophysics/Acoustics"]]);
		assert.deepEqual(exactId.coverage, { sessions: 1, skipped: 0, complete: true, scanFinished: true });

		// NFC + case-insensitive prefix match (NFD query against NFC folder)
		const nfc = await memory.grep({ pattern: marker, folder: "CAFE\u0301" });
		assert.deepEqual(nfc.hits.map(h => [h.session_id, h.folder_path]), [[cafe.id, "Caf\u00e9/Notes"]]);
		assert.deepEqual(nfc.coverage, { sessions: 1, skipped: 0, complete: true, scanFinished: true });

		// Corrupt file INSIDE the matched folder is honestly reported as skipped
		const inBiology = await memory.grep({ pattern: marker, folder: "Biology" });
		assert.deepEqual(inBiology.hits.map(h => h.session_id), [biology.id]);
		assert.deepEqual(inBiology.coverage, { sessions: 1, skipped: 1, complete: false, scanFinished: true });

		// Non-empty intersection: folder + session_id match
		const intersectMatch = await memory.grep({ pattern: marker, folder: "Biophysics", session_id: bioAco.id });
		assert.deepEqual(intersectMatch.hits.map(h => [h.session_id, h.folder_path]), [[bioAco.id, "Biophysics/Acoustics"]]);
		assert.deepEqual(intersectMatch.coverage, { sessions: 1, skipped: 0, complete: true, scanFinished: true });

		// Empty intersection: folder + session_id mismatch -> 0 file opens, skipped: 0, complete: true
		const openSpy = t.mock.method(fs.promises, "open");
		const opendirSpy = t.mock.method(fs.promises, "opendir");
		const emptyIntersect = await memory.grep({ pattern: marker, folder: "Biophysics", session_id: biology.id });
		assert.equal(openSpy.mock.callCount(), 0, "empty folder + session_id intersection must open 0 files");
		assert.equal(opendirSpy.mock.callCount(), 0, "empty folder + session_id intersection must not enumerate chats dir");
		assert.deepEqual(emptyIntersect.hits, []);
		assert.deepEqual(emptyIntersect.coverage, { sessions: 0, skipped: 0, complete: true, scanFinished: true });
		assert.deepEqual(emptyIntersect.truncated, { hits: false, excerpts: false, bytes: false });

		// Unfiled session hit omits folder_path
		const unfiledHit = await memory.grep({ pattern: marker, session_id: unfiled.id });
		assert.equal(unfiledHit.hits.length, 1);
		assert.equal(unfiledHit.hits[0]?.folder_path, undefined);
		assert.equal("folder_path" in unfiledHit.hits[0]!, false);
	} finally {
		for (const record of created) await rm(path.join(chats, `${record.id}.json`), { force: true });
		await rm(corruptInBiology, { force: true });
	}
});

test("prioritizeIds orders same-root-folder sessions ahead of other sessions in 2 deterministic tiers", async () => {
	const marker = "two-tier-priority-sentinel";
	const other = { ...first, id: "prio_a_other", title: "Other Subject", messages: [user(0, `${marker} other`)] };
	const unfiled = { ...first, id: "prio_b_unfiled", title: "Unfiled", messages: [user(0, `${marker} unfiled`)] };
	const sibling = { ...first, id: "prio_m_sibling", title: "Same Root Sibling", messages: [user(0, `${marker} sibling`)] };
	const current = { ...first, id: "prio_z_current", title: "Current Chat", messages: [user(0, `${marker} current`)] };
	const created = [other, unfiled, sibling, current];
	for (const record of created) await save(record);

	const org: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "f_bio", name: "Biophysics", parentId: null, createdAt: "2026-09-01T00:00:00Z" },
			{ id: "f_aco", name: "Acoustics", parentId: "f_bio", createdAt: "2026-09-02T00:00:00Z" },
			{ id: "f_opt", name: "Optics", parentId: "f_bio", createdAt: "2026-09-03T00:00:00Z" },
			{ id: "f_chem", name: "Chemistry", parentId: null, createdAt: "2026-09-04T00:00:00Z" },
		],
		placements: {
			[current.id]: { folderId: "f_aco" },
			[sibling.id]: { folderId: "f_opt" },
			[other.id]: { folderId: "f_chem" },
		},
	};
	try {
		const prioritized = createSessionMemory({
			currentChatId: current.id,
			sourceOrganizationStore: { read: () => org },
		});
		const all = await prioritized.grep({ pattern: marker });
		assert.deepEqual(
			all.hits.map(h => h.session_id),
			[sibling.id, current.id, other.id, unfiled.id],
			"tier 0 = same root folder (id order), tier 1 = rest (id order)",
		);
		const capped = await prioritized.grep({ pattern: marker, limit: 2 });
		assert.deepEqual(capped.hits.map(h => h.session_id), [sibling.id, current.id]);
		assert.equal(capped.truncated.hits, true);

		// When currentChatId is unfiled, no prioritization applies (pure ID order).
		const unfiledCurrent = createSessionMemory({
			currentChatId: unfiled.id,
			sourceOrganizationStore: { read: () => org },
		});
		const plain = await unfiledCurrent.grep({ pattern: marker });
		assert.deepEqual(plain.hits.map(h => h.session_id), [other.id, unfiled.id, sibling.id, current.id]);
	} finally {
		for (const record of created) await rm(path.join(chats, `${record.id}.json`), { force: true });
	}
});

test("hit.folder_path is bounded by excerpt() within the 32 KiB limit and corrupt org falls back safely", async (t) => {
	const marker = "long-folder-path-sentinel";
	const record = { ...first, id: "fld_long_path", title: "Deeply nested", messages: [user(0, marker)] };
	await save(record);
	const longOrg: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "f_top", name: "🙂" + "A".repeat(320), parentId: null, createdAt: "2026-09-01T00:00:00Z" },
			{ id: "f_sub", name: "B".repeat(320), parentId: "f_top", createdAt: "2026-09-02T00:00:00Z" },
		],
		placements: { [record.id]: { folderId: "f_sub" } },
	};
	try {
		const memory = createSessionMemory({ sourceOrganizationStore: { read: () => longOrg } });
		const res = await memory.grep({ pattern: marker, session_id: record.id });
		assert.equal(res.hits.length, 1);
		assert.ok(res.hits[0]!.folder_path);
		assert.equal(Array.from(res.hits[0]!.folder_path!).length, 500);
		assert.equal(res.truncated.excerpts, true);
		assert.ok(Buffer.byteLength(JSON.stringify(res)) <= 32 * 1024);

		// Corrupt source organization store warns and falls back to empty org without throwing
		const warned = t.mock.method(console, "warn", () => {});
		const broken = createSessionMemory({
			currentChatId: record.id,
			sourceOrganizationStore: { read: () => { throw new Error("corrupt org"); } },
		});
		const unfiltered = await broken.grep({ pattern: marker, session_id: record.id });
		assert.equal(unfiltered.hits.length, 1);
		assert.equal(unfiltered.hits[0]?.folder_path, undefined);

		const openSpy = t.mock.method(fs.promises, "open");
		const filtered = await broken.grep({ pattern: marker, folder: "Biophysics" });
		assert.equal(openSpy.mock.callCount(), 0);
		assert.deepEqual(filtered.hits, []);
		assert.deepEqual(filtered.coverage, { sessions: 0, skipped: 0, complete: true, scanFinished: true });
		assert.equal(warned.mock.callCount(), 2);
	} finally {
		await rm(path.join(chats, `${record.id}.json`), { force: true });
	}
});
