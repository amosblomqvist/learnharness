/**
 * Pure, browser-safe local TTS core:
 * - Markdown / Code / LaTeX speech sanitizer
 * - Idempotent streaming sentence chunker for low-latency TTS prefetching
 * - Shared preferences, voice metadata, and status types
 *
 * Zero Node IO — safe to import from both browser components and server routes
 * through the `@/src/core` barrel.
 */

import type { LhViewMessage } from "./view.ts";

export type LocalTtsEngine = "edge-neural" | "kokoro" | "macos-say" | "browser";

export interface LocalTtsPrefs {
	/** Master switch for local voice playback. */
	enabled: boolean;
	/** Automatically speak assistant prose as it streams in. */
	autoReadStream: boolean;
	/** Also speak short companion encouragement bubbles (quiz/practice/tap). */
	readBubbles: boolean;
	/** Preferred engine; server gracefully falls back if unavailable. */
	engine: LocalTtsEngine;
	/** Selected voice ID, or "auto" to use the engine's recommended voice. */
	voice: string;
	/** Playback/synthesis speed multiplier (0.8 .. 1.4). */
	rate: number;
	/**
	 * When false (default), fenced code blocks & display math are replaced with
	 * short spoken cues ("请看屏幕上的代码" / "请看这个公式").
	 * When true, code blocks & display math are omitted completely.
	 */
	skipCodeAndMath: boolean;
}

export const DEFAULT_LOCAL_TTS_PREFS: LocalTtsPrefs = {
	enabled: true,
	autoReadStream: true,
	readBubbles: true,
	engine: "edge-neural",
	voice: "auto",
	rate: 1.04,
	skipCodeAndMath: false,
};

export interface TtsVoiceInfo {
	id: string;
	name: string;
	lang: string;
	engine: LocalTtsEngine;
	recommended?: boolean;
}

export interface TtsSetupState {
	status: "idle" | "downloading" | "ready" | "error";
	/** 0..100 integer percentage */
	progress: number;
	currentFile: string | null;
	downloadedBytes: number;
	totalBytes: number;
	error: string | null;
}

export interface TtsStatusResponse {
	platform: string;
	defaultEngine: LocalTtsEngine;
	engines: {
		"edge-neural": {
			available: boolean;
			workerRunning: boolean;
			voices: TtsVoiceInfo[];
		};
		kokoro: {
			available: boolean;
			uvAvailable: boolean;
			modelsReady: boolean;
			workerRunning: boolean;
			setup: TtsSetupState;
			voices: TtsVoiceInfo[];
		};
		"macos-say": {
			available: boolean;
			voices: TtsVoiceInfo[];
		};
	};
}

/** Natural girl & tutor voices powered by Microsoft Edge Neural TTS (zero API key). */
export const EDGE_NEURAL_VOICES: readonly TtsVoiceInfo[] = [
	{ id: "zh-CN-XiaoyiNeural", name: "晓伊 (清甜元气少女)", lang: "zh-CN", engine: "edge-neural", recommended: true },
	{ id: "zh-CN-XiaoxiaoNeural", name: "晓晓 (温柔亲切学姐)", lang: "zh-CN", engine: "edge-neural" },
	{ id: "zh-TW-HsiaoChenNeural", name: "晓臻 (温柔台湾少女)", lang: "zh-TW", engine: "edge-neural" },
	{ id: "zh-HK-HiuGaaiNeural", name: "晓佳 (粤语甜美女声)", lang: "zh-HK", engine: "edge-neural" },
	{ id: "en-US-JennyNeural", name: "Jenny (English Friendly)", lang: "en-US", engine: "edge-neural" },
	{ id: "en-US-AnaNeural", name: "Ana (English Youthful)", lang: "en-US", engine: "edge-neural" },
	{ id: "en-US-AriaNeural", name: "Aria (English Clear)", lang: "en-US", engine: "edge-neural" },
] as const;

