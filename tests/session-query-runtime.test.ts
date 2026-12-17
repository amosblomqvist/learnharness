import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runSessionGrep, runSessionSql, type SavedEvidence, type SessionSqlBatch } from "../src/server/session-query/runtime.ts";

const setup = {
	schema: "CREATE TABLE fixture (id INTEGER PRIMARY KEY, body TEXT); CREATE TABLE internal (value TEXT); INSERT INTO internal VALUES ('not evidence');",
	inserts: { fixture: "INSERT INTO fixture VALUES (?, ?)" },
};
async function* evidence(): AsyncGenerator<SessionSqlBatch | null> {
	yield { fixture: [[1, '["first","second"]'], [2, "🙂".repeat(600) + "the end"]] };
	yield null;
}
const ask = (sql: string) => runSessionSql(setup, evidence, sql);

test("runs real read-only SQLite with exact aliases, JSON, CTEs and visible coverage", async () => {
	const result = await ask(`/* leading comment */ WITH tokens AS (
		SELECT f.id, j.value FROM fixture f, json_each(f.body) j WHERE f.id=1
	) SELECT row_number() OVER (ORDER BY value) AS item, value AS item FROM tokens ORDER BY value; -- end`);
	assert.deepEqual(result, {
		columns: ["item", "item"], rows: [[1, "first"], [2, "second"]],
		truncated: { rows: false, cells: false, bytes: false }, coverage: { sessions: 1, skipped: 1, complete: false },
	});
	assert.deepEqual((await ask("SELECT NULL, ';', 9007199254740993")).rows, [[null, ";", { integer: "9007199254740993" }]]);
});

test("rejects writes, side statements and tables outside the evidence projection", async () => {
	for (const sql of [
		"UPDATE fixture SET body='changed'",
		"WITH x AS (SELECT 1) DELETE FROM fixture RETURNING id",
		"SELECT 1; SELECT 2;",
		"PRAGMA query_only=OFF",
		"SELECT value FROM internal",
		"SELECT count(*) FROM internal",
		"SELECT name FROM sqlite_schema",
		"SELECT 1\0",
	]) await assert.rejects(ask(sql), /read-only|SQL statement|not authorized|prohibited|SQL must/);
	assert.deepEqual((await ask("SELECT count(*) FROM fixture")).rows, [[2]]);
});

test("returns a UTF-8 bounded prefix and lets SQL retrieve later text exactly", async () => {
	const long = await ask("SELECT body FROM fixture WHERE id=2");
	assert.deepEqual(long.rows, [[{ textPrefix: "🙂".repeat(512), omittedBytes: 359 }]]);
	assert.equal(long.truncated.cells, true);
	const slice = await ask("SELECT substr(body,-7) FROM fixture WHERE id=2");
	assert.deepEqual(slice.rows, [["the end"]]);
	assert.equal(slice.truncated.cells, false);
});

test("enforces row and final encoded JSON byte ceilings without claiming unseen rows", async () => {
	const exact = await ask("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100) SELECT i FROM n");
	assert.equal(exact.rows.length, 100);
	assert.equal(exact.truncated.rows, false);
	const excess = await ask("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<101) SELECT i FROM n");
	assert.equal(excess.rows.length, 100);
	assert.equal(excess.truncated.rows, true);
	const bytes = await ask("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100) SELECT replace(hex(zeroblob(950)), '0', char(34)) AS quoted FROM n");
	assert.ok(bytes.rows.length > 0 && bytes.rows.length < 100);
	assert.equal(bytes.truncated.bytes, true);
	assert.ok(Buffer.byteLength(JSON.stringify(bytes)) <= 32 * 1024);
});

test("a deadline reaps a busy native query and allows a later read", async () => {
	const slow = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<200000000) SELECT sum(i) FROM n";
	const running = runSessionSql(setup, evidence, slow, undefined, 900);
	await assert.rejects(ask("SELECT 1"), /already running/);
	await assert.rejects(running, /timed out/);
	assert.deepEqual((await ask("SELECT 3")).rows, [[3]]);
});

test("cancellation while loading frees the worker slot", async () => {
	const controller = new AbortController();
	async function* cancelled(): AsyncGenerator<SessionSqlBatch | null> {
		controller.abort();
		yield { fixture: [[1, "not consumed"]] };
	}
	await assert.rejects(runSessionSql(setup, cancelled, "SELECT 1", controller.signal), /cancelled/);
	assert.deepEqual((await ask("SELECT 4")).rows, [[4]]);
});

const slowRegex = { pattern: "^(a+)+b$" };
const grepRecord: SavedEvidence = {
	id: "chat_regex", title: "Synthetic pathological-pattern fixture", kind: "teach", createdAt: "", updatedAt: "",
	events: [{ messageId: "msg_regex", messageIndex: 0, partIndex: 0, atMs: null, kind: "learner_text", text: "a".repeat(128) + "!" }],
	sideMessages: [],
};

test("pathological regex runs off the server thread, times out and releases the shared worker slot", async () => {
	const loaded = Promise.withResolvers<void>();
	async function* records() { loaded.resolve(); yield grepRecord; }
	const running = runSessionGrep(records, slowRegex, undefined, 900);
	const timedOut = assert.rejects(running, /search timed out/);
	await Promise.race([loaded.promise, running]);
	// Let the child begin the synchronous match. The parent still runs its own
	// timer and refuses competing SQLite work while that child holds the slot.
	await delay(80);
	await assert.rejects(ask("SELECT 1"), /already running/);
	await timedOut;
	assert.deepEqual((await ask("SELECT 5")).rows, [[5]]);
});

test("explicit cancellation kills an in-flight grep and leaves later searches usable", async () => {
	const controller = new AbortController();
	const loaded = Promise.withResolvers<void>();
	async function* records() { loaded.resolve(); yield grepRecord; }
	const running = runSessionGrep(records, slowRegex, controller.signal);
	const cancelled = assert.rejects(running, /search cancelled/);
	await Promise.race([loaded.promise, running]);
	await delay(80);
	controller.abort();
	await cancelled;
	assert.equal((await runSessionGrep(records, { pattern: "!", literal: true })).hits.length, 1);
});
