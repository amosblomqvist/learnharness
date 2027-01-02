import { findSessionTextMatches } from "@/src/core";

/** Only marked session surfaces enter Find. Offscreen scroller content counts;
 * hidden/unmounted sections do not. Never walk embedded documents or drafts.
 * Do NOT exclude aria-hidden globally: KaTeX's VISIBLE HTML uses it too. */
const EXCLUDED = [
	"script", "style", "noscript", "textarea", "input", "select", "iframe", "canvas", '[contenteditable="true"]',
	"title", "defs", "metadata", "desc", ".katex-mathml", ".sr-only", "[hidden]",
	"[data-session-find-exclude]", "[data-lh-menu]", '[role="menu"]', '[role="dialog"]', '[role="tooltip"]',
].join(",");

interface TextPoint { node: Text; offset: number }
interface DisplaySpan {
	from: number;
	to: number;
	start: TextPoint;
	/** Only collapsed whitespace needs a different end node or length. */
	spaceEnd?: TextPoint;
}
interface DisplayRun { text: string; spans: DisplaySpan[] }
interface IndexedUnit { runs: DisplayRun[]; query?: string; ranges?: Range[] }

const ROOT = "[data-session-find-root]";
const TRANSCRIPT = "[data-session-find-transcript]";
const GROUP = "[data-session-find-group]";
const YIELD_EVERY = 64;

const BLOCK_DISPLAYS = new Set(["block", "flex", "grid", "list-item", "table", "table-row", "table-cell", "table-caption", "flow-root"]);

function styleOf(element: Element): CSSStyleDeclaration | null {
	const view = element.ownerDocument.defaultView;
	// Test DOMs (linkedom) may ship no CSS OM — degrade to attribute-only
	// visibility checks; real browsers always implement it.
	return typeof view?.getComputedStyle === "function" ? view.getComputedStyle(element) : null;
}

function hidden(element: Element, style: CSSStyleDeclaration | null): boolean {
	return element.matches(EXCLUDED)
		|| !!style && (style.display === "none" || style.visibility === "hidden"
			|| style.visibility === "collapse" || style.opacity === "0" || style.contentVisibility === "hidden");
}

function isBlockBoundary(element: Element, style: CSSStyleDeclaration | null): boolean {
	// Safari's transcript fallback blockifies inline math's inner flow for
	// layout. It must not split prose in either the scan or its cache units.
	return !!style && BLOCK_DISPLAYS.has(style.display) && !element.matches(
		".lh-transcript-column :not(.katex-display) > .katex > .katex-html, .lh-transcript-column .lh-nobreak > .lh-nobreak-flow",
	);
}

function displayedRoot(root: Element): boolean {
	for (let element: Element | null = root; element; element = element.parentElement) {
		if (hidden(element, styleOf(element))) return false;
	}
	return true;
}

/** Map spans of normalized display text back to DOM points. A collapsed
 * whitespace span may start and end in different text nodes. */