/** Curated voices from Kokoro-82M v1.1-zh (`voices-v1.1-zh.bin`). */
export const KOKORO_CURATED_VOICES: readonly TtsVoiceInfo[] = [
	{ id: "zf_001", name: "晓晓 (温柔女老师)", lang: "zh-CN", engine: "kokoro", recommended: true },
	{ id: "zf_002", name: "晓贝 (亲切女声)", lang: "zh-CN", engine: "kokoro" },
	{ id: "zf_003", name: "清雅 (清亮女声)", lang: "zh-CN", engine: "kokoro" },
	{ id: "zf_004", name: "知夏 (知性女声)", lang: "zh-CN", engine: "kokoro" },
	{ id: "zm_009", name: "云希 (沉稳男老师)", lang: "zh-CN", engine: "kokoro" },
	{ id: "af_maple", name: "Maple (English Female)", lang: "en-US", engine: "kokoro" },
	{ id: "af_sol", name: "Sol (English Female)", lang: "en-US", engine: "kokoro" },
] as const;

export interface SanitizeSpeechOptions {
	/** Omit code blocks & display math instead of speaking short hints. Default: false. */
	skipCodeAndMath?: boolean;
	/** Hint language override; defaults to auto-detecting from prose. */
	locale?: "auto" | "zh" | "en";
}

export interface StreamingChunkerOptions extends SanitizeSpeechOptions {
	/** Minimum sanitized characters before flushing on strong punctuation. Default: 4. */
	minStrongChars?: number;
	/** Minimum sanitized characters before flushing on weak punctuation. Default: 32. */
	minWeakChars?: number;
	/** Hard upper bound per emitted chunk. Default: 120. */
	maxChunkChars?: number;
}

const RE_CJK = /[\u3400-\u9FFF\uF900-\uFAFF]/g;
const RE_LATIN = /[A-Za-z]/g;
const RE_EMOJI = /[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D]/gu;

/** Detect whether prose is primarily Chinese or English (ignoring code/math). */
export function detectSpeechLocale(text: string): "zh" | "en" {
	const stripped = text
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/\$\$[\s\S]*?\$\$/g, " ");
	const cjkCount = stripped.match(RE_CJK)?.length ?? 0;
	if (cjkCount >= 2) return "zh";
	const latinCount = stripped.match(RE_LATIN)?.length ?? 0;
	if (cjkCount === 1 && latinCount < 6) return "zh";
	return latinCount > 0 ? "en" : "zh";
}

function humanizeInlineLatex(expr: string, locale: "zh" | "en"): string {
	let s = expr.trim();
	if (!s) return "";

	const isZh = locale === "zh";

	// Simple \frac{a}{b} (non-nested)
	s = s.replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_, a: string, b: string) =>
		isZh ? `${a.trim()} 除以 ${b.trim()}` : `${a.trim()} over ${b.trim()}`,
	);
	// \sqrt{x}
	s = s.replace(/\\sqrt\s*\{([^{}]+)\}/g, (_, x: string) =>
		isZh ? `根号 ${x.trim()}` : `square root of ${x.trim()}`,
	);

	const replacements: readonly [RegExp, string, string][] = [
		[/\\(?:times|cdot)\b/g, " 乘以 ", " times "],
		[/\\div\b/g, " 除以 ", " divided by "],
		[/\\(?:Rightarrow|implies)\b/g, " 推出 ", " implies "],
		[/\\(?:rightarrow|to)\b/g, " 趋近于 ", " to "],
		[/\\(?:leq|le)\b/g, " 小于等于 ", " less than or equal to "],
		[/\\(?:geq|ge)\b/g, " 大于等于 ", " greater than or equal to "],
		[/\\(?:neq|ne)\b/g, " 不等于 ", " not equal to "],
		[/\\approx\b/g, " 约等于 ", " approximately "],
		[/\\pm\b/g, " 正负 ", " plus or minus "],
		[/\\infty\b/g, " 无穷大 ", " infinity "],
		[/\\pi\b/g, " 派 ", " pi "],
		[/\\alpha\b/g, " alpha ", " alpha "],
		[/\\beta\b/g, " beta ", " beta "],
		[/\\gamma\b/g, " gamma ", " gamma "],
		[/\\delta\b/gi, " delta ", " delta "],
		[/\\theta\b/g, " theta ", " theta "],
		[/\\lambda\b/g, " lambda ", " lambda "],
		[/\\sigma\b/g, " sigma ", " sigma "],
		[/\\omega\b/g, " omega ", " omega "],
		[/\\sum\b/g, " 求和 ", " sum "],
		[/\\int\b/g, " 积分 ", " integral "],
		[/\\in\b/g, " 属于 ", " in "],
	];

	for (const [pattern, zhText, enText] of replacements) {
		s = s.replace(pattern, isZh ? zhText : enText);
	}

	// Unwrap formatting macros like \text{foo}, \mathbf{x}, \mathrm{d}
	s = s.replace(/\\(?:text|textbf|textit|mathrm|mathbf|mathit|operatorname|hat|vec|bar|tilde)\s*\{([^{}]*)\}/g, " $1 ");
	// Strip remaining unknown \commands cleanly
	s = s.replace(/\\[A-Za-z]+/g, " ");
	// Clean braces, superscript/subscript markers, and bare backslashes
	s = s.replace(/[{}\\^_]/g, " ");
	// Basic math operators inside inline math
	s = s.replace(/\s*=\s*/g, isZh ? " 等于 " : " equals ");
	s = s.replace(/\s*\+\s*/g, isZh ? " 加 " : " plus ");
	s = s.replace(/(?<=\w|\))\s*-\s*(?=\w|\()/g, isZh ? " 减 " : " minus ");

	return s.replace(/\s+/g, " ").trim();
}

