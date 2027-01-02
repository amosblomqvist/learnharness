"use strict";
const { openQueryDatabase, executeReadOnly, validateSql } = require("./sqlite.cjs");
const { createGrep } = require("./grep.cjs");

// Warm standby child serving generic one-shot SQL/grep calls and an
// incrementally-synced saved-session corpus cache. Setup and projected rows
// always arrive from the parent over private IPC; the child never opens files.
let phase = "idle";
let db;
let inserts;
let sql;
let grep;

// Incrementally cached saved-session corpus (owned exclusively by corpus_* ops).
let corpusDb;
let corpusInserts;
let corpusDeletes;
let corpusTables;
const corpusGrepRecords = new Map();

function reply(message) {
	if (process.connected) process.send(message, error => { if (error) process.exit(1); });
}

function resetOneShot() {
	phase = "idle";
	try { db?.close(); } catch { /* ignore */ }
	db = undefined;
	inserts = undefined;
	sql = undefined;
	grep = undefined;
}

function discardCorpus() {
	try { corpusDb?.close(); } catch { /* ignore */ }
	corpusDb = undefined;
	corpusInserts = undefined;
	corpusDeletes = undefined;
	corpusTables = undefined;
	corpusGrepRecords.clear();
}

function initCorpus(setup) {
	discardCorpus();
	const next = openQueryDatabase();
	try {
		next.exec(setup.schema);
		const tableNames = Object.keys(setup.inserts);
		const nextInserts = new Map();
		const nextDeletes = new Map();
		for (const table of tableNames) {
			if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error("Invalid evidence table name");
			nextInserts.set(table, next.prepare(setup.inserts[table]));
			nextDeletes.set(table, next.prepare(`DELETE FROM ${table} WHERE session_id = ?`));
		}
		next.exec("PRAGMA query_only = ON");
		corpusDb = next;
		corpusInserts = nextInserts;
		corpusDeletes = nextDeletes;
		corpusTables = new Set(tableNames);
	} catch (error) {
		try { next.close(); } catch { /* ignore */ }
		throw error;
	}
}

function applyCorpusSync(message) {
	if (message.reset || !corpusDb) {
		if (!message.setup) throw new Error("Missing corpus setup");
		initCorpus(message.setup);
	}
	const removedIds = message.removedIds ?? [];
	const upserts = message.upserts ?? [];
	if (!removedIds.length && !upserts.length) return;
	let inTransaction = false;
	try {
		// Clear authorizer and query_only ONLY inside the internal upsert transaction.
		corpusDb.setAuthorizer(null);
		corpusDb.exec("PRAGMA query_only = OFF");
		corpusDb.exec("BEGIN");
		inTransaction = true;
		for (const id of removedIds) {
			for (const del of corpusDeletes.values()) del.run(id);
			corpusGrepRecords.delete(id);
		}
		for (const item of upserts) {
			for (const del of corpusDeletes.values()) del.run(item.id);
			for (const [table, rows] of Object.entries(item.sqlBatch)) {
				const insert = corpusInserts.get(table);
				if (!insert) throw new Error("Unrecognized evidence table");
				for (const row of rows) insert.run(...row);
			}
			corpusGrepRecords.set(item.id, item.evidence);
		}
		corpusDb.exec("COMMIT");
		inTransaction = false;
		corpusDb.exec("PRAGMA query_only = ON");
	} catch (error) {
		if (inTransaction) {
			try { corpusDb.exec("ROLLBACK"); } catch { /* ignore */ }
		}
		discardCorpus();
		throw error;
	}
}

process.on("message", (message) => {
	try {
		if (message.type === "initialize_grep" && phase === "idle") {
			try { grep = createGrep(message.input); }
			catch (error) {
				resetOneShot();
				reply({ type: "error", error: error.message, recoverable: true, heapUsed: process.memoryUsage().heapUsed });
				return;
			}
			phase = "loading";
			reply({ type: "ready" });
		} else if (message.type === "initialize" && phase === "idle") {
			sql = message.sql;
			try { validateSql(sql); }
			catch (error) {
				resetOneShot();
				reply({ type: "error", error: error.message, recoverable: true, heapUsed: process.memoryUsage().heapUsed });
				return;
			}
			db = openQueryDatabase();
			db.exec(message.setup.schema);
			inserts = new Map(Object.entries(message.setup.inserts).map(([table, insert]) => [table, db.prepare(insert)]));
			db.exec("BEGIN");
			phase = "loading";
			reply({ type: "ready" });
		} else if (message.type === "load" && phase === "loading" && grep) {
			const complete = grep.load(message.batch);
			if (!complete) phase = "limited";
			reply({ type: complete ? "ready" : "limit" });
		} else if (message.type === "query" && (phase === "loading" || phase === "limited") && grep) {
			const result = grep.result(message.coverage, message.scanFinished);
			resetOneShot();
			reply({ type: "result", result, heapUsed: process.memoryUsage().heapUsed });
		} else if (message.type === "load" && phase === "loading") {
			for (const [table, rows] of Object.entries(message.batch)) {
				const insert = inserts.get(table);
				if (!insert) throw new Error("Unrecognized evidence table");
				for (const row of rows) insert.run(...row);
			}
			reply({ type: "ready" });
		} else if (message.type === "query" && phase === "loading") {
			db.exec("COMMIT");
			const result = executeReadOnly(db, sql, new Set(inserts.keys()), message.coverage);
			resetOneShot();
			reply({ type: "result", result, heapUsed: process.memoryUsage().heapUsed });
		} else if (message.type === "corpus_sync" && phase === "idle") {
			applyCorpusSync(message);
			reply({ type: "ready" });
		} else if (message.type === "corpus_sql" && phase === "idle") {
			if (!corpusDb || !corpusTables) throw new Error("Corpus database not initialized");
			const result = executeReadOnly(corpusDb, message.sql, corpusTables, message.coverage);
			reply({ type: "result", result, heapUsed: process.memoryUsage().heapUsed });
		} else if (message.type === "corpus_grep" && phase === "idle") {
			let matcher;
			try { matcher = createGrep(message.input); }
			catch (error) {
				reply({ type: "error", error: error.message, recoverable: true, heapUsed: process.memoryUsage().heapUsed });
				return;
			}
			let sessions = 0;
			let skipped = 0;
			let scanFinished = true;
			for (const entry of message.manifest) {
				if (entry.kind === "skipped") {
					skipped++;
					continue;
				}
				const record = corpusGrepRecords.get(entry.id);
				if (!record) {
					skipped++;
					continue;
				}
				const complete = matcher.load(record);
				sessions++;
				if (!complete) {
					scanFinished = false;
					break;
				}
			}
			const coverage = { sessions, skipped, complete: scanFinished && skipped === 0 };
			const result = matcher.result(coverage, scanFinished);
			reply({ type: "result", result, heapUsed: process.memoryUsage().heapUsed });
		} else {
			throw new Error("Unexpected session query operation");
		}
	} catch (error) {
		const isSqlQueryError = (message?.type === "query" && !grep) || message?.type === "corpus_sql";
		resetOneShot();
		if (message?.type === "corpus_sync") discardCorpus();
		// Setup failures must not reveal source text or runtime paths. Native
		// SQL errors answer the model's query and are independently bounded.
		const publicError = isSqlQueryError ? error.message.slice(0, 400) : "Could not prepare saved session evidence";
		reply({
			type: "error",
			error: publicError,
			...(isSqlQueryError ? { recoverable: true, heapUsed: process.memoryUsage().heapUsed } : {}),
		});
	}
});
process.on("disconnect", () => process.exit(0));
