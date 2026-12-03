"use client";

// Streamdown's boxed chrome is replaced by these overrides. Each block gets one hover-revealed copy icon that copies
// its source (table → Markdown, code → text, mermaid → chart source, math → TeX).

import { cloneElement, createContext, isValidElement, useContext, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { CheckIcon, CopyIcon, MaximizeIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
	CodeBlock,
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
import { BUILTIN_MERMAID_LANGUAGE } from "@/components/tool-renderers";

/** Local rendering profile for host-mounted, display-only Markdown. Ordinary
 * transcript rendering (including SSR/static Streamdown) stays interactive. */
export const MarkdownDisplayOnlyContext = createContext(false);

/** navigator.clipboard needs a permission Electron must grant, and stale browsers reject, so fall back to a
 *  hidden-textarea execCommand. Returns whether the copy landed. */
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

/** The consumer's wrapper carries the named `group/md`: the message container is also a `group`, and an unnamed
 *  group-hover would light every corner at once. */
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

/** A bare string usually; an element wrapping a string when rehype nests it. */
export function codeSource(children: ReactNode): string {
	if (typeof children === "string") return children;
	if (typeof children === "number") return String(children);
	if (isValidElement(children)) {
		const inner = (children.props as { children?: ReactNode }).children;
		if (typeof inner === "string") return inner;
	}
	return "";
}

/** While the fence is still streaming, a quiet skeleton avoids doomed parses. */
function MermaidInline({ chart }: { chart: string }) {
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const chartId = useId();
	const holderRef = useRef<HTMLDivElement>(null);
	const [attempt, setAttempt] = useState(0);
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
	// The cap is in em (natural width / 16px) while svg.pele is width:100%, so diagram text tracks the reading
	// font size and still shrinks in narrow columns.
	const capEm = useMemo(() => (svg ? chartSize(svg).w / MERMAID_FONT_SIZE : null), [svg]);

	if (incomplete) {
		return (
			<div data-testid="md-mermaid" className="my-4 flex justify-center p-4" aria-busy="true">
				<span className="inline-block size-4 animate-spin rounded-full border border-current border-b-2 text-muted-foreground" />
			</div>
		);
	}
	if (error !== null) {
		return <MermaidError chart={chart} error={error} retry={() => setAttempt((a) => a + 1)} displayOnly={displayOnly} />;
	}
	return (
		// data-streamdown="mermaid" keeps the house CSS hook (the svg
		// width/max-width rules in globals.css) alive for this app-owned block.
		<div data-testid="md-mermaid" data-streamdown="mermaid" className="group/md relative my-4">
			<div
				ref={holderRef}
				className="mx-auto flex w-full justify-center"
				style={capEm === null ? undefined : { maxWidth: `${capEm}em` }}
				dangerouslySetInnerHTML={{ __html: svg ?? "" }}
			/>
			{!displayOnly && <div className="absolute top-0 right-0 flex items-start gap-0.5">
				<CopyCorner getText={() => chart} label="Copy diagram source" />
				{overlay && (
					<Hint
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
		</div>
	);
}

/** Block fences render CodeBlock with no children so its sticky button row never mounts. */
export function MarkdownCode(props: ComponentProps<"code"> & ExtraProps) {
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const incomplete = useIsCodeFenceIncomplete();
	const { children, className, node, ...rest } = props;

	// Inline code: no data-block (the pre handler stamps block fences only).
	if (!("data-block" in props)) {
		return (
			<code className={cn("rounded px-1.5 py-0.5 font-mono text-sm text-(--lh-ink-code)", className)} data-streamdown="inline-code" {...rest}>
				{children}
			</code>
		);
	}

	const language = /language-([^\s]+)/.exec(className ?? "")?.[1] ?? "";
	const meta = (node?.properties?.metastring as string | undefined) ?? "";
	const source = codeSource(children);

	if (language === BUILTIN_MERMAID_LANGUAGE) return <MermaidInline chart={source} />;

	const startMatch = /startLine=(\d+)/.exec(meta);
	const startLine = startMatch ? Number.parseInt(startMatch[1]!, 10) : undefined;
	const lineNumbers = !/\bnoLineNumbers\b/.test(meta);
	return (
		<div className="group/md relative" data-testid="md-code">
			{!displayOnly && <CopyCorner className="absolute top-1.5 right-2 z-10" getText={() => source} label="Copy code" />}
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
}

// The prompt teaches only [!IMPORTANT], but all five markers box identically: a literal marker line must never leak as text.
const ALERT_MARKER_RE = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;

export interface ParsedAlert {
	kind: string;
	children: ReactNode;
}

const significant = (c: ReactNode) => c !== null && c !== undefined && c !== "" && !(typeof c === "string" && c.trim() === "");

/** Streamdown wraps every block in its own component, so read the tag from the hast node, not the React type. */
function markdownTag(el: React.ReactElement): string | null {
	if (typeof el.type === "string") return el.type;
	const node = (el.props as { node?: { tagName?: string } }).node;
	return node?.tagName ?? null;
}

/** A standalone marker paragraph is dropped along with its trailing <br>. Null for non-alert blockquotes. */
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

/** The box hugs its text (fit-content, capped at the column) instead of stretching full width. */
export function MarkdownBlockquote(props: ComponentProps<"blockquote"> & ExtraProps) {
	const { children, node, ...rest } = props;
	const alert = parseAlertMarker(children);
	if (!alert) {
		// Overriding `blockquote` displaced Streamdown's styled component, so its default classes are restored here verbatim.
		return (
			<blockquote
				{...rest}
				className="my-4 border-l-4 border-muted-foreground/30 pl-4 text-muted-foreground italic"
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

/** The copy serializes the real DOM table with the library's own extractor. */
export function MarkdownTable(props: ComponentProps<"table"> & ExtraProps) {
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const { children, node, ...rest } = props;
	const ref = useRef<HTMLTableElement>(null);
	return (
		<div className="group/md relative my-4" data-testid="md-table">
			{!displayOnly && <CopyCorner
				// Pinned to the wrapper, not the scrolling table.
				className="absolute top-1 right-1 z-10"
				label="Copy table"
				getText={() => (ref.current ? tableDataToMarkdown(extractTableDataFromElement(ref.current)) : "")}
			/>}
			<div className="overflow-x-auto">
				<table
					ref={ref}
					// globals.css makes cells inherit the prose size instead of Streamdown's text-sm.
					className="w-full border-collapse"
					data-streamdown="table"
					{...rest}
				>
					{children}
				</table>
			</div>
		</div>
	);
}

/** rehype-katex renders display math as span.katex-display (display:block), not divs. Copies TeX from data-tex,
 *  falling back to the MathML annotation. */
export function MathDisplay(props: ComponentProps<"span"> & ExtraProps) {
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const { children, className, node, ...rest } = props;
	const ref = useRef<HTMLSpanElement>(null);
	if (!className?.includes("katex-display")) {
		return (
			<span className={className} {...rest}>
				{children}
			</span>
		);
	}
	return (
		// Block, not inline: an inline wrapper around the display:block child fragments, leaving the absolute corner
		// without a clean containing block, so it gets no hover or clicks.
		<span className="group/md relative block z-0" data-testid="md-math">
			{!displayOnly && <CopyCorner
				className="absolute top-0 right-0 z-10"
				label="Copy equation source"
				getText={() => ref.current?.querySelector(".katex[data-tex]")?.getAttribute("data-tex")
					?? ref.current?.querySelector('annotation[encoding="application/x-tex"]')?.textContent
					?? ""}
			/>}
			<span ref={ref} className={className} {...rest}>
				{children}
			</span>
		</span>
	);
}

// Stable module identity: Streamdown is memoized.

/** Render the real element: `.lh-prose :where(strong, b)` matches elements, and Streamdown's default renders a span. */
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