/**
 * Sanitize Markdown / code / LaTeX prose into natural spoken text suitable for local TTS.
 */
export function sanitizeTextForSpeech(markdown: string, options: SanitizeSpeechOptions = {}): string {
	if (!markdown || !markdown.trim()) return "";

	const skipCodeAndMath = options.skipCodeAndMath ?? false;
	const locale = options.locale && options.locale !== "auto" ? options.locale : detectSpeechLocale(markdown);
	const codeHint = locale === "zh" ? "请看屏幕上的代码。" : "See the code on screen.";
	const mathHint = locale === "zh" ? "请看这个公式。" : "See the formula on screen.";

	let text = markdown.replace(/\r\n?/g, "\n");

	// 1. Fenced code blocks (```...``` or ~~~...~~~), including unclosed trailing fence on flush
	text = text.replace(/(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, () =>
		skipCodeAndMath ? "\n" : `\n${codeHint}\n`,
	);

	// 2. Display math blocks: $$...$$ and \[...\]
	text = text.replace(/\$\$[\s\S]*?\$\$/g, () => (skipCodeAndMath ? "\n" : `\n${mathHint}\n`));
	text = text.replace(/\\\[[\s\S]*?\\\]/g, () => (skipCodeAndMath ? "\n" : `\n${mathHint}\n`));

	// 3. Markdown images ![alt](url) -> omit completely
	text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");

	// 4. Markdown links [label](url) -> label
	text = text.replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))*\)/g, "$1");

	// 5. Inline math: \(...\) and $...$ (avoid matching currency like $100)
	text = text.replace(/\\\((.+?)\\\)/gs, (_, inner: string) => ` ${humanizeInlineLatex(inner, locale)} `);
	text = text.replace(/(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (match, inner: string) => {
		// Preserve simple price like "$50" if no closing math feel; regex requires two $, so $100 alone won't match.
		// If inner starts with digits and contains spaces like "$5 and $10", avoid mangling.
		if (/^\d+(?:\.\d+)?\s+\S/.test(inner.trim())) return match;
		return ` ${humanizeInlineLatex(inner, locale)} `;
	});

	// 6. Inline code `...`: keep short readable identifiers, drop long code snippets
	text = text.replace(/`([^`\n]+)`/g, (_, inner: string) => {
		const trimmed = inner.trim();
		if (!trimmed) return "";
		if (trimmed.length > 42 || /[;{}[\]<>]{2,}/.test(trimmed)) {
			return skipCodeAndMath ? " " : ` ${codeHint} `;
		}
		return ` ${trimmed} `;
	});

	// 7. Bare URLs
	text = text.replace(/https?:\/\/[^\s)<>]+/gi, " ");

	// 8. Markdown table separator rows & table pipes
	text = text.replace(/^[ \t]*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?[ \t]*$/gm, "");
	text = text.replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, row: string) => row.replace(/\s*\|\s*/g, "，"));

	// 9. Headings, blockquotes, horizontal rules, list markers
	text = text.replace(/^[ \t]*([-*_])(?:\s*\1){2,}[ \t]*$/gm, "");
	text = text.replace(/^[ \t]*#{1,6}[ \t]+(.+)$/gm, "$1\n");
	text = text.replace(/^[ \t]*>[ \t]?/gm, "");
	text = text.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "");

	// 10. Emphasis / strikethrough markers (preserve snake_case)
	text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
	text = text.replace(/__([^_]+)__/g, "$1");
	text = text.replace(/~~([^~]+)~~/g, "$1");
	text = text.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "$1");
	text = text.replace(/(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])/g, "$1");

	// 11. Residual HTML tags & emoji
	text = text.replace(/<\/?[A-Za-z][^>]*>/g, " ");
	text = text.replace(RE_EMOJI, "");

	// 12. Collapse duplicate consecutive cues (e.g. back-to-back code blocks)
	if (!skipCodeAndMath) {
		const escCode = codeHint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const escMath = mathHint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		text = text.replace(new RegExp(`(?:${escCode}\\s*){2,}`, "g"), `${codeHint}\n`);
		text = text.replace(new RegExp(`(?:${escMath}\\s*){2,}`, "g"), `${mathHint}\n`);
	}

	// 13. Normalize whitespace and clean dangling punctuation
	text = text
		.replace(/[ \t\f\v]+/g, " ")
		.replace(/\n[ \t]+/g, "\n")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{2,}/g, "\n")
		.trim();

	// If only punctuation/symbols remain, return empty
	if (!/[\p{L}\p{N}]/u.test(text)) return "";

	return text;
}

/** Extract all visible assistant speech text from a LearnHarness view message. */
export function extractAssistantSpeechText(message: LhViewMessage): string {
	if (message.role !== "assistant") return "";
	let total = "";
	for (const part of message.parts) {
		if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
			total += (total ? "\n\n" : "") + part.text;
		} else if (part.type === "tool-send_to_user" && part.input && typeof part.input === "object") {
			const inp = part.input as Record<string, unknown>;
			const body = typeof inp.text === "string" ? inp.text : typeof inp.message === "string" ? inp.message : "";
			if (body.trim()) {
				total += (total ? "\n\n" : "") + body;
			}
		}
	}
	return total;
}

/**
 * Find the safe prefix length of `raw` that does not cut inside an unclosed
 * fenced code block, display math block, inline code span, inline math, or link.
 */
function findSafeMarkdownLimit(raw: string): number {
	let inFence: string | null = null;
	let fenceStart = -1;
	let inDisplayMath = false;
	let displayMathStart = -1;
	let inInlineCode = false;
	let inlineCodeStart = -1;
	let inInlineMath = false;
	let inlineMathStart = -1;

	let i = 0;
	while (i < raw.length) {
		const atLineStart = i === 0 || raw[i - 1] === "\n";

		// Check fenced code block open/close at line start (allowing leading spaces)
		if (!inDisplayMath && !inInlineCode && !inInlineMath && atLineStart) {
			let j = i;
			while (j < raw.length && (raw[j] === " " || raw[j] === "\t")) j++;
			const ch = raw[j];
			if (ch === "`" || ch === "~") {
				let k = j;
				while (k < raw.length && raw[k] === ch) k++;
				const runLen = k - j;
				if (runLen >= 3) {
					const marker = ch.repeat(runLen);
					if (inFence === null) {
						inFence = marker;
						fenceStart = i;
					} else if (ch === inFence[0] && runLen >= inFence.length) {
						// Closing fence: consume to end of line
						const nl = raw.indexOf("\n", k);
						inFence = null;
						fenceStart = -1;
						i = nl === -1 ? raw.length : nl + 1;
						continue;
					}
					const nl = raw.indexOf("\n", k);
					i = nl === -1 ? raw.length : nl + 1;
					continue;
				}
			}
		}

		if (inFence !== null) {
			const nl = raw.indexOf("\n", i);
			i = nl === -1 ? raw.length : nl + 1;
			continue;
		}

		// Display math $$
		if (!inInlineCode && !inInlineMath && raw[i] === "$" && raw[i + 1] === "$" && raw[i - 1] !== "\\") {
			if (!inDisplayMath) {
				inDisplayMath = true;
				displayMathStart = i;
			} else {
				inDisplayMath = false;
				displayMathStart = -1;
			}
			i += 2;
			continue;
		}
		if (inDisplayMath) {
			i += 1;
			continue;
		}

		// Inline code `
		if (!inInlineMath && raw[i] === "`") {
			if (!inInlineCode) {
				inInlineCode = true;
				inlineCodeStart = i;
			} else {
				inInlineCode = false;
				inlineCodeStart = -1;
			}
			i += 1;
			continue;
		}
		if (inInlineCode) {
			if (raw[i] === "\n") {
				// Inline code doesn't span paragraphs; reset if newline
				inInlineCode = false;
				inlineCodeStart = -1;
			}
			i += 1;
			continue;
		}

		// Inline math $...$
		if (raw[i] === "$" && raw[i - 1] !== "\\" && raw[i + 1] !== "$") {
			if (!inInlineMath) {
				// Only treat as math opener if not followed by space
				if (raw[i + 1] && raw[i + 1] !== " " && raw[i + 1] !== "\n") {
					inInlineMath = true;
					inlineMathStart = i;
				}
			} else {
				inInlineMath = false;
				inlineMathStart = -1;
			}
			i += 1;
			continue;
		}
		if (inInlineMath && raw[i] === "\n") {
			inInlineMath = false;
			inlineMathStart = -1;
		}

		i += 1;
	}

	if (inFence !== null) return fenceStart;
	if (inDisplayMath) return displayMathStart;
	if (inInlineCode) return inlineCodeStart;
	if (inInlineMath) return inlineMathStart;

	// Also avoid splitting inside an incomplete markdown link `[text](http...` at the very tail
	const openLinkIdx = raw.lastIndexOf("[");
	if (openLinkIdx !== -1 && raw.length - openLinkIdx < 160) {
		const tail = raw.slice(openLinkIdx);
		if (!tail.includes("\n") && !/\[[^\]]*\]\([^)]*\)/.test(tail)) {
			return openLinkIdx;
		}
	}

	return raw.length;
}

