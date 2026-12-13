import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";

type MarkdownNode = {
  type: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

export interface RenderSpan {
  readonly from: number;
  readonly to: number;
  readonly block: boolean;
  readonly source: string;
  readonly children: readonly RenderSpan[];
}

// The root typecheck also sees the app's micromark token augmentations. Its
// module identity can differ from this bundle's isolated extension copies.
const options: Options = {
  extensions: [gfm(), math({ singleDollarTextMath: true })] as unknown as Options["extensions"],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
};
const inline = new Set(["inlineCode", "inlineMath", "emphasis", "strong", "delete", "link"]);
const contextual = new Set(["linkReference", "imageReference", "footnoteReference", "footnoteDefinition", "definition"]);
const dependsOnContext = (node: MarkdownNode): boolean => contextual.has(node.type) || !!node.children?.some(dependsOnContext);

function completeFence(source: string, type: "code" | "math"): boolean {
  const lines = source.split("\n");
  const opener = (type === "code" ? /^ {0,3}(`{3,}|~{3,})/ : /^ {0,3}(\${2,})/).exec(lines[0] ?? "")?.[1];
  if (!opener) return type === "code"; // Indented code has no closing fence.
  const closer = /^ {0,3}(`{3,}|~{3,}|\${2,})[\t ]*$/.exec(lines.at(-1) ?? "")?.[1];
  return lines.length > 1 && !!closer && closer[0] === opener[0] && closer.length >= opener.length;
}

/** Parse the whole note for context. Decorate only spans that can be sent to a
 * standalone host Markdown mount without changing their meaning. The parser
 * chooses the offsets; only matched fence nodes need a completeness check. */
export function renderSpans(text: string): RenderSpan[] {
  const document = fromMarkdown(text, options);
  function collect(node: MarkdownNode, topLevel: boolean): RenderSpan[] {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined || from === to) return [];
    const localSource = text.slice(from, to);
    if (inline.has(node.type)) {
      if (localSource.includes("\n") || dependsOnContext(node)) return [];
      return [{ from, to, source: localSource, block: false, children: node.children?.flatMap(child => collect(child, false)) ?? [] }];
    }
    if (!topLevel) return [];
    const children = node.type === "paragraph" || node.type === "heading" ? node.children?.flatMap(child => collect(child, false)) ?? [] : [];
    const blockFrom = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
    const nextBreak = text.indexOf("\n", to);
    const blockTo = nextBreak === -1 ? text.length : nextBreak;
    const source = text.slice(blockFrom, blockTo);
    const block = node.type === "code" || node.type === "math" ? completeFence(source, node.type)
      : ["heading", "table", "thematicBreak", "list", "blockquote"].includes(node.type);
    return block && !dependsOnContext(node) ? [{ from: blockFrom, to: blockTo, block: true, source, children }] : children;
  }
  return document.children.flatMap(node => collect(node, true));
}
