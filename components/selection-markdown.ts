import TurndownService from "turndown";
import { selectedContent, SOURCE_NON_CONTENT, type CapturedSelection } from "./selection-text";

const STRUCTURE = /^(P|DIV|SECTION|H[1-6]|UL|OL|LI|PRE|CODE|BR|HR|EM|I|STRONG|B|DEL|S|BLOCKQUOTE)$/;
const EXCLUDED = `${SOURCE_NON_CONTENT}, img, iframe, object, embed, video, audio, source, [data-streamdown="code-block-header"]`;

function isExcluded(element: Element): boolean {
	if (element.matches(EXCLUDED)) return true;
	const style = element.ownerDocument.defaultView?.getComputedStyle(element);
	return style?.userSelect === "none" || style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse";
}

/** Retain formatting ancestors of the selected chunks, not their live DOM.
 * In particular, do not copy attributes like link destinations or titles. */
function selectedHtml(capture: CapturedSelection): HTMLElement | undefined {
	const content = selectedContent(capture);
	if (!content) return;
	const { sources, parts } = content;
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
	const clone = (node: Node): Node | null => {
		const part = byNode.get(node);
		if (part?.kind === "text") return doc.createTextNode(part.value);
		if (node.nodeType !== 1) return null;
		const element = node as Element;
		if (!included.has(node)) {
			// These breaks have no text chunk but may be inside the quote.
			return /^(BR|HR)$/.test(element.tagName) && capture.range.intersectsNode(node) && !isExcluded(element)
				? doc.createElement(element.tagName.toLowerCase()) : null;
		}
		if (isExcluded(element)) throw new Error("Unselectable Markdown fragment");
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
		// Tables belong to the shared atomic projection. Do not invent a
		// partial GFM table if the host didn't supply its Markdown source.
		if (element.tagName === "TABLE") throw new Error("No Markdown source for table");
		const copy = doc.createElement(STRUCTURE.test(element.tagName) ? element.tagName.toLowerCase() : "span");
		let beforeFirstItem = 0;
		for (const child of Array.from(element.childNodes)) {
			const selected = clone(child);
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
		for (let parent = source.parentElement; parent; parent = parent.parentElement) {
			if (isExcluded(parent)) return;
			if (parent === capture.viewport) break;
		}
		const fragment = clone(source);
		if (fragment) root.append(fragment);
	}
	return root;
}

/** Convert a sanitized selection with the project's existing converter. */
export function selectedHtmlToMarkdown(root: HTMLElement): string {
	root.normalize(); // Escaping must see adjacent text nodes as one run.
	const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", preformattedCode: true });
	const escape = converter.escape.bind(converter);
	converter.escape = text => escape(text).replace(/&(?=(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);)/gi, "&amp;").replace(/[$~<]/g, character => "\\" + character);
	converter.addRule("label-only", { filter: "a", replacement: content => content });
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
