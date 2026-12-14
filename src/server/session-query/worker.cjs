"use strict";
const { openQueryDatabase, executeReadOnly, validateSql } = require("./sqlite.cjs");

// A fresh child serves exactly one request. Setup and rows are supplied by
// trusted server code over private IPC. Only `sql` comes from the model.
// This child has no data-directory path and never opens a database file.
let phase = "starting";
let db;
let inserts;
let sql;

function reply(message) {
	if (process.connected) process.send(message, error => { if (error) process.exit(1); });
}

process.on("message", (message) => {
	try {
		if (message.type === "initialize" && phase === "starting") {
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
		const publicError = message?.type === "query" ? error.message.slice(0, 400) : "Could not prepare saved session evidence";
		reply({ type: "error", error: publicError });
	}
});
process.on("disconnect", () => process.exit(0));
