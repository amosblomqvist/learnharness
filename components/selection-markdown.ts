import TurndownService from "turndown";
import { excludesSelectionMarkdown, selectedContent, tableRows, type CapturedSelection } from "./selection-text";

const BLOCK_STRUCTURE = /^(P|DIV|SECTION|H[1-6]|UL|OL|LI|PRE|BR|HR|BLOCKQUOTE)$/;
const INLINE_STRUCTURE = /^(CODE|EM|I|STRONG|B|DEL|S)$/;

/** Retain formatting ancestors of the selected chunks, not their live DOM.
 * In particular, do not copy attributes like link destinations or titles. */
function selectedHtml(capture: CapturedSelection): HTMLElement | undefined {
	const content = selectedContent(capture);
	if (!content) return;
	const { sources, parts, expanded } = content;
	const doc = capture.viewport.ownerDocument;
	const roots = new Set(sources);
	const included = new Set<Node>();
	const byNode = new Map(parts.map(part => [part.node, part]));
	for (const part of parts) {
		for (let node: Node | null = part.node; node && !included.has(node); node = node.parentNode) {
			included.add(node);
			if (node.nodeType === 1 && roots.has(node as Element)) break;
		}
	}
	const clone = (node: Node, flattenCell = false): Node | null => {
		const part = byNode.get(node);
		if (part?.kind === "text") return doc.createTextNode(part.value);
		if (node.nodeType !== 1) return null;
		const element = node as Element;
		if (!included.has(node)) {
			// These breaks have no text chunk but may be inside the quote.
			if (!/^(BR|HR)$/.test(element.tagName) || !capture.range.intersectsNode(node) || excludesSelectionMarkdown(element)) return null;
			if (flattenCell) {
				if (element.tagName === "BR") return doc.createTextNode(" ");
				throw new Error("Block structure inside a table slice");
			}
			return doc.createElement(element.tagName.toLowerCase());
		}
		if (flattenCell && (BLOCK_STRUCTURE.test(element.tagName) || element.tagName === "TABLE" ||
			part?.kind === "markdown-block" || (part?.kind === "formula" && part.display) || element.matches(".katex-display"))) {
			throw new Error("Block structure inside a table slice");
		}
		if (part?.kind === "formula") {
			const formula = doc.createElement("span");
			formula.setAttribute("data-selection-tex", part.value);
			if (part.display) formula.setAttribute("data-selection-display", "");
			formula.textContent = "formula";
			return formula;
		}
		if (part?.kind === "markdown-block") {
			const block = doc.createElement("div");
			block.setAttribute("data-selection-markdown", part.value);
			block.textContent = "block";
			return block;
		}
		if (element.tagName === "TABLE") {
			const breaks = expanded.get(element);
			if (!breaks) throw new Error("No Markdown source for table");
			const slice = doc.createElement("div");
			let gap = "";
			for (const [index, row] of tableRows(element).entries()) {
				if (index && slice.firstChild) gap += "\n";
				for (const [column, cell] of row.entries()) {
					if (column && slice.firstChild) gap += " | ";
					if (!included.has(cell)) continue;
					if (gap) {
						const separator = doc.createElement("span");
						separator.setAttribute("data-selection-cell-gap", gap);
						separator.textContent = "separator";
						slice.append(separator);
					}
					slice.append(clone(cell, breaks === " ")!);
					gap = "";
				}
			}
			return slice;
		}
		const copy = doc.createElement(BLOCK_STRUCTURE.test(element.tagName) || INLINE_STRUCTURE.test(element.tagName) ? element.tagName.toLowerCase() : "span");
		let beforeFirstItem = 0;
		for (const child of Array.from(element.childNodes)) {
			const selected = clone(child, flattenCell);
			if (selected) copy.append(selected);
			else if (element.tagName === "OL" && !copy.firstElementChild && (child as Element).tagName === "LI") beforeFirstItem++;
		}
		if (element.tagName === "OL") {
			const start = Number(element.getAttribute("start") ?? 1);
			copy.setAttribute("start", String((Number.isSafeInteger(start) ? start : 1) + beforeFirstItem));
		}
		if (element.tagName === "LI") {
			const checkbox = element.querySelector<HTMLInputElement>(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]');
			if (checkbox) {
				const marker = doc.createElement("span");
				marker.setAttribute("data-selection-task", checkbox.checked ? "checked" : "unchecked");
				marker.textContent = "task";
				const first = copy.firstChild;
				if (first && (first as Element).tagName === "P") first.insertBefore(marker, first.firstChild);
				else copy.prepend(marker);
			}
		}
		if (element.tagName === "PRE") {
			const code = copy.querySelector("code");
			if (code) {
				if (element.closest('[data-streamdown="code-block-body"]')) code.setAttribute("data-selection-lines", "");
				const language = element.closest("[data-language]")?.getAttribute("data-language");
				if (language && /^[a-zA-Z0-9_+#.-]{1,32}$/.test(language)) code.className = `language-${language}`;
			}
		}
		return copy;
	};
	const root = doc.createElement("div");
	for (const source of sources) {
		if (!included.has(source)) continue;
		const fragment = clone(source);
		if (fragment) root.append(fragment);
	}
	return root;
}

/** Closing and opening runs of the same delimiter can fuse when Turndown
 * joins adjacent inline nodes. Check the sanitized fragment's boundaries,
 * not the output string: nested emphasis and opaque blocks may legitimately
 * contain those same runs. Don't insert a space or other separator. */
function checkInlineBoundaries(root: HTMLElement): void {
	let closing = "";
	const visit = (node: Node) => {
		if (node.nodeType === 3 && node.nodeValue) { closing = ""; return; }
		if (node.nodeType !== 1) return;
		const element = node as Element;
		if (element.hasAttribute("data-selection-markdown") || element.hasAttribute("data-selection-display") || element.matches("pre, br, hr, [data-selection-cell-gap]")) {
			closing = "";
			return;
		}
		if (element.matches("img")) return;
		const delimiter = element.hasAttribute("data-selection-tex") ? "$"
			: element.matches("em, i, strong, b") ? "*"
			: element.matches("del, s") ? "~"
			: element.matches("code") ? "`" : "";
		const block = BLOCK_STRUCTURE.test(element.tagName);
		// Turndown puts flanking whitespace outside emphasis/strike markers,
		// but space inside code or TeX does not separate adjacent markers.
		const text = delimiter === "*" || delimiter === "~" ? element.textContent ?? "" : "";
		if (delimiter && delimiter === closing && !/^\s/.test(text)) throw new Error("Ambiguous Markdown delimiter boundary");
		if (block || delimiter) closing = "";
		if (delimiter !== "$" && delimiter !== "`") for (const child of node.childNodes) visit(child);
		if (block || delimiter) closing = /\s$/.test(text) ? "" : delimiter;
	};
	visit(root);
}

/** Sanitization represents unsupported wrappers as spans; anchors likewise
 * contribute only their labels. Remove those wrappers before escaping so
 * characters Turndown would join (e.g. & and #41;) are escaped together. */
function coalesceProseRuns(root: HTMLElement): void {
	const visit = (parent: Element) => {
		for (const child of Array.from(parent.children)) {
			// These subtrees carry literal source or internal converter markers.
			if (child.matches("pre, code, [data-selection-markdown], [data-selection-tex], [data-selection-task], [data-selection-cell-gap]")) continue;
			visit(child);
			if (child.matches("span, a")) child.replaceWith(...child.childNodes);
		}
	};
	visit(root);
	root.normalize();
}

/** Convert a sanitized selection with the project's existing converter. */
export function selectedHtmlToMarkdown(root: HTMLElement): string {
	coalesceProseRuns(root);
	checkInlineBoundaries(root);
	const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", preformattedCode: true });
	const escape = converter.escape.bind(converter);
	const hasCellGaps = !!root.querySelector("[data-selection-cell-gap]");
	const entity = (character: string) => `&#${character.charCodeAt(0)};`;
	// Turndown calls escape only for literal prose, not generated delimiters
	// or code. Encode its escapes as entities too: both Streamdown and the
	// inactive Notes editor paint these as the literal character.
	converter.escape = text => escape(text)
		.replace(/&(?=(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);)/gi, entity)
		.replace(/\\([!-\/:-@[-`{-~])/g, (_match, character) => entity(character))
		.replace(/[$~<|]/g, entity)
		.replace(/^[ \t]*:?-+:?[ \t]*$/gm, delimiter => hasCellGaps ? delimiter.replace(/-/g, entity) : delimiter)
		// Turndown escapes the period form, but CommonMark also accepts 7).
		.replace(/^( {0,3}\d{1,9})\)(?=[ \t]|$)/gm, (_match, number) => number + entity(")"));
	converter.addRule("label-only", { filter: "a", replacement: content => content });
	converter.addRule("table-cell-gap", {
		filter: node => node.hasAttribute("data-selection-cell-gap"),
		replacement: (_content, node) => node.getAttribute("data-selection-cell-gap")!.replace(/\n/g, "  \n"),
	});
	converter.addRule("omit-image", { filter: "img", replacement: () => "" });
	converter.addRule("atomic-markdown", {
		filter: node => node.hasAttribute("data-selection-markdown"),
		replacement: (_content, node) => "\n\n" + node.getAttribute("data-selection-markdown") + "\n\n",
	});
	converter.addRule("selected-code", {
		filter: node => node.nodeName === "PRE" && node.firstChild?.nodeName === "CODE",
		replacement: (_content, node) => {
			const code = node.firstChild as HTMLElement;
			// Streamdown represents lines as adjacent spans rather than newlines.
			const lines = code.hasAttribute("data-selection-lines") ? Array.from(code.children) : [];
			const text = lines.length ? lines.map(line => line.textContent === "\n" ? "" : line.textContent).join("\n") : (code.textContent ?? "").replace(/\n$/, "");
			let fenceLength = 3;
			for (const match of text.matchAll(/^ {0,3}(`+)/gm)) fenceLength = Math.max(fenceLength, match[1]!.length + 1);
			const fence = "`".repeat(fenceLength);
			const language = code.className.match(/language-(\S+)/)?.[1] ?? "";
			return "\n\n" + fence + language + "\n" + text + "\n" + fence + "\n\n";
		},
	});
	converter.addRule("task-checkbox", {
		filter: node => node.hasAttribute("data-selection-task"),
		replacement: (_content, node) => node.getAttribute("data-selection-task") === "checked" ? "[x] " : "[ ] ",
	});
	converter.addRule("math-source", {
		filter: node => node.hasAttribute("data-selection-tex"),
		replacement: (_content, node) => {
			const tex = node.getAttribute("data-selection-tex")!;
			const display = node.hasAttribute("data-selection-display");
			let delimiterLength = display ? 2 : 1;
			for (const match of tex.matchAll(/\$+/g)) delimiterLength = Math.max(delimiterLength, match[0].length + 1);
			const delimiter = "$".repeat(delimiterLength);
			return display ? `\n\n${delimiter}\n${tex}\n${delimiter}\n\n`
				: `${delimiter}${tex.startsWith("$") || tex.endsWith("$") ? ` ${tex} ` : tex}${delimiter}`;
		},
	});
	converter.addRule("strikethrough", { filter: ["del", "s"], replacement: content => `~~${content}~~` });
	return converter.turndown(root);
}

export function selectionToMarkdown(capture: CapturedSelection): string | undefined {
	try {
		const fragment = selectedHtml(capture);
		return fragment ? selectedHtmlToMarkdown(fragment) || undefined : undefined;
	} catch {
		// Markdown is optional. Losing the range or a conversion failure
		// must not swallow a click on an otherwise valid plain-text action.
		return undefined;
	}
}
