import type { JsonObject, Message, Tool } from "@earendil-works/pi-ai";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Type } from "typebox";
import type { AcpPromptBlock } from "./acp-client.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityPromptBytes, assertAntigravityPromptFits } from "./prompt-budget.ts";
import type { AntigravityInlineMcpTool } from "./tool-bridge.ts";
import { toAntigravityPromptBlocks } from "./transcript.ts";

export const ANTIGRAVITY_CONTEXT_READ_TOOL_NAME = "lh_read_session_context";
export const ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME = "lh_search_session_context";

const MAX_HEADER_BYTES = 16_384;
const DEFAULT_READ_BYTES = 32_768;
const MAX_READ_BYTES = 65_536;
const DEFAULT_SEARCH_MATCHES = 10;
const MAX_SEARCH_MATCHES = 20;
const OVERSIZED_SINGLE_HEAD_BYTES = 4_096;
const PREVIEW_MAX_BYTES = 96;
const SEARCH_SNIPPET_RADIUS_CHARS = 80;

export type AntigravityContextEntry =
	| {
			id: string;
			kind: "text";
			role: Message["role"];
			messageIndex: number;
			text: string;
			byteLength: number;
			preview: string;
	  }
	| {
			id: string;
			kind: "image";
			role: Message["role"];
			messageIndex: number;
			data: string;
			mimeType: string;
			byteLength: number;
			preview: string;
	  };

export interface AntigravityPromptContextPlan {
	prompt: AcpPromptBlock[];
	overflowed: boolean;
	hasContextStore: boolean;
	inlineTools: AntigravityInlineMcpTool[];
	/** Overflow only: the oldest non-system message of the newest turns kept
	 *  inline (whole or as head + tail). Every message before it except a
	 *  pinned first message is offloaded to the store. */
	firstKeptMessageIndex?: number;
	/** Overflow only: the first message (the compaction summary) stayed inline. */
	pinnedFirstMessage?: boolean;
}

function isContinuationByte(byte: number): boolean {
	return (byte & 0xc0) === 0x80;
}

/** Snap an arbitrary byte index forward past UTF-8 continuation bytes so slicing never begins mid-codepoint. */
function snapForwardToCharBoundary(buf: Buffer, index: number): number {
	let pos = Math.max(0, Math.min(buf.length, index));
	while (pos < buf.length && isContinuationByte(buf[pos]!)) {
		pos++;
	}
	return pos;
}

/** Snap an arbitrary byte index backward to the lead byte of its UTF-8 codepoint. */
function snapBackwardToCharBoundary(buf: Buffer, index: number): number {
	let pos = Math.max(0, Math.min(buf.length, index));
	while (pos > 0 && isContinuationByte(buf[pos]!)) {
		pos--;
	}
	return pos;
}

/** Take at most `maxBytes` from the start of `text`, never splitting a UTF-8 codepoint. */
export function headUtf8Bytes(text: string, maxBytes: number): string {
	const limit = Math.max(0, Math.floor(maxBytes));
	if (limit === 0 || text.length === 0) return "";
	const buf = Buffer.from(text, "utf8");
	if (buf.length <= limit) return text;
	const end = snapBackwardToCharBoundary(buf, limit);
	return buf.subarray(0, end).toString("utf8");
}

/** Take at most `maxBytes` from the end of `text`, never splitting a UTF-8 codepoint. */
export function tailUtf8Bytes(text: string, maxBytes: number): string {
	const limit = Math.max(0, Math.floor(maxBytes));
	if (limit === 0 || text.length === 0) return "";
	const buf = Buffer.from(text, "utf8");
	if (buf.length <= limit) return text;
	const start = snapForwardToCharBoundary(buf, buf.length - limit);
	return buf.subarray(start).toString("utf8");
}

