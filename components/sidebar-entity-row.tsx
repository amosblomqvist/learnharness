"use client";

import { useState, useRef, useEffect, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { AlertTriangleIcon } from "lucide-react";
import { timeAgo } from "@/components/sidebar";
import { cn } from "@/lib/utils";
import { useAppearance } from "@/components/settings/appearance";
import { Hint } from "@/components/ui/hint";

/** Shared sidebar row shell for directory entities (workspaces, plugin pages). */
export function EntityRow({
	title,
	updatedAt,
	availability,
	active,
	kbdSelected,
	onOpen,
	onContextMenu,
	folderPath,
	style,
	testId,
	folderPathTestId,
	ariaLabel,
	dataAttrs,
	icon,
}: {
	title: string;
	updatedAt: string;
	availability?: string;
	active: boolean;
	kbdSelected: boolean;
	onOpen: () => void;
	onContextMenu?: (e: MouseEvent<HTMLButtonElement>) => void;
	folderPath?: string | null;
	style?: CSSProperties;
	testId: string;
	folderPathTestId: string;
	ariaLabel: string;
	dataAttrs: Record<`data-${string}`, string>;
	icon: ReactNode;
}) {
	const { appearance: { compactSessionList: compact } } = useAppearance();
	const isUnavailable = availability && availability !== "available";

	return (
		<button
			type="button"
			onClick={onOpen}
			onContextMenu={onContextMenu}
			{...dataAttrs}
			data-availability={availability}
			data-testid={testId}
			aria-label={ariaLabel}
			className={cn(
				"group relative mb-0.5 flex w-full items-center gap-1.5 rounded-lg py-1.5 pl-2.5 pr-2 text-left transition-colors hover:bg-muted/40 cursor-pointer",
				active && "bg-accent text-foreground",
				kbdSelected && !active && "bg-accent/40 ring-1 ring-border/80",
			)}
			style={style}
		>
			<span className="min-w-0 flex-1">
				{folderPath && (
					<span
						data-testid={folderPathTestId}
						className="block truncate text-[10px] text-muted-foreground/75 font-mono leading-none mb-0.5"
					>
						{folderPath}
					</span>
				)}
				<div className="flex h-5 items-center justify-between gap-1.5 min-w-0">
					<span
						className={cn(
							"truncate text-sm leading-snug text-foreground min-w-0",
							compact ? "font-ui" : "font-prose",
							isUnavailable && "text-muted-foreground",
						)}
					>
						{title}
					</span>
					<div className="flex items-center gap-1.5 shrink-0 ml-auto pl-1.5">
						{isUnavailable && (
							<Hint label={`Unavailable: ${availability}`} side="left">
								<span
									className="inline-flex size-3 shrink-0 items-center justify-center text-muted-foreground/60 transition-colors hover:text-muted-foreground/90 cursor-default"
									title={`Unavailable: ${availability}`}
								>
									<AlertTriangleIcon className="size-3 shrink-0 text-warning" aria-hidden="true" />
									<span className="sr-only">Unavailable: {availability}</span>
								</span>
							</Hint>
						)}
						{icon}
						{!compact && (
							<span className="min-w-[44px] text-right text-[10px] tabular-nums text-muted-foreground/60 shrink-0">
								{timeAgo(updatedAt)}
							</span>
						)}
					</div>
				</div>
			</span>
		</button>
	);
}

/** Shared inline rename row; matches the geometry of RenameRow in the sidebar. */
export function RenameEntityRow({
	title,
	updatedAt,
	onCommit,
	onCancel,
	style,
	testId,
	inputTestId,
	ariaLabel,
	icon,
}: {
	title: string;
	updatedAt: string;
	onCommit: (next: string) => void;
	onCancel: () => void;
	style?: CSSProperties;
	testId: string;
	inputTestId: string;
	ariaLabel: string;
	icon: ReactNode;
}) {
	const { appearance: { compactSessionList: compact } } = useAppearance();
	const [draft, setDraft] = useState(title);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const committedRef = useRef(false);
	const cancelledRef = useRef(false);

	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);

	const handleCommit = (val: string) => {
		if (committedRef.current || cancelledRef.current) return;
		committedRef.current = true;
		const trimmed = val.trim();
		if (!trimmed) onCancel();
		else onCommit(trimmed);
	};

	const handleCancel = () => {
		if (committedRef.current || cancelledRef.current) return;
		cancelledRef.current = true;
		onCancel();
	};

	return (
		<div
			data-testid={testId}
			className="relative mb-0.5 flex w-full items-center gap-1.5 rounded-lg bg-accent py-1.5 pl-2.5 pr-2"
			style={style}
		>
			<span className="flex min-w-0 w-full flex-col">
				<div className="flex h-5 items-center justify-between gap-1.5 min-w-0">
					<input
						ref={inputRef}
						value={draft}
						spellCheck={false}
						onChange={(e) => setDraft(e.target.value)}
						onBlur={() => handleCommit(draft)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								handleCommit(draft);
							}
							if (e.key === "Escape") {
								e.stopPropagation();
								handleCancel();
							}
						}}
						aria-label={ariaLabel}
						data-testid={inputTestId}
						className={cn("w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-sm leading-snug text-foreground outline-none", compact ? "font-ui" : "font-prose")}
					/>
					<div className="flex items-center gap-1.5 shrink-0 ml-auto pl-1.5">
						{icon}
						{!compact && (
							<span className="min-w-[44px] text-right text-[10px] tabular-nums text-muted-foreground/60 shrink-0">
								{timeAgo(updatedAt)}
							</span>
						)}
					</div>
				</div>
			</span>
		</div>
	);
}
