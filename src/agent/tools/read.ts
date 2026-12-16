import * as fs from "node:fs/promises";
import { Type } from "typebox";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { resolveSourcePath } from "./fs-shared.ts";
import { detectSupportedImageMimeTypeFromFile, processImage } from "../image-processing/index.ts";
import { extractOfficeText, isZipContainer, officeKindOf, type OfficeText } from "./ooxml.ts";

/**
 * The read tool — sources v0 (2026-09): a Node port of pi's read semantics
 * for the learner's local files. The flow is learner-owned: he pastes file
 * paths into the chat, the agent reads on its own terms (nothing is
 * auto-injected). Broad local reads remain the scope, except the shared
 * sensitive-location/credential denials and optional folder boundary in fs-shared.ts; this is not a sandbox.
 *
 * Ported behaviors (mirroring pi's dist/core/tools/read.js):
 * - text files: utf-8, offset (1-indexed) / limit slicing, and the
 *   2000-line / 50KB truncation ceiling with actionable "use offset=N"
 *   continuation notices — a huge file never silently floods the context.
 *   If even the first requested line exceeds the byte cap, return its
 *   prefix, note the omitted remainder, and continue at the next line.
 * - image files (jpg/png/gif/webp/bmp): returned as native image content
 *   parts so the vision-capable model actually SEES them (teacher's
 *   glm-5.3-flash accepts image input per pi's zai catalog; tool-execute's
 *   toToolResult maps ImageFileResult to pi's ImageContent).
 * - unreadable/missing files throw — pi turns that into an error tool
 *   result the model sees and recovers from.
 *
 * Usage guidance ships in the description (the self-contained-tools
 * principle, user-decided 2026-09: system prompts reference only
 * always-on tools — read IS always-on, but its doctrine still lives here).
 */

const MAX_LINES = 2000;
const MAX_BYTES = 50 * 1024;

const readInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the file to read (relative or absolute)" }),
	offset: Type.Optional(Type.Integer({ minimum: 1, description: "Line number to start reading from (1-indexed)" })),
	limit: Type.Optional(Type.Integer({ minimum: 1, description: "Maximum number of lines to read" })),
});