const STRONG_BREAK_RE = /[。！？!?；;\n]/;
const WEAK_BREAK_RE = /[，,、：:]/;

/** Split a clean spoken string into chunks <= maxChunkChars on natural boundaries. */
export function splitSpokenText(text: string, maxChunkChars = 120): string[] {
	const cleaned = text.trim();
	if (!cleaned) return [];
	if (cleaned.length <= maxChunkChars) return [cleaned];

	const out: string[] = [];
	let rest = cleaned;
	while (rest.length > maxChunkChars) {
		const window = rest.slice(0, maxChunkChars);
		let cut = -1;

		// Prefer strong punctuation
		for (let i = window.length - 1; i >= Math.floor(maxChunkChars * 0.35); i--) {
			if (STRONG_BREAK_RE.test(window[i]!)) {
				cut = i + 1;
				break;
			}
		}
		// Fallback to weak punctuation
		if (cut === -1) {
			for (let i = window.length - 1; i >= Math.floor(maxChunkChars * 0.35); i--) {
				if (WEAK_BREAK_RE.test(window[i]!)) {
					cut = i + 1;
					break;
				}
			}
		}
		// Fallback to whitespace
		if (cut === -1) {
			const sp = window.lastIndexOf(" ");
			if (sp >= Math.floor(maxChunkChars * 0.4)) cut = sp + 1;
		}
		// Hard cut
		if (cut === -1) cut = maxChunkChars;

		const piece = rest.slice(0, cut).trim();
		if (piece) out.push(piece);
		rest = rest.slice(cut).trim();
	}
	if (rest) out.push(rest);
	return out;
}

