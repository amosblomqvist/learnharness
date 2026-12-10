import type { Element, ElementContent, Root, Text } from "hast";
import type { PluginInlineDecorator, PluginInlineDecoratorScope } from "@/src/core";
import { NOBREAK_CLASS } from "./md-nobreak";

export const INLINE_DECORATOR_CLASS = "lh-plugin-inline-decorator";
export const MAX_INLINE_DECORATIONS_PER_NODE = 200;
const MAX_DECORATOR_KEY_LENGTH = 256;
const TRANSPARENT_COLOR_STYLE_RE = /(?:^|;)\s*color\s*:\s*transparent(?:\s*!important)?\s*(?:;|$)/i;
// Mirrors ALERT_MARKER_RE in md-blocks.tsx so decorators never split GFM callout markers.
const GFM_ALERT_MARKER_RE = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;

/** Detect inline `color: transparent` (e.g. KaTeX `\vphantom` / mhchem struts) without
 * matching `background-color: transparent` or `border-color: transparent`. */
export function isTransparentInlineStyle(style: string | null | undefined): boolean {
	return typeof style === "string" && TRANSPARENT_COLOR_STYLE_RE.test(style);
}

/** Normalize KaTeX-emitted invisible zero-width spaces and non-breaking spaces. */
export function cleanKatexText(value: string): string {
	return value.replace(/\u200b/g, "").replace(/\u00a0/g, " ");
}

export const INLINE_DECORATOR_SCOPES: readonly PluginInlineDecoratorScope[] = Object.freeze([
	"teaching:settled",
	"teaching:prompt",
	"practice:settled",
	"practice:prompt",
]);

export const DEFAULT_INLINE_DECORATOR_SCOPES: readonly PluginInlineDecoratorScope[] = Object.freeze([
	"teaching:settled",
	"practice:settled",
]);

export function isInlineDecoratorScope(value: unknown): value is PluginInlineDecoratorScope {
	return (
		value === "teaching:settled" ||
		value === "teaching:prompt" ||
		value === "practice:settled" ||
		value === "practice:prompt"
	);
}

export interface InlineDecoratorEntry {
	readonly qualifiedId: string;
	readonly pluginId: string;
	readonly decorator: PluginInlineDecorator;
	readonly scopes: readonly PluginInlineDecoratorScope[];
	reportError(error: unknown): void;
}

export interface InlineDecoratorSource {
	getDecorators(scope: PluginInlineDecoratorScope): readonly InlineDecoratorEntry[];
}

let activeSource: InlineDecoratorSource | null = null;
let activeSourceVersion = 0;
const activeSourceListeners = new Set<() => void>();

function notifyActiveSourceListeners() {
	activeSourceVersion++;
	for (const listener of [...activeSourceListeners]) listener();
}

/** Bind the active inline decorator reader (owned by PluginsProvider; exported for tests). */
export function setActiveInlineDecoratorSource(source: InlineDecoratorSource | null): () => void {
	activeSource = source;
	notifyActiveSourceListeners();
	return () => {
		if (activeSource === source) {
			activeSource = null;
			notifyActiveSourceListeners();
		}
	};
}

export function getActiveInlineDecoratorSource(): InlineDecoratorSource | null {
	return activeSource;
}

export function subscribeActiveInlineDecoratorSource(listener: () => void): () => void {
	activeSourceListeners.add(listener);
	return () => {
		activeSourceListeners.delete(listener);
	};
}

export function getActiveInlineDecoratorSourceVersion(): number {
	return activeSourceVersion;
}

const SKIPPED_TAGS = new Set([
	"pre",
	"code",
	"a",
	"button",
	"kbd",
	"math",
	"svg",
	"script",
	"style",
	"textarea",
	"input",
	"select",
]);

function classListOf(node: Element): string[] {
	const raw: unknown = node.properties?.className;
	if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string");
	if (typeof raw === "string") return raw.trim().split(/\s+/).filter(Boolean);
	return [];
}

function hasDecoratorAttr(node: Element): boolean {
	const props = node.properties;
	return Boolean(props && (props.dataPluginDecorator !== undefined || props["data-plugin-decorator"] !== undefined));
}

function isInlineKatexElement(node: Element): boolean {
	if (node.tagName.toLowerCase() !== "span" || hasDecoratorAttr(node)) return false;
	const classes = classListOf(node);
	return classes.includes("katex") && !classes.includes("katex-display") && !classes.includes("katex-error");
}

