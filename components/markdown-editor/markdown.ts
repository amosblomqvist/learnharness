import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";

type MarkdownNode = {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  lang?: string | null;
  children?: MarkdownNode[];
  position?: { start: { offset?: number; line?: number }; end: { offset?: number; line?: number } };
};

export interface RenderSpan {
  readonly from: number;
  readonly to: number;
  readonly block: boolean;
  readonly kind?: string;
  readonly language?: string;
  readonly source: string;
  readonly children: readonly RenderSpan[];
  readonly delimiters?: readonly { from: number; to: number }[];
  readonly caret?: { readonly kind: "heading" | "table" | "code" | "container"; readonly text: readonly CaretText[] };
}

export interface CaretText {
  readonly value: string;
  /** One source offset per UTF-16 boundary in value. */
  readonly offsets: readonly number[];
}

// The root typecheck also sees the app's micromark token augmentations. Its
// module identity can differ from this bundle's isolated extension copies.
const options: Options = {
  extensions: [gfm(), math({ singleDollarTextMath: true })] as unknown as Options["extensions"],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
};
const inline = new Set(["inlineCode", "inlineMath", "emphasis", "strong", "delete", "link", "image"]);
const contextual = new Set(["linkReference", "imageReference", "footnoteReference", "footnoteDefinition", "definition"]);
const dependsOnContext = (node: MarkdownNode): boolean => contextual.has(node.type) || !!node.children?.some(dependsOnContext);

