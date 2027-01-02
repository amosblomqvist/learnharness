/** Unlike the quote-selection projection, a button never reads atomic Markdown,
 * LaTeX source attributes, or text supplied by an embedded plugin renderer.
 * Streamdown's completed safety link is a button, but its label is host prose.
 * Failed or unrendered math, unlike KaTeX output, can display the TeX verbatim. */
const OMIT = 'button:not([type="button"][data-streamdown="link"][data-incomplete="false"]), input, textarea, select, [role=button], [role=alert], dialog, [role=dialog], [role=tooltip], [contenteditable], [hidden], [inert], [aria-hidden=true], .sr-only, [data-plugin-renderer], [data-selection-markdown], .katex, .katex-error, .math-inline, .math-display, .language-math, svg, math, script, style, template, noscript, iframe, object, embed';
const BLOCK = /^(ADDRESS|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIGCAPTION|FIGURE|H[1-6]|LI|OL|P|PRE|TABLE|TD|TH|TR|UL)$/;

/** Read only the host-marked message content in this row, on invocation. The
 * original text can include hidden Markdown, private citation tokens, or markup
 * used by other renderers; none of those is a fallback for missing display text. */
export function readTranscriptEntryText(row: HTMLElement): string | undefined {
	const root = row.querySelector<HTMLElement>(":scope > *[data-transcript-entry-text], :scope > * > [data-transcript-entry-text]");
	if (!root?.isConnected) return;
	const win = root.ownerDocument.defaultView;
	let text = "", nextLine = false;
	function walk(node: Node) {
		if (node.nodeType === 3) {
			const value = (node as Text).data;
			if (value) {
				if (nextLine && !value.trim()) return;
				if (nextLine && text) text += "\n";
				text += value;
				nextLine = false;
			}
			return;
		}
		if (node.nodeType !== 1) return;
		const element = node as Element;
		if (element.matches(OMIT)) return;
		const style = win?.getComputedStyle?.(element);
		if (style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse" ||
			style?.contentVisibility === "hidden" || style?.opacity === "0") return;
		if (element.tagName === "BR") { nextLine = true; return; }
		const block = BLOCK.test(element.tagName);
		if (block) nextLine = true;
		const closedDetails = element.tagName === "DETAILS" && !element.hasAttribute("open");
		for (const child of element.childNodes) {
			if (!closedDetails || (child as Element).tagName === "SUMMARY") walk(child);
		}
		if (block) nextLine = true;
	}
	walk(root);
	return text.trim() || undefined;
}
