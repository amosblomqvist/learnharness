/**
 * JSONL primitives shared by the ledger adapters (graph.ts, coverage.ts):
 * one JSON record per line, trailing newline. Tolerant reads skip corrupt
 * lines rather than failing a derived view; strict reads fail closed on
 * non-ENOENT I/O errors, malformed JSON, or invalid record shapes before any
 * destructive ledger rewrite.
 */

import fs from "node:fs";
import * as path from "node:path";
import type { LedgerReadOptions } from "../core/ports.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

/** Append one record as a single line (creates the folder on first write). */
export function appendJsonlLine<T>(file: string, record: T): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
}

/** Every parseable line, in file order; a missing file reads as empty.
 *  When `options.strict` is true, non-ENOENT I/O errors and malformed JSON
 *  throw instead of being skipped. */
export function readJsonlLines(file: string, options?: LedgerReadOptions): unknown[] {
	const strict = options?.strict === true;
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; // no ledger yet — nothing has ever been emitted
		if (strict) throw error;
		return [];
	}
	const out: unknown[] = [];
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		try {
			out.push(JSON.parse(trimmed));
		} catch (error) {
			if (strict) {
				throw new Error(`Corrupt JSONL line in ${path.basename(file)}`, { cause: error });
			}
			// Corrupt line: skip in tolerant mode rather than fail the whole read.
		}
	}
	return out;
}

/** Read and shape-validate JSONL lines. Tolerant reads skip invalid shapes;
 *  strict reads fail closed on non-ENOENT I/O errors, malformed JSON, or
 *  schema-invalid records. */
export function readValidJsonlLines<T>(
	file: string,
	isValid: (v: unknown) => v is T,
	options?: LedgerReadOptions,
): T[] {
	const strict = options?.strict === true;
	const rows: T[] = [];
	for (const row of readJsonlLines(file, options)) {
		if (isValid(row)) {
			rows.push(row);
		} else if (strict) {
			throw new Error(`Invalid record in ${path.basename(file)}`);
		}
	}
	return rows;
}

/** Atomic full-content replacement (atomic-write.ts: a crash mid-write
 *  leaves the original, never a torn ledger). An empty array writes an
 *  empty file — a purged ledger reads as "nothing yet". The reader must
 *  see exactly what appendJsonlLine would have written. */
export function writeJsonlAtomic(file: string, records: readonly unknown[]): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const body = records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "");
	writeFileAtomicSync(file, body);
	removeLeftoverTemps(file); // crash leftovers would still hold the purged records
}
