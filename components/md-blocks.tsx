"use client";

/**
 * MARKDOWN BLOCKS, MELTED INTO THE MESSAGE (owner wave, 2026-09-19): the
 * boxed streamdown chrome — the double-framed tables (border + sidebar bg +
 * a second inner border + copy/download/fullscreen button rows), the mermaid
 * container (border box + mono label header + action pill + inner border +
 * in-chart zoom buttons), the code header bars — is REPLACED by this
 * component set, wired into Streamdown via its `components` prop:
 *
 * - Tables: a plain PROSE table (no box, no sidebar bg, no buttons bar) —
 *   hairline row rules + a stronger header underline (globals.css), wide
 *   tables scroll inside the column.
 * - Mermaid: the bare chart, part of the message — no label, no container,
 *   no zoom pill (zoom/pan lives in the session-scoped focus overlay now).
 * - Code: streamdown's CodeBlock skeleton keeps the shiki plumbing, but the
 *   container melts (subtle bg tint, no border, no header — globals.css) and
 *   the buttons go.
 * - Display math: untouched visually, but gains the corner copy.
 *
 * THE ONE AFFORDANCE (user-decided): a small muted COPY icon at each block's
 * top-right corner, revealed on hover — copying the SOURCE (table → GFM,
 * ordinary code → text, Mermaid and plugin blocks → Markdown fences,
 * math → TeX with display delimiters). Hover doesn't shift layout; the icon
 * lives in dead corner space or outside the plugin mount. Mermaid also gets
 * an EXPAND icon (opens the session overlay) when a chat page is mounted.
 *
 * EDITING (owner-approved follow-up): when chat mounts a
 * MarkdownEditContext (components/markdown-block-editor.tsx), code, mermaid
 * (good AND failed), display math and inline math ALSO get a pencil in the
 * same corner — opening an inline textarea editor over the block. Without
 * the context (host snapshots, passive docs, tool content) nothing changes.
 */

import { cloneElement, createContext, isValidElement, useContext, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { CheckIcon, CopyIcon, MaximizeIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
	CodeBlock,
	StreamdownContext,
	extractTableDataFromElement,
	tableDataToMarkdown,
	useIsCodeFenceIncomplete,
} from "streamdown";
import type { ExtraProps } from "streamdown";
import { MERMAID_FONT_SIZE, renderMermaid } from "@/components/mermaid-render";
import { MermaidError } from "@/components/mermaid-error";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { chartSize, useChartFont, useSessionMermaid } from "@/components/session-overlay";
import { Hint } from "@/components/ui/hint";
import { BUILTIN_MERMAID_LANGUAGE, PluginCodeBlock } from "@/components/plugin-renderers";
import {
	BlockSourceEditor,
	EditCorner,
	MarkdownEditContext,
	blockStampFromNode,
	normalizeBlockSource,
	type MarkdownBlockEditTarget,
} from "@/components/markdown-block-editor";

/** Local rendering profile for host-mounted, display-only Markdown. Ordinary
 * transcript rendering (including SSR/static Streamdown) stays interactive. */
export const MarkdownDisplayOnlyContext = createContext(false);

// ─── The one affordance: the hover-reveal corner copy ────────────────────────

/** Clipboard write with a fallback: navigator.clipboard needs the
 *  `clipboard-sanitized-write` permission, which Electron's deny-by-default
 *  handler (electron/main.cjs) must grant from the loopback origin — and
 *  browsers with a stale/absent API reject too. The hidden-textarea
 *  execCommand path is the belt under that: a failed write would otherwise
 *  be a silent no-op, which is exactly what the owner saw. Returns whether
 *  the copy landed (drives the Copied pill). */
async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		/* fall through to the legacy path */
	}
	try {
		const ta = document.createElement("textarea");
		ta.value = text;
		ta.setAttribute("readonly", "");
		ta.style.position = "fixed";
		ta.style.opacity = "0";
		document.body.appendChild(ta);
		ta.select();
		const ok = document.execCommand("copy");
		ta.remove();
		return ok;
	} catch {
		return false;
	}
}

/** A small muted copy icon for a block's top-right corner. The CONSUMER'S
 *  wrapper carries `group/md relative` (a NAMED group — the message container
 *  is also a `group`, and an unnamed group-hover would light EVERY corner in
 *  the message at once, the all-at-once the owner saw) and positions this
 *  via className; the icon self-hides until hover (opacity-0 →
 *  group-hover/md:opacity-100). Copies getText() on click; the icon flips
 *  to a check for a beat — enough feedback on its own (a "Copied" pill was
 *  tried and removed by owner ask, 2026-09-19). */