/** UTF-8-safe range slice with metadata for paging through large stored text entries. */
export function sliceUtf8Bytes(
	text: string,
	rawOffsetBytes = 0,
	rawMaxBytes = DEFAULT_READ_BYTES,
): {
	slice: string;
	offsetBytes: number;
	returnedBytes: number;
	nextOffsetBytes: number;
	totalBytes: number;
	hasMore: boolean;
} {
	const buf = Buffer.from(text, "utf8");
	const totalBytes = buf.length;
	const requestedOffset =
		typeof rawOffsetBytes === "number" && Number.isFinite(rawOffsetBytes)
			? Math.max(0, Math.min(totalBytes, Math.floor(rawOffsetBytes)))
			: 0;
	const maxBytes =
		typeof rawMaxBytes === "number" && Number.isFinite(rawMaxBytes)
			? Math.max(1, Math.min(MAX_READ_BYTES, Math.floor(rawMaxBytes)))
			: DEFAULT_READ_BYTES;

	if (requestedOffset >= totalBytes) {
		return {
			slice: "",
			offsetBytes: totalBytes,
			returnedBytes: 0,
			nextOffsetBytes: totalBytes,
			totalBytes,
			hasMore: false,
		};
	}

	const start = snapBackwardToCharBoundary(buf, requestedOffset);
	let end = snapBackwardToCharBoundary(buf, Math.min(totalBytes, start + maxBytes));
	if (end <= start) {
		// If `maxBytes` is smaller than a single multibyte character (2-4 bytes), advance past one whole character.
		end = start + 1;
		while (end < totalBytes && isContinuationByte(buf[end]!)) {
			end++;
		}
	}
	const slice = buf.subarray(start, end).toString("utf8");
	const returnedBytes = end - start;
	return {
		slice,
		offsetBytes: start,
		returnedBytes,
		nextOffsetBytes: end,
		totalBytes,
		hasMore: end < totalBytes,
	};
}

function makeTextPreview(text: string): string {
	const compact = text.replace(/\s+/g, " ").trim();
	const sliced = headUtf8Bytes(compact, PREVIEW_MAX_BYTES);
	return sliced.length < compact.length ? `${sliced}...` : sliced;
}

function appendMessageEntries(
	out: AntigravityContextEntry[],
	message: Message,
	messageIndex: number,
	nextId: () => string,
): void {
	const blocks = toAntigravityPromptBlocks([message]);
	for (const block of blocks) {
		if (block.type === "text") {
			out.push({
				id: nextId(),
				kind: "text",
				role: message.role,
				messageIndex,
				text: block.text,
				byteLength: Buffer.byteLength(block.text, "utf8"),
				preview: makeTextPreview(block.text),
			});
		} else {
			out.push({
				id: nextId(),
				kind: "image",
				role: message.role,
				messageIndex,
				data: block.data,
				mimeType: block.mimeType,
				byteLength: Buffer.byteLength(block.data, "base64"),
				preview: `[image ${block.mimeType}]`,
			});
		}
	}
}

/** Builds deterministic sequential entries (`entry-0`, `entry-1`, ...) across all non-system messages.
 *  Formatting each message independently ensures earlier entry IDs and byte offsets never shift as new turns arrive. */
export function buildContextEntries(allMessages: readonly Message[]): AntigravityContextEntry[] {
	const nonSystem = allMessages.filter((message) => message.role !== "system");
	const entries: AntigravityContextEntry[] = [];
	let seq = 0;
	const nextId = () => `entry-${seq++}`;
	for (let i = 0; i < nonSystem.length; i++) {
		appendMessageEntries(entries, nonSystem[i]!, i, nextId);
	}
	return entries;
}

const READ_CONTEXT_PARAMETERS = Type.Object({
	id: Type.String({ description: "Entry ID from the session context index (for example, entry-0)." }),
	offsetBytes: Type.Optional(
		Type.Integer({ minimum: 0, description: "UTF-8 byte offset within the entry (for text entries)." }),
	),
	maxBytes: Type.Optional(
		Type.Integer({
			minimum: 1,
			maximum: MAX_READ_BYTES,
			description: `Maximum UTF-8 bytes to return per call (1-${MAX_READ_BYTES}, default ${DEFAULT_READ_BYTES}).`,
		}),
	),
});

const SEARCH_CONTEXT_PARAMETERS = Type.Object({
	query: Type.String({ description: "Case-insensitive literal text to search for across stored context entries." }),
	maxMatches: Type.Optional(
		Type.Integer({
			minimum: 1,
			maximum: MAX_SEARCH_MATCHES,
			description: `Maximum number of matches to return (1-${MAX_SEARCH_MATCHES}, default ${DEFAULT_SEARCH_MATCHES}).`,
		}),
	),
});

