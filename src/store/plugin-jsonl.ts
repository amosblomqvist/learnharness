/** Strict JSONL for plugin-owned scoped storage. Legacy graph/coverage readers
 * intentionally keep their existing behavior in jsonl.ts. */
import * as fs from "node:fs";
import type { JsonValue } from "../core/plugins.ts";

const MiB = 1024 * 1024;
export const MAX_JSONL_BYTES = 64 * MiB;
export const MAX_JSONL_ROWS = 100_000;
export const MAX_TEXT_BYTES = 16 * MiB;
const MAX_ROW_BYTES = MiB;
const MAX_DEPTH = 64;
const READ_CHUNK_BYTES = 64 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decodePluginText(bytes: Uint8Array): string {
	return decoder.decode(bytes);
}

/** No getters, toJSON hooks, sparse arrays, or silently coerced values. Build
 * bounded output before the caller opens, truncates or replaces anything. */
function encodeRow(value: unknown): Buffer {
	const parts: string[] = [];
	let size = 1; // LF is part of the row budget.
	const active = new Set<object>();
	function push(part: string) {
		size += Buffer.byteLength(part);
		if (size > MAX_ROW_BYTES) throw new Error("Plugin JSONL row exceeds 1 MiB");
		parts.push(part);
	}
	function string(part: string) {
		if (part.length > MAX_ROW_BYTES - size) throw new Error("Plugin JSONL row exceeds 1 MiB");
		push(JSON.stringify(part));
	}
	function property(object: object, key: PropertyKey): unknown {
		const descriptor = Object.getOwnPropertyDescriptor(object, key);
		if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error("Expected a plain plugin JSON value");
		return descriptor.value;
	}
	function visit(current: unknown, depth: number) {
		if (depth > MAX_DEPTH) throw new Error("Plugin JSONL row exceeds maximum nesting depth");
		if (current === null) { push("null"); return; }
		if (typeof current === "string") { string(current); return; }
		if (typeof current === "boolean" || (typeof current === "number" && Number.isFinite(current))) { push(JSON.stringify(current)); return; }
		if (typeof current !== "object" || active.has(current)) throw new Error("Expected a plain plugin JSON value");
		active.add(current);
		if (Array.isArray(current)) {
			if (current.length > MAX_ROW_BYTES - size) throw new Error("Plugin JSONL row exceeds 1 MiB");
			if (Reflect.ownKeys(current).length !== current.length + 1) throw new Error("Expected a dense plugin JSON array");
			push("[");
			for (let i = 0; i < current.length; i++) {
				if (i) push(",");
				visit(property(current, i), depth + 1);
			}
			push("]");
		} else {
			const prototype: unknown = Object.getPrototypeOf(current);
			if (prototype !== Object.prototype && prototype !== null) throw new Error("Expected a plain plugin JSON object");
			push("{");
			let first = true;
			for (const key of Reflect.ownKeys(current)) {
				if (typeof key !== "string") throw new Error("Expected string keys in plugin JSON object");
				if (!first) push(",");
				first = false;
				string(key);
				push(":");
				visit(property(current, key), depth + 1);
			}
			push("}");
		}
		active.delete(current);
	}
	visit(value, 0);
	return Buffer.from(parts.join("") + "\n", "utf8");
}

export function encodePluginRows(rows: readonly JsonValue[], maxBytes: number): { buffers: Buffer[]; size: number } {
	if (!Array.isArray(rows) || rows.length > MAX_JSONL_ROWS) throw new Error("Expected an array of at most 100,000 plugin JSONL rows");
	const buffers: Buffer[] = [];
	let size = 0;
	for (let i = 0; i < rows.length; i++) {
		const descriptor = Object.getOwnPropertyDescriptor(rows, i);
		if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error("Expected data rows in plugin JSONL input");
		const buffer = encodeRow(descriptor.value);
		size += buffer.length;
		if (size > maxBytes) throw new Error(`Plugin JSONL write exceeds ${maxBytes / MiB} MiB`);
		buffers.push(buffer);
	}
	return { buffers, size };
}

function checkParsedValue(value: unknown, depth: number): asserts value is JsonValue {
	if (depth > MAX_DEPTH) throw new Error("Plugin JSONL row exceeds maximum nesting depth");
	if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Expected a finite plugin JSON number");
	if (value !== null && typeof value === "object") {
		// JSON.parse produced this tree: no inherited properties or getters are read.
		for (const member of Object.values(value)) checkParsedValue(member, depth + 1);
	}
}

/** Validate every completed physical line. Only a suffix with no LF is
 * uncommitted; callers use prefixBytes to discard exactly that suffix. */
export function scanPluginJsonl(fd: number, size: number, keepRows: boolean): { rows: JsonValue[]; rowCount: number; prefixBytes: number } {
	if (size > MAX_JSONL_BYTES) throw new Error("Plugin JSONL file exceeds 64 MiB");
	const rows: JsonValue[] = [];
	let rowCount = 0;
	let prefixBytes = 0;
	let carry: Buffer | undefined;
	const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, size));
	for (let at = 0; at < size;) {
		const length = fs.readSync(fd, buffer, 0, Math.min(buffer.length, size - at), at);
		if (length === 0) throw new Error("Plugin JSONL file changed while reading");
		const chunk = buffer.subarray(0, length);
		let start = 0;
		for (let end = chunk.indexOf(0x0a); end !== -1; end = chunk.indexOf(0x0a, start)) {
			const completedBytes = at + end + 1 - prefixBytes;
			rowCount++;
			if (rowCount > MAX_JSONL_ROWS) throw new Error("Plugin JSONL file exceeds 100,000 rows");
			if (completedBytes > MAX_ROW_BYTES) throw new Error(`Plugin JSONL row ${rowCount} exceeds 1 MiB`);
			try {
				const carried = Math.max(0, at - prefixBytes);
				if (carried) chunk.copy(carry!, carried, start, end);
				const line = carried ? carry!.subarray(0, completedBytes - 1) : chunk.subarray(start, end);
				const value: unknown = JSON.parse(decodePluginText(line));
				checkParsedValue(value, 0);
				if (keepRows) rows.push(value);
			} catch (cause) {
				throw new Error(`Invalid complete plugin JSONL row ${rowCount}`, { cause });
			}
			start = end + 1;
			prefixBytes = at + start;
		}
		if (start < length && at + length - prefixBytes < MAX_ROW_BYTES) {
			// If this is a long, uncommitted suffix, we never grow the buffer for it.
			carry ??= Buffer.allocUnsafe(MAX_ROW_BYTES);
			chunk.copy(carry, Math.max(0, at - prefixBytes), start);
		}
		at += length;
	}
	if (fs.fstatSync(fd).size !== size) throw new Error("Plugin JSONL file changed while reading");
	return { rows, rowCount, prefixBytes };
}
