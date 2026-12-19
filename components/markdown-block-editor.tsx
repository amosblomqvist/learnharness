"use client";

/**
 * INLINE EDITING OF MARKDOWN BLOCKS (owner-approved): every fenced code
 * block, Mermaid diagram, display equation and inline equation in a LIVE
 * assistant transcript becomes editable through a pencil in the block's
 * existing hover corner (components/md-blocks.tsx). The edit swaps the block
 * body for a textarea; Save/Cancel (or Ctrl/Cmd+Enter / Escape) goes through
 * the context-supplied async callback — there is NO model repair, and the
 * pre-existing Mermaid Retry stays as-is.
 *
 * WHO LOCKS THE DOOR: chat.tsx wraps each assistant MessageResponse in
 * MarkdownEditContext with `enabled` + `saveEdit`. Everywhere else (host
 * snapshots, passive documents, tool content, SSR/static tests) NO provider
 * is mounted and the components render exactly as before — the same rule the
 * copy corners already follow. Components additionally refuse while
 * display-only, passive, or mid-stream (incomplete fence).
 *
 * DETERMINISTIC INDICES: the save API locates a block by {kind, index},
 * index counting blocks of that kind in the markdown text (code excluding
 * mermaid; mermaid; display-math; inline-math) in document order. Two
 * rehype-time stampers assign those indices onto HAST properties BEFORE any
 * React render — never mutable render-time counters (StrictMode double
 * renders would drift them):
 *   - rehypeStampBlockIndices (below, registered in streamdownRehypePlugins
 *     for code/mermaid fences) walks pre-KaTeX HAST in document order.
 *   - transcript-math stamps display/inline math in its post-KaTeX pass,
 *     which collects tokens in the same document order.
 * The stamps ride node.properties (read via blockStampFromNode) and are
 * stripped from DOM spreads in md-blocks, so read-only markup is unchanged.
 */

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { PencilIcon } from "lucide-react";
import type { Element, Root } from "hast";
import type { Plugin } from "unified";
import { cn } from "@/lib/utils";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { Button } from "@/components/ui/button";

export type EditableMarkdownBlockKind = "code" | "mermaid" | "display-math" | "inline-math";

export interface MarkdownBlockEditTarget {
	kind: EditableMarkdownBlockKind;
	/** zero-based index among rendered blocks of the same kind in this MarkdownResponse render */
	index: number;
	/** raw source body WITHOUT fence/math delimiters, normalized (strip the single trailing LF Streamdown adds to code children for code/mermaid; math body without delimiters) */
	source: string;
}

export interface MarkdownEditContextValue {
	/** false on read-only/frozen surfaces or when editing is otherwise unavailable */
	enabled: boolean;
	/** Persist edited source for this block. Throw Error(message) on failure. */
	saveEdit(target: MarkdownBlockEditTarget, nextSource: string): Promise<void>;
}

export const MarkdownEditContext: React.Context<MarkdownEditContextValue | null> =
	createContext<MarkdownEditContextValue | null>(null);

/** Corner aria-label per kind — the pencil's name matches its copy twin
 *  ("Copy code source" / "Copy diagram source" / "Copy equation source"). */
export const blockEditLabels: Record<EditableMarkdownBlockKind, string> = {
	code: "Edit code source",
	mermaid: "Edit diagram source",
	"display-math": "Edit equation source",
	"inline-math": "Edit equation source",
};

/** The single trailing LF Streamdown/mdast appends to fence children:
 *  "const a = 1;\n" edits as "const a = 1;" — the raw body minus exactly one
 *  line ending (a body that genuinely ends in a blank line keeps it). */
export function normalizeBlockSource(source: string): string {
	return source.replace(/\r?\n$/, "");
}

// ─── Index stamping ──────────────────────────────────────────────────────────