function searchContextEntries(
	entries: readonly AntigravityContextEntry[],
	query: string,
	maxMatches: number,
): Array<{ id: string; role: string; offsetBytes: number; snippet: string }> {
	const needle = query.toLowerCase();
	const matches: Array<{ id: string; role: string; offsetBytes: number; snippet: string }> = [];
	for (const entry of entries) {
		if (entry.kind !== "text") continue;
		const haystack = entry.text.toLowerCase();
		let searchFrom = 0;
		while (matches.length < maxMatches && searchFrom <= haystack.length) {
			const matchIndex = haystack.indexOf(needle, searchFrom);
			if (matchIndex < 0) break;
			const offsetBytes = Buffer.byteLength(entry.text.slice(0, matchIndex), "utf8");
			const snippetStart = Math.max(0, matchIndex - SEARCH_SNIPPET_RADIUS_CHARS);
			const snippetEnd = Math.min(entry.text.length, matchIndex + query.length + SEARCH_SNIPPET_RADIUS_CHARS);
			const snippet = entry.text.slice(snippetStart, snippetEnd).replace(/\s+/g, " ").trim();
			matches.push({ id: entry.id, role: entry.role, offsetBytes, snippet });
			searchFrom = matchIndex + Math.max(1, needle.length);
		}
		if (matches.length >= maxMatches) break;
	}
	return matches;
}

/** Creates the two read-only inline MCP helper tools backed solely by the in-memory `entries` snapshot. */
export function createAntigravityContextTools(entries: readonly AntigravityContextEntry[]): AntigravityInlineMcpTool[] {
	const entryMap = new Map(entries.map((entry) => [entry.id, entry]));

	const readTool: Tool<typeof READ_CONTEXT_PARAMETERS> = {
		name: ANTIGRAVITY_CONTEXT_READ_TOOL_NAME,
		description:
			"Read an exact UTF-8 byte range or image from a stored earlier/truncated LearnHarness session context entry by ID.",
		parameters: READ_CONTEXT_PARAMETERS,
	};

	const searchTool: Tool<typeof SEARCH_CONTEXT_PARAMETERS> = {
		name: ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME,
		description:
			"Search across stored earlier/truncated LearnHarness session context text entries using a case-insensitive literal substring.",
		parameters: SEARCH_CONTEXT_PARAMETERS,
	};

	return [
		{
			tool: readTool,
			execute: (args: JsonObject): CallToolResult => {
				const id = typeof args.id === "string" ? args.id.trim() : "";
				const entry = id ? entryMap.get(id) : undefined;
				if (!entry) {
					return {
						isError: true,
						content: [{ type: "text", text: `Unknown context entry id: ${String(args.id ?? "")}` }],
					};
				}
				if (entry.kind === "image") {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									id: entry.id,
									kind: entry.kind,
									role: entry.role,
									mimeType: entry.mimeType,
									byteLength: entry.byteLength,
								}),
							},
							{ type: "image", data: entry.data, mimeType: entry.mimeType },
						],
					};
				}
				const offsetBytes = typeof args.offsetBytes === "number" ? args.offsetBytes : 0;
				const maxBytes = typeof args.maxBytes === "number" ? args.maxBytes : DEFAULT_READ_BYTES;
				const sliced = sliceUtf8Bytes(entry.text, offsetBytes, maxBytes);
				const meta = JSON.stringify({
					id: entry.id,
					kind: entry.kind,
					role: entry.role,
					offsetBytes: sliced.offsetBytes,
					returnedBytes: sliced.returnedBytes,
					nextOffsetBytes: sliced.nextOffsetBytes,
					totalBytes: sliced.totalBytes,
					hasMore: sliced.hasMore,
				});
				return { content: [{ type: "text", text: `${meta}\n${sliced.slice}` }] };
			},
		},
		{
			tool: searchTool,
			execute: (args: JsonObject): CallToolResult => {
				const query = typeof args.query === "string" ? args.query : "";
				if (query.trim().length === 0) {
					return {
						isError: true,
						content: [{ type: "text", text: "query must be a non-empty string." }],
					};
				}
				const requestedMatches =
					typeof args.maxMatches === "number" && Number.isFinite(args.maxMatches)
						? Math.max(1, Math.min(MAX_SEARCH_MATCHES, Math.floor(args.maxMatches)))
						: DEFAULT_SEARCH_MATCHES;
				const matches = searchContextEntries(entries, query, requestedMatches);
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								query,
								totalMatches: matches.length,
								matches,
							}),
						},
					],
				};
			},
		},
	];
}

