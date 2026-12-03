/**
 * LearnHarness owns the transcript: a fresh agent session receives the whole
 * conversation as text, and a reused one only what it has not seen (the
 * canonical pieces below prove which). The labels match the Claude Code
 * replay (claude-code/transcript.ts). Images stay in place as parts: they go
 * out as ACP image blocks when the agent takes them (toPromptBlocks), else
 * as a one-line placeholder. Thinking is dropped.
 */
import { createHash } from "node:crypto";

import type { ImageContent, Message, TextContent, Tool } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools, toToolDeclaration } from "@earendil-works/pi-ai/utils/transcript";

import { REPLAY_TEXT_CUE, REPLAY_TOOLS_CUE, TEXT_ONLY_NOTE, TOOLS_NOTE } from "./constants.ts";

export const OMITTED_IMAGE = "[image omitted: Antigravity is text-only here]";

/** A piece of replayed text, or an image that goes out in its place (as an ACP image block when the agent can take one). */
export type Part = string | ImageContent;

export interface AntigravityInput {
	/** The text-only note (or the tools note), then the conversation's current system prompt. */
	systemText: string;
	/** The replayed conversation, images as their placeholder. */
	transcript: string;
	/** The same, with the images in place. */
	transcriptParts: Part[];
	/** The conversation (system messages left out), one entry per message, for session reuse. */
	messages: ReplayedMessage[];
	/** The tools the session is given ("" for none): names, descriptions and schemas, hashed. */
	toolsHash: string;
}

/** One message as the agent sees it: its labelled pieces (labelled even when alone), thinking dropped from the text. */
export interface ReplayedMessage {
	role: Message["role"];
	/** Each piece's text, images as their placeholder. */
	pieces: string[];
	/** The same pieces with the images in place. */
	parts: Part[][];
	/** The SHA-256 of each image's bytes, in order (only when the message has images). */
	images?: string[];
	/** An assistant message's thinking, verbatim: not sent, but part of what a session remembers. */
	thinking?: string[];
	/** What a lone user message is sent as: its plain content, images in place. */
	plainParts?: Part[];
}

/** What a parked agent session has already seen: the first `messages` messages, by a SHA-256 of their structure. */
export interface SeenFingerprint {
	systemText: string;
	modelId: string;
	messages: number;
	hash: string;
	toolsHash: string;
	/** The fingerprint of the conversation's first message alone: a lesson keeps it across its phases. */
	firstHash?: string;
}

/** The fingerprint of a conversation's first message ("" for an empty one). */
export function firstMessageHash(messages: readonly ReplayedMessage[]): string {
	return messages.length ? fingerprintHash(messages.slice(0, 1)) : "";
}

/** The tools pi declares for this request (the source the Claude Code provider uses). */
export function declaredTools(messages: readonly Message[]): Tool[] {
	return getCurrentTools(messages);
}