/** HAST property names carrying the edit coordinates. hast-util-to-jsx-runtime
 *  surfaces them to components as `data-lh-block-kind` / `data-lh-block-index`
 *  props; the components read node.properties instead (see blockStampFromNode)
 *  and strip the dashed props from DOM spreads so read-only markup is
 *  byte-identical. transcript-math.ts stamps the math kinds under the same
 *  names — keep the three sites in sync (covered by the editor tests). */
export const BLOCK_KIND_PROP = "dataLhBlockKind";
export const BLOCK_INDEX_PROP = "dataLhBlockIndex";

const BLOCK_KINDS: readonly EditableMarkdownBlockKind[] = ["code", "mermaid", "display-math", "inline-math"];

/** The stamped {kind, index} off a HAST element's properties, or null when the
 *  element carries no valid stamp (direct unit renders, passive pipelines
 *  without the stamping plugin, nested KaTeX internals). Pure. */
export function blockStampFromNode(
	node: { properties?: Record<string, unknown> } | null | undefined,
): { kind: EditableMarkdownBlockKind; index: number } | null {
	const properties = node?.properties;
	if (!properties) return null;
	const kind = properties[BLOCK_KIND_PROP];
	if (typeof kind !== "string" || !(BLOCK_KINDS as readonly string[]).includes(kind)) return null;
	const rawIndex = properties[BLOCK_INDEX_PROP];
	const index = typeof rawIndex === "number" ? rawIndex : typeof rawIndex === "string" ? Number(rawIndex) : NaN;
	if (!Number.isInteger(index) || index < 0) return null;
	return { kind: kind as EditableMarkdownBlockKind, index };
}

/** Mirrors BUILTIN_MERMAID_LANGUAGE (components/plugin-renderers.tsx) — kept a
 *  literal here so this module stays out of the plugin-host import graph. */
const MERMAID_LANGUAGE = "mermaid";

/** Rehype plugin: walk the pre-KaTeX tree in document order and stamp every
 *  code fence (`pre > code`) with its per-kind index — "code" excludes
 *  mermaid fences, which count separately; math tokens (also `pre > code`
 *  for display, bare `code` for inline) are skipped here and stamped by
 *  transcript-math instead. Registered LAST in streamdownRehypePlugins, so
 *  it runs after sanitize/harden (stamps survive) and before rehype-katex
 *  (Streamdown appends the math plugin after the user list). */
export const rehypeStampBlockIndices: Plugin<[], Root> = () => (tree) => {
	const counters: Record<"code" | "mermaid", number> = { code: 0, mermaid: 0 };
	const visit = (parent: Root | Element): void => {
		for (const child of parent.children) {
			if (child.type !== "element") continue;
			if (child.tagName === "pre") {
				const code = child.children.find(
					(c): c is Element => c.type === "element" && c.tagName === "code",
				);
				if (code) {
					const classes = Array.isArray(code.properties.className)
						? code.properties.className.map(String)
						: [];
					const isMath = classes.includes("language-math")
						|| classes.includes("math-display")
						|| classes.includes("math-inline");
					if (!isMath) {
						const language = classes.find((c) => c.startsWith("language-"))?.slice("language-".length) ?? "";
						const kind: "code" | "mermaid" = language.toLowerCase() === MERMAID_LANGUAGE ? "mermaid" : "code";
						code.properties[BLOCK_KIND_PROP] = kind;
						code.properties[BLOCK_INDEX_PROP] = String(counters[kind]++);
					}
				}
				continue;
			}
			visit(child);
		}
	};
	visit(tree);
};

// ─── The pencil ──────────────────────────────────────────────────────────────

/** The hover-reveal pencil twin of CopyCorner (components/md-blocks.tsx): same
 *  size, same named-group reveal, same blur-after-pointer-click hygiene. The
 *  CONSUMER's wrapper carries `group/md relative` and positions this via
 *  className. onActivate opens the inline editor (BlockSourceEditor). */