function formatEntryForPrompt(entry: AntigravityContextEntry, includeUserLabel: boolean): AcpPromptBlock {
	if (entry.kind === "image") {
		return { type: "image", data: entry.data, mimeType: entry.mimeType };
	}
	const text = entry.role === "user" && includeUserLabel ? `[user]\n${entry.text}` : entry.text;
	return { type: "text", text };
}

function mergeAdjacentTextBlocks(blocks: readonly AcpPromptBlock[]): AcpPromptBlock[] {
	const merged: AcpPromptBlock[] = [];
	let pendingText: string[] = [];
	const flush = () => {
		if (pendingText.length > 0) {
			merged.push({ type: "text", text: pendingText.join("\n\n") });
			pendingText = [];
		}
	};
	for (const block of blocks) {
		if (block.type === "text") {
			pendingText.push(block.text);
		} else {
			flush();
			merged.push(block);
		}
	}
	flush();
	return merged;
}

function formatEntryIndexLine(entry: AntigravityContextEntry, partial: boolean): string {
	const status = partial ? ", truncated inline" : "";
	return entry.kind === "image"
		? `- ${entry.id} (${entry.role}, image ${entry.mimeType}, ${entry.byteLength} bytes${status})`
		: `- ${entry.id} (${entry.role}, text, ${entry.byteLength} bytes${status}): ${entry.preview}`;
}

function buildContextHeader(
	indexedEntries: readonly AntigravityContextEntry[],
	partiallyOmittedIds: ReadonlySet<string>,
	maxHeaderBytes: number,
): string {
	const intro =
		`[LearnHarness session context store]\n` +
		`Earlier or oversized context exceeded the per-request prompt size limit and is available verbatim via the read-only local MCP tools:\n` +
		`- ${ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME}({ query, maxMatches? }): case-insensitive substring search returning matching entry IDs and byte offsets.\n` +
		`- ${ANTIGRAVITY_CONTEXT_READ_TOOL_NAME}({ id, offsetBytes?, maxBytes? }): read an exact UTF-8 byte slice or retrieve an offloaded image by ID.\n` +
		`Offloaded/truncated entries (${indexedEntries.length}):\n`;

	if (indexedEntries.length === 0) {
		return headUtf8Bytes(intro.trimEnd(), maxHeaderBytes);
	}

	const introBytes = Buffer.byteLength(intro, "utf8");
	if (introBytes >= maxHeaderBytes) {
		return headUtf8Bytes(intro.trimEnd(), maxHeaderBytes);
	}

	// Keep newest boundary/partial entries individually, summarizing oldest entries first if index exceeds header budget.
	const tailLines: string[] = [];
	let usedBytes = introBytes;
	let firstIncluded = indexedEntries.length;
	const summaryReserve = 140;
	for (let i = indexedEntries.length - 1; i >= 0; i--) {
		const entry = indexedEntries[i]!;
		const line = formatEntryIndexLine(entry, partiallyOmittedIds.has(entry.id));
		const lineBytes = Buffer.byteLength(`${line}\n`, "utf8");
		const remainingCount = i;
		const needReserve = remainingCount > 0 ? summaryReserve : 0;
		if (usedBytes + lineBytes + needReserve > maxHeaderBytes) break;
		tailLines.unshift(line);
		usedBytes += lineBytes;
		firstIncluded = i;
	}

	const parts = [intro.trimEnd()];
	if (firstIncluded > 0) {
		const summarized = indexedEntries.slice(0, firstIncluded);
		const totalSummarizedBytes = summarized.reduce((sum, entry) => sum + entry.byteLength, 0);
		parts.push(
			`- ${summarized[0]!.id}..${summarized.at(-1)!.id} (${summarized.length} earlier entries, ${totalSummarizedBytes} bytes total; use ${ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME} or ${ANTIGRAVITY_CONTEXT_READ_TOOL_NAME})`,
		);
	}
	parts.push(...tailLines);
	return headUtf8Bytes(parts.join("\n"), maxHeaderBytes);
}

/** Plans a prompt guaranteed to fit `<= maxPromptBytes`. When overflowing, keeps as many complete newest turns
 *  verbatim as fit (or head+tail of an oversized single text turn) and offloads older entries to inline MCP tools.
 *  A full replay can pin its first message (the compaction summary) and a bridge text (the summary of the
 *  offloaded span) ahead of the newest turns. */
