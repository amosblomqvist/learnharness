import { currentSelectionSource, SOURCE_ATTRIBUTE, type CapturedSelection } from "./selection-text";

// Keep the optional representation cheap. Larger selections still use the
// existing quote, including the host's whole-block projection.
const MAX_RICH_LENGTH = 16_000;
const NON_PROSE = '[hidden], [inert], [aria-hidden=true], [data-streamdown="code-block-header"]';
const MARKS: Readonly<Record<string, string>> = { B: "**", STRONG: "**", I: "*", EM: "*", DEL: "~~", S: "~~", CODE: "\x60" };

function prose(text: string): string {
	return text.replace(/[\\\x60*_[\]<>~#$&|]/g, "\\$&");
}

function delimited(marker: string, value: string): string {
	if (marker === "\x60") {
		if (!value.trim() || /[\r\n]/.test(value)) return prose(value);
		const fence = "\x60".repeat(Math.max(0, ...(value.match(/\x60+/g) ?? []).map(run => run.length)) + 1);
		const pad = /^\x60|\x60$/.test(value) || /^ .* $/.test(value) ? " " : "";
		return fence + pad + value + pad + fence;
	}
	const parts = /^(\s*)([\s\S]*?\S)(\s*)$/.exec(value);
	return parts ? parts[1] + marker + parts[2] + marker + parts[3] : value;
}

function codeFence(code: string, element: Element): string {
	const language = element.parentElement?.parentElement?.getAttribute("data-language") ?? "";
	// Keep the ordinary language, not fence metadata, URLs or custom attrs.
	const info = /^[a-z0-9][a-z0-9_+#.-]{0,31}$/i.test(language) && !/^mermaid$/i.test(language) ? language : "";
	const fence = "\x60".repeat(Math.max(2, ...(code.match(/^ {0,3}\x60+/gm) ?? []).map(run => run.trimStart().length)) + 1);
	return fence + info + "\n" + code + (code.endsWith("\n") ? "" : "\n") + fence;
}

/** Only recover marks attached to the exact selected text chunks. This is
 * not a DOM/HTML converter: it doesn't reconstruct headings, lists, links,
 * images or custom widgets. The host's existing atomic Markdown is kept. */
export function formatSelectionMarkdown(capture: CapturedSelection): string | null | undefined {
	const source = currentSelectionSource(capture);
	if (!source) return source;
	const rich = capture.selector.text.length <= MAX_RICH_LENGTH;
	const viewport = capture.transcript!;
	const view = viewport.ownerDocument.defaultView;
	const visibility = new WeakMap<Element, boolean>();
	function visible(element: Element): boolean {
		const previous = visibility.get(element);
		if (previous !== undefined) return previous;
		const style = view?.getComputedStyle(element);
		const allowed = !element.matches(NON_PROSE) && style?.display !== "none" && style?.visibility !== "hidden" &&
			style?.visibility !== "collapse" && style?.contentVisibility !== "hidden" && style?.userSelect !== "none" &&
			style?.opacity !== "0" && (element === viewport || (element.parentElement !== null && visible(element.parentElement)));
		visibility.set(element, allowed);
		return allowed;
	}
	const output: string[] = [];
	type Inline = { element: Element; marker: string; value: string };
	const stack: Inline[] = [];
	let changed = false;
	let offset = source.from;
	let block: { element: Element; line?: Node; code: string } | undefined;
	const add = (value: string) => {
		const inner = stack.at(-1);
		if (inner) inner.value += value;
		else output.push(value);
	};
	function closeInline(depth = 0) {
		while (stack.length > depth) {
			const last = stack.pop()!;
			add(delimited(last.marker, last.value));
		}
	}
	function closeBlock() {
		if (!block) return;
		output.push(codeFence(block.code, block.element));
		block = undefined;
	}

	for (const chunk of source.chunks) {
		const from = Math.max(source.from, chunk.start), to = Math.min(source.to, chunk.end);
		if (from >= to) continue;
		if (from > offset) {
			closeBlock();
			closeInline();
			output.push(source.text.slice(offset, from));
		}
		offset = to;
		const element = chunk.node.nodeType === 1 ? chunk.node as Element : chunk.node.parentElement;
		if (!element || !visible(element) ||
			element.closest("[" + SOURCE_ATTRIBUTE + "]")?.getAttribute(SOURCE_ATTRIBUTE) !== capture.messageId) {
			changed = true; // Never fall back to a quote containing CSS-hidden text.
			continue;
		}
		const value = source.text.slice(from, to);
		if (chunk.atomic) {
			closeBlock();
			closeInline();
			output.push(value);
			continue;
		}

		const code = rich ? element.closest("pre > code") : null;
		if (code) {
			closeInline();
			if (block?.element !== code) {
				closeBlock();
				block = { element: code, code: "" };
			}
			let line: Node | undefined;
			if (code.parentElement?.parentElement?.matches('[data-streamdown="code-block-body"]') && chunk.node.parentNode !== code) {
				// Highlighted and plain Streamdown blocks render one span per
				// line, without newline text between adjacent nonempty spans.
				line = chunk.node;
				while (line.parentNode && line.parentNode !== code) line = line.parentNode;
				if (block.line && block.line !== line) block.code += "\n";
				block.line = line;
			}
			const blankLineMarker = line && chunk.node.parentNode === line && chunk.end - chunk.start === 1 && value === "\n";
			if (!blankLineMarker) block.code += value;
			changed = true;
			continue;
		}
		closeBlock();

		const marks: Element[] = [];
		for (let ancestor: Element | null = rich ? element : null;
			ancestor && !ancestor.hasAttribute(SOURCE_ATTRIBUTE); ancestor = ancestor.parentElement) {
			if (Object.hasOwn(MARKS, ancestor.tagName)) marks.unshift(ancestor);
		}
		let common = 0;
		while (common < stack.length && stack[common]!.element === marks[common]) common++;
		closeInline(common);
		for (const mark of marks.slice(common)) stack.push({ element: mark, marker: MARKS[mark.tagName]!, value: "" });
		changed ||= marks.length > 0;
		add(stack.at(-1)?.marker === "\x60" || !rich ? value : prose(value));
	}
	closeBlock();
	closeInline();
	if (!changed) return undefined;
	const markdown = output.join("");
	return markdown.trim() ? markdown : null;
}
