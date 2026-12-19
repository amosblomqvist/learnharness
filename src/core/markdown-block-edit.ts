/**
 * Editable Markdown blocks — pure, framework-free helpers for editing
 * rendered code (fenced and indented), Mermaid diagrams, display math and
 * inline math inside stored assistant text.
 *
 * The renderer parses markdown with CommonMark + micromark math; the client
 * indexes editable blocks by kind and per-kind document order on the
 * TRANSFORMED markdown it renders (`transformMathDelimiters`, which turns
 * legacy `\(...\)` / `\[...\]` math into native dollar math). This module
 * keeps the same indices while replacing only the target block's source
 * range in the ORIGINAL markdown: unrelated legacy delimiters and all
 * surrounding text are left byte-for-byte untouched.
 *
 * Code alignment: the client counts EVERY rendered non-math `pre > code`
 * as kind "code" (or "mermaid" when the language is mermaid) in document
 * order, and HAST cannot tell an indented code block from a fenced one.
 * Indented code blocks are therefore listed as kind "code" with empty
 * language/meta, sharing one per-kind sequence with fenced code, and saving
 * one rewrites that node as a proper fenced block (safe fence length,
 * container prefix and line endings preserved).
 *
 * Math alignment: a fenced code block whose language is exactly `math`
 * renders as display math (`pre > code.language-math`), indistinguishable in
 * HAST from a `$$...$$` node, so both share ONE display-math per-kind
 * sequence in document order. The client matches that class
 * case-sensitively, so a `Math`/`MATH` fence renders as ordinary code and
 * stays in the code sequence. A math fence's body is normalized like display
 * math, and saving it rewrites the fence (original language bytes and
 * metastring preserved, safe fence length) instead of converting it to `$$`
 * delimiters; `$$` nodes keep dollar emission.
 *
 * Known limits: when the legacy transform changes a modern inline span's body
 * (escaped `\$` becomes `\text{\textdollar}`), the aligned source is the
 * transformed TeX the client sees, so saving that block writes that form back
 * into the raw message. If the transformed parse's kind counts ever disagree
 * with the effective raw parse, alignment is skipped and the unique
 * expectedSource fallback still heals ordinary index shifts.
 *
 * Normalization contract (UI + server agree):
 *   - code / mermaid: strip exactly ONE trailing line ending (the artifact
 *     between the last body line and the closing fence). Other whitespace is
 *     preserved.
 *   - display-math: strip leading/trailing line endings around the body
 *     (blank edge lines are layout, not content).
 *   - inline-math: source is kept verbatim.
 *   - all kinds: line endings are canonicalized to LF (documents may be CRLF;
 *     the emitted block keeps the document's own line ending style).
 */

import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { readContentSpans } from "./content-reader.ts";
import { transformMathDelimiters } from "./math-delims.ts";

export type EditableMarkdownBlockKind = "code" | "mermaid" | "display-math" | "inline-math";

export interface EditableMarkdownBlockInfo {
	kind: EditableMarkdownBlockKind;
	/** zero-based index among blocks of this same kind in the markdown string */
	index: number;
	/** raw body source WITHOUT fence/math delimiters. For code/mermaid, no single final LF from the closing fence; a `math` fence body is normalized like display math. */
	source: string;
	/** language for fenced code/mermaid, "" for indented code and math (a `math` fence exposes its language only when rewritten) */
	language: string;
	/** metastring after language for fenced code/mermaid, "" for indented code and math */
	meta: string;
}

export interface ReplaceMarkdownBlockInput {
	kind: EditableMarkdownBlockKind;
	index: number;
	/** exact original block body the caller saw (after normalization); server uses this for staleness validation */
	expectedSource: string;
	/** new body source WITHOUT fence/math delimiters */
	source: string;
}

export type ReplaceMarkdownBlockResult =
	| { ok: true; markdown: string; block: EditableMarkdownBlockInfo }
	| { ok: false; error: string };

const KINDS: readonly EditableMarkdownBlockKind[] = ["code", "mermaid", "display-math", "inline-math"];