export function planAntigravityPromptContext(
	allMessages: readonly Message[],
	deltaMessages: readonly Message[],
	options: { mountStoreForResume?: boolean; maxPromptBytes?: number; pinFirstMessage?: boolean; bridge?: string } = {},
): AntigravityPromptContextPlan {
	const maxPromptBytes = options.maxPromptBytes ?? ANTIGRAVITY_MAX_PROMPT_BYTES;
	const deltaBlocks = toAntigravityPromptBlocks([...deltaMessages]);

	if (antigravityPromptBytes(deltaBlocks) <= maxPromptBytes) {
		if (options.mountStoreForResume === true) {
			const entries = buildContextEntries(allMessages);
			return {
				prompt: deltaBlocks,
				overflowed: false,
				hasContextStore: true,
				inlineTools: createAntigravityContextTools(entries),
			};
		}
		return {
			prompt: deltaBlocks,
			overflowed: false,
			hasContextStore: false,
			inlineTools: [],
		};
	}

	const allNonSystem = allMessages.filter((message) => message.role !== "system");
	const deltaNonSystem = deltaMessages.filter((message) => message.role !== "system");
	const storeEntries = buildContextEntries(allMessages);

	let deltaEntries: AntigravityContextEntry[];
	const suffixOffset = allNonSystem.length - deltaNonSystem.length;
	const deltaMatchesSuffix =
		suffixOffset >= 0 &&
		deltaNonSystem.every((message, idx) => message === allNonSystem[suffixOffset + idx]);

	if (deltaMatchesSuffix) {
		deltaEntries = storeEntries.filter((entry) => entry.messageIndex >= suffixOffset);
	} else {
		deltaEntries = [];
		let seq = storeEntries.length;
		const nextId = () => `entry-${seq++}`;
		for (let i = 0; i < deltaNonSystem.length; i++) {
			appendMessageEntries(deltaEntries, deltaNonSystem[i]!, allNonSystem.length + i, nextId);
		}
		storeEntries.push(...deltaEntries);
	}

	const maxHeaderBudget = Math.min(MAX_HEADER_BYTES, Math.max(512, Math.floor(maxPromptBytes / 3)));
	const contentBudget = Math.max(0, maxPromptBytes - maxHeaderBudget);
	const includeUserLabel = deltaNonSystem.length > 1;

	const pinnedEntries = options.pinFirstMessage && deltaMatchesSuffix && suffixOffset === 0
		? deltaEntries.filter((entry) => entry.messageIndex === 0)
		: [];
	const fixedCandidate: AcpPromptBlock[] = [
		...pinnedEntries.map((entry) => formatEntryForPrompt(entry, includeUserLabel)),
		...(options.bridge ? [{ type: "text" as const, text: options.bridge }] : []),
	];
	const selectKept = (fixed: readonly AcpPromptBlock[], pinned: readonly AntigravityContextEntry[]) => {
		const entries: AntigravityContextEntry[] = [];
		const blocks: AcpPromptBlock[] = [];
		const lowest = pinned.length;
		const fits = (candidate: AcpPromptBlock, limit: number, header?: string) =>
			antigravityPromptBytes([
				...(header === undefined ? [] : [{ type: "text" as const, text: header }]),
				...mergeAdjacentTextBlocks([...fixed, candidate, ...blocks]),
			]) <= limit;
		let i = deltaEntries.length - 1;
		for (; i >= lowest; i--) {
			const entry = deltaEntries[i]!;
			const candidateBlock = formatEntryForPrompt(entry, includeUserLabel);
			if (!fits(candidateBlock, contentBudget)) break;
			entries.unshift(entry);
			blocks.unshift(candidateBlock);
		}
		// Use the header reserve the offloaded-entry index leaves free.
		for (; i >= lowest && entries.length > 0; i--) {
			const entry = deltaEntries[i]!;
			const candidateBlock = formatEntryForPrompt(entry, includeUserLabel);
			const keptIds = new Set([...pinned, entry, ...entries].map((kept) => kept.id));
			const header = buildContextHeader(storeEntries.filter((stored) => !keptIds.has(stored.id)), new Set(), maxHeaderBudget);
			if (!fits(candidateBlock, maxPromptBytes, header)) break;
			entries.unshift(entry);
			blocks.unshift(candidateBlock);
		}
		return { entries, blocks };
	};
	const fixedFits = fixedCandidate.length > 0 &&
		antigravityPromptBytes(mergeAdjacentTextBlocks(fixedCandidate)) <= contentBudget / 2;
	let fixedBlocks: AcpPromptBlock[] = fixedFits ? fixedCandidate : [];
	let pinned: AntigravityContextEntry[] = fixedFits ? pinnedEntries : [];
	let { entries: keptEntries, blocks: keptPromptBlocks } = selectKept(fixedBlocks, pinned);
	if (keptEntries.length === 0 && fixedBlocks.length > 0) {
		fixedBlocks = [];
		pinned = [];
		({ entries: keptEntries, blocks: keptPromptBlocks } = selectKept([], []));
	}

	const keptIds = new Set([...pinned, ...keptEntries].map((entry) => entry.id));
	const partiallyOmittedIds = new Set<string>();
	const offloadedEntries = storeEntries.filter((entry) => !keptIds.has(entry.id));

	// Special case: even the newest single text entry did not fit whole (e.g. >190 KB input or Side-Chat prompt).
	// Preserve a short head preview + the complete tail (user question / Side question) inline while indexing the full entry.
	const newestEntry = deltaEntries.at(-1);
	if (keptEntries.length === 0 && newestEntry?.kind === "text") {
		partiallyOmittedIds.add(newestEntry.id);
		const prelimHeader = buildContextHeader(offloadedEntries, partiallyOmittedIds, maxHeaderBudget);
		const prelimHeaderBytes = Buffer.byteLength(prelimHeader, "utf8");
		const rolePrefix = newestEntry.role === "user" && includeUserLabel ? "[user]\n" : "";
		const marker =
			`\n\n[... middle omitted from inline prompt to respect request limit; full ${newestEntry.byteLength} bytes stored under id "${newestEntry.id}" — use ${ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME} or ${ANTIGRAVITY_CONTEXT_READ_TOOL_NAME} ...]\n\n`;
		const overhead =
			prelimHeaderBytes +
			Buffer.byteLength(rolePrefix, "utf8") +
			Buffer.byteLength(marker, "utf8") +
			16;
		const available = Math.max(0, maxPromptBytes - overhead);
		const headLimit = Math.min(OVERSIZED_SINGLE_HEAD_BYTES, Math.floor(available / 4));
		const head = headUtf8Bytes(newestEntry.text, headLimit);
		const remainingTail = Math.max(0, available - Buffer.byteLength(head, "utf8"));
		const tail = tailUtf8Bytes(newestEntry.text, remainingTail);
		const partialText = `${rolePrefix}${head}${marker}${tail}`;
		const finalPrompt: AcpPromptBlock[] = [
			{ type: "text", text: prelimHeader },
			{ type: "text", text: partialText },
		];
		if (maxPromptBytes === ANTIGRAVITY_MAX_PROMPT_BYTES) {
			assertAntigravityPromptFits(finalPrompt);
		}
		return {
			prompt: finalPrompt,
			overflowed: true,
			hasContextStore: true,
			inlineTools: createAntigravityContextTools(storeEntries),
			firstKeptMessageIndex: newestEntry.messageIndex,
		};
	}

	const headerText = buildContextHeader(offloadedEntries, partiallyOmittedIds, maxHeaderBudget);
	const mergedKept = mergeAdjacentTextBlocks([...fixedBlocks, ...keptPromptBlocks]);
	while (
		mergedKept.length > 0 &&
		antigravityPromptBytes([{ type: "text", text: headerText }, ...mergedKept]) > maxPromptBytes
	) {
		mergedKept.shift();
	}

	const finalPrompt: AcpPromptBlock[] = [{ type: "text", text: headerText }, ...mergedKept];
	if (maxPromptBytes === ANTIGRAVITY_MAX_PROMPT_BYTES) {
		assertAntigravityPromptFits(finalPrompt);
	}
	return {
		prompt: finalPrompt,
		overflowed: true,
		hasContextStore: true,
		inlineTools: createAntigravityContextTools(storeEntries),
		firstKeptMessageIndex: keptEntries[0]?.messageIndex ?? allNonSystem.length,
		...(pinned.length > 0 ? { pinnedFirstMessage: true } : {}),
	};
}
