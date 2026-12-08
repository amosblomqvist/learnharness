import type { Element, ElementContent, Root, Text } from "hast";
import type { PluginInlineDecorator, PluginInlineDecoratorScope } from "@/src/core";
import { NOBREAK_CLASS } from "./md-nobreak";

export const INLINE_DECORATOR_CLASS = "lh-plugin-inline-decorator";
export const MAX_INLINE_DECORATIONS_PER_NODE = 200;
const MAX_DECORATOR_KEY_LENGTH = 256;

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

function shouldSkipElement(node: Element): boolean {
	if (SKIPPED_TAGS.has(node.tagName.toLowerCase())) return true;
	const props = node.properties;
	if (props && (props.dataPluginDecorator !== undefined || props["data-plugin-decorator"] !== undefined)) {
		return true;
	}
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

function decorateTextNode(
	node: Text,
	scope: PluginInlineDecoratorScope,
	decorators: readonly InlineDecoratorEntry[],
): ElementContent[] | null {
	const text = node.value;
	if (!text || decorators.length === 0) return null;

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
				start < 0 ||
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

	const out: ElementContent[] = [];
	let pos = 0;
	for (const range of accepted) {
		if (range.start > pos) {
			out.push({ type: "text", value: text.slice(pos, range.start) });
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
			children: [{ type: "text", value: text.slice(range.start, range.end) }],
		});
		pos = range.end;
	}
	if (pos < text.length) {
		out.push({ type: "text", value: text.slice(pos) });
	}
	return out;
}

/** Pure HAST walker used by both the rehype plugin and unit tests. */
export function applyInlineDecoratorsToTree(
	tree: Root | Element,
	scope: PluginInlineDecoratorScope,
	decorators: readonly InlineDecoratorEntry[],
): void {
	if (decorators.length === 0) return;

	const walk = (node: Root | Element) => {
		if (node.type === "element" && shouldSkipElement(node)) return;
		const children = node.children as ElementContent[];
		let changed = false;
		const nextChildren: ElementContent[] = [];

		for (const child of children) {
			if (child.type === "text") {
				const replaced = decorateTextNode(child, scope, decorators);
				if (replaced) {
					changed = true;
					for (const piece of replaced) nextChildren.push(piece);
				} else {
					nextChildren.push(child);
				}
			} else if (child.type === "element") {
				walk(child);
				nextChildren.push(child);
			} else {
				nextChildren.push(child);
			}
		}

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
