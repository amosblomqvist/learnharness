"use client";

import { useSyncExternalStore, type ComponentPropsWithRef } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { bindingForAction, formatBinding, type KeyAction } from "@/src/core";
import { cn } from "@/lib/utils";

/**
 * The app's one search box (owner, 2026-12-02: the search boxes' "size/looks
 * look offputting compared to the rest of the app"). Interface type (Inter,
 * 13 px), a quiet magnifier, a hairline border that warms on hover and
 * focus like the other controls, and no native search clear button or
 * focus ring.
 *
 * - `bar` (28 px) sits in title bars and toolbars; `menu` (32 px, full
 *   width) heads a dropdown list.
 * - `shortcut` shows the action's live key ("⌘F") at the right while the
 *   box is empty and unfocused.
 * - `onClear` adds a small ✕ while there is text.
 *
 * Every other prop goes to the <input>, so ids, test ids, refs and key
 * handlers stay where callers expect them.
 */
export function SearchField({
	variant = "bar",
	shortcut,
	onClear,
	className,
	inputClassName,
	value,
	...input
}: Omit<ComponentPropsWithRef<"input">, "className"> & {
	variant?: "bar" | "menu";
	shortcut?: KeyAction;
	onClear?: () => void;
	/** The box (width, margins). */
	className?: string;
	inputClassName?: string;
}) {
	// The key shown depends on this device's rebinds and platform: after mount only.
	const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
	const key = mounted && shortcut ? formatBinding(bindingForAction(shortcut)) : "";
	const filled = typeof value === "string" ? value.length > 0 : value !== undefined && value !== null;
	return (
		<div
			data-slot="search-field"
			className={cn(
				"group/search flex cursor-text items-center gap-2 rounded-md border border-border px-2.5 font-ui text-[13px] text-foreground transition-colors duration-100",
				"hover:bg-jlt-hover focus-within:border-jlt-faint focus-within:bg-transparent has-[input:disabled]:pointer-events-none has-[input:disabled]:opacity-50",
				variant === "menu" ? "h-8 w-full" : "h-7",
				className,
			)}
			onMouseDown={(event) => {
				// Clicking the padding or the icon focuses the field.
				if (event.target === event.currentTarget || (event.target as Element).closest("svg")) {
					event.preventDefault();
					event.currentTarget.querySelector("input")?.focus();
				}
			}}
		>
			<SearchIcon aria-hidden className="size-3.5 shrink-0 text-jlt-faint transition-colors duration-100 group-focus-within/search:text-jlt-mute" />
			<input
				spellCheck={false}
				autoComplete="off"
				{...input}
				value={value}
				className={cn("h-full min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-jlt-faint", inputClassName)}
			/>
			{filled && onClear ? (
				<button
					type="button"
					aria-label="Clear search"
					tabIndex={-1}
					onMouseDown={(event) => event.preventDefault()}
					onClick={onClear}
					className="-mr-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-jlt-faint transition-colors duration-100 hover:bg-jlt-active hover:text-foreground"
				>
					<XIcon aria-hidden className="size-3" />
				</button>
			) : key && !filled ? (
				<kbd aria-hidden className="shrink-0 font-mono text-[10.5px] text-jlt-faint group-focus-within/search:hidden">{key}</kbd>
			) : null}
		</div>
	);
}

const noSubscribe = () => () => {};