function extractKatexTextFromHast(node: Element): string {
	let raw = "";
	const collect = (parent: Element) => {
		for (const child of parent.children) {
			if (child.type === "text") {
				raw += child.value;
			} else if (child.type === "element") {
				if (classListOf(child).includes("katex-mathml")) continue;
				const style = typeof child.properties?.style === "string" ? child.properties.style : undefined;
				if (isTransparentInlineStyle(style)) continue;
				collect(child);
			}
		}
	};
	collect(node);
	return cleanKatexText(raw);
}

function shouldSkipElement(node: Element): boolean {
	if (SKIPPED_TAGS.has(node.tagName.toLowerCase())) return true;
	if (hasDecoratorAttr(node)) return true;
	for (const cls of classListOf(node)) {
		if (
			cls === NOBREAK_CLASS ||
			cls === "katex" ||
			cls.startsWith("katex-") ||
			cls === "math" ||
			cls.startsWith("math-")
		) {
			return true;
		}
	}
	return false;
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

function splitsSurrogatePair(text: string, start: number, end: number): boolean {
	if (start > 0 && isLowSurrogate(text.charCodeAt(start)) && isHighSurrogate(text.charCodeAt(start - 1))) {
		return true;
	}
	if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
		return true;
	}
	return false;
}

interface CandidateRange {
	start: number;
	end: number;
	key: string;
	qualifiedId: string;
	regIndex: number;
}

type RunSegment =
	| { kind: "text"; node: Text; start: number; end: number }
	| { kind: "katex"; node: Element; start: number; end: number };

function decorateRun(
	text: string,
	segments: readonly RunSegment[],
	scope: PluginInlineDecoratorScope,
	decorators: readonly InlineDecoratorEntry[],
	protectedPrefixLength = 0,
): ElementContent[] | null {
	if (!text || segments.length === 0 || decorators.length === 0 || protectedPrefixLength >= text.length) return null;

	const katexSegments = segments.filter((seg) => seg.kind === "katex");
	const candidates: CandidateRange[] = [];
	const context = Object.freeze({ scope });

	for (let regIndex = 0; regIndex < decorators.length; regIndex++) {
		const entry = decorators[regIndex]!;
		let ranges: unknown;
		try {
			ranges = entry.decorator.match(text, context);
		} catch (error) {
			entry.reportError(error);
			continue;
		}
		if (!Array.isArray(ranges) || ranges.length === 0) continue;

		let acceptedForEntry = 0;
		for (const raw of ranges) {
			if (acceptedForEntry >= MAX_INLINE_DECORATIONS_PER_NODE) break;
			if (!raw || typeof raw !== "object") continue;
			const { start, end, key } = raw as { start?: unknown; end?: unknown; key?: unknown };
			if (
				typeof start !== "number" ||
				typeof end !== "number" ||
				!Number.isSafeInteger(start) ||
				!Number.isSafeInteger(end) ||
				start < protectedPrefixLength ||
				end <= start ||
				end > text.length
			) {
				continue;
			}
			if (
				typeof key !== "string" ||
				key.length === 0 ||
				key.length > MAX_DECORATOR_KEY_LENGTH ||
				key.includes("\0")
			) {
				continue;
			}
			if (splitsSurrogatePair(text, start, end)) continue;
			if (
				katexSegments.length > 0 &&
				katexSegments.some(
					(seg) => (start > seg.start && start < seg.end) || (end > seg.start && end < seg.end),
				)
			) {
				continue;
			}

			candidates.push({
				start,
				end,
				key,
				qualifiedId: entry.qualifiedId,
				regIndex,
			});
			acceptedForEntry++;
		}
	}

	if (candidates.length === 0) return null;

	candidates.sort(
		(a, b) =>
			a.start - b.start ||
			(b.end - b.start) - (a.end - a.start) ||
			a.regIndex - b.regIndex,
	);

	const accepted: CandidateRange[] = [];
	let cursor = 0;
	for (const candidate of candidates) {
		if (accepted.length >= MAX_INLINE_DECORATIONS_PER_NODE) break;
		if (candidate.start < cursor) continue;
		accepted.push(candidate);
		cursor = candidate.end;
	}

	if (accepted.length === 0) return null;

	let segCursor = 0;
	const sliceRun = (from: number, to: number): ElementContent[] => {
		const pieces: ElementContent[] = [];
		while (segCursor < segments.length && segments[segCursor]!.end <= from) {
			segCursor++;
		}
		let j = segCursor;
		while (j < segments.length && segments[j]!.start < to) {
			const seg = segments[j]!;
			if (seg.kind === "text") {
				const sliceStart = Math.max(0, from - seg.start);
				const sliceEnd = Math.min(seg.node.value.length, to - seg.start);
				if (sliceEnd > sliceStart) {
					pieces.push({ type: "text", value: seg.node.value.slice(sliceStart, sliceEnd) });
				}
			} else {
				pieces.push(seg.node);
			}
			j++;
		}
		if (j > segCursor) segCursor = j - 1;
		return pieces;
	};

	const out: ElementContent[] = [];
	let pos = 0;
	for (const range of accepted) {
		if (range.start > pos) {
			for (const piece of sliceRun(pos, range.start)) out.push(piece);
		}
		out.push({
			type: "element",
			tagName: "span",
			properties: {
				className: [INLINE_DECORATOR_CLASS],
				dataPluginDecorator: range.qualifiedId,
				dataDecoratorKey: range.key,
				dataDecoratorScope: scope,
				tabIndex: 0,
			},
			children: sliceRun(range.start, range.end),
		});
		pos = range.end;
	}
	if (pos < text.length) {
		for (const piece of sliceRun(pos, text.length)) out.push(piece);
	}
	return out;
}