function* displayRuns(root: Element): Generator<void, DisplayRun[]> {
	const runs: DisplayRun[] = [];
	let text = "";
	let spans: DisplaySpan[] = [];
	let visited = 0;
	const flush = () => {
		const last = spans.at(-1);
		if (last?.spaceEnd) {
			text = text.slice(0, -1);
			spans.pop();
		}
		if (text) runs.push({ text, spans });
		text = "";
		spans = [];
	};
	const append = (node: Text, start: number, end: number, space: boolean) => {
		if (start === end || space && !text) return;
		const last = spans.at(-1);
		if (space && last?.spaceEnd) {
			last.spaceEnd = { node, offset: end };
			return;
		}
		const from = text.length;
		text += space ? " " : node.data.slice(start, end);
		spans.push({
			from, to: text.length, start: { node, offset: start },
			...(space ? { spaceEnd: { node, offset: end } } : {}),
		});
	};
	const visit = function* (element: Element): Generator<void> {
		if (++visited % YIELD_EVERY === 0) yield;
		// Most excluded nodes (including KaTeX's MathML subtree) need no
		// style lookup. The same CSS visibility checks still apply elsewhere.
		if (element.matches(EXCLUDED)) return;
		const style = styleOf(element);
		if (hidden(element, style)) return;
		if (element.tagName === "BR") { flush(); return; }
		const block = isBlockBoundary(element, style);
		// Without a CSS OM (test DOMs), only pre-family tags keep literal whitespace.
		const whiteSpace = style?.whiteSpace ?? (element.matches("pre, listing, plaintext") ? "pre" : "normal");
		if (block) flush();
		for (const child of element.childNodes) {
			if (child.nodeType === 1) {
				yield* visit(child as Element);
			} else if (child.nodeType === 3) {
				const node = child as Text;
				if (["pre", "pre-wrap", "break-spaces"].includes(whiteSpace)) {
					append(node, 0, node.data.length, false);
					continue;
				}
				const preLine = whiteSpace === "pre-line";
				const chunks = preLine ? /[\r\n]|[\t\f ]+|[^\t\n\r\f ]+/g : /[\t\n\r\f ]+|[^\t\n\r\f ]+/g;
				for (const chunk of node.data.matchAll(chunks)) {
					if (preLine && /[\r\n]/.test(chunk[0])) { flush(); continue; }
					append(node, chunk.index, chunk.index + chunk[0].length, /^[\t\n\r\f ]/.test(chunk[0]));
				}
			}
		}
		if (block) flush();
	};
	yield* visit(root);
	flush();
	return runs;
}

function sourcePoint(spans: readonly DisplaySpan[], offset: number, end: boolean): TextPoint {
	let lo = 0;
	let hi = spans.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (spans[mid]!.to <= offset) lo = mid + 1;
		else hi = mid;
	}
	const span = spans[lo]!;
	if (end && span.spaceEnd) return span.spaceEnd;
	return { node: span.start.node, offset: span.start.offset + offset - span.from + Number(end) };
}

/** Minimal AbstractRange stand-in for DOMs without live Range support
 *  (linkedom in tests). Real browsers always take document.createRange. */