export function EditCorner({
	label,
	className,
	onActivate,
}: {
	label: string;
	className?: string;
	onActivate: () => void;
}) {
	return (
		<span className={cn("relative inline-flex", className)}>
			<button
				type="button"
				aria-label={label}
				data-testid="md-edit"
				className="flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/md:opacity-100"
				onClick={(e) => {
					blurAfterPointerClick(e);
					onActivate();
				}}
			>
				<PencilIcon className="size-3.5" />
			</button>
		</span>
	);
}

// ─── The inline editor ───────────────────────────────────────────────────────

/** Inline textarea editor replacing a block while editing. Prefilled with the
 *  target's normalized source (kept in local state across parent rerenders —
 *  a streaming tick must never clobber an in-progress edit). Save is enabled
 *  only for a CHANGED source; code/mermaid may be emptied, math may not
 *  (empty TeX is never a valid equation — inline validation message). Ctrl/
 *  Cmd+Enter saves, Escape cancels. A rejected saveEdit keeps the editor open
 *  with the API's message (role="alert"); a resolved save hands closing back
 *  to the parent (onSaved) while the transcript refreshes from new props. */
export function BlockSourceEditor({
	target,
	onCancel,
	onSaved,
	className,
}: {
	target: MarkdownBlockEditTarget;
	onCancel: () => void;
	onSaved: () => void;
	className?: string;
}) {
	const editCtx = useContext(MarkdownEditContext);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const [value, setValue] = useState(target.source);
	const [saving, setSaving] = useState(false);
	const [apiError, setApiError] = useState<string | null>(null);

	// The editor IS a text field the user came to type in — take the caret
	// (with the whole source selected, so typing replaces it). Duck-typed
	// like focus-hygiene: the linkedom test DOM has no textarea.select().
	useEffect(() => {
		const el = textareaRef.current as { focus?: () => void; select?: () => void } | null;
		el?.focus?.();
		el?.select?.();
	}, []);

	const isMath = target.kind === "display-math" || target.kind === "inline-math";
	const emptyMath = isMath && value.trim() === "";
	const dirty = value !== target.source;
	const canSave = editCtx?.enabled === true && !saving && dirty && !emptyMath;
	// One alert at a time: local validation wins while the field is empty.
	const alertText = emptyMath ? "Equation source can't be empty." : apiError;

	const save = async (): Promise<void> => {
		if (!canSave || !editCtx) return;
		setSaving(true);
		setApiError(null);
		try {
			await editCtx.saveEdit(target, value);
			setSaving(false);
			onSaved();
		} catch (error) {
			setApiError(error instanceof Error ? error.message : String(error));
			setSaving(false);
		}
	};

	// A <span> flex column, not <div>: the inline-math editor lives inside a
	// paragraph <p>, where a div would be invalid nesting (React warns).
	return (
		<span className={cn("flex flex-col gap-2", className)}>
			<textarea
				ref={textareaRef}
				data-testid="md-edit-input"
				aria-label={blockEditLabels[target.kind]}
				value={value}
				rows={Math.min(12, Math.max(2, value.split("\n").length))}
				spellCheck={false}
				className="w-full rounded-lg border border-input bg-muted/50 p-3 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
				// onInput, not onChange: identical for text fields in browsers,
				// and the only one React delivers under the linkedom test DOM
				// (its onChange is feature-gated on `'oninput' in document`).
				onInput={(e) => {
					setValue(e.currentTarget.value);
					setApiError(null);
				}}
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						e.preventDefault();
						if (!saving) onCancel();
					} else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
						e.preventDefault();
						void save();
					}
				}}
			/>
			{alertText && (
				<span role="alert" className="block text-xs text-destructive">
					{alertText}
				</span>
			)}
			<span className="flex items-center justify-end gap-2">
				<Button
					type="button"
					size="sm"
					variant="ghost"
					data-testid="md-edit-cancel"
					disabled={saving}
					onClick={onCancel}
				>
					Cancel
				</Button>
				<Button
					type="button"
					size="sm"
					data-testid="md-edit-save"
					disabled={!canSave}
					onClick={() => void save()}
				>
					{saving ? "Saving…" : "Save"}
				</Button>
			</span>
		</span>
	);
}