export function CopyCorner({
	getText,
	label,
	className,
}: {
	getText: () => string;
	label: string;
	className?: string;
}) {
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<number | undefined>(undefined);
	useEffect(() => () => window.clearTimeout(timerRef.current), []);
	return (
		<span className={cn("relative inline-flex", className)}>
			<button
				type="button"
				aria-label={label}
				data-testid="md-copy"
				className="flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/md:opacity-100"
				onClick={(e) => {
					blurAfterPointerClick(e);
					void copyText(getText()).then((ok) => {
						if (!ok) return;
						setCopied(true);
						window.clearTimeout(timerRef.current);
						timerRef.current = window.setTimeout(() => setCopied(false), 1500);
					});
				}}
			>
				{copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
			</button>
		</span>
	);
}

// ─── Code + mermaid fences (the Streamdown `code` override) ──────────────────

/** The fence source from a code element's children — a bare string in the
 *  common case; an element wrapping a string when rehype nests it. Pure. */
export function codeSource(children: ReactNode): string {
	if (typeof children === "string") return children;
	if (typeof children === "number") return String(children);
	if (isValidElement(children)) {
		const inner = (children.props as { children?: ReactNode }).children;
		if (typeof inner === "string") return inner;
	}
	return "";
}

/** Rebuild a fence from Streamdown's parsed info and code children. Use
 *  tildes if the info contains backticks, and outrun any possible closer
 *  in the body. The renderer's code children already include the final LF. */
function fencedMarkdown(language: string, meta: string, source: string): string {
	// Info strings decode punctuation escapes and entities when parsed.
	// Re-encode line endings so the info stays on the opener line.
	const info = escapeEntityText((meta ? `${language} ${meta}` : language).replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\"))
		.replace(/\r/g, "&#13;").replace(/\n/g, "&#10;");
	const marker = info.includes("`") ? "~" : "`";
	const possibleClosers = source.matchAll(marker === "`" ? /^ {0,3}(`+)[\t ]*$/gm : /^ {0,3}(~+)[\t ]*$/gm);
	let length = 3;
	for (const [, run] of possibleClosers) length = Math.max(length, run!.length + 1);
	const fence = marker.repeat(length);
	// A leading marker in the language must not lengthen the opening fence.
	const separator = info.startsWith(marker) ? " " : "";
	return `${fence}${separator}${info}\n${source}${source && !source.endsWith("\n") ? "\n" : ""}${fence}`;
}

/** Mermaid, in the message flow: the bare chart rendered synchronously via pele
 *  (components/mermaid-render.ts, styled by --pele-* CSS tokens), the hover
 *  corner with copy + expand, and the house error fallback. No container
 *  chrome, no zoom pill — zoom/pan lives in the session overlay. While the
 *  fence is still streaming, a quiet skeleton avoids doomed parses. */
function MermaidInline({ chart, getSource, editTarget }: { chart: string; getSource: () => string; editTarget: MarkdownBlockEditTarget | null }) {
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const editCtx = useContext(MarkdownEditContext);
	const streaming = useContext(StreamdownContext)?.mode === "streaming";
	const chartId = useId();
	const holderRef = useRef<HTMLDivElement>(null);
	const [attempt, setAttempt] = useState(0);
	const [editing, setEditing] = useState(false);
	// The stamped target only becomes a pencil when the chat-level context
	// allows editing here (live transcript, not display-only/host surfaces,
	// and never while the message is still streaming).
	const editable = editTarget !== null && editCtx?.enabled === true && !displayOnly && !streaming;
	const overlay = useSessionMermaid();
	const incomplete = useIsCodeFenceIncomplete();
	const { fontFamily: chartFont, fontEpoch } = useChartFont(holderRef);
	const rendered = useMemo(() => {
		if (incomplete) return null;
		void attempt;
		void fontEpoch;
		return renderMermaid(chart, chartFont, `md-${chartId}`);
	}, [chart, incomplete, chartFont, fontEpoch, chartId, attempt]);
	const svg = rendered?.svg ?? null;
	const error = rendered?.error ?? null;
	// The font-parity cap (owner rule, 2026-09-19): express the holder's cap in
	// `em` (natural svg width / 16px base font) while globals.css gives svg.pele
	// `width: 100%`, so diagram text tracks the live session reading font size
	// (including sizes above 16px) and shrinks to fit narrow columns — in SSR
	// and on live font-size changes without an extra effect pass.
	const capEm = useMemo(() => (svg ? chartSize(svg).w / MERMAID_FONT_SIZE : null), [svg]);

	if (incomplete) {
		return (
			<div data-testid="md-mermaid" className="my-4 flex justify-center p-4" aria-busy="true">
				<span className="inline-block size-4 animate-spin rounded-full border border-current border-b-2 text-muted-foreground" />
			</div>
		);
	}
	if (error !== null) {
		// Editing a FAILED chart is the point of the pencil here: swap the
		// error panel for the source editor; Retry below stays untouched.
		if (editing && editable && editTarget && editCtx) {
			return (
				<div data-testid="md-mermaid" className="group/md relative my-4">
					<BlockSourceEditor target={editTarget} onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
				</div>
			);
		}
		return <MermaidError chart={chart} error={error} retry={() => setAttempt((a) => a + 1)} displayOnly={displayOnly}
			edit={editable && editTarget ? <EditCorner className="absolute top-2 right-2 z-10" label="Edit diagram source" onActivate={() => setEditing(true)} /> : undefined} />;
	}
	return (
		// data-streamdown="mermaid" keeps the house CSS hook (the svg
		// width/max-width rules in globals.css) alive for this app-owned block.
		<div data-testid="md-mermaid" data-streamdown="mermaid" data-selection-markdown={displayOnly ? undefined : getSource()} className="group/md relative my-4">
			{editing && editable && editTarget && editCtx ? (
				<BlockSourceEditor target={editTarget} onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
			) : <>
			<div
				ref={holderRef}
				className="mx-auto flex w-full justify-center"
				style={capEm === null ? undefined : { maxWidth: `${capEm}em` }}
				dangerouslySetInnerHTML={{ __html: svg ?? "" }}
			/>
			{!displayOnly && <div className="absolute top-0 right-0 flex items-start gap-0.5">
				<CopyCorner getText={getSource} label="Copy diagram source" />
				{editable && <EditCorner label="Edit diagram source" onActivate={() => setEditing(true)} />}
				{overlay && (
					<Hint
					// Full-screen overlay copy (tooltip wave) — "session view" was
					// internal direction-speak for the same thing.
					label="Open full-screen"
					side="bottom"
				>
<button
						type="button"
						aria-label="Expand diagram"
						data-testid="md-mermaid-expand"
												className="flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover/md:opacity-100"
						onClick={(e) => {
							blurAfterPointerClick(e);
							overlay.openMermaid(chart);
						}}
					>
						<MaximizeIcon className="size-3.5" />
					</button>
				</Hint>
				)}
			</div>}
			</>}
		</div>
	);
}

/** The Streamdown `code` override: inline code passes through with the
 *  house inline classes; block fences split — mermaid renders as the bare
 *  chart above, everything else delegates to streamdown's exported
 *  CodeBlock (shiki highlighting + line numbers preserved) inside a
 *  hover-copy wrapper, with NO children so its sticky button row never
 *  mounts. The container/look is CSS-melted in globals.css
 *  (data-streamdown="code-block"…). */
export function MarkdownCode(props: ComponentProps<"code"> & ExtraProps & { passive?: boolean }) {
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const editCtx = useContext(MarkdownEditContext);
	const streaming = useContext(StreamdownContext)?.mode === "streaming";
	const incomplete = useIsCodeFenceIncomplete();
	const [editing, setEditing] = useState(false);
	const { children, className, node, passive, ...rest } = props;

	// Inline code: no data-block (the pre handler stamps block fences only).
	if (!("data-block" in props)) {
		return (
			<code className={className} data-streamdown="inline-code" {...rest}>
				{children}
			</code>
		);
	}

	const language = /language-([^\s]+)/.exec(className ?? "")?.[1] ?? "";
	const meta = (node?.properties?.metastring as string | undefined) ?? "";
	const source = codeSource(children);
	const getFence = () => fencedMarkdown(language, meta, source);

	// The stamped edit target: present only when the stamping plugin ran AND
	// the chat context allows editing here (live transcript — never on
	// display-only/host, passive, or still-streaming fences). The stamp's
	// kind must agree with the fence language branch below.
	const stamp = blockStampFromNode(node);
	const fenceKind = language.toLowerCase() === BUILTIN_MERMAID_LANGUAGE ? "mermaid" : "code";
	const target: MarkdownBlockEditTarget | null =
		stamp?.kind === fenceKind && editCtx?.enabled === true && !displayOnly && !passive && !incomplete && !streaming
			? { kind: fenceKind, index: stamp.index, source: normalizeBlockSource(source) }
			: null;

	// Remote documents use the same code presentation but never dispatch
	// charts or third-party fence renderers.
	if (language.toLowerCase() === BUILTIN_MERMAID_LANGUAGE && !passive) return <MermaidInline chart={source} getSource={getFence} editTarget={target} />;

	// Editing replaces the highlighted/plugin body in place (same wrapper),
	// so a plugin renderer never mounts underneath the editor.
	if (editing && target && editCtx) {
		return (
			<div className="group/md relative" data-testid="md-code">
				<BlockSourceEditor target={target} onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
			</div>
		);
	}

	const startMatch = /startLine=(\d+)/.exec(meta);
	const startLine = startMatch ? Number.parseInt(startMatch[1]!, 10) : undefined;
	const lineNumbers = !/\bnoLineNumbers\b/.test(meta);
	const editCorner = target ? <EditCorner label="Edit code source" onActivate={() => setEditing(true)} /> : null;
	const fallback = (
		<div className="group/md relative" data-testid="md-code">
			{!displayOnly && !passive && (target ? (
				<div className="absolute top-1.5 right-2 z-10 flex items-start gap-0.5">
					<CopyCorner getText={() => source} label="Copy code" />
					{editCorner}
				</div>
			) : <CopyCorner className="absolute top-1.5 right-2 z-10" getText={() => source} label="Copy code" />)}
			<CodeBlock
				code={source}
				language={language}
				className={className}
				isIncomplete={incomplete}
				startLine={startLine !== undefined && startLine >= 1 ? startLine : undefined}
				lineNumbers={lineNumbers}
			/>
		</div>
	);
	// The plugin corner is a single grid item in RendererMount — a flex span
	// holds copy + edit side by side (a bare fragment would split columns).
	const pluginCorner = target ? (
		<span className="flex items-start gap-0.5">
			<CopyCorner getText={getFence} label="Copy source" />
			{editCorner}
		</span>
	) : <CopyCorner getText={getFence} label="Copy source" />;
	return displayOnly || passive ? fallback : <PluginCodeBlock language={language} source={source} meta={meta} incomplete={incomplete} fallback={fallback}
		getMarkdown={getFence} corner={pluginCorner} />;
}

// ─── Key-idea callouts (the Streamdown `blockquote` override) ────────────────

/** GitHub-style alert markers — the syntax the models already know from a
 *  million READMEs. The PROMPT teaches only [!IMPORTANT] (one emphasis
 *  device, one meaning: load-bearing); the renderer accepts all five and
 *  boxes them identically — a stray [!NOTE] still meant "this deserves
 *  emphasis", and a literal marker line must never leak as text (owner
 *  design, callout round 2026-10-07). */
const ALERT_MARKER_RE = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;

export interface ParsedAlert {
	kind: string;
	/** The blockquote children with the marker line stripped — prose intact. */
	children: ReactNode;
}

const significant = (c: ReactNode) => c !== null && c !== undefined && c !== "" && !(typeof c === "string" && c.trim() === "");

/** The element's markdown tag — Streamdown wraps every block in its own
 *  styled component (MarkdownParagraph, …), so the React type is rarely
 *  the raw "p": the hast node carried in props tells the truth. */
function markdownTag(el: React.ReactElement): string | null {
	if (typeof el.type === "string") return el.type;
	const node = (el.props as { node?: { tagName?: string } }).node;
	return node?.tagName ?? null;
}

/** Pure: does this blockquote open with a GitHub alert marker? Returns the
 *  kind and the children with the marker line removed (the marker's own
 *  paragraph dropped entirely when it stands alone — `> [!IMPORTANT]` then
 *  a blank quote line then content; a standalone marker also drops the
 *  <br> hard-break artifact that carried its line break). Non-alert
 *  blockquotes pass through untouched. Exported for hermetic tests. */
export function parseAlertMarker(children: ReactNode): ParsedAlert | null {
	const list = Array.isArray(children) ? children : [children];
	const para = list.find(significant);
	if (!isValidElement(para) || markdownTag(para) !== "p") return null;
	const inner = (para.props as { children?: ReactNode }).children;
	const innerList = Array.isArray(inner) ? inner : [inner];
	const lead = innerList.find(significant);
	if (typeof lead !== "string") return null;
	const match = ALERT_MARKER_RE.exec(lead);
	if (!match) return null;
	const kind = match[1]!.toLowerCase();
	const stripped = lead.slice(match[0].length);
	// Rebuild the paragraph without the marker line; drop it entirely when
	// the marker stood alone (nothing but the marker text in the paragraph).
	const leadIdxInner = innerList.indexOf(lead);
	const hasFollowing = innerList.some((c, i) => i > leadIdxInner && significant(c));
	let rebuiltPara: ReactNode = null;
	if (stripped.trim() !== "" || hasFollowing) {
		let rest = innerList.map((c) => (c === lead ? (stripped === "" ? null : stripped) : c));
		if (stripped === "") {
			// the hard-break <br> that ended the marker line is now leading junk
			while (rest.length && (rest[0] === null || (isValidElement(rest[0]) && markdownTag(rest[0]) === "br"))) rest = rest.slice(1);
		}
		rebuiltPara = cloneElement(para, {}, ...rest);
	}
	const leadIdx = list.indexOf(para);
	const restChildren = [...list.slice(0, leadIdx), ...(rebuiltPara ? [rebuiltPara] : []), ...list.slice(leadIdx + 1)];
	return { kind, children: restChildren };
}

/** The key-idea callout (owner rulings, 2026-10-07): SHARP corners, a white
 *  stroke, NO background, NO label, NO icon — just the outline. The box
 *  hugs its text (width: fit-content, capped at the column) instead of
 *  stretching full-width into empty space. */
export function MarkdownBlockquote(props: ComponentProps<"blockquote"> & ExtraProps) {
	const { children, node, ...rest } = props;
	const alert = parseAlertMarker(children);
	if (!alert) {
		// Plain-quote ink, stroke and inset are shared with editable prose.
		return (
			<blockquote
				{...rest}
				className="my-4"
				data-streamdown="blockquote"
			>
				{children}
			</blockquote>
		);
	}
	return (
		<div
			data-testid="md-callout"
			data-alert-kind={alert.kind}
			className="my-4 w-fit max-w-full border border-line-strong px-4 py-3 [&> :first-child]:mt-0 [&> :last-child]:mb-0"
		>
			{alert.children}
		</div>
	);
}

// ─── Tables (the Streamdown `table` override) ────────────────────────────────

type HastElement = NonNullable<ExtraProps["node"]>;

/** Literal entity-like text must not decode to a different character on paste. */
function escapeEntityText(value: string): string {
	return value.replace(/&(?=#?[0-9A-Za-z]+;)/g, "\\&");
}

/** Literal cell text, escaped so a pasted copy reads it back as text: no
 *  emphasis, links, math, entities or HTML out of what was plain. Encode
 *  `]` as an entity, not `\]` (a legacy display-math delimiter here), so it
 *  also preserves text within link and image labels. */
function escapeMarkdownText(value: string): string {
	const escaped = value
		.replace(/[\\`*~[<>$|]/g, "\\$&")
		.replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, (match) => match.replace("_", "\\_"));
	return escapeEntityText(escaped).replace(/\]/g, "&#93;");
}