class StaticRangeLike {
	startContainer: Node = null as unknown as Node;
	startOffset = 0;
	endContainer: Node = null as unknown as Node;
	endOffset = 0;
	setStart(node: Node, offset: number): void { this.startContainer = node; this.startOffset = offset; }
	setEnd(node: Node, offset: number): void { this.endContainer = node; this.endOffset = offset; }
	get collapsed(): boolean { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
	toString(): string {
		const text = (node: Node) => (node.nodeType === 3 ? (node as Text).data : "");
		if (this.startContainer === this.endContainer) return text(this.startContainer).slice(this.startOffset, this.endOffset);
		// Cross-node: gather the document-order text between the boundaries.
		const texts: Text[] = [];
		const walk = (node: Node | null): void => {
			if (!node) return;
			if (node.nodeType === 3) texts.push(node as Text);
			for (const child of node.childNodes) walk(child);
		};
		walk(this.startContainer.ownerDocument);
		const start = texts.indexOf(this.startContainer as Text);
		const end = texts.indexOf(this.endContainer as Text);
		let out = text(this.startContainer).slice(this.startOffset);
		for (let i = start + 1; i < end && i >= 0; i++) out += texts[i]!.data;
		if (end >= 0) out += text(this.endContainer).slice(0, this.endOffset);
		return out;
	}
}

function searchUnits(scope: HTMLElement): Element[] {
	const roots = [
		...(scope.matches(ROOT) ? [scope] : []),
		...scope.querySelectorAll<HTMLElement>(ROOT),
	];
	const split = (root: Element): Element[] => {
		if (!root.matches(TRANSCRIPT) && !root.matches(GROUP)) return [root];
		if ([...root.childNodes].some((node) => node.nodeType === 3 && !!node.textContent?.trim())) return [root];
		const children: Element[] = [];
		for (const child of root.children) {
			const style = styleOf(child);
			if (hidden(child, style)) continue;
			// A flex group can be split only at actual block boundaries.
			if (!isBlockBoundary(child, style)) return [root];
			children.push(child);
		}
		return children.flatMap(split);
	};
	return roots.flatMap((root) => {
		// A nested marker must not double-count its text.
		if (roots.some((other) => other !== root && other.contains(root)) || !displayedRoot(root)) return [];
		return split(root);
	});
}

export function createSessionFindIndex(scope: HTMLElement) {
	let cache = new WeakMap<Element, IndexedUnit>();
	let revision = 0;
	function clear() { cache = new WeakMap(); revision++; }

	return {
		clear,
		invalidate(records: readonly MutationRecord[]): boolean {
			let changed = false;
			for (const record of records) {
				const target = record.target;
				const element = target.nodeType === 1 ? target as Element : target.parentElement;
				if (!element) continue;
				if (record.type === "attributes" && element.getAttribute(record.attributeName!) === record.oldValue) continue;
				const root = element.closest(ROOT);
				if (!root || !scope.contains(root)) {
					// Changes above a marked root can affect computed display
					// or inherited whitespace. Other scope content is irrelevant.
					if (element.querySelector(ROOT) || record.type === "childList" &&
						[...record.removedNodes].some((node) => node.nodeType === 1 && ((node as Element).matches(ROOT) || (node as Element).querySelector(ROOT)))) {
						clear();
						changed = true;
					}
					continue;
				}
				changed = true;
				for (let unit: Element | null = element; unit && scope.contains(unit); unit = unit.parentElement) cache.delete(unit);
				// Changing the root's own attributes can change every child;
				// prepending rows, by contrast, leaves existing units intact.
				if (record.type === "attributes" && (element === root || element.matches(GROUP))) clear();
			}
			if (changed) revision++;
			return changed;
		},
		*scan(query: string): Generator<void, Range[] | null> {
			if (!query) return [];
			const ranges: Range[] = [];
			const startedAt = revision;
			for (const element of searchUnits(scope)) {
				const unit: IndexedUnit = cache.get(element) ?? { runs: yield* displayRuns(element) };
				if (startedAt !== revision) return null;
				if (unit.query !== query || !unit.ranges) {
					const found: Range[] = [];
					for (const { text, spans } of unit.runs) {
						for (const match of findSessionTextMatches(text, query)) {
							const start = sourcePoint(spans, match.start, false);
							const end = sourcePoint(spans, match.end - 1, true);
							const native = scope.ownerDocument.createRange?.();
							const range = typeof native?.setStart === "function" ? native : (new StaticRangeLike() as unknown as Range);
							range.setStart(start.node, start.offset);
							range.setEnd(end.node, end.offset);
							found.push(range);
							if (found.length % YIELD_EVERY === 0) {
								yield;
								if (startedAt !== revision) return null;
							}
						}
					}
					unit.query = query;
					unit.ranges = found;
				}
				cache.set(element, unit);
				for (const range of unit.ranges) ranges.push(range);
				yield;
				if (startedAt !== revision) return null;
			}
			return ranges;
		},
	};
}

export function sessionFindRanges(scope: HTMLElement, query: string): Range[] {
	const scan = createSessionFindIndex(scope).scan(query);
	for (let step = scan.next(); ; step = scan.next()) if (step.done) return step.value ?? [];
}

/** Frozen boundary identity, rather than a mutable live Range, survives text
 * appends while Find is open. A re-render may replace nodes; then the caller
 * clamps the old index without pulling the reader to a different passage. */
export interface SessionRangeIdentity {
	start: Node; startOffset: number; end: Node; endOffset: number;
}
export function sessionRangeIdentity(range: Range): SessionRangeIdentity {
	return { start: range.startContainer, startOffset: range.startOffset, end: range.endContainer, endOffset: range.endOffset };
}
export function sameSessionRange(range: Range, identity: SessionRangeIdentity | null): boolean {
	return !!identity && range.startContainer === identity.start && range.startOffset === identity.startOffset
		&& range.endContainer === identity.end && range.endOffset === identity.endOffset;
}
