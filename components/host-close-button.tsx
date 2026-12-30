import type { ComponentProps } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Host-owned dismissal affordance. Placement and close policy belong to
 * the containing surface, not to this control. */
export function HostCloseButton({ className, "aria-label": label = "Close", ...props }: Omit<ComponentProps<"button">, "children" | "type">) {
	return <Button {...props} type="button" variant="ghost" size="icon-xs" aria-label={label}
		className={cn("lh-no-drag", className)}><X aria-hidden="true" /></Button>;
}