/** A SHA-256 of these strings, in order (none can run into the next). */
export function hashStrings(values: readonly string[]): string {
	return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

/** Whether a user message or tool result in `messages` carries an image. */
export function messagesHaveImages(messages: readonly Message[]): boolean {
	return messages.some((message) => (message.role === "user" || message.role === "toolResult") && typeof message.content !== "string" && message.content.some((block) => block.type === "image"));
}

/** A SHA-256 of the tools' declarations, in order; "" for no tools. */
export function toolsHash(tools: readonly Tool[]): string {
	if (!tools.length) return "";
	return createHash("sha256").update(JSON.stringify(tools.map(toToolDeclaration))).digest("hex");
}

/**
 * The canonical encoding of a conversation prefix: one JSON entry per MESSAGE, [role, pieces, thinking]
 * (and the images' hashes when there are any), so neither a character inside a piece nor the way pieces
 * are split across messages can make two different prefixes look alike, and an image is known by its bytes.
 */
export function fingerprintHash(messages: readonly ReplayedMessage[]): string {
	return createHash("sha256").update(JSON.stringify(messages.map((message) => {
		const entry: unknown[] = [message.role, message.pieces, message.thinking ?? []];
		if (message.images?.length) entry.push(message.images);
		return entry;
	}))).digest("hex");
}

/** The assistant message a turn produced, replayed the way the next turn's input will show it. */
export function replayAssistant(content: Extract<Message, { role: "assistant" }>["content"]): ReplayedMessage {
	return replayed({ role: "assistant", content } as Message);
}

/** The conversation messages an Antigravity session sees: no system messages and no failed/aborted assistant attempts (matching pi-ai's transformMessages). */
export function replayableMessages(messages: readonly Message[]): Message[] {
	return messages.filter((message) => message.role !== "system" && !(message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted")));
}

function historyTag(body: string): string {
	let tag = "conversation_history";
	let n = 2;
	while (body.includes(`<${tag}`) || body.includes(`</${tag}`)) tag = `conversation_history_${n++}`;
	return tag;
}

function frameReplay(bodyParts: Part[], hasTools: boolean): Part[] {
	const tag = historyTag(renderParts(bodyParts));
	const cue = hasTools ? REPLAY_TOOLS_CUE : REPLAY_TEXT_CUE;
	return [`<${tag}>\n`, ...bodyParts, `\n</${tag}>\n\n${cue}`];
}

/**
 * What to send on a session that saw `seen`, or null when it can't be reused: same system text,
 * model and tools, the conversation starts with exactly the messages it saw, and everything after is
 * the learner's (user or tool-result messages, at least one).
 */
export function reuseTailParts(seen: SeenFingerprint, input: AntigravityInput, modelId: string): Part[] | null {
	if (seen.systemText !== input.systemText || seen.modelId !== modelId || seen.toolsHash !== input.toolsHash) return null;
	if (input.messages.length <= seen.messages) return null;
	if (fingerprintHash(input.messages.slice(0, seen.messages)) !== seen.hash) return null;
	const tail = input.messages.slice(seen.messages);
	if (tail.some((message) => message.role !== "user" && message.role !== "toolResult")) return null;
	const [only] = tail;
	if (tail.length === 1 && only?.role === "user" && only.plainParts !== undefined) return only.plainParts;
	if (tail.every((message) => message.role === "user" && message.plainParts !== undefined)) {
		return joinParts(tail.map((message) => message.plainParts!), "\n\n");
	}
	return frameReplay(joinParts(tail.flatMap((message) => message.parts), "\n\n"), input.toolsHash !== "");
}

/** reuseTailParts as text, images as their placeholder. */
export function reuseTail(seen: SeenFingerprint, input: AntigravityInput, modelId: string): string | null {
	const parts = reuseTailParts(seen, input, modelId);
	return parts === null ? null : renderParts(parts);
}

/** Text with each image as its placeholder. */
export function renderParts(parts: readonly Part[]): string {
	return parts.map((part) => (typeof part === "string" ? part : OMITTED_IMAGE)).join("");
}

function joinParts(groups: readonly Part[][], separator: string): Part[] {
	return groups.flatMap((group, index) => (index === 0 ? group : [separator, ...group]));
}

function imageHash(image: ImageContent): string {
	return createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex");
}

function replayed(message: Message): ReplayedMessage {
	const thinking = message.role === "assistant" ? message.content.flatMap((block) => (block.type === "thinking" ? [block.thinking] : [])) : [];
	const parts = replay(message);
	const images = parts.flat().filter((part): part is ImageContent => typeof part !== "string").map(imageHash);
	const plainParts = message.role === "user" ? contentParts(message.content) : undefined;
	return {
		role: message.role,
		pieces: parts.map(renderParts),
		parts,
		...(images.length ? { images } : {}),
		...(thinking.length ? { thinking } : {}),
		...(plainParts ? { plainParts } : {}),
	};
}

/** A message's content in order, text blocks and images separated by newlines. */
function contentParts(content: string | (TextContent | ImageContent)[]): Part[] {
	if (typeof content === "string") return [content];
	return content.flatMap((block, index): Part[] => [...(index ? ["\n"] : []), block.type === "text" ? block.text : block]);
}

function labelled(label: string, content: string | (TextContent | ImageContent)[]): Part[] {
	const parts = contentParts(content);
	return renderParts(parts) ? [`${label}\n`, ...parts] : [label];
}

function replay(message: Message): Part[][] {
	switch (message.role) {
		case "system":
			return [];
		case "user":
			return [labelled("[user]", message.content)];
		case "assistant":
			return message.content.flatMap((block): Part[][] => {
				if (block.type === "text") return [[`[assistant]\n${block.text}`]];
				if (block.type === "toolCall") return [[`[tool call ${block.name}] ${JSON.stringify(block.arguments)}`]];
				return [];
			});
		case "toolResult":
			return [labelled(message.isError ? `[tool result ${message.toolName} error]` : `[tool result ${message.toolName}]`, message.content)];
	}
}

/** `tools`: what the session is given; none means the text-only note, exactly as without tools support. */
export function toAntigravityInput(messages: Message[], tools: readonly Tool[] = []): AntigravityInput {
	const conversation = replayableMessages(messages);
	const replayedMessages = conversation.map(replayed);
	const [first] = replayedMessages;
	const transcriptParts: Part[] = replayedMessages.length === 1 && first?.plainParts
		? first.plainParts
		: replayedMessages.length === 0
			? []
			: frameReplay(joinParts(replayedMessages.flatMap((message) => message.parts), "\n\n"), tools.length > 0);
	const system = getCurrentSystemPrompt(messages);
	const note = tools.length ? TOOLS_NOTE : TEXT_ONLY_NOTE;
	return { systemText: system ? `${note}\n\n${system}` : note, transcript: renderParts(transcriptParts), transcriptParts, messages: replayedMessages, toolsHash: toolsHash(tools) };
}

const HARNESS_TAGS = [
	"</USER_REQUEST>",
	"<USER_REQUEST>",
	"</ADDITIONAL_METADATA>",
	"<ADDITIONAL_METADATA>",
	"</USER_SETTINGS_CHANGE>",
	"<USER_SETTINGS_CHANGE>",
] as const;

const ANGLE_PREFIXES = [...HARNESS_TAGS, "<conversation_history", "</conversation_history"] as const;
const HISTORY_TAG_PARTIAL = /^<\/?conversation_history(?:_[0-9]{0,6})?$/;
const HISTORY_TAG_COMPLETE = /^<\/?conversation_history(?:_[0-9]{1,6})?>/;

const BRACKET_PREFIXES = ["[tool call ", "[tool result ", "[user]", "[assistant]"] as const;
const ROLE_LABEL_PARTIAL = /^\[(?:user|assistant)\][ \t]*$/;
const ROLE_LABEL_LINE = /^\[(?:user|assistant)\][ \t]*[\r\n]/;
const ROLE_LABEL_COMPLETE = /^\[(?:user|assistant)\][ \t]*$/;
const TOOL_CALL_PARTIAL = /^\[tool call [a-zA-Z0-9_.-]{0,128}\]?$/;
const TOOL_CALL_LINE = /^\[tool call [a-zA-Z0-9_.-]{1,128}\](?:\s|\{)/;
const TOOL_CALL_COMPLETE = /^\[tool call [a-zA-Z0-9_.-]{1,128}\]$/;
const TOOL_RESULT_PARTIAL = /^\[tool result [a-zA-Z0-9_.-]{0,128}(?: (?:e(?:r(?:r(?:o(?:r)?)?)?)?)?)?\]?$/;
const TOOL_RESULT_LINE = /^\[tool result [a-zA-Z0-9_.-]{1,128}(?: error)?\]\s/;
const TOOL_RESULT_COMPLETE = /^\[tool result [a-zA-Z0-9_.-]{1,128}(?: error)?\]$/;

/** Strips 0–3 CommonMark paragraph leading spaces; 4+ spaces is an indented code block (returns null). */
function stripParagraphIndent(text: string): string | null {
	let i = 0;
	while (i < text.length && i < 3 && text[i] === " ") i++;
	if (i === 3 && text[3] === " ") return null;
	return text.slice(i);
}

function couldBeLeakedMarker(text: string): boolean {
	if (!text) return false;
	const trimmed = stripParagraphIndent(text);
	if (trimmed === null) return false;
	if (!trimmed) return true; // 1–3 leading spaces so far
	if (trimmed[0] === "[") {
		if (BRACKET_PREFIXES.some((prefix) => prefix.startsWith(trimmed))) return true;
		return ROLE_LABEL_PARTIAL.test(trimmed) || TOOL_CALL_PARTIAL.test(trimmed) || TOOL_RESULT_PARTIAL.test(trimmed);
	}
	if (trimmed[0] === "<") {
		if (ANGLE_PREFIXES.some((prefix) => prefix.startsWith(trimmed))) return true;
		return HISTORY_TAG_PARTIAL.test(trimmed);
	}
	return false;
}

function isLeakedMarker(text: string, eof: boolean): boolean {
	const trimmed = stripParagraphIndent(text);
	if (!trimmed) return false;
	if (trimmed[0] === "[") {
		if (eof) return ROLE_LABEL_COMPLETE.test(trimmed) || TOOL_CALL_COMPLETE.test(trimmed) || TOOL_RESULT_COMPLETE.test(trimmed);
		return ROLE_LABEL_LINE.test(trimmed) || TOOL_CALL_LINE.test(trimmed) || TOOL_RESULT_LINE.test(trimmed);
	}
	if (trimmed[0] === "<") {
		return HARNESS_TAGS.some((tag) => trimmed.startsWith(tag)) || HISTORY_TAG_COMPLETE.test(trimmed);
	}
	return false;
}

type FenceLineStage = "indent" | "ticks" | "info" | "trail" | "dead";

function nextLineBreak(text: string, from: number): number {
	for (let i = from; i < text.length; i++) {
		const ch = text[i];
		if (ch === "\n" || ch === "\r") return i;
	}
	return -1;
}

/**
 * Streaming filter for assistant text chunks: passes normal prose through with zero buffering and
 * holds back only a tiny line-start prefix while it could still match a replayed `[tool call ...]` /
 * `[tool result ...]` / `[user]` / `[assistant]` line or a harness/history wrapper tag (outside
 * Markdown fenced code blocks). A match drops the offending line and reports `breach: true` so the
 * turn stops cleanly.
 */
export class ReplyMarkerGuard {
	private watchingLine = true;
	private pending = "";
	private lastWasCR = false;
	private fence: { char: "`" | "~"; len: number } | null = null;
	private fenceStage: FenceLineStage = "indent";
	private fenceIndent = 0;
	private fenceChar: "`" | "~" | "" = "";
	private fenceCount = 0;

	push(chunk: string): { safe: string; breach: boolean } {
		let safe = "";
		let start = 0;
		while (start < chunk.length) {
			if (this.lastWasCR) {
				this.lastWasCR = false;
				if (chunk[start] === "\n") {
					safe += "\n";
					start++;
					continue;
				}
			}
			const br = nextLineBreak(chunk, start);
			const end = br === -1 ? chunk.length : br + 1;
			const piece = chunk.slice(start, end);
			const hasLineEnd = br !== -1;
			start = end;

			if (!this.fence && this.watchingLine) {
				const candidate = this.pending ? this.pending + piece : piece;
				if (isLeakedMarker(candidate, false)) {
					this.pending = "";
					return { safe, breach: true };
				}
				if (hasLineEnd) {
					safe += candidate;
					this.pending = "";
				} else if (couldBeLeakedMarker(candidate)) {
					this.pending = candidate;
				} else {
					safe += candidate;
					this.pending = "";
					this.watchingLine = false;
				}
			} else {
				safe += piece;
			}

			this.trackFence(piece, hasLineEnd);
			if (hasLineEnd) {
				this.watchingLine = true;
				this.lastWasCR = piece[piece.length - 1] === "\r";
				this.resetFenceLine();
			}
		}
		return { safe, breach: false };
	}

	/** Flush any held prefix at stream end, before thinking, or before a tool call; resets for any subsequent text block or round. */
	flush(): { safe: string; breach: boolean } {
		const pending = this.pending;
		this.reset();
		if (!pending) return { safe: "", breach: false };
		if (isLeakedMarker(pending, true)) return { safe: "", breach: true };
		return { safe: pending, breach: false };
	}

	reset(): void {
		this.watchingLine = true;
		this.pending = "";
		this.lastWasCR = false;
		this.fence = null;
		this.resetFenceLine();
	}

	private resetFenceLine(): void {
		this.fenceStage = "indent";
		this.fenceIndent = 0;
		this.fenceChar = "";
		this.fenceCount = 0;
	}

	private trackFence(piece: string, hasLineEnd: boolean): void {
		const limit = hasLineEnd ? piece.length - 1 : piece.length;
		if (this.fence) {
			for (let i = 0; i < limit && this.fenceStage !== "dead"; i++) {
				const ch = piece[i]!;
				switch (this.fenceStage) {
					case "indent":
						if (ch === " " && this.fenceIndent < 3) this.fenceIndent++;
						else if (ch === this.fence.char) { this.fenceStage = "ticks"; this.fenceCount = 1; }
						else this.fenceStage = "dead";
						break;
					case "ticks":
						if (ch === this.fence.char) this.fenceCount++;
						else if (this.fenceCount >= this.fence.len && (ch === " " || ch === "\t")) this.fenceStage = "trail";
						else this.fenceStage = "dead";
						break;
					case "trail":
						if (ch === " " || ch === "\t") break;
						else this.fenceStage = "dead";
						break;
				}
			}
			if (hasLineEnd && ((this.fenceStage === "ticks" && this.fenceCount >= this.fence.len) || this.fenceStage === "trail")) {
				this.fence = null;
			}
			return;
		}
		for (let i = 0; i < limit && this.fenceStage !== "dead"; i++) {
			const ch = piece[i]!;
			switch (this.fenceStage) {
				case "indent":
					if (ch === " " && this.fenceIndent < 3) this.fenceIndent++;
					else if (ch === "`" || ch === "~") { this.fenceStage = "ticks"; this.fenceChar = ch; this.fenceCount = 1; }
					else this.fenceStage = "dead";
					break;
				case "ticks":
					if (ch === this.fenceChar) this.fenceCount++;
					else if (this.fenceCount >= 3) this.fenceStage = "info";
					else this.fenceStage = "dead";
					break;
				case "info":
					if (this.fenceChar === "`" && ch === "`") this.fenceStage = "dead";
					break;
			}
		}
		if (hasLineEnd && ((this.fenceStage === "ticks" && this.fenceCount >= 3) || this.fenceStage === "info")) {
			this.fence = { char: this.fenceChar as "`" | "~", len: this.fenceCount };
		}
	}
}

/** Test seam: the most image bytes one prompt carries; images beyond it go as their placeholder. */
export const promptImageLimit = { bytes: 20 * 1024 * 1024 };

export type PromptBlock = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** ACP prompt blocks: text runs, and images as image blocks while `images` is on and the byte cap allows. */
export function toPromptBlocks(parts: readonly Part[], images: boolean): PromptBlock[] {
	const blocks: PromptBlock[] = [];
	let text = "";
	let bytes = 0;
	for (const part of parts) {
		if (typeof part === "string") { text += part; continue; }
		const size = Buffer.byteLength(part.data, "base64");
		if (!images || bytes + size > promptImageLimit.bytes) { text += OMITTED_IMAGE; continue; }
		bytes += size;
		if (text) blocks.push({ type: "text", text });
		text = "";
		blocks.push({ type: "image", data: part.data, mimeType: part.mimeType });
	}
	if (text || !blocks.length) blocks.push({ type: "text", text });
	return blocks;
}