/**
 * Incremental streaming sentence chunker.
 *
 * Feed growing full assistant markdown via `push(fullText)`. Returns newly
 * completed, sanitized speech chunks ready for TTS synthesis. Calling `push`
 * repeatedly with identical text or minor prefix adjustments is idempotent and
 * never re-emits already-spoken prefixes.
 */
export class StreamingSpeechChunker {
	private consumedOffset = 0;
	private lastFullText = "";
	private lockedLocale: "zh" | "en" | null = null;
	private readonly skipCodeAndMath: boolean;
	private readonly localeOpt: "auto" | "zh" | "en";
	private readonly minStrongChars: number;
	private readonly minWeakChars: number;
	private readonly maxChunkChars: number;

	constructor(options: StreamingChunkerOptions = {}) {
		this.skipCodeAndMath = options.skipCodeAndMath ?? false;
		this.localeOpt = options.locale ?? "auto";
		this.minStrongChars = options.minStrongChars ?? 4;
		this.minWeakChars = options.minWeakChars ?? 32;
		this.maxChunkChars = options.maxChunkChars ?? 120;
	}

	reset(): void {
		this.consumedOffset = 0;
		this.lastFullText = "";
		this.lockedLocale = null;
	}

	/** Current raw character cursor already emitted. */
	get cursor(): number {
		return this.consumedOffset;
	}

