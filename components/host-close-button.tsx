import type { ComponentProps } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { tr, useI18n } from "@/components/i18n";

/** Host-owned dismissal affordance. Placement and close policy belong to
 * the containing surface, not to this control. */
export function HostCloseButton({ className, "aria-label": label = tr("common.close"), ...props }: Omit<ComponentProps<"button">, "children" | "type">) {
	// Subscribe so the translated default labels follow a language change.
	useI18n();
	return <Button {...props} type="button" variant="ghost" size="icon-xs" aria-label={label}
		className={cn("lh-no-drag", className)}><X aria-hidden="true" /></Button>;
}
