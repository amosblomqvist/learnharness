/**
 * Office Open XML text extraction for the read tool (2026-12).
 *
 * `.docx`/`.pptx` files are ZIP containers of XML parts. Before this module
 * `read` handed the model the container bytes as UTF-8 mojibake, so a learner
 * pasting a lecture `.docx` got no content and the model fell back to its own
 * native shell tool to unzip it. Under the Antigravity provider that tool is
 * denied (tool boundary), which made the whole turn end without a reply.
 *
 * No dependency: a minimal central-directory reader plus zlib inflate of the
 * single prose parts is enough for learner documents. Text is extracted from
 * the XML and returned as plain lines so `read`'s offset/limit continuation
 * keeps its usual meaning.
 *
 * `.xlsx` is deliberately NOT extracted: cell values live in shared strings
 * and sheet indices, and joining them produces a meaningless token dump.
 * The read tool answers sheets with a "convert to CSV" note instead.
 */
import { inflateRawSync } from "node:zlib";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_BYTES = 22;
/** ZIP comment ceiling, so the end-of-central-directory scan stays cheap. */
const EOCD_SCAN_BYTES = 66_000;
const MAX_PART_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;

export type OfficeKind = "docx" | "pptx";

export interface OfficeText {
	kind: OfficeKind;
	/** Extracted plain text, parts separated by a blank line. */
	text: string;
	/** Number of prose parts that actually carried text. */
	parts: number;
}

export function officeKindOf(filePath: string): OfficeKind | null {
	const lower = filePath.toLowerCase();
	if (/\.(docx|docm)$/.test(lower)) return "docx";
	if (/\.(pptx|pptm)$/.test(lower)) return "pptx";
	return null;
}

/** ZIP local-file magic. Office containers start with it, text never does. */
export function isZipContainer(buffer: Buffer): boolean {
	return buffer.length >= 4 && buffer.readUInt32LE(0) === LOCAL_SIGNATURE;
}

type ZipEntry = {
	name: string;
	method: number;
	compressedSize: number;
	uncompressedSize: number;
	localOffset: number;
};

function readCentralDirectory(buffer: Buffer): Map<string, ZipEntry> {
	if (buffer.length < EOCD_MIN_BYTES) throw new Error("the Office container is too small");
	let eocd = -1;
	const floor = Math.max(0, buffer.length - EOCD_SCAN_BYTES);
	for (let cursor = buffer.length - EOCD_MIN_BYTES; cursor >= floor; cursor--) {
		if (buffer.readUInt32LE(cursor) === EOCD_SIGNATURE) { eocd = cursor; break; }
	}
	if (eocd < 0) throw new Error("the Office container has no central directory");
	const count = buffer.readUInt16LE(eocd + 10);
	const start = buffer.readUInt32LE(eocd + 16);
	const entries = new Map<string, ZipEntry>();
	let cursor = start;
	for (let index = 0; index < count && cursor + 46 <= buffer.length; index++) {
		if (buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) break;
		const flags = buffer.readUInt16LE(cursor + 8);
		const method = buffer.readUInt16LE(cursor + 10);
		const compressedSize = buffer.readUInt32LE(cursor + 20);
		const uncompressedSize = buffer.readUInt32LE(cursor + 24);
		const nameLength = buffer.readUInt16LE(cursor + 28);
		const extraLength = buffer.readUInt16LE(cursor + 30);
		const commentLength = buffer.readUInt16LE(cursor + 32);
		const localOffset = buffer.readUInt32LE(cursor + 42);
		const name = buffer.toString("utf-8", cursor + 46, cursor + 46 + nameLength);
		cursor += 46 + nameLength + extraLength + commentLength;
		// Encrypted parts cannot be read here; the caller reports the miss.
		if (flags & 0x1) continue;
		entries.set(name, { name, method, compressedSize, uncompressedSize, localOffset });
	}
	return entries;
}