type MarkdownNode = {
	type: string;
	value?: string;
	lang?: string | null;
	meta?: string | null;
	position?: {
		start?: { offset?: number };
		end?: { offset?: number };
	};
	children?: MarkdownNode[];
};

const blockMarkdown = { extensions: [math()], mdastExtensions: [mathFromMarkdown()] };

interface BlockEntry {
	kind: EditableMarkdownBlockKind;
	start: number;
	end: number;
	source: string;
	language: string;
	meta: string;
	/** text from the start of the line up to the block start (indentation / container marker) */
	prefix: string;
	/** true for a legacy `\(...\)` / `\[...\]` span that becomes math only after the transform */
	legacy: boolean;
	/** true for an mdast "code" node written with indentation instead of a fence */
	indented: boolean;
	/** true for a fenced code node whose language is exactly `math` (rendered as display math) */
	mathFence: boolean;
}

interface LocatedBlock {
	info: EditableMarkdownBlockInfo;
	start: number;
	end: number;
	prefix: string;
	legacy: boolean;
	indented: boolean;
	mathFence: boolean;
}

function isKind(value: unknown): value is EditableMarkdownBlockKind {
	return typeof value === "string" && (KINDS as readonly string[]).includes(value);
}

/** Normalize a block body so the UI and server compare the same canonical
 *  source. Idempotent for ordinary bodies. See the module comment. */
export function normalizeEditableBlockSource(kind: EditableMarkdownBlockKind, source: string): string {
	const lf = source.replace(/\r\n|\r/g, "\n");
	if (kind === "code" || kind === "mermaid") return lf.replace(/\n$/, "");
	if (kind === "display-math") return lf.replace(/^\n+/, "").replace(/\n+$/, "");
	return lf;
}

function linePrefixOf(markdown: string, offset: number): string {
	if (offset <= 0) return "";
	const newline = markdown.lastIndexOf("\n", offset - 1);
	return markdown.slice(newline + 1, offset);
}

function isWhitespacePrefix(prefix: string): boolean {
	return /^[ \t]*$/.test(prefix);
}

/** Continuation-line prefix for a block inside a container. A fence starting
 *  on the same line as a list marker (`- ```js`) keeps the marker on its first
 *  line (already in the source before the replaced range) and indents later
 *  lines to the marker's width instead of repeating the bullet. */
function continuationPrefix(prefix: string): string {
	return prefix.replace(/(?:[-+*]|\d+[.)])([ \t]+)$/, match => " ".repeat(match.length));
}

function lineEndingFor(markdown: string, start: number, end: number): string {
	const slice = markdown.slice(start, end);
	if (slice.includes("\r\n")) return "\r\n";
	if (slice.includes("\n")) return "\n";
	return markdown.includes("\r\n") ? "\r\n" : "\n";
}

function convertLineEndings(text: string, eol: string): string {
	return text.replace(/\r\n|\r|\n/g, eol);
}

/** Prefix every line after the first. The first line keeps the source prefix
 *  already present in the document before the replaced range. Blank lines stay
 *  empty so no trailing whitespace is introduced. */
function withPrefix(lines: string[], prefix: string, eol: string): string {
	return lines.map((line, index) => (index === 0 || line === "" ? line : prefix + line)).join(eol);
}

/** Like withPrefix, but a blank line keeps a non-whitespace container marker
 *  (`>` for blockquotes) or the container would end there and split the fenced
 *  block. Whitespace-only prefixes still leave blank lines empty. */
function withCodePrefix(lines: string[], prefix: string, eol: string): string {
	const blankPrefix = prefix.replace(/[ \t]+$/, "");
	return lines.map((line, index) => {
		if (index === 0) return line;
		if (line !== "") return prefix + line;
		return blankPrefix;
	}).join(eol);
}

/** Parse the raw markdown's own editable mdast nodes (code and math, no
 *  legacy spans). Both fenced and indented code count as kind "code" (mermaid
 *  when the language says so): HAST renders both as `pre > code`, so the
 *  client cannot tell them apart and they must share one index sequence.
 *  Indented code has no language/meta; saving it emits a fenced block. */