	private resolveLocale(sample: string): "zh" | "en" {
		if (this.localeOpt !== "auto") return this.localeOpt;
		if (!this.lockedLocale) {
			const clean = sample.replace(/```[\s\S]*?```/g, " ").trim();
			if (clean.length >= 4) {
				this.lockedLocale = detectSpeechLocale(clean);
			}
		}
		return this.lockedLocale ?? detectSpeechLocale(sample);
	}

	/**
	 * Feed the latest accumulated markdown text for the active assistant turn.
	 * Returns zero or more sanitized chunks ready to speak now.
	 */
	push(fullText: string): string[] {
		if (!fullText) return [];

		// Guard against minor prefix edits during streaming while staying idempotent
		if (fullText.length < this.consumedOffset) {
			this.consumedOffset = fullText.length;
			this.lastFullText = fullText;
			return [];
		}
		if (fullText === this.lastFullText) return [];
		this.lastFullText = fullText;

		const locale = this.resolveLocale(fullText);
		const emitted: string[] = [];

		while (this.consumedOffset < fullText.length) {
			const tail = fullText.slice(this.consumedOffset);
			const safeLimit = findSafeMarkdownLimit(tail);
			if (safeLimit <= 0) break;

			const safeSlice = tail.slice(0, safeLimit);
			const cut = this.findNextRawCut(safeSlice, locale);
			if (cut <= 0) break;

			const rawSegment = safeSlice.slice(0, cut);
			this.consumedOffset += cut;

			const sanitized = sanitizeTextForSpeech(rawSegment, {
				skipCodeAndMath: this.skipCodeAndMath,
				locale,
			});
			if (sanitized) {
				for (const piece of splitSpokenText(sanitized, this.maxChunkChars)) {
					emitted.push(piece);
				}
			}
		}

		return emitted;
	}

	/** Flush any remaining un-emitted tail when the stream finishes. */
	flush(): string[] {
		if (this.consumedOffset >= this.lastFullText.length) return [];
		const tail = this.lastFullText.slice(this.consumedOffset);
		this.consumedOffset = this.lastFullText.length;

		const locale = this.resolveLocale(this.lastFullText);
		const sanitized = sanitizeTextForSpeech(tail, {
			skipCodeAndMath: this.skipCodeAndMath,
			locale,
		});
		if (!sanitized) return [];
		return splitSpokenText(sanitized, this.maxChunkChars);
	}