/** Local headers repeat name/extra lengths, so they can differ from the
 * central directory's. Both must be honoured to find the payload. */
function readEntry(buffer: Buffer, entry: ZipEntry): Buffer | null {
	if (!entry.compressedSize || entry.uncompressedSize > MAX_PART_BYTES) return null;
	if (entry.localOffset + 30 > buffer.length) return null;
	if (buffer.readUInt32LE(entry.localOffset) !== LOCAL_SIGNATURE) return null;
	const nameLength = buffer.readUInt16LE(entry.localOffset + 26);
	const extraLength = buffer.readUInt16LE(entry.localOffset + 28);
	const start = entry.localOffset + 30 + nameLength + extraLength;
	const end = start + entry.compressedSize;
	if (end > buffer.length) return null;
	const payload = buffer.subarray(start, end);
	if (entry.method === 0) return Buffer.from(payload);
	if (entry.method !== 8) return null;
	try { return inflateRawSync(payload, { maxOutputLength: MAX_PART_BYTES }); }
	catch { return null; }
}

const NAMED_ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: "\"", apos: "'", amp: "&" };

function codePointText(value: number): string {
	if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return "";
	try { return String.fromCodePoint(value); } catch { return ""; }
}

function decodeEntities(text: string): string {
	return text
		.replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => codePointText(parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_match, decimal: string) => codePointText(Number(decimal)))
		.replace(/&(lt|gt|quot|apos|amp);/g, (_match, name: string) => NAMED_ENTITIES[name] ?? "");
}

/** Paragraph/row boundaries become lines; every tag is then dropped so only
 * the document's own character data survives (`w:t`, `a:t`, and the odd
 * field/instruction text the authors typed). */
export function officeXmlText(xml: string): string {
	const broken = xml
		.replace(/<w:tab\/>/g, "\t")
		.replace(/<w:(?:br|cr)\/>/g, "\n")
		.replace(/<\/(?:w:p|a:p|w:tr|row)>/g, "\n");
	const stripped = decodeEntities(broken.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, ""));
	return stripped
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map(line => line.replace(/[ \t]+$/g, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function partOrder(kind: OfficeKind, names: readonly string[]): string[] {
	const numeric = (left: string, right: string) => left.localeCompare(right, "en", { numeric: true });
	if (kind === "pptx") return names.filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort(numeric);
	const body = names.includes("word/document.xml") ? ["word/document.xml"] : [];
	const furniture = names.filter(name => /^word\/(?:header|footer)\d*\.xml$/.test(name)).sort(numeric);
	return [...body, ...furniture];
}

function partLabel(kind: OfficeKind, name: string): string {
	if (kind === "pptx") {
		const slide = /slide(\d+)\.xml$/.exec(name);
		if (slide) return `[slide ${Number(slide[1])}]`;
	}
	if (name.startsWith("word/header")) return "[header]";
	if (name.startsWith("word/footer")) return "[footer]";
	return "";
}

/**
 * Extract the readable text of a `.docx`/`.pptx` container. Throws when the
 * container cannot be opened at all; callers turn that into a tool note so
 * the model still sees an explanation instead of binary noise.
 */
export function extractOfficeText(buffer: Buffer, kind: OfficeKind): OfficeText {
	const entries = readCentralDirectory(buffer);
	let totalBytes = 0;
	let parts = 0;
	let text = "";
	for (const name of partOrder(kind, [...entries.keys()])) {
		if (totalBytes >= MAX_TOTAL_BYTES) break;
		const entry = entries.get(name);
		if (!entry) continue;
		const payload = readEntry(buffer, entry);
		if (!payload) continue;
		totalBytes += payload.length;
		const part = officeXmlText(payload.toString("utf-8"));
		if (!part) continue;
		const label = partLabel(kind, name);
		text += `${text ? "\n\n" : ""}${label ? `${label}\n` : ""}${part}`;
		parts++;
	}
	return { kind, text: text.trim(), parts };
}