function rawBlocksOf(markdown: string): BlockEntry[] {
	const root = fromMarkdown(markdown, blockMarkdown) as unknown as MarkdownNode;
	const entries: BlockEntry[] = [];
	const visit = (node: MarkdownNode): void => {
		const start = node.position?.start?.offset;
		const end = node.position?.end?.offset;
		const hasRange = start !== undefined && end !== undefined && end > start;
		if (hasRange) {
			const slice = markdown.slice(start, end);
			if (node.type === "code") {
				// A fenced node's range starts at its fence run (container
				// prefixes are outside the range); an indented node's range
				// starts at the line's indentation.
				const indented = !/^(`{3,}|~{3,})/.test(slice);
				const prefix = linePrefixOf(markdown, start);
				const language = indented ? "" : node.lang ?? "";
				const lower = language.toLowerCase();
				// A ```math fence renders exactly like $$ display math (HAST
				// pre > code.language-math), so it joins the display-math
				// sequence. The client matches that class case-sensitively,
				// so ```Math stays ordinary code. Mermaid is case-insensitive.
				const mathFence = language === "math";
				const kind: EditableMarkdownBlockKind = mathFence ? "display-math" : lower === "mermaid" ? "mermaid" : "code";
				entries.push({
					kind, start, end, prefix, legacy: false, indented, mathFence,
					source: normalizeEditableBlockSource(kind, node.value ?? ""),
					language: mathFence ? "" : language,
					meta: indented || mathFence ? "" : node.meta ?? "",
				});
			} else if (node.type === "math") {
				const prefix = linePrefixOf(markdown, start);
				if (slice.startsWith("$$")) {
					entries.push({
						kind: "display-math", start, end, prefix, legacy: false, indented: false, mathFence: false,
						source: normalizeEditableBlockSource("display-math", node.value ?? ""),
						language: "", meta: "",
					});
				}
			} else if (node.type === "inlineMath") {
				// Inline math may sit anywhere in a paragraph; its slice is the
				// dollar-wrapped expression itself.
				if (slice.startsWith("$")) {
					entries.push({
						kind: "inline-math", start, end, prefix: "", legacy: false, indented: false, mathFence: false,
						source: normalizeEditableBlockSource("inline-math", node.value ?? ""),
						language: "", meta: "",
					});
				}
			}
		}
		for (const child of node.children ?? []) visit(child);
	};
	visit(root);
	return entries;
}

/** Legacy `\(...\)` / `\[...\]` spans that the display transform turns into
 *  native math. Their kinds mirror transformMathDelimiters: `\(` becomes an
 *  inline span; `\[` is display math unless indented, where the transform
 *  emits a single-line `$$...$$` span (parsed as inline math). */
function legacyBlocksOf(markdown: string): BlockEntry[] {
	if (!markdown.includes("\\(") && !markdown.includes("\\[")) return [];
	const entries: BlockEntry[] = [];
	let offset = 0;
	for (const span of readContentSpans(markdown)) {
		const start = offset;
		offset += span.raw.length;
		if (span.kind !== "math") continue;
		if (span.open !== "\\(" && span.open !== "\\[") continue;
		const body = span.body.trim();
		if (!body) continue; // the transform leaves empty legacy spans untouched
		const prefix = linePrefixOf(markdown, start);
		const indented = prefix.length > 0 && /^[ \t]+$/.test(prefix);
		const kind: EditableMarkdownBlockKind = span.open === "\\[" ? (indented ? "inline-math" : "display-math") : "inline-math";
		entries.push({
			kind, start, end: start + span.raw.length, prefix, legacy: true, indented: false, mathFence: false,
			source: normalizeEditableBlockSource(kind, body),
			language: "", meta: "",
		});
	}
	return entries;
}

function transformedDocument(markdown: string): string {
	if (!markdown.includes("\\(") && !markdown.includes("\\[") && !markdown.includes("\\$")) return markdown;
	try {
		return transformMathDelimiters(markdown);
	} catch {
		return markdown;
	}
}

/** When the legacy transform changes the document, re-parse the transformed
 *  markdown — what the client indexes — and hand each effective entry the
 *  client-visible canonical source by document order per kind. Returns
 *  undefined when the kind counts disagree (the caller then keeps raw
 *  sources and the expectedSource fallback still applies). */
function alignedSources(entries: BlockEntry[], transformed: string): string[] | undefined {
	const transformedBlocks = rawBlocksOf(transformed);
	const groups = (list: Array<{ kind: EditableMarkdownBlockKind; source: string }>) => {
		const map: Record<EditableMarkdownBlockKind, string[]> = { code: [], mermaid: [], "display-math": [], "inline-math": [] };
		for (const item of list) map[item.kind].push(item.source);
		return map;
	};
	const expected = groups(entries);
	const actual = groups(transformedBlocks);
	for (const kind of KINDS) if (expected[kind].length !== actual[kind].length) return undefined;
	const ordinal: Record<EditableMarkdownBlockKind, number> = { code: 0, mermaid: 0, "display-math": 0, "inline-math": 0 };
	return entries.map(entry => actual[entry.kind][ordinal[entry.kind]++]!);
}

function locateBlocks(markdown: string): LocatedBlock[] {
	const raw = rawBlocksOf(markdown);
	const legacy = legacyBlocksOf(markdown);
	let entries: BlockEntry[] = raw;
	if (legacy.length > 0) {
		// A legacy span is opaque to the client transform: drop raw math nodes
		// that sit inside it (e.g. a `$...$` nested in `\[...\]`).
		const outside = raw.filter(entry =>
			entry.kind !== "display-math" && entry.kind !== "inline-math"
			|| !legacy.some(span => entry.start < span.end && entry.end > span.start));
		entries = [...outside, ...legacy].sort((a, b) => a.start - b.start);
	}
	if (legacy.length > 0 || markdown.includes("\\$")) {
		const transformed = transformedDocument(markdown);
		if (transformed !== markdown) {
			const sources = alignedSources(entries, transformed);
			if (sources) entries = entries.map((entry, index) => ({ ...entry, source: sources[index]! }));
		}
	}
	const counters: Record<EditableMarkdownBlockKind, number> = { code: 0, mermaid: 0, "display-math": 0, "inline-math": 0 };
	return entries.map(entry => ({
		info: {
			kind: entry.kind,
			index: counters[entry.kind]++,
			source: entry.source,
			language: entry.language,
			meta: entry.meta,
		},
		start: entry.start,
		end: entry.end,
		prefix: entry.prefix,
		legacy: entry.legacy,
		indented: entry.indented,
		mathFence: entry.mathFence,
	}));
}

/** List every editable block in document order, indexed per kind (each
 *  kind's index restarts at 0). Indices match the client's indexing on
 *  `transformMathDelimiters(markdown)` whenever the aligned parse succeeds. */
export function listEditableMarkdownBlocks(markdown: string): EditableMarkdownBlockInfo[] {
	if (typeof markdown !== "string" || markdown.length === 0) return [];
	return locateBlocks(markdown).map(block => block.info);
}

/** Rebuild a code block from the new body. A fenced block keeps the original
 *  language + metastring bytes from its opener line; an indented block (which
 *  has no info string) becomes a plain fenced block. Uses backticks unless the
 *  info string contains a backtick (then tildes) and lengthens the fence past
 *  any line in the body that could close it. */
function codeReplacement(markdown: string, target: LocatedBlock, kind: EditableMarkdownBlockKind, newSource: string) {
	const slice = markdown.slice(target.start, target.end);
	const eol = lineEndingFor(markdown, target.start, target.end);
	let rawInfo = "";
	if (!target.indented) {
		const openerLine = slice.split(/\r\n|\r|\n/, 1)[0] ?? "";
		const openerMatch = /^(`{3,}|~{3,})([^\r\n]*)/.exec(openerLine);
		if (!openerMatch) return { ok: false as const, error: "This code block could not be located. Reload and try again." };
		rawInfo = openerMatch[2]!;
	}
	const marker = rawInfo.includes("`") ? "~" : "`";
	const body = convertLineEndings(normalizeEditableBlockSource(kind, newSource), eol);
	let length = 3;
	const closerPattern = marker === "`" ? /^ {0,3}(`+)[\t ]*$/gm : /^ {0,3}(~+)[\t ]*$/gm;
	for (const match of body.matchAll(closerPattern)) length = Math.max(length, match[1]!.length + 1);
	const fence = marker.repeat(length);
	// A leading marker in the info string must not lengthen the opening fence.
	const separator = rawInfo.startsWith(marker) ? " " : "";
	const opener = fence + separator + rawInfo;
	const bodyLines = body === "" ? [] : body.split(eol);
	return { ok: true as const, markdown: withCodePrefix([opener, ...bodyLines, fence], continuationPrefix(target.prefix), eol) };
}

/** Rebuild a ```math fence from the new body. The opener's language bytes
 *  and metastring are preserved verbatim; the marker keeps the original fence
 *  type and is lengthened past any body line that could close it. */
function mathFenceReplacement(markdown: string, target: LocatedBlock, newSource: string) {
	const slice = markdown.slice(target.start, target.end);
	const eol = lineEndingFor(markdown, target.start, target.end);
	const openerLine = slice.split(/\r\n|\r|\n/, 1)[0] ?? "";
	const openerMatch = /^(`{3,}|~{3,})([^\r\n]*)/.exec(openerLine);
	if (!openerMatch) return { ok: false as const, error: "This math block could not be located. Reload and try again." };
	const rawInfo = openerMatch[2]!;
	const marker = openerMatch[1]!.startsWith("~") ? "~" : "`";
	const body = convertLineEndings(normalizeEditableBlockSource("display-math", newSource), eol);
	let length = 3;
	const closerPattern = marker === "`" ? /^ {0,3}(`+)[\t ]*$/gm : /^ {0,3}(~+)[\t ]*$/gm;
	for (const match of body.matchAll(closerPattern)) length = Math.max(length, match[1]!.length + 1);
	const fence = marker.repeat(length);
	// A leading marker in the info string must not lengthen the opening fence.
	const separator = rawInfo.startsWith(marker) ? " " : "";
	const opener = fence + separator + rawInfo;
	const bodyLines = body === "" ? [] : body.split(eol);
	return { ok: true as const, markdown: withCodePrefix([opener, ...bodyLines, fence], continuationPrefix(target.prefix), eol) };
}

function displayMathReplacement(markdown: string, target: LocatedBlock, newSource: string) {
	if (target.mathFence) return mathFenceReplacement(markdown, target, newSource);
	const eol = lineEndingFor(markdown, target.start, target.end);
	const body = convertLineEndings(normalizeEditableBlockSource("display-math", newSource), eol);
	if (body.split(eol).some(line => /^[ \t]*\$\$+[ \t]*$/.test(line))) {
		return { ok: false as const, error: "Display math cannot contain a closing $$ line." };
	}
	// Native display math always sits on its own line inside any container
	// prefix (blockquote/list indentation) and keeps that container. A legacy
	// `\[...\]` span mid-line is NOT at block position for the transform, so
	// it is padded to a block the same way transformMathDelimiters pads it.
	const legacyInlinePlacement = target.legacy && !isWhitespacePrefix(target.prefix);
	const blockPrefix = legacyInlinePlacement ? "" : continuationPrefix(target.prefix);
	const before = legacyInlinePlacement ? eol + eol : "";
	const after = legacyInlinePlacement && target.end < markdown.length
		&& markdown[target.end] !== "\n" && markdown[target.end] !== "\r" ? eol + eol : "";
	let meta = "";
	if (!target.legacy) {
		const openerLine = markdown.slice(target.start, target.end).split(/\r\n|\r|\n/, 1)[0] ?? "";
		const match = /^\$\$([^\r\n]*)/.exec(openerLine);
		if (match && !/^[ \t]*$/.test(match[1]!)) meta = match[1]!;
	}
	const bodyLines = body === "" ? [] : body.split(eol);
	return { ok: true as const, markdown: before + withPrefix([`$$${meta}`, ...bodyLines, "$$"], blockPrefix, eol) + after };
}

function inlineMathSourceError(body: string): string | undefined {
	if (body.length === 0) return "Inline math cannot be empty.";
	if (/[\r\n]/.test(body)) return "Inline math cannot span multiple lines.";
	// micromark closes an inline span at ANY dollar (even an escaped one in
	// the native parser), so a literal dollar has no safe inline encoding.
	if (body.includes("$")) return "Inline math cannot contain a dollar sign (write \\text{\\textdollar} instead).";
	const trailing = /\\+$/.exec(body);
	if (trailing && trailing[0].length % 2 === 1) return "Inline math cannot end with a backslash.";
	return undefined;
}

function inlineMathReplacement(target: LocatedBlock, newSource: string) {
	void target;
	const body = normalizeEditableBlockSource("inline-math", newSource);
	const error = inlineMathSourceError(body);
	if (error) return { ok: false as const, error };
	return { ok: true as const, markdown: "$" + body + "$" };
}

function applyReplacement(markdown: string, target: LocatedBlock, kind: EditableMarkdownBlockKind, newSource: string) {
	if (kind === "code" || kind === "mermaid") return codeReplacement(markdown, target, kind, newSource);
	if (kind === "display-math") return displayMathReplacement(markdown, target, newSource);
	return inlineMathReplacement(target, newSource);
}

/** Replace exactly one editable block, preserving every byte outside that
 *  block. Staleness: `expectedSource` is normalized and compared with the
 *  block's canonical source; on mismatch the edit is rejected with "The block
 *  changed. Reload and try again." When the document contains legacy math
 *  delimiters (so the client's indices are on the transformed document) a
 *  unique block of the same kind with the expected source is accepted as the
 *  target — this heals index shifts without touching unrelated legacy spans.
 *  Legacy spans that are themselves the target are rewritten locally to
 *  native dollar delimiters; nothing else in the document changes. */
export function replaceEditableMarkdownBlock(markdown: string, input: ReplaceMarkdownBlockInput): ReplaceMarkdownBlockResult {
	if (typeof markdown !== "string" || typeof input !== "object" || input === null) {
		return { ok: false, error: "The edit request was invalid." };
	}
	if (!isKind(input.kind)) return { ok: false, error: "Unknown block kind." };
	if (
		typeof input.expectedSource !== "string"
		|| typeof input.source !== "string"
		|| typeof input.index !== "number"
		|| !Number.isInteger(input.index)
		|| input.index < 0
	) return { ok: false, error: "The edit request was invalid." };

	const blocks = locateBlocks(markdown);
	const ofKind = blocks.filter(block => block.info.kind === input.kind);
	const indexed = ofKind.find(block => block.info.index === input.index);
	if (!indexed) return { ok: false, error: "That block no longer exists. Reload and try again." };

	const expected = normalizeEditableBlockSource(input.kind, input.expectedSource);
	let target = indexed;
	if (target.info.source !== expected) {
		const transformed = transformedDocument(markdown);
		const candidates = transformed !== markdown ? ofKind.filter(block => block.info.source === expected) : [];
		if (candidates.length !== 1) return { ok: false, error: "The block changed. Reload and try again." };
		target = candidates[0]!;
	}

	const applied = applyReplacement(markdown, target, input.kind, input.source);
	if (!applied.ok) return applied;
	const updated = markdown.slice(0, target.start) + applied.markdown + markdown.slice(target.end);
	// Verify the edit round-trips through the parser before handing it back.
	const edited = locateBlocks(updated).filter(block => block.info.kind === input.kind)
		.find(block => block.info.index === target.info.index);
	const canonical = normalizeEditableBlockSource(input.kind, input.source);
	const roundTrips = edited !== undefined
		&& (edited.info.source === canonical
			|| normalizeEditableBlockSource(input.kind, edited.info.source) === normalizeEditableBlockSource(input.kind, canonical));
	if (!edited || !roundTrips) {
		return { ok: false, error: "The edited block could not be represented as Markdown. Check the delimiters and try again." };
	}
	return { ok: true, markdown: updated, block: edited.info };
}
