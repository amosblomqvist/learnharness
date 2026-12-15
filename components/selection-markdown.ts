import TurndownService from "turndown";
import { readSourceText, sourceElements, type CapturedSelection } from "./selection-text";

const STRUCTURE = /^(P|DIV|SECTION|H[1-6]|UL|OL|LI|TABLE|TR|TD|TH|THEAD|TBODY|TFOOT|PRE|CODE|BR|HR|EM|I|STRONG|B|DEL|S|BLOCKQUOTE)$/;
const EXCLUDED = 'button, input, textarea, select, [role="button"], [contenteditable], [hidden], [aria-hidden="true"], script, style, template, noscript, svg, img, iframe, object, embed, video, audio, source, [data-streamdown="code-block-header"]';

function isExcluded(element: HTMLElement): boolean {
	if (element.matches(EXCLUDED)) return true;
	const style = element.ownerDocument.defaultView?.getComputedStyle(element);
	return style?.userSelect === "none" || style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse";
}

/** Clone only selected content, retaining its semantic ancestors. A range's
 * cloneContents alone loses bold/list/code wrappers when both ends are inside them. */
function selectedNode(node: Node, range: Range): Node | null {
	if (!range.intersectsNode(node)) return null;
	const document = node.ownerDocument!;
	if (node.nodeType === 3) {
		const value = (node as Text).data.slice(
			node === range.startContainer ? range.startOffset : 0,
			node === range.endContainer ? range.endOffset : undefined,
		);
		return value ? document.createTextNode(value) : null;
	}
	if (node.nodeType !== 1) return null;
	const element = node as HTMLElement;
	if (isExcluded(element)) return null;
	// Formula boundaries are atomic in captureSelection. Use the retained TeX,
	// never the duplicated visual/accessibility glyphs from the math renderer.
	if (element.classList.contains("katex")) {
		const tex = element.getAttribute("data-tex") ?? element.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
		if (!tex) return null;
		const formula = document.createElement("span");
		formula.className = "katex";
		formula.setAttribute("data-tex", tex);
		formula.setAttribute("data-selection-tex", tex);
		if (element.closest(".katex-display")) formula.setAttribute("data-selection-display", "");
		formula.textContent = "formula";
		return formula;
	}
	// Reuse the same atomic GFM tables and fences as Ask and Cite. The
	// captured quote must still match this projection before conversion.
	const markdown = element.getAttribute("data-selection-markdown");
	if (markdown) {
		const block = document.createElement("div");
		block.setAttribute("data-selection-markdown", markdown);
		block.textContent = "block";
		return block;
	}
	// Keep structure, never page metadata (e.g. href, title, private data
	// attributes, or converter markers that did not originate here).
	const clone = document.createElement(STRUCTURE.test(element.tagName) ? element.tagName.toLowerCase() : "span");
	if (element.classList.contains("katex-display")) clone.className = "katex-display";
	if (/^(TH|TD)$/.test(element.tagName)) clone.style.textAlign = element.style.textAlign || element.getAttribute("align") || "";
	let firstSelectedChild = -1;
	for (const child of Array.from(element.childNodes)) {
		const selected = selectedNode(child, range);
		if (selected) {
			if (firstSelectedChild < 0 && child.nodeType === 1) firstSelectedChild = Array.from(element.children).indexOf(child as Element);
			clone.append(selected);
		}
		// Keep column positions without copying unselected table-cell content.
		else if (element.tagName === "TR" && child.nodeType === 1 && /^(TD|TH)$/.test((child as Element).tagName)) clone.append(document.createElement((child as Element).tagName.toLowerCase()));
	}
	if (!clone.hasChildNodes() && !/^(BR|HR)$/.test(element.tagName)) return null;
	if (element.tagName === "OL") {
		const start = element.hasAttribute("start") ? Number(element.getAttribute("start")) : 1;
		clone.setAttribute("start", String(start + Math.max(0, firstSelectedChild)));
	}
	if (element.tagName === "LI") {
		const checkbox = element.querySelector(':scope > input[type="checkbox"]');
		if (checkbox) clone.setAttribute("data-selection-task", (checkbox as HTMLInputElement).checked ? "checked" : "unchecked");
	}
	if (element.tagName === "PRE") {
		const code = clone.querySelector("code");
		if (code) {
			if (element.closest('[data-streamdown="code-block-body"]')) code.setAttribute("data-selection-lines", "");
			const language = element.closest("[data-language]")?.getAttribute("data-language");
			if (language && /^[a-zA-Z0-9_+#.-]{1,32}$/.test(language)) code.className = `language-${language}`;
		}
	}
	return clone;
}

/** Convert a bounded, sanitized selection with the project's existing converter. */
export function selectedHtmlToMarkdown(root: HTMLElement): string {
	// GFM escapes a pipe even inside math. The equivalent named delimiter
	// keeps a rendered norm intact when the table is serialized again.
	root = root.cloneNode(true) as HTMLElement;
	for (const formula of root.querySelectorAll("table [data-selection-tex]")) {
		formula.setAttribute("data-selection-tex", formula.getAttribute("data-selection-tex")!.replace(/\\\|/g, "\\Vert "));
	}
	const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", preformattedCode: true });
	const escape = converter.escape.bind(converter);
	converter.escape = text => escape(text).replace(/[$~<]/g, character => "\\" + character);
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
			// Streamdown represents lines as adjacent spans. Reinsert breaks
			// only after matching the unmodified selection against its quote.
			const lines = code.hasAttribute("data-selection-lines") ? Array.from(code.children) : [];
			const text = lines.length ? lines.map(line => line.textContent === "\n" ? "" : line.textContent).join("\n") : code.textContent ?? "";
			const fence = "`".repeat(Math.max(3, ...Array.from(text.matchAll(/^ {0,3}(`+)/gm), match => match[1]!.length + 1)));
			const language = code.className.match(/language-(\S+)/)?.[1] ?? "";
			return "\n\n" + fence + language + "\n" + text.replace(/\n$/, "") + "\n" + fence + "\n\n";
		},
	});
	converter.addRule("task-checkbox", {
		filter: node => node.hasAttribute("data-selection-task"),
		replacement: (content, node) => "- [" + (node.getAttribute("data-selection-task") === "checked" ? "x" : " ") + "] " + content.trim().replace(/\n/g, "\n    ") + "\n",
	});
	converter.addRule("math-source", {
		filter: node => node.hasAttribute("data-selection-tex"),
		replacement: (_content, node) => {
			const tex = node.getAttribute("data-selection-tex")!;
			const display = node.hasAttribute("data-selection-display");
			const dollars = Math.max(0, ...(tex.match(/\$+/g) ?? []).map(run => run.length));
			const delimiter = "$".repeat(Math.max(display ? 2 : 1, dollars + 1));
			return display ? `\n\n${delimiter}\n${tex}\n${delimiter}\n\n`
				: `${delimiter}${tex.startsWith("$") || tex.endsWith("$") ? ` ${tex} ` : tex}${delimiter}`;
		},
	});
	converter.addRule("strikethrough", { filter: ["del", "s"], replacement: content => `~~${content}~~` });
	converter.addRule("table", {
		filter: "table",
		replacement: (_content, node) => {
			const rows = Array.from(node.querySelectorAll("tr"));
			if (!rows.length) return "";
			const width = Math.max(...rows.map(row => row.children.length));
			const line = (values: string[]) => `| ${Array.from({ length: width }, (_, index) => values[index] ?? "").join(" | ")} |`;
			const contents = rows.map(row => Array.from(row.children).map(cell => converter.turndown(cell as HTMLElement).replace(/\|/g, "\\|").replace(/\n+/g, " ")));
			const hasHeader = rows[0]!.querySelector("th") !== null;
			const header = hasHeader ? contents.shift()! : [];
			const alignment = Array.from(rows[0]!.children).map(cell => {
				const align = (cell as HTMLElement).style.textAlign || cell.getAttribute("align");
				return align === "center" ? ":---:" : align === "right" ? "---:" : "---";
			});
			return `\n\n${[line(header), line(alignment), ...contents.map(line)].join("\n")}\n\n`;
		},
	});
	return converter.turndown(root);
}

export function selectionToMarkdown(capture: CapturedSelection, viewport: Element): string | undefined {
	try {
		return selectedFragment(capture, viewport);
	} catch {
		// Markdown is optional. Losing the range or a conversion failure
		// must not swallow a click on an otherwise valid plain-text action.
		return undefined;
	}
}

function selectedFragment(capture: CapturedSelection, viewport: Element): string | undefined {
	const { range, messageId, selector } = capture;
	const sources = sourceElements(viewport, messageId).filter(source => range.intersectsNode(source));
	const source = sources[0];
	if (sources.length !== 1 || !source?.contains(range.startContainer) || !source.contains(range.endContainer)) return;
	for (let element = source.parentElement; element && element !== viewport; element = element.parentElement) {
		if (isExcluded(element)) return;
	}
	const selected = selectedNode(source, range);
	if (!selected) return;
	const root = viewport.ownerDocument.createElement("div");
	root.append(selected);
	// Browser ranges move with the DOM. Do not send a partial or retargeted
	// fragment, even if the original plain-text action is still valid.
	if (readSourceText([root]).text !== selector.text) return;
	return selectedHtmlToMarkdown(root) || undefined;
}
