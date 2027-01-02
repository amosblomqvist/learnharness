"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { fuzzyScore } from "@/src/core";
import { composingQuestionKey } from "@/components/plugin-question-keys";

/** The model picker's search, arrow-walk, row styling and scrolling machine.
 * Models and dictation languages supply only their catalog and row content.
 * The caller owns the shared MenuShell and dismissal behavior. */
export function SearchMenuList<T>({
	items, itemKey, searchTerms, compare, prioritize, isSelected, onPick, renderItem,
	searchTestid, listTestid, optionTestid, placeholder, ariaLabel, loading, empty, emptyAction,
	disabled = false, requireQueryOrHighlight = false, listbox,
}: {
	items: readonly T[] | undefined;
	itemKey: (item: T) => string;
	searchTerms: (item: T) => string[];
	compare?: (a: T, b: T) => number;
	/** Optional grouping key: items it answers true for sort ahead of the
	 *  rest, fuzzy rank still deciding within each group (a stable partition,
	 *  never a filter — nothing is hidden). */
	prioritize?: (item: T) => boolean;
	isSelected: (item: T) => boolean;
	onPick: (item: T) => void;
	renderItem: (item: T, searching: boolean) => ReactNode;
	searchTestid: string;
	listTestid: string;
	optionTestid: (item: T) => string;
	placeholder: string;
	ariaLabel?: string;
	loading?: string;
	empty: string;
	/** Optional button under the no-match line. Down enters it and the
	 *  caller can return focus to search without a native Tab traversal. */
	emptyAction?: (buttonRef: RefObject<HTMLButtonElement | null>, focusSearch: () => void) => ReactNode;
	disabled?: boolean;
	/** Enter needs a non-blank query or a highlighted result. */
	requireQueryOrHighlight?: boolean;
	/** Opt-in combobox semantics when the input keeps focus during option navigation. */
	listbox?: { optionLabel: (item: T) => string };
}) {
	const listId = useId();
	const optionId = (item: T) => `${listId}-${itemKey(item)}`;
	const [query, setQuery] = useState("");
	const [activeKey, setActiveKey] = useState<string | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const emptyActionRef = useRef<HTMLButtonElement>(null);
	const listRef = useRef<HTMLUListElement>(null);
	const focusSearch = () => searchRef.current?.focus();

	useEffect(() => { searchRef.current?.focus(); }, []);

	const searching = query.trim() !== "";
	const results = (items ?? [])
		.map((item) => ({ item, score: fuzzyScore(query, ...searchTerms(item)) }))
		.filter((result) => result.score !== null)
		.sort(
			(a, b) =>
				(prioritize ? Number(prioritize(b.item)) - Number(prioritize(a.item)) : 0) ||
				b.score! - a.score! ||
				(compare?.(a.item, b.item) ?? 0),
		)
		.map(({ item }) => item);
	// Live catalog changes may reorder or remove options while search keeps
	// focus. Keep the walked item, never let its old index pick a new item.
	const menuIdx = activeKey === null ? -1 : results.findIndex((item) => itemKey(item) === activeKey);
	const highlighted = results[menuIdx];
	useEffect(() => {
		if (menuIdx < 0) return;
		listRef.current?.querySelector(`[data-idx="${menuIdx}"]`)?.scrollIntoView({ block: "nearest" });
	}, [activeKey, menuIdx]);

	return <>
		<input
			type="text"
			ref={searchRef}
			data-testid={searchTestid}
			aria-label={ariaLabel}
			role={listbox ? "combobox" : undefined}
			aria-expanded={listbox ? true : undefined}
			aria-controls={listbox ? listId : undefined}
			aria-autocomplete={listbox ? "list" : undefined}
			aria-activedescendant={listbox && highlighted !== undefined ? optionId(highlighted) : undefined}
			value={query}
			disabled={disabled}
			onChange={(event) => { setQuery(event.target.value); setActiveKey(null); }}
			onKeyDown={(event) => {
				if (composingQuestionKey(event)) return;
				const { key } = event;
				if (key === "ArrowDown" || key === "ArrowUp") {
					event.preventDefault();
					event.stopPropagation();
					if (disabled) return;
					if (results.length === 0) {
						const action = emptyActionRef.current;
						if (key === "ArrowDown" && action && !action.disabled) action.focus();
						return;
					}
					setActiveKey((previous) => {
						const i = previous === null ? -1 : results.findIndex((item) => itemKey(item) === previous);
						const next = key === "ArrowDown" ? Math.min(i + 1, results.length - 1)
							: i < 0 ? results.length - 1 : Math.max(i - 1, 0);
						return itemKey(results[next]!);
					});
				} else if (key === "Enter") {
					const chosen = activeKey === null ? results[0] : highlighted;
					if (!disabled && chosen !== undefined && (!requireQueryOrHighlight || searching || menuIdx >= 0)) {
						event.preventDefault();
						event.stopPropagation();
						onPick(chosen);
					}
				}
			}}
			placeholder={placeholder}
			className="lh-input mb-1.5 w-full rounded-lg border bg-background px-2 py-1.5 text-foreground outline-none focus:ring-1 focus:ring-ring"
		/>
		{!items && loading && <div className="px-2 py-3 text-center text-muted-foreground">{loading}</div>}
		{items && results.length === 0 && <div className="px-2 py-3 text-center text-muted-foreground">{empty}{!disabled && emptyAction?.(emptyActionRef, focusSearch)}</div>}
		<ul ref={listRef} id={listbox ? listId : undefined} role={listbox ? "listbox" : undefined}
			aria-label={listbox ? ariaLabel : undefined} data-testid={listTestid} className="flex max-h-72 flex-col overflow-y-auto px-1">
			{results.map((item, i) => <li key={itemKey(item)} role={listbox ? "presentation" : undefined}>
				<button
					type="button"
					id={listbox ? optionId(item) : undefined}
					role={listbox ? "option" : undefined}
					tabIndex={listbox ? -1 : undefined}
					aria-label={listbox?.optionLabel(item)}
					aria-selected={listbox ? isSelected(item) : undefined}
					data-testid={optionTestid(item)}
					data-idx={i}
					disabled={disabled}
					onClick={() => onPick(item)}
					className={`flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-muted ${
						i === menuIdx ? "bg-accent/40 ring-1 ring-inset ring-border" : ""
					}${isSelected(item) && i !== menuIdx ? " bg-muted/60" : ""}`}
				>{renderItem(item, searching)}</button>
			</li>)}
		</ul>
	</>;
}
