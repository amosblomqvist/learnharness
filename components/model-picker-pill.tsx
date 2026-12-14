"use client";

import { InputGroupButton } from "@/components/ui/input-group";
import type { ComponentProps } from "react";

/** The core and controlled plugin pickers share the very same trigger renderer. */
export function ModelPickerPill({ children, ...props }: Omit<ComponentProps<"button">, "size">) {
	return (
		<InputGroupButton
			size="sm"
			type="button"
			{...props}
			className="flex items-center gap-1.5 rounded-md border bg-card/85 px-2.5 py-1 font-ui text-xs backdrop-blur transition-colors hover:border-border hover:bg-muted"
		>
			<span className="text-card-foreground">{children}</span>
			<span aria-hidden className="text-xs text-muted-foreground">
				▾
			</span>
		</InputGroupButton>
	);
}
