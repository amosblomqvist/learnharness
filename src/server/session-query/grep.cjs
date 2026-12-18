"use strict";

const MAX_RESULT_BYTES = 32 * 1024;
const MAX_EXCERPT_CHARS = 500;
// Deliberate prose allowlist: do not match IDs, tags, numeric properties or
// JSON syntax. These names are SQL columns on the shared evidence projection.
const MAIN_FIELDS = [
	["text", "text"], ["context", "context"], ["options", "options_json"], ["choices", "choices_json"],
	["otherText", "other_text"], ["thinking", "thinking"], ["readingThinking", "reading_thinking"], ["revealText", "reveal_text"],
];
const SIDE_FIELDS = [["text", "text"]];

function compile(input) {
	if (typeof input.pattern !== "string" || !input.pattern.length || Buffer.byteLength(input.pattern) > 2048) {
		throw new Error("Invalid grep_sessions input: pattern must contain 1–2048 UTF-8 bytes");
	}
	const pattern = input.literal ? input.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : input.pattern;
	try { return new RegExp(pattern, input.ignoreCase ? "i" : ""); }
	catch { throw new Error("Invalid grep_sessions input: pattern is not a valid JavaScript regular expression"); }
}

// JS regex indices count UTF-16 code units. SQLite substr() and the excerpt
// ceiling count characters; walk code points without copying the whole field.
const afterChar = (text, index) => index + (text.codePointAt(index) > 0xFFFF ? 2 : 1);
const beforeChar = (text, index) => index - (index >= 2 && afterChar(text, index - 2) === index ? 2 : 1);
const charBoundary = (text, index) => index && afterChar(text, index - 1) > index ? index - 1 : index;
function excerpt(text, start, end) {
	let left = start;
	let right = start;
	let chars = 0;
	while (chars < MAX_EXCERPT_CHARS && right < end) { right = afterChar(text, right); chars++; }
	while (chars < MAX_EXCERPT_CHARS && (left > 0 || right < text.length)) {
		if (left > 0) { left = beforeChar(text, left); chars++; }
		if (chars < MAX_EXCERPT_CHARS && right < text.length) { right = afterChar(text, right); chars++; }
	}
	return { snippet: text.slice(left, right), clipped: left > 0 || right < text.length };
}

function position(id, row, side) {
	const common = { session_id: id, message_index: row.messageIndex };
	return side
		? { table: "side_messages", ...common, thread_id: row.threadId, role: row.role }
		: { table: "events", ...common, part_index: row.partIndex, kind: row.kind };
}

function* fields(row, side) {
	for (const [key, field] of side ? SIDE_FIELDS : MAIN_FIELDS) {
		const value = row[key];
		if (typeof value === "string") yield { field, text: value.toWellFormed() };
		else if (Array.isArray(value)) {
			for (const [entry_index, entry] of value.entries()) yield { field, entry_index, text: entry.label };
		}
	}
}

function createGrep(input) {
	const regex = compile(input);
	const limit = input.limit ?? 20;
	const context = input.context ?? 0;
	if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(context) || context < 0 || context > 2) {
		throw new Error("Invalid grep_sessions input: limit must be 1–100 and context must be 0–2");
	}
	const hits = [];
	const truncated = { hits: false, excerpts: false, bytes: false };
	// Reserve space for final coverage and flags. JSON bytes of each appended hit
	// (including escapes, locators, and context) count against the same budget.
	let bytes = Buffer.byteLength(JSON.stringify({ hits, truncated, coverage: {
		sessions: Number.MAX_SAFE_INTEGER, skipped: Number.MAX_SAFE_INTEGER, complete: false, scanFinished: false,
	} }));

	function scanRows(id, title, folder, rows, side) {
		for (const [index, row] of rows.entries()) {
			let matchedField;
			for (const { text, ...location } of fields(row, side)) {
				if (location.field === matchedField) continue;
				const match = regex.exec(text);
				if (!match) continue;
				matchedField = location.field;
				if (hits.length >= limit) { truncated.hits = true; return false; }
				const start = charBoundary(text, match.index);
				const end = match.index + match[0].length;
				const hit = {
					...position(id, row, side),
					...location,
					title: title.snippet,
					...(folder ? { folder_path: folder.snippet } : {}),
					snippet: "",
				};
				if (location.entry_index === undefined) {
					let offset = 1;
					for (let i = 0; i < start; i = afterChar(text, i)) offset++;
					hit.offset = offset;
					// SQLite text slicing stops at NUL. The same stored value is
					// still addressable as UTF-8 bytes via CAST(field AS BLOB).
					const nul = text.indexOf("\0");
					if (nul !== -1 && nul <= end) hit.byte_offset = Buffer.byteLength(text.slice(0, start)) + 1;
				}
				const main = excerpt(text, start, end);
				hit.snippet = main.snippet;
				let clipped = main.clipped || title.clipped || Boolean(folder?.clipped);
				if (context) {
					hit.context = [];
					for (let relative = -context; relative <= context; relative++) {
						const neighbor = rows[index + relative];
						if (!relative || !neighbor || (side && neighbor.threadId !== row.threadId)) continue;
						const nearby = { ...position(id, neighbor, side), relative };
						const field = fields(neighbor, side).next().value;
						if (field) {
							const { text, ...entry } = field;
							const preview = excerpt(text, 0, 0);
							clipped ||= preview.clipped;
							hit.context.push({ ...nearby, ...entry, snippet: preview.snippet });
						} else hit.context.push(nearby);
					}
				}
				const size = Buffer.byteLength(JSON.stringify(hit)) + Number(hits.length > 0);
				if (bytes + size > MAX_RESULT_BYTES) { truncated.bytes = true; return false; }
				bytes += size;
				hits.push(hit);
				truncated.excerpts ||= clipped;
			}
		}
		return true;
	}

	return {
		load({ id, title, folderPath, events, sideMessages }) {
			const label = excerpt(title, 0, 0);
			const folder = typeof folderPath === "string" && folderPath.length > 0 ? excerpt(folderPath.toWellFormed(), 0, 0) : null;
			return scanRows(id, label, folder, events, false) && scanRows(id, label, folder, sideMessages, true);
		},
		result(coverage, scanFinished) {
			return { hits, truncated, coverage: { ...coverage, scanFinished } };
		},
	};
}

module.exports = { createGrep };
