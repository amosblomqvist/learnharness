"use strict";
const { openQueryDatabase, executeReadOnly, validateSql } = require("./sqlite.cjs");
const { createGrep } = require("./grep.cjs");

// A fresh child serves exactly one SQL read or grep. Setup and projected
// rows come from the server over private IPC; the child never opens saved data.
let phase = "starting";
let db;
let inserts;
let sql;
let grep;

function reply(message) {
	if (process.connected) process.send(message, error => { if (error) process.exit(1); });
}

process.on("message", (message) => {
	try {
		if (message.type === "initialize_grep" && phase === "starting") {
			try { grep = createGrep(message.input); }
			catch (error) {
				phase = "done";
				reply({ type: "error", error: error.message });
				return;
			}
			phase = "loading";
			reply({ type: "ready" });
		} else if (message.type === "initialize" && phase === "starting") {
			sql = message.sql;
			try { validateSql(sql); }
			catch (error) {
				phase = "done";
				reply({ type: "error", error: error.message });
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
			phase = "done";
			reply({ type: "result", result: grep.result(message.coverage, message.scanFinished) });
		} else if (message.type === "load" && phase === "loading") {
			for (const [table, rows] of Object.entries(message.batch)) {
				const insert = inserts.get(table);
				if (!insert) throw new Error("Unrecognized evidence table");
				for (const row of rows) insert.run(...row);
			}
			reply({ type: "ready" });
		} else if (message.type === "query" && phase === "loading") {
			phase = "done";
			db.exec("COMMIT");
			const result = executeReadOnly(db, sql, new Set(inserts.keys()), message.coverage);
			db.close();
			db = undefined;
			reply({ type: "result", result });
		} else {
			throw new Error("Unexpected session query operation");
		}
	} catch (error) {
		phase = "done";
		try { db?.close(); } catch { /* one-shot process; server will reap it */ }
		db = undefined;
		// Setup failures must not reveal source text or runtime paths. Native
		// SQL errors answer the model's query and are independently bounded.
		const publicError = message?.type === "query" && !grep ? error.message.slice(0, 400) : "Could not prepare saved session evidence";
		reply({ type: "error", error: publicError });
	}
});
process.on("disconnect", () => process.exit(0));