/** A link or image destination: bare when that parses back unchanged, else
 *  the angle-bracket form (which allows spaces and parentheses). */
function markdownDestination(url: string): string {
	return escapeEntityText((/^[^\s()<>\\]*$/.test(url) ? url : `<${url.replace(/[\\<>]/g, "\\$&")}>`).replace(/\|/g, "\\|"));
}

function markdownTitle(title: unknown): string {
	return typeof title === "string" && title ? ` "${escapeEntityText(title.replace(/["\\|]/g, "\\$&"))}"` : "";
}

/** TeX is already source, unlike literal text. In particular an escaped
 *  pipe from the original table is still escaped in dataTex. Add a slash
 *  only before pipes preceded by an even number of slashes, or the copied
 *  cell will split. Fence with a longer dollar run when the TeX has dollars
 *  of its own (as with inline math written with two dollar signs). */
function markdownTableMath(source: string): string {
	const value = source.replace(/(?<!\\)(?:\\\\)*\|/g, run => run.slice(0, -1) + "\\|");
	const fence = "$".repeat(Math.max(0, ...(value.match(/\$+/g) ?? []).map(run => run.length)) + 1);
	const pad = /^\$|\$$|^ .* $/.test(value) ? " " : "";
	return `${fence}${pad}${value}${pad}${fence}`;
}