	private findNextRawCut(safeSlice: string, locale: "zh" | "en"): number {
		let inFence: string | null = null;
		let inDisplayMath = false;
		let inInlineCode = false;
		let inInlineMath = false;
		let inBracketDepth = 0;

		for (let i = 0; i < safeSlice.length; i++) {
			const ch = safeSlice[i]!;
			const atLineStart = i === 0 || safeSlice[i - 1] === "\n";

			// Track fenced code blocks so we never cut inside them, and emit cleanly right after they close
			if (!inDisplayMath && !inInlineCode && !inInlineMath && atLineStart) {
				let j = i;
				while (j < safeSlice.length && (safeSlice[j] === " " || safeSlice[j] === "\t")) j++;
				const fc = safeSlice[j];
				if (fc === "`" || fc === "~") {
					let k = j;
					while (k < safeSlice.length && safeSlice[k] === fc) k++;
					if (k - j >= 3) {
						const nl = safeSlice.indexOf("\n", k);
						const endOfLine = nl === -1 ? safeSlice.length : nl + 1;
						if (inFence === null) {
							inFence = fc.repeat(k - j);
						} else if (fc === inFence[0] && k - j >= inFence.length) {
							inFence = null;
							// Closing fence is a clean boundary
							return endOfLine;
						}
						i = endOfLine - 1;
						continue;
					}
				}
			}
			if (inFence !== null) continue;

			// Track display math $$...$$
			if (!inInlineCode && !inInlineMath && ch === "$" && safeSlice[i + 1] === "$" && safeSlice[i - 1] !== "\\") {
				if (!inDisplayMath) {
					inDisplayMath = true;
				} else {
					inDisplayMath = false;
					return i + 2;
				}
				i += 1;
				continue;
			}
			if (inDisplayMath) continue;

			// Track inline code
			if (!inInlineMath && ch === "`") {
				inInlineCode = !inInlineCode;
				continue;
			}
			if (inInlineCode) continue;

			// Track inline math
			if (ch === "$" && safeSlice[i - 1] !== "\\" && safeSlice[i + 1] !== "$") {
				inInlineMath = !inInlineMath;
				continue;
			}
			if (inInlineMath) continue;

			// Avoid splitting inside `[label](url)`
			if (ch === "[") {
				inBracketDepth += 1;
				continue;
			}
			if (ch === "]" && inBracketDepth > 0) {
				inBracketDepth -= 1;
				if (safeSlice[i + 1] === "(") {
					const closeParen = safeSlice.indexOf(")", i + 2);
					if (closeParen !== -1) {
						i = closeParen;
					}
				}
				continue;
			}
			if (inBracketDepth > 0) continue;

			// Check punctuation boundaries outside protected spans
			const isStrong =
				STRONG_BREAK_RE.test(ch) ||
				// English period only when followed by whitespace/newline/quote (not decimals like 3.14 or e.g.)
				(ch === "." &&
					(i + 1 === safeSlice.length || /[\s"'”’)\]]/.test(safeSlice[i + 1]!)) &&
					!(i > 0 && /\d/.test(safeSlice[i - 1]!) && i + 1 < safeSlice.length && /\d/.test(safeSlice[i + 1]!)));

			if (isStrong) {
				// Consume trailing closing quotes/parens and consecutive punctuation
				let end = i + 1;
				while (end < safeSlice.length && /[。！？!?.」』”’"')\]\n]/.test(safeSlice[end]!)) {
					end++;
				}
				const candidate = sanitizeTextForSpeech(safeSlice.slice(0, end), {
					skipCodeAndMath: this.skipCodeAndMath,
					locale,
				});
				if (candidate.length >= this.minStrongChars) {
					return end;
				}
				// Even if tiny (e.g. blank lines), advance if it's purely non-speakable whitespace/rules
				if (candidate.length === 0 && ch === "\n") {
					return end;
				}
				continue;
			}

			if (WEAK_BREAK_RE.test(ch)) {
				const end = i + 1;
				const candidate = sanitizeTextForSpeech(safeSlice.slice(0, end), {
					skipCodeAndMath: this.skipCodeAndMath,
					locale,
				});
				if (candidate.length >= this.minWeakChars) {
					return end;
				}
				continue;
			}

			// Hard cap fallback: if raw slice already produces >= maxChunkChars sanitized text
			if (i >= this.maxChunkChars) {
				const candidate = sanitizeTextForSpeech(safeSlice.slice(0, i + 1), {
					skipCodeAndMath: this.skipCodeAndMath,
					locale,
				});
				if (candidate.length >= this.maxChunkChars) {
					// Backtrack to nearest space if English
					if (ch === " ") return i + 1;
					const lastSp = safeSlice.lastIndexOf(" ", i);
					if (lastSp >= Math.floor(i * 0.6)) return lastSp + 1;
					return i + 1;
				}
			}
		}

		return 0;
	}
}