function firstSignificantAlertParagraph(node: Root | Element): Element | null {
	if (node.type !== "element" || node.tagName.toLowerCase() !== "blockquote") return null;
	for (const child of node.children) {
		if (child.type === "comment") continue;
		if (child.type === "text") {
			if (child.value.trim() === "") continue;
			return null;
		}
		if (child.type === "element") {
			return child.tagName.toLowerCase() === "p" ? child : null;
		}
	}
	return null;
}

/** Pure HAST walker used by both the rehype plugin and unit tests. */
export function applyInlineDecoratorsToTree(
	tree: Root | Element,
	scope: PluginInlineDecoratorScope,
	decorators: readonly InlineDecoratorEntry[],
): void {
	if (decorators.length === 0) return;

	const walk = (node: Root | Element, protectAlertMarker = false) => {
		if (node.type === "element" && shouldSkipElement(node)) return;
		const children = node.children as ElementContent[];
		const alertParagraph = firstSignificantAlertParagraph(node);
		let checkAlertMarker = protectAlertMarker;
		let changed = false;
		const nextChildren: ElementContent[] = [];
		let runText = "";
		let runSegments: RunSegment[] = [];
		let rawNodes: ElementContent[] = [];

		const flushRun = () => {
			if (rawNodes.length === 0) return;
			let protectedPrefixLength = 0;
			if (checkAlertMarker && runSegments.length > 0) {
				const firstSignificant = runSegments.find(
					(seg) => seg.kind !== "text" || seg.node.value.trim() !== "",
				);
				if (firstSignificant) {
					checkAlertMarker = false;
					if (firstSignificant.kind === "text") {
						const match = GFM_ALERT_MARKER_RE.exec(firstSignificant.node.value);
						if (match) protectedPrefixLength = firstSignificant.start + match[0].length;
					}
				}
			}
			const replaced =
				runSegments.length > 0 && protectedPrefixLength < runText.length
					? decorateRun(runText, runSegments, scope, decorators, protectedPrefixLength)
					: null;
			if (replaced) {
				changed = true;
				for (const piece of replaced) nextChildren.push(piece);
			} else {
				for (const raw of rawNodes) nextChildren.push(raw);
			}
			runText = "";
			runSegments = [];
			rawNodes = [];
		};

		for (const child of children) {
			if (child.type === "text") {
				rawNodes.push(child);
				if (child.value.length > 0) {
					const start = runText.length;
					runText += child.value;
					runSegments.push({ kind: "text", node: child, start, end: runText.length });
				}
			} else if (child.type === "element" && isInlineKatexElement(child)) {
				const visible = extractKatexTextFromHast(child);
				if (visible.length > 0) {
					rawNodes.push(child);
					const start = runText.length;
					runText += visible;
					runSegments.push({ kind: "katex", node: child, start, end: runText.length });
				} else {
					flushRun();
					checkAlertMarker = false;
					nextChildren.push(child);
				}
			} else {
				flushRun();
				if (child.type === "element") {
					checkAlertMarker = false;
					walk(child, child === alertParagraph);
				}
				nextChildren.push(child);
			}
		}
		flushRun();

		if (changed) {
			node.children = nextChildren;
		}
	};

	walk(tree);
}

/** Named unified/rehype attacher keyed by fixed `{ scope }` options in Streamdown's ProcessorCache (<= 4 entries). */
export function rehypePluginInlineDecorators(options?: { scope?: PluginInlineDecoratorScope }) {
	const scope = options?.scope;
	return (tree: Root) => {
		if (!scope || !isInlineDecoratorScope(scope)) return;
		const source = activeSource;
		if (!source) return;
		const decorators = source.getDecorators(scope);
		if (!decorators.length) return;
		applyInlineDecoratorsToTree(tree, scope, decorators);
	};
}
