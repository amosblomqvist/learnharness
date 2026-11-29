"use client";

import type { ComponentProps } from "react";

/** The core and controlled plugin pickers share the very same trigger renderer:
 *  quiet status-bar text that lights up on hover. */
export function ModelPickerPill({ children, ...props }: ComponentProps<"button">) {
	return <button type="button" {...props}
		className="flex items-center rounded-sm px-1.5 py-0.5 font-mono text-[11px] text-jlt-mute transition-colors duration-100 hover:bg-jlt-hover hover:text-foreground aria-expanded:bg-jlt-hover aria-expanded:text-foreground">
		{children}
	</button>;
}