function formatSize(bytes: number): string {
	return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${bytes}B`;
}

/** Truncate one line to at most `maxBytes` UTF-8 bytes without splitting code points. */
function truncateUtf8Bytes(text: string, maxBytes: number): string {
	if (Buffer.byteLength(text, "utf-8") <= maxBytes) return text;
	let lo = 0;
	let hi = Math.min(text.length, maxBytes);
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (Buffer.byteLength(text.slice(0, mid), "utf-8") <= maxBytes) lo = mid;
		else hi = mid - 1;
	}
	if (lo > 0) {
		const code = text.charCodeAt(lo - 1);
		if (code >= 0xd800 && code <= 0xdbff) lo--;
	}
	return text.slice(0, lo);
}

/** Slice + truncate the text body, pi's continuation-notice style. */
function readTextSlice(text: string, offset: number | undefined, limit: number | undefined): string {
	const allLines = text.split("\n");
	const totalLines = allLines.length;
	const startLine = offset ? Math.max(0, offset - 1) : 0;
	if (startLine >= totalLines) {
		throw new Error(`Offset ${offset} is beyond end of file (${totalLines} lines total)`);
	}
	// honor an explicit limit first (never beyond EOF)
	let selected = allLines.slice(startLine, limit !== undefined ? startLine + limit : totalLines);
	// then the 2000-line ceiling
	let truncatedBy: "lines" | "bytes" | null = null;
	if (selected.length > MAX_LINES) {
		selected = selected.slice(0, MAX_LINES);
		truncatedBy = "lines";
	}
	// then the 50KB ceiling
	if (Buffer.byteLength(selected.join("\n"), "utf-8") > MAX_BYTES) {
		while (selected.length > 0 && Buffer.byteLength(selected.join("\n"), "utf-8") > MAX_BYTES) {
			selected.pop();
		}
		if (selected.length === 0) {
			const head = truncateUtf8Bytes(allLines[startLine]!, MAX_BYTES);
			const nextOffset = startLine + 2;
			const continuation = nextOffset <= totalLines ? ` Use offset=${nextOffset} to continue.` : "";
			return `${head}\n\n[Showing line ${startLine + 1} of ${totalLines} (truncated at ${formatSize(MAX_BYTES)} limit; remainder of line omitted).${continuation}]`;
		}
		truncatedBy = "bytes";
	}
	if (truncatedBy === null) {
		const remaining = totalLines - (startLine + selected.length);
		if (remaining > 0) {
			return `${selected.join("\n")}\n\n[${remaining} more lines in file. Use offset=${startLine + selected.length + 1} to continue.]`;
		}
		return selected.join("\n");
	}
	const endLineDisplay = startLine + selected.length;
	const reason =
		truncatedBy === "lines" ? `${MAX_LINES} line limit` : `${formatSize(MAX_BYTES)} limit`;
	return `${selected.join("\n")}\n\n[Showing lines ${startLine + 1}-${endLineDisplay} of ${totalLines} (${reason}). Use offset=${endLineDisplay + 1} to continue.]`;
}

/**
 * The read tool, shared verbatim by the prober and the teacher. Sources v1
 * (2026-09-19): the description is pi-verbatim (user: copy tool usage
 * guidance exactly) — the teaching doctrine moved to the shared prompt
 * fragment (prompts/shared/). Relative paths resolve against the
 * learner's home (fs-shared.ts), the harness's anchor.
 *
 * Sources v2 (2026-12): Office Open XML text. A `.docx`/`.pptx` used to be
 * returned as container bytes, which taught the model nothing and pushed
 * providers with native shell tools into workarounds this harness denies.
 * Those documents are now read as their text; other binaries answer with a
 * conversion note instead of mojibake.
 */
export type ReadModel = Pick<Model<Api>, "input" | "inputLimits">;

/** Binary sniffing is a NUL byte in the head: text never has one, every
 * container/executable/archive does. Images are settled before this runs.
 * UTF-16 text is decoded first so the sniff cannot reject a real note. */
function looksBinary(buffer: Buffer): boolean {
	const head = buffer.subarray(0, 8192);
	return head.includes(0);
}

/** BOM-led UTF-16 (Windows notes, .reg, .srt) is text, not binary. */
function utf16Text(buffer: Buffer): string | undefined {
	if (buffer.length < 4) return undefined;
	const bom = buffer.readUInt16LE(0);
	const body = buffer.subarray(2, buffer.length % 2 === 0 ? undefined : buffer.length - 1);
	if (bom === 0xfeff) return body.toString("utf16le");
	if (bom === 0xfffe) {
		const swapped = Buffer.from(body);
		swapped.swap16();
		return swapped.toString("utf16le");
	}
	return undefined;
}

/** Office containers that are unreadable (encrypted, damaged, pre-2007
 * variants renamed) fall through to the note rather than a raw error. */
function tryOfficeText(buffer: Buffer, kind: "docx" | "pptx"): OfficeText | undefined {
	try { return extractOfficeText(buffer, kind); }
	catch { return undefined; }
}

/** Why the bytes are not shown, chosen by the extension the learner used. */
function binaryNote(filePath: string, bytes: number, office: "docx" | "pptx" | null): string {
	const name = filePath.split(/[\\/]/).pop() ?? filePath;
	const size = formatSize(bytes);
	const hint = office
		? `The ${office} container could not be opened (damaged, encrypted, or a renamed legacy file). Re-export it as ${office} or PDF.`
		: /\.pdf$/i.test(filePath)
			? "Use the pdf tool to read it."
			: /\.(doc|ppt|xls)$/i.test(filePath)
				? "Legacy binary Office files cannot be read here; convert to .docx/.pptx (or PDF) first."
				: /\.xlsx$/i.test(filePath)
					? "Spreadsheets are not extracted by read; export the sheet as CSV and read that."
					: "Convert it to text or PDF first.";
	return `${name} is a binary file (${size}); read returns text, images, and .docx/.pptx text only. ${hint}`;
}

/** One implementation for every learner-file reader. Bind the active model
 * per agent, rather than sharing mutable model state between conversations.
 * Home-relative paths, text slicing and the app's abort guard stay unchanged;
 * image detection/processing and its notes follow native Pi read behavior. */
export function createReadTool(model?: ReadModel): AgentTool<typeof readInput> {
	return {
		name: "read",
		label: "read",
		description: `Read the contents of a file. Supports text files, images (jpg, png, gif, webp, bmp), and the text of .docx/.pptx documents. Images are sent as attachments. For text files, output is truncated to 2000 lines or 50.0KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete. File access settings and protected-location denials apply; use ls without a path to discover allowed folders when restricted.`,
		parameters: readInput,
		execute: serverExecute("read", readInput, async ({ path: rawPath, offset, limit }, { signal }): Promise<string | ImageFileResult> => {
			const absolute = resolveSourcePath(rawPath);
			const mime = await detectSupportedImageMimeTypeFromFile(absolute);
			const buffer = await fs.readFile(absolute, { signal });
			if (mime) {
				const processed = await processImage(buffer, mime, { resizeOptions: model?.inputLimits?.images?.resize });
				signal?.throwIfAborted();
				const note = processed.ok
					? [`Read image file [${processed.mimeType}]`, ...processed.hints]
					: [`Read image file [${mime}]`, processed.message];
				if (model && !model.input.includes("image")) {
					note.push("[Current model does not support images. The image will be omitted from this request.]");
				}
				return {
					text: note.join("\n"),
					...(processed.ok ? { images: [{ data: processed.data, mimeType: processed.mimeType }] } : {}),
				};
			}
			const office = officeKindOf(absolute);
			if (office && isZipContainer(buffer)) {
				const extracted = tryOfficeText(buffer, office);
				if (extracted?.text) return readTextSlice(extracted.text, offset, limit);
				if (extracted) return `The ${office} document contains no extractable text (it may hold images only).`;
			}
			const utf16 = utf16Text(buffer);
			if (utf16 !== undefined) return readTextSlice(utf16, offset, limit);
			if (looksBinary(buffer)) return binaryNote(absolute, buffer.length, office);
			return readTextSlice(buffer.toString("utf-8"), offset, limit);
		}),
	};
}

export const readTool = createReadTool();