function completeFence(source: string, type: "code" | "math"): boolean {
  const lines = source.split("\n");
  const opener = (type === "code" ? /^ {0,3}(`{3,}|~{3,})/ : /^ {0,3}(\${2,})/).exec(lines[0] ?? "")?.[1];
  if (!opener) return type === "code"; // Indented code has no closing fence.
  const closer = /^ {0,3}(`{3,}|~{3,}|\${2,})[\t ]*$/.exec(lines.at(-1) ?? "")?.[1];
  return lines.length > 1 && !!closer && closer[0] === opener[0] && closer.length >= opener.length;
}

/** Style only markers whose meaning is already established by a parsed span. */
function delimiters(type: string, source: string, from: number) {
  const ranges: { from: number; to: number }[] = [];
  const add = (match: RegExpExecArray | null) => {
    const marker = match?.[1];
    if (!match || !marker) return;
    const start = from + match.index + match[0].indexOf(marker);
    if (start >= (ranges.at(-1)?.to ?? from)) ranges.push({ from: start, to: start + marker.length });
  };
  if (type === "heading") {
    const hashes = /^ {0,3}(#{1,6})(?=[\t ]|$)/.exec(source);
    add(hashes);
    add(hashes ? /[\t ](#+)[\t ]*$/.exec(source) : /\n[\t ]*([=-]+)[\t ]*$/.exec(source));
  } else if (type === "code" || type === "math") {
    const marker = (type === "code" ? /^ {0,3}(`{3,}|~{3,})/ : /^ {0,3}(\${2,})/).exec(source);
    if (marker) { add(marker); add(/\n {0,3}(`{3,}|~{3,}|\${2,})[\t ]*$/.exec(source)); }
  } else {
    const open = ({ inlineCode: /^`+/, inlineMath: /^\$+/, emphasis: /^[*_]/, strong: /^(?:\*\*|__)/, delete: /^~~?/ } as Record<string, RegExp>)[type]?.exec(source)?.[0];
    if (open && source.length > open.length * 2 && source.endsWith(open)) {
      ranges.push({ from, to: from + open.length }, { from: from + source.length - open.length, to: from + source.length });
    }
  }
  return ranges;
}

const specialCharacters = /\\[!-\/:-@[-`{-~]|&(?:[a-zA-Z][a-zA-Z0-9]{0,30}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/g;
const opaque = new Set(["inlineCode", "code", "inlineMath", "math", "html", "image", ...contextual]);
function entitiesAndEscapes(source: string) {
  return Array.from(source.matchAll(specialCharacters), match => {
    const raw = match[0];
    const value = raw.startsWith("\\") ? raw.slice(1) : fromMarkdown(raw).children[0];
    const decoded = typeof value === "string" ? value : value?.type === "paragraph" && value.children[0]?.type === "text" ? value.children[0].value : raw;
    return { from: match.index, to: match.index + raw.length, value: decoded === raw ? null : decoded };
  });
}

function spelling(text: string, node: MarkdownNode): CaretText {
  let value = "";
  const offsets: number[] = [];
  // Between visible runs, prefer the next glyph over an intervening marker.
  function insert(string: string, from: number, to: number) {
    if (!string) return;
    offsets.length = value.length;
    for (let i = 0; i < string.length; i++) offsets.push(from + Math.floor(i * (to - from) / string.length));
    value += string;
    offsets[value.length] = to;
  }
  function walk(part: MarkdownNode) {
    const from = part.position?.start.offset, to = part.position?.end.offset;
    if (from === undefined || to === undefined) return;
    const raw = text.slice(from, to);
    if (part.type === "text") {
      let i = 0;
      for (const token of entitiesAndEscapes(raw)) {
        if (token.value === null) continue;
        insert(raw.slice(i, token.from), from + i, from + token.from);
        insert(token.value, from + token.from, from + token.to);
        i = token.to;
      }
      if (i < raw.length) insert(raw.slice(i), from + i, to);
    } else if (part.type === "inlineCode" && part.value !== undefined) {
      const marker = /^`+/.exec(raw)?.[0].length ?? 0;
      const interior = raw.slice(marker, -marker);
      const trim = interior.length > part.value.length && /^[ \n]/.test(interior) ? 1 : 0;
      insert(part.value, from + marker + trim, from + marker + trim + part.value.length);
    } else part.children?.forEach(walk);
  }
  walk(node);
  return { value, offsets };
}

function codeRows(text: string, node: MarkdownNode, from: number, to: number): CaretText[] {
  const lines = text.slice(from, to).split("\n");
  const values = (node.value ?? "").split("\n");
  if (/^ {0,3}(?:`{3,}|~{3,})/.test(lines[0] ?? "")) from += (lines.shift()?.length ?? 0) + 1;
  return values.map((value, i) => {
    const line = lines[i] ?? "";
    const start = from + (value ? Math.max(0, line.indexOf(value)) : line.length);
    from += line.length + 1;
    return { value, offsets: Array.from({ length: value.length + 1 }, (_, x) => start + x) };
  });
}

/** Parse the whole document for context. Decorate only spans that can be sent to a
 * standalone host Markdown mount without changing their meaning. The parser
 * chooses the offsets; only matched fence nodes need a completeness check. */
export function projectMarkdown(text: string) {
  const document = fromMarkdown(text, options);
  const lines = editorLines(document, text);
  function collect(node: MarkdownNode, topLevel: boolean): RenderSpan[] {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined || from === to) return [];
    const localSource = text.slice(from, to);
    if (node.type === "text") {
      return entitiesAndEscapes(localSource).flatMap(token => token.value === null || /^\\[()[\]]$/.test(localSource.slice(token.from, token.to)) ? []
        : [{ from: from + token.from, to: from + token.to, source: localSource.slice(token.from, token.to), block: false, children: [] }]);
    }
    if (contextual.has(node.type)) return [];
    const children = node.children?.flatMap(child => collect(child, false)) ?? [];
    if (inline.has(node.type)) {
      if ((localSource.includes("\n") && node.type !== "inlineCode") || dependsOnContext(node)) return children;
      return [{ from, to, kind: node.type, source: localSource, block: false, children, delimiters: delimiters(node.type, localSource, from) }];
    }
    if (!topLevel) return children;
    const blockFrom = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
    const nextBreak = to > 0 && text[to - 1] === "\n" ? to : text.indexOf("\n", to);
    const blockTo = nextBreak === -1 ? text.length : nextBreak;
    const source = text.slice(blockFrom, blockTo);
    const block = node.type === "code" || node.type === "math" ? completeFence(source, node.type)
      : ["heading", "table", "thematicBreak", "list", "blockquote"].includes(node.type);
    if (!block || dependsOnContext(node)) return children;
    const caret = node.type === "heading" ? { kind: "heading" as const, text: [spelling(text, node)] }
      : node.type === "table" ? { kind: "table" as const, text: node.children?.flatMap(row => row.children?.map(cell => spelling(text, cell)) ?? []) ?? [] }
      : node.type === "code" ? { kind: "code" as const, text: codeRows(text, node, blockFrom, blockTo) }
      : node.type === "list" || node.type === "blockquote" ? { kind: "container" as const, text: [spelling(text, node)] } : undefined;
    return [{ from: blockFrom, to: blockTo, kind: node.type === "code" && node.lang === "mermaid" ? "diagram" : node.type,
      block: true, language: node.type === "code" ? node.lang ?? undefined : undefined,
      source, children, caret, delimiters: delimiters(node.type, source, blockFrom) }];
  }
  const protectedRanges: { from: number; to: number }[] = [];
  function protect(node: MarkdownNode) {
    const from = node.position?.start.offset, to = node.position?.end.offset;
    if (opaque.has(node.type) && from !== undefined && to !== undefined) protectedRanges.push({ from, to });
    else {
      node.children?.forEach(protect);
      if (node.type === "link" && to !== undefined) {
        const labelEnd = node.children?.at(-1)?.position?.end.offset;
        if (labelEnd !== undefined) protectedRanges.push({ from: labelEnd, to });
      }
    }
  }
  protect(document);
  // Legacy delimiters are recognized by the host but not by the mdast math
  // extension. Only take complete pairs outside native literal/math ranges.
  // Feed the original source to the host, never persist the projection.
  const legacy: RenderSpan[] = [];
  const escaped = (offset: number) => {
    let count = 0; while (offset > 0 && text[--offset] === "\\") count++;
    return count % 2 !== 0;
  };
  const overlaps = (span: { from: number; to: number }, from: number, to: number) => span.from < to && from < span.to;
  for (const open of text.matchAll(/\\[([]/g)) {
    const from = open.index;
    if (from < (legacy.at(-1)?.to ?? 0) || escaped(from) || protectedRanges.some(range => overlaps(range, from, from + 2))) continue;
    const display = open[0] === "\\[";
    const close = display ? "\\]" : "\\)";
    const lineStart = text.lastIndexOf("\n", from - 1) + 1;
    const blank = /\n[\t ]*\n/.exec(text.slice(from + 2));
    const limit = Math.min(blank ? from + 2 + blank.index : text.length, protectedRanges.find(range => range.from > from)?.from ?? text.length);
    let end = text.indexOf(close, from + 2);
    while (end >= 0 && end < limit && escaped(end)) end = text.indexOf(close, end + 2);
    if (end < 0 || end >= limit || !text.slice(from + 2, end).trim()) continue;
    const to = end + 2;
    const lineEnd = text.indexOf("\n", to);
    const blockTo = lineEnd < 0 ? text.length : lineEnd;
    if (display && (lineStart !== from || text.slice(to, blockTo).trim())) continue;
    legacy.push({ from, to: display ? blockTo : to, source: text.slice(from, display ? blockTo : to), block: display, children: [],
      delimiters: [{ from, to: from + 2 }, { from: end, to }] });
  }
  function merge(spans: RenderSpan[], additions: RenderSpan[]): RenderSpan[] {
    if (!additions.length) return spans;
    const enclosed = new Set<RenderSpan>();
    const result = spans.flatMap<RenderSpan>(span => {
      const inside = additions.filter(extra => span.from <= extra.from && extra.to <= span.to && !extra.block);
      if (additions.some(extra => overlaps(span, extra.from, extra.to) && !inside.includes(extra))) return [];
      inside.forEach(extra => enclosed.add(extra));
      return [{ ...span, children: merge([...span.children], inside) }];
    });
    return result.concat(additions.filter(extra => !enclosed.has(extra))).sort((a, b) => a.from - b.from);
  }
  const spans = merge(document.children.flatMap(node => collect(node, true)), legacy);
  return { lines, spans, fences: codeLines(lines, spans) };
}

export function renderSpans(text: string): RenderSpan[] { return projectMarkdown(text).spans; }

interface EditableLine {
  readonly from: number;
  readonly text: string;
  heading?: number;
  code?: { part: "open" | "body" | "close" | "only"; marker: boolean; reveal?: RenderSpan };
  quote: number;
  list: number;
  bullets: number;
  top: number;
  bottom: number;
  marker?: string;
  prefix: number;
  gap?: "after-heading" | "before-heading" | "quote";
}

// CM owns plain source lines, not nested block containers. Use parser-proven
// structure to attach the smallest amount of layout metadata to those lines.
function editorLines(document: MarkdownNode, text: string): EditableLine[] {
  let from = 0;
  const lines = text.split("\n").map<EditableLine>(text => {
    const line = { from, text, quote: 0, list: 0, bullets: 0, top: 0, bottom: 0, prefix: 0 };
    from += text.length + 1;
    return line;
  });
  const boundary = (node: MarkdownNode, edge: "start" | "end") => (node.position?.[edge].line ?? 1) - 1;
  const first = (node: MarkdownNode) => boundary(node, "start");
  const last = (node: MarkdownNode) => boundary(node, "end");
  function descend(node: MarkdownNode, quote: number, list: number, bullets: number) {
    if (node.type === "blockquote") quote++;
    if (node.type === "list") {
      list++;
      if (!node.ordered) bullets++;
    }
    if (node.type === "listItem") {
      const a = first(node), z = last(node);
      if (lines[a] && lines[z]) {
        lines[a].top++;
        lines[z].bottom++;
      }
    }
    if (node.type === "blockquote" || node.type === "listItem") {
      for (let i = first(node); i <= last(node); i++) {
        const line = lines[i];
        if (!line) continue;
        line.quote = Math.max(line.quote, quote);
        line.list = Math.max(line.list, list);
        line.bullets = Math.max(line.bullets, bullets);
      }
    }
    if (node.type === "list") {
      for (const [index, item] of (node.children ?? []).entries()) {
        const line = lines[first(item)];
        const offset = item.position?.start.offset;
        if (!line || offset === undefined) continue;
        const marker = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(text.slice(offset, line.from + line.text.length));
        if (!marker) continue;
        line.prefix = offset - line.from + marker[0].length;
        line.marker = node.ordered ? String((node.start ?? 1) + index) : "bullet";
      }
    }
    if (node.type === "heading" && !quote && !list) {
      const line = lines[first(node)];
      const opener = /^ {0,3}#{1,6}(?:[ \t]+|$)/.exec(line?.text ?? "");
      if (line && opener) { line.heading = node.depth; line.prefix = opener[0].length; }
    }
    node.children?.forEach(child => descend(child, quote, list, bullets));
  }
  descend(document, 0, 0, 0);
  for (const [i, line] of lines.entries()) {
    if (!line.prefix && (line.quote || line.list)) {
      // A lazy quote continuation has no prefix. Bound literal `>` stripping
      // by the parser-derived container depth (never eat prose or code).
      let prefix = 0;
      for (let q = 0; q < line.quote; q++) {
        const marker = /^ {0,3}>[ \t]?/.exec(line.text.slice(prefix));
        if (!marker) break;
        prefix += marker[0].length;
      }
      if (line.list) prefix += /^ */.exec(line.text.slice(prefix))?.[0].length ?? 0;
      line.prefix = prefix;
    }
    if (!line.text && lines[i - 1]?.text && lines[i + 1]?.text) {
      if (lines[i + 1]?.heading) line.gap = "before-heading";
      else if (lines[i - 1]?.quote || lines[i + 1]?.quote) line.gap = "quote";
      else if (lines[i - 1]?.heading) line.gap = "after-heading";
    }
  }
  return lines;
}

// Only top-level code blocks with a complete projection get code layout.
// Diagrams keep their widget except when their source is revealed.
function codeLines(lines: EditableLine[], spans: readonly RenderSpan[]) {
  const fences: { from: number; bodyFrom: number; bodyTo: number; language: string; reveal: boolean }[] = [];
  let row = 0;
  for (const span of spans) {
    const { kind, from, to, language } = span;
    if (kind !== "code" && kind !== "diagram") continue;
    while ((lines[row]?.from ?? Infinity) < from) row++;
    const start = row;
    const first = lines[start];
    if (!first || first.from !== from) continue;
    while ((lines[row + 1]?.from ?? Infinity) <= to) row++;
    const last = lines[row]!;
    const fenced = /^ {0,3}(?:`{3,}|~{3,})/.test(first.text);
    const reveal = kind === "diagram" ? span : undefined;
    for (let i = start; i <= row; i++) {
      const part = start === row ? "only" : i === start ? "open" : i === row ? "close" : "body";
      lines[i]!.code = { part, marker: fenced && (part === "open" || part === "close"), reveal };
    }
    if (language && fenced && row > start + 1) {
      fences.push({ from, bodyFrom: lines[start + 1]!.from, bodyTo: last.from - 1, language, reveal: !!reveal });
    }
  }
  return fences;
}
