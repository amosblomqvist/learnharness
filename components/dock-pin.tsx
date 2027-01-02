"use client";

import { Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { blurAfterPointerClick } from "./focus-hygiene";
import { cn } from "@/lib/utils";

export const DOCK_PIN_STORAGE_KEY = "lh:dock-pinned";

export function readDockPinned(storage?: Pick<Storage, "getItem"> | null): boolean {
	try {
		const target = storage === undefined ? globalThis.window?.localStorage : storage;
		return target?.getItem(DOCK_PIN_STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

export function writeDockPinned(pinned: boolean, storage?: Pick<Storage, "setItem"> | null): void {
	try {
		const target = storage === undefined ? globalThis.window?.localStorage : storage;
		target?.setItem(DOCK_PIN_STORAGE_KEY, pinned ? "1" : "0");
	} catch {
		/* storage unavailable */
	}
}

/**
 * Pin toggle for collapsible session docks (questions and practice problems):
 * keeps the expanded answer box open while scrolling through the conversation.
 * Left-pointerdown preserves focus and caret in the active input so toggling
 * never interrupts an in-progress answer.
 */
export function DockPinButton({
	pinned,
	onToggle,
	className,
}: {
	pinned: boolean;
	onToggle: () => void;
	className?: string;
}) {
	return (
		<Hint label={pinned ? "Unpin (collapse on scroll)" : "Pin open while scrolling"} side="top">
			<Button
				type="button"
				variant="ghost"
				size="icon"
				data-testid="dock-pin-toggle"
				aria-label="Pin open while scrolling"
				aria-pressed={pinned}
				onPointerDown={(e) => {
					if (e.button === 0) e.preventDefault();
				}}
				onKeyDown={(e) => {
					// Keep native button activation on Space from leaking to QuestionDock's
					// document-level row-selection shortcut when keyboard-focused.
					if (e.key === " ") e.stopPropagation();
				}}
				onClick={(e) => {
					blurAfterPointerClick(e);
					onToggle();
				}}
				className={cn(
					"size-9 shrink-0 rounded-[6px] transition-colors",
					pinned
						? "bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary"
						: "text-muted-foreground hover:bg-accent hover:text-foreground",
					className,
				)}
			>
				<Pin aria-hidden="true" className={cn("size-4", pinned && "fill-current")} />
			</Button>
		</Hint>
	);
}
