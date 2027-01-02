"use strict";
const { DatabaseSync, constants } = require("node:sqlite");

const MAX_SQL_BYTES = 16 * 1024;
const MAX_ROWS = 100;
const MAX_CELL_BYTES = 2 * 1024;
const MAX_RESULT_BYTES = 32 * 1024;
const MAX_HEAP_BYTES = 128 * 1024 * 1024;

// Only stateless, built-in SQL operations. In particular load_extension,
// filesystem functions, PRAGMA table functions, and module-specific commands
// are not part of this query surface. A SQLite upgrade does not broaden it.
const functions = new Set(`
	abs avg ceil ceiling char coalesce concat concat_ws count cume_dist date datetime dense_rank exp
	first_value floor format glob group_concat hex if ifnull iif instr julianday lag last_value lead length like
	likelihood likely ln log log10 log2 lower ltrim max min mod nth_value ntile nullif octet_length percent_rank
	pow power printf quote radians random randomblob rank replace round row_number rtrim sign sin sinh sqrt
	strftime string_agg substr substring sum tan tanh time timediff total trim trunc typeof unicode unixepoch
	unlikely unhex upper zeroblob acos acosh asin asinh atan atan2 atanh cos cosh degrees pi
	json json_array json_array_length json_error_position json_extract json_group_array json_group_object
	json_insert json_object json_patch json_pretty json_quote json_remove json_replace json_set
	json_type json_valid -> ->>
`.trim().split(/\s+/));
const jsonTables = new Set(["json_each", "json_tree"]);

function openQueryDatabase() {
	const db = new DatabaseSync(":memory:", { defensive: true, allowExtension: false, enableDoubleQuotedStringLiterals: false });
	try {
		db.exec(`PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY; PRAGMA hard_heap_limit = ${MAX_HEAP_BYTES}`);
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

// SQLite's trivia (outside any parsed statement). StatementSync.sourceSQL is
// the SQL SQLite actually prepared, not a split on punctuation in literals.
function skipTrivia(sql, start = 0) {
	let i = start;
	while (i < sql.length) {
		if (/[\t\n\f\r \uFEFF]/.test(sql[i])) i++;
		else if (sql.startsWith("--", i)) {
			const end = sql.indexOf("\n", i + 2);
			i = end < 0 ? sql.length : end + 1;
		} else if (sql.startsWith("/*", i)) {
			const end = sql.indexOf("*/", i + 2);
			i = end < 0 ? sql.length : end + 2;
		} else break;
	}
	return i;
}

function validateSql(sql) {
	if (typeof sql !== "string" || sql.includes("\0") || Buffer.byteLength(sql) > MAX_SQL_BYTES) {
		throw new Error(`SQL must be text of at most ${MAX_SQL_BYTES} UTF-8 bytes`);
	}
	if (!/^(SELECT|WITH)\b/i.test(sql.slice(skipTrivia(sql)))) throw new Error("Expected one read-only SQLite SELECT or WITH statement");
}

function prepareReadOnly(db, sql, readableTables) {
	validateSql(sql);
	// Clear any prior authorizer only to introspect main.sqlite_schema, then
	// immediately re-enable PRAGMA query_only and the strict allowlist before
	// preparing untrusted SQL.
	db.setAuthorizer(null);
	db.exec("PRAGMA query_only = ON");
	const storedRelations = new Set(db.prepare("SELECT lower(name) AS name FROM main.sqlite_schema WHERE type IN ('table','view')").all().map(row => row.name));
	db.exec("PRAGMA query_only = ON");
	db.setAuthorizer((action, first, second, database) => {
		switch (action) {
			case constants.SQLITE_SELECT:
			case constants.SQLITE_RECURSIVE:
				return constants.SQLITE_OK;
			case constants.SQLITE_READ: {
				const name = first?.toLowerCase() ?? "";
				if ((database === "main" || database === null) && (readableTables.has(name) || jsonTables.has(name))) return constants.SQLITE_OK;
				// With no column reference (e.g. COUNT(*)), SQLite can report
				// a NULL schema even for a real table. Permit synthetic CTE
				// row reads without treating a stored relation as a CTE.
				if (database === null && second === "" && name && !storedRelations.has(name) && !/^(?:sqlite_|pragma_|dbstat$)/.test(name)) return constants.SQLITE_OK;
				return constants.SQLITE_DENY;
			}
			case constants.SQLITE_FUNCTION:
				return functions.has(second?.toLowerCase()) ? constants.SQLITE_OK : constants.SQLITE_DENY;
			default:
				return constants.SQLITE_DENY;
		}
	});
	const statement = db.prepare(sql);
	const parsed = statement.sourceSQL;
	if (!sql.startsWith(parsed) || skipTrivia(sql, parsed.length) !== sql.length) throw new Error("Expected just one SQL statement");
	statement.setReturnArrays(true);
	statement.setReadBigInts(true);
	return statement;
}

function textPrefix(text, limit) {
	let bytes = 0;
	let units = 0;
	for (const char of text) {
		const next = Buffer.byteLength(char);
		if (bytes + next > limit) break;
		bytes += next;
		units += char.length;
	}
	return { text: text.slice(0, units), bytes };
}

function boundedCell(value, truncated) {
	if (typeof value === "string") {
		const bytes = Buffer.byteLength(value);
		if (bytes <= MAX_CELL_BYTES) return value;
		truncated.cells = true;
		const prefix = textPrefix(value, MAX_CELL_BYTES);
		return { textPrefix: prefix.text, omittedBytes: bytes - prefix.bytes };
	}
	if (value instanceof Uint8Array) {
		const kept = Math.min(value.byteLength, MAX_CELL_BYTES / 2);
		if (kept < value.byteLength) truncated.cells = true;
		return { hexPrefix: Buffer.from(value.buffer, value.byteOffset, kept).toString("hex"), omittedBytes: value.byteLength - kept };
	}
	if (typeof value === "bigint") {
		const number = Number(value);
		return Number.isSafeInteger(number) ? number : { integer: value.toString() };
	}
	if (typeof value === "number" && !Number.isFinite(value)) return { real: String(value) };
	return value;
}

/** Serialize once at the tool boundary. Count the encoded JSON including
 * its metadata, not just the cells or unescaped text. Step at most one row
 * beyond the cap, to distinguish a complete exact-fit result from a prefix. */
function executeReadOnly(db, sql, readableTables, coverage) {
	const statement = prepareReadOnly(db, sql, readableTables);
	const columns = statement.columns().map(column => column.name);
	const truncated = { rows: false, cells: false, bytes: false };
	const body = { columns, rows: [], truncated, coverage };
	let bytes = Buffer.byteLength(JSON.stringify(body));
	if (bytes > MAX_RESULT_BYTES) throw new Error("Result column names are too large; use shorter aliases or select fewer columns");
	for (const rawRow of statement.iterate()) {
		if (body.rows.length >= MAX_ROWS) {
			truncated.rows = true;
			break;
		}
		const cellStatus = { cells: false };
		const row = rawRow.map(value => boundedCell(value, cellStatus));
		const rowBytes = Buffer.byteLength(JSON.stringify(row)) + (body.rows.length > 0 ? 1 : 0);
		if (bytes + rowBytes > MAX_RESULT_BYTES) {
			truncated.bytes = true;
			break;
		}
		body.rows.push(row);
		truncated.cells ||= cellStatus.cells;
		bytes += rowBytes;
	}
	return body;
}

module.exports = { openQueryDatabase, executeReadOnly, validateSql };
