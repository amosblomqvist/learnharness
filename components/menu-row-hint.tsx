"use client";

import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * A menu row's hover hint (Claude-app style): an optional bold title, the
 * description lines, and an optional muted detail line, beside the menu.
 * children must be one element able to take a ref (the row button). A
 * disabled button gets no pointer events, so rows that should explain why
 * they are unavailable use aria-disabled instead.
 */
export function MenuRowHint({
	title,
	text,
	detail,
	side = "right",
	children,
}: {
	title?: string;
	text?: string;
	detail?: string;
	side?: "left" | "right";
	children: ReactElement;
}) {
	if (!title && !text && !detail) return children;
	return (
		<TooltipProvider>
			<Tooltip>
				<TooltipTrigger asChild>{children}</TooltipTrigger>
				<TooltipContent side={side} sideOffset={12} className="flex max-w-64 flex-col gap-0.5 px-2.5 py-1.5 text-left text-xs text-pretty">
					{title && <span className="font-medium text-foreground">{title}</span>}
					{text && <span className="text-foreground/85">{text}</span>}
					{detail && <span className="text-muted-foreground">{detail}</span>}
				</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}