/** The corner copy for tables: the table's hast node back to GFM Markdown,
 *  keeping inline code, emphasis, strikethrough, links, images, footnote
 *  references, math and alignment; plain text is escaped so it stays plain.
 *  Elements with no Markdown form (inline HTML such as kbd) keep their text.
 *  Not the DOM: rendered links lose their href (link-safety buttons).
 *  Transcript math stamps its raw TeX on the HTML-only KaTeX node. */
export function tableNodeToMarkdown(node: HastElement): string {
	const elements = (element: HastElement) => element.children.filter((child): child is HastElement => child.type === "element");
	const text = (element: HastElement): string => element.children
		.map(child => child.type === "text" ? child.value : child.type === "element" ? text(child) : "").join("");
	const annotationTex = (element: HastElement): string | undefined => {
		if (element.tagName === "annotation" && element.properties?.encoding === "application/x-tex") return text(element);
		for (const child of elements(element)) {
			const source = annotationTex(child);
			if (source !== undefined) return source;
		}
		return undefined;
	};
	const hasClass = (element: HastElement, name: string) => String(element.properties?.className ?? "").split(/[,\s]+/).includes(name);
	const inline = (element: HastElement): string => {
		if (hasClass(element, "katex")) {
			const source = element.properties?.dataTex;
			const tex = typeof source === "string" ? source : annotationTex(element);
			if (tex?.trim()) return markdownTableMath(tex);
			// No source: copy the visual text, not an empty math span or
			// a second copy from legacy MathML markup.
			return escapeMarkdownText(text(elements(element).find(child => hasClass(child, "katex-html")) ?? element));
		}
		if (element.tagName === "code") {
			const value = text(element).replace(/\r\n?|\n/g, " ");
			const fence = "`".repeat(Math.max(0, ...(value.match(/`+/g) ?? []).map(run => run.length)) + 1);
			const pad = /^`|`$/.test(value) || (/^ .* $/.test(value) && /[^ ]/.test(value));
			return `${fence}${pad ? " " : ""}${value.replace(/\|/g, "\\|")}${pad ? " " : ""}${fence}`;
		}
		if (element.tagName === "img") {
			const src = element.properties?.src;
			const alt = escapeMarkdownText(String(element.properties?.alt ?? ""));
			return typeof src === "string" && src ? `![${alt}](${markdownDestination(src)}${markdownTitle(element.properties?.title)})` : alt;
		}
		if (element.tagName === "a" && element.properties?.dataFootnoteRef !== undefined) {
			// GFM footnote reference (`[^label]`): the label is the id after
			// the generated `#…fn-` prefix of its href.
			const label = /fn-(.+)$/.exec(String(element.properties?.href ?? ""))?.[1];
			if (label) {
				try {
					return `[^${decodeURIComponent(label).replace(/\|/g, "\\|")}]`;
				} catch {
					// A malformed reference must not prevent copying the table.
					return escapeMarkdownText(text(element));
				}
			}
		}
		const content = element.children.map(child =>
			child.type === "text" ? escapeMarkdownText(child.value) : child.type === "element" ? inline(child) : ""
		).join("");
		switch (element.tagName) {
			// An empty mark would paste as stray delimiters (`****`), not as
			// an empty emphasis, so it contributes nothing.
			case "strong": return content ? `**${content}**` : "";
			case "em": return content ? `*${content}*` : "";
			case "del": return content ? `~~${content}~~` : "";
			case "a": {
				const href = element.properties?.href;
				return typeof href === "string" && href ? `[${content}](${markdownDestination(href)}${markdownTitle(element.properties?.title)})` : content;
			}
			case "br": return "<br>";
			default: return content;
		}
	};
	const rows = elements(node).flatMap(child =>
		child.tagName === "tr" ? [child] :
		/^(thead|tbody|tfoot)$/.test(child.tagName) ? elements(child).filter(row => row.tagName === "tr") : []
	).map(row => elements(row).filter(cell => cell.tagName === "th" || cell.tagName === "td"));
	const header = rows[0];
	if (!header?.length) return "";
	const alignment = (cell: HastElement | undefined): string => {
		const value = String(cell?.properties?.align ?? "");
		const style = String(cell?.properties?.style ?? "");
		return (value || /(?:^|;)\s*text-align\s*:\s*(left|center|right)\b/i.exec(style)?.[1] || "").toLowerCase();
	};
	const separator = header.map((_, index) => {
		const align = rows.map(row => alignment(row[index])).find(Boolean);
		return align === "left" ? ":---" : align === "center" ? ":---:" : align === "right" ? "---:" : "---";
	});
	const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
	const renderRow = (cells: HastElement[]) => line(cells.map(cell =>
		inline(cell).replace(/\r\n?|\n/g, " ").trim()
	));
	return [renderRow(header), line(separator), ...rows.slice(1).map(renderRow)].join("\n");
}

/** A plain PROSE table: no wrapper box, no button rows — just the table
 *  (streamdown's inner cells keep their padding/typography; the hairline
 *  rules live in globals.css on the data-streamdown attributes) inside a
 *  horizontal-scroller for wide ones, with the corner copy. The copy
 *  serializes the semantic tree, with the library's DOM extractor as fallback. */
export function MarkdownTable(props: ComponentProps<"table"> & ExtraProps) {
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const { children, node, ...rest } = props;
	const ref = useRef<HTMLTableElement>(null);
	const markdown = useMemo(() => !displayOnly && node ? tableNodeToMarkdown(node) : undefined, [displayOnly, node]);
	return (
		<div className="group/md relative my-4" data-testid="md-table">
			{!displayOnly && <CopyCorner
				// Contained in the table's top-right corner (owner note, 2026-09-19:
				// the old -top-3 lifted only half the 24px button above the 12px
				// offset, so it straddled the top outline). 4px inset, z above the
				// cells it hovers over; the scroll container stays under it (the
				// corner is fixed to the wrapper, not the scrolling table).
				className="absolute top-1 right-1 z-10"
				label="Copy table"
				getText={() => markdown ?? (ref.current ? tableDataToMarkdown(extractTableDataFromElement(ref.current)) : "")}
			/>}
			<div className="overflow-x-auto">
				<table
					ref={ref}
					// No text-sm here — the table text runs at the session prose size
				// (owner note, 2026-09-19: streamdown's cells pin their own text-sm
				// 12.5px; globals.css overrides cells to inherit, so tables match the
				// 16px chat text for a consistent look).
					className="w-full border-collapse"
					data-streamdown="table"
					{...rest}
					data-selection-markdown={markdown}
				>
					{children}
				</table>
			</div>
		</div>
	);
}

// ─── Display math (the Streamdown `span` override) ────────────────────────────

/** The TeX source stamped on a formula span's data-tex prop (transcript-math
 *  stamps it for the copy corner; the editor reads the same value). Display
 *  spans carry it on their inner .katex child element, inline spans and
 *  failed formulas on their own props — hence the lookups below. Pure. */
function texFromChildren(children: ReactNode): string {
	const list = Array.isArray(children) ? children : [children];
	for (const child of list) {
		if (isValidElement(child)) {
			const tex = (child.props as Record<string, unknown>)?.["data-tex"];
			if (typeof tex === "string") return tex;
		}
	}
	return "";
}

/** KaTeX display equations are wrapped in a SPAN.katex-display (rehype-katex
 *  renders them as spans with display:block CSS — NOT divs; verified in the
 *  static render). The corner wraps TeX from data-tex (or the legacy MathML
 *  annotation) in standalone display delimiters. No re-parse.
 *  Every other span passes through untouched — except stamped INLINE math
 *  under an edit context, which gains a compact pencil in a plain inline
 *  `relative` wrapper (no layout shift: the pencil is absolutely positioned).
 *  A FAILED display formula renders as span.katex-error (no .katex, no
 *  .katex-display); its display-math stamp keeps it a block-level editable
 *  wrapper like successful display math, while without an edit affordance it
 *  keeps the old passthrough markup. */
export function MathDisplay(props: ComponentProps<"span"> & ExtraProps) {
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const editCtx = useContext(MarkdownEditContext);
	const streaming = useContext(StreamdownContext)?.mode === "streaming";
	const { children, className, node, ...rest } = props;
	const ref = useRef<HTMLSpanElement>(null);
	const [editing, setEditing] = useState(false);
	// Stamped edit coordinates (transcript-math). Consumed here and stripped
	// from every DOM spread below, so spans without an edit affordance are
	// byte-identical to the pre-editor markup (data-tex itself stays).
	const stamp = blockStampFromNode(node);
	const domRest = { ...rest } as Record<string, unknown>;
	delete domRest["data-lh-block-kind"];
	delete domRest["data-lh-block-index"];
	// A failed formula renders as span.katex-error with NO katex-display
	// class, so the markdown-context stamp decides display math when KaTeX
	// gave up (the server still counts it as its display/inline math node).
	const stampedDisplay = stamp?.kind === "display-math";
	const displayResult = className?.includes("katex-display") === true;

	if (!displayResult && !stampedDisplay) {
		const canEditInline = stamp?.kind === "inline-math" && editCtx?.enabled === true && !displayOnly && !streaming;
		if (!canEditInline) {
			return (
				<span className={className} {...domRest}>
					{children}
				</span>
			);
		}
		const tex = (props as Record<string, unknown>)["data-tex"];
		const target: MarkdownBlockEditTarget = {
			kind: "inline-math",
			index: stamp!.index,
			source: typeof tex === "string" ? tex : "",
		};
		return (
			// Plain inline `relative` keeps the paragraph's inline flow intact;
			// only the editing state needs inline-block to host the textarea.
			<span className={cn("group/md relative", editing && "inline-block")}>
				{editing && editCtx ? (
					<BlockSourceEditor target={target} className="min-w-56 align-top" onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
				) : <>
					<EditCorner className="absolute -top-2 -right-2 z-10" label="Edit equation source" onActivate={() => setEditing(true)} />
					<span className={className} {...domRest}>
						{children}
					</span>
				</>}
			</span>
		);
	}

	const getTexCopy = () => {
		const root = ref.current;
		const tex = root?.getAttribute("data-tex")
			?? root?.querySelector(".katex[data-tex]")?.getAttribute("data-tex")
			?? root?.querySelector("[data-tex]")?.getAttribute("data-tex")
			?? root?.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
		return tex ? `$$\n${tex}\n$$` : "";
	};
	const canEditDisplay = stampedDisplay && editCtx?.enabled === true && !displayOnly && !streaming;
	// Successful display math carries the TeX on its inner .katex child; a
	// failed one has only itself, and domRest keeps its stamped data-tex.
	const texProp = (props as Record<string, unknown>)["data-tex"];
	const target: MarkdownBlockEditTarget | null = canEditDisplay
		? { kind: "display-math", index: stamp!.index, source: typeof texProp === "string" ? texProp : texFromChildren(children) }
		: null;
	if (!displayResult && !target) {
		// Failed formula without an edit affordance: the pre-editor markup.
		return (
			<span className={className} {...domRest}>
				{children}
			</span>
		);
	}
	return (
		// BLOCK, not inline: the katex-display child is itself display:block
		// (KaTeX's CSS), and an inline wrapper around a block child gets
		// FRAGMENTED by the anonymous-block rules — the absolutely positioned
		// corner then has no clean containing block and pointer events never
		// land on it (owner report: the math corner neither highlights on hover
		// nor copies; everything else works). display:block gives the corner a
		// real box; z-10 keeps it above the equation spans it overlays.
		<span className="group/md relative block z-0" data-testid="md-math">
			{!displayOnly && !editing && (target ? (
				<div className="absolute top-0 right-0 z-10 flex items-start gap-0.5">
					<CopyCorner label="Copy equation source" getText={getTexCopy} />
					<EditCorner label="Edit equation source" onActivate={() => setEditing(true)} />
				</div>
			) : <CopyCorner
				className="absolute top-0 right-0 z-10"
				label="Copy equation source"
				getText={getTexCopy}
			/>)}
			{editing && target && editCtx ? (
				<BlockSourceEditor target={target} onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
			) : (
				<span ref={ref} className={className} {...domRest}>
					{children}
				</span>
			)}
		</span>
	);
}

// ─── The stable override set (module identity: Streamdown is memoized) ────────

/** Bold as the REAL element (appearance fix, 2026-09-23): streamdown's
 *  default `strong` renders `<span class="font-semibold" data-streamdown=
 *  "strong">` — and `.lh-prose :where(strong, b)` matches strong/b
 *  ELEMENTS, so neither the factory ink (#ee928c) nor a settings
 *  boldColor ever landed on bold text (italic worked: streamdown leaves
 *  `em` native). Rendering the semantic element restores screen-reader
 *  emphasis AND lets the designed token rule apply unmodified — color
 *  --lh-ink-strong, weight 700 (beating the old 600 utility). */
export function MarkdownStrong(props: ComponentProps<"strong"> & ExtraProps) {
	const { children, className, node, ...rest } = props;
	return (
		<strong data-streamdown="strong" className={className} {...rest}>
			{children}
		</strong>
	);
}

export const mdComponents = {
	code: MarkdownCode,
	table: MarkdownTable,
	span: MathDisplay,
	strong: MarkdownStrong,
	blockquote: MarkdownBlockquote,
};
