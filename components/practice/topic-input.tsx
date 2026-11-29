"use client";

import { useMemo, useRef, useState } from "react";
import { XIcon } from "lucide-react";
import type { PracticeTopic } from "@/src/core";
import { matchSuggestions, type TopicSuggestion } from "./topic-suggestions";

/** Topic chips: type and press Enter (or a comma), or pick a suggestion
 *  from the graph. Backspace on an empty field removes the last chip. */
export function TopicInput({ topics, onChange, suggestions }: {
	topics: PracticeTopic[];
	onChange: (next: PracticeTopic[]) => void;
	suggestions: readonly TopicSuggestion[];
}) {
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const [open, setOpen] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const matches = useMemo(() => matchSuggestions(suggestions, query, topics.map((t) => t.label)), [suggestions, query, topics]);
	const typed = query.trim().replace(/,$/, "");
	const items: TopicSuggestion[] = typed
		? [...matches, ...(matches.some((m) => m.label.toLowerCase() === typed.toLowerCase()) ? [] : [{ label: typed, meta: "Not in your graph yet, add as written", claimIds: [] }])]
		: [];
	const shown = open && items.length > 0;

	const add = (s: TopicSuggestion | undefined) => {
		if (!s) return;
		if (!topics.some((t) => t.label.toLowerCase() === s.label.toLowerCase())) onChange([...topics, { label: s.label, claimIds: s.claimIds }]);
		setQuery("");
		setActive(0);
	};

	return (
		<div className="relative">
			<div
				data-testid="topic-field"
				onClick={() => inputRef.current?.focus()}
				className="flex min-h-10 flex-wrap items-center gap-1 rounded-sm border border-border bg-jlt-sunk px-2 py-1.5 focus-within:border-jlt-faint"
			>
				{topics.map((t, i) => (
					<span key={`${t.label}:${i}`} data-testid="topic-chip" className="inline-flex max-w-full items-center gap-1 rounded-sm bg-jlt-active py-0.5 pr-1 pl-2 font-ui text-[13px] text-foreground">
						<span className="truncate">{t.label}</span>
						<button type="button" aria-label={`Remove ${t.label}`} onClick={(e) => { e.stopPropagation(); onChange(topics.filter((_, j) => j !== i)); }}
							className="flex size-4 items-center justify-center rounded-sm text-jlt-mute hover:text-foreground">
							<XIcon className="size-3" />
						</button>
					</span>
				))}
				<input
					ref={inputRef}
					value={query}
					aria-label="Topics"
					placeholder={topics.length ? "" : "Type and press Enter, or pick a suggestion"}
					onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
					onFocus={() => setOpen(true)}
					onBlur={() => window.setTimeout(() => setOpen(false), 100)}
					onKeyDown={(e) => {
						if (e.key === "ArrowDown" && shown) { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
						else if (e.key === "ArrowUp" && shown) { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
						else if ((e.key === "Enter" || e.key === ",") && typed) { e.preventDefault(); add(items[Math.min(active, items.length - 1)]); }
						else if (e.key === "Backspace" && !query && topics.length) onChange(topics.slice(0, -1));
						else if (e.key === "Escape" && shown) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
					}}
					className="min-w-32 flex-1 bg-transparent py-0.5 font-ui text-sm text-foreground outline-none placeholder:text-jlt-faint"
				/>
			</div>
			{shown && (
				<div role="listbox" aria-label="Topic suggestions" className="lh-pop absolute top-full right-0 left-0 z-30 mt-1 flex flex-col gap-0.5 rounded-md border bg-card p-1">
					{items.map((s, i) => (
						<button key={`${s.label}:${s.meta}`} type="button" role="option" aria-selected={i === active}
							onMouseDown={(e) => { e.preventDefault(); add(s); }}
							onMouseEnter={() => setActive(i)}
							className={`flex items-baseline justify-between gap-3 rounded-sm px-2 py-1.5 text-left font-ui text-[13px] ${i === active ? "bg-jlt-active text-foreground" : "text-jlt-strong"}`}>
							<span className="min-w-0 truncate">{s.label}</span>
							<span className="shrink-0 text-xs text-jlt-faint">{s.meta}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}
