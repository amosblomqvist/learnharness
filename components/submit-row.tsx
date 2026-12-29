import type { ReactNode, Ref } from "react";

/** A plugin editor's place beside Submit. Each editor mount appends its own
 *  container, so a replaced editor takes its controls with it. */
export interface PluginSubmitSlot { ref: Ref<HTMLDivElement>; hidden: boolean }

/** The bottom row of a question or practice card: key hint left, Submit right.
 *  With a plugin control in the slot, the hint gives way first in a narrow
 *  window (.lh-submit-row in globals.css). */
export function SubmitRow({ hint, slot, dismiss, children }: { hint?: ReactNode; slot?: PluginSubmitSlot; dismiss?: ReactNode; children?: ReactNode }) {
	return <div className="lh-submit-row flex items-center justify-between gap-2 p-1">
		{hint !== undefined && <span aria-hidden className="lh-submit-hint pl-1.5 text-xs text-muted-foreground">{hint}</span>}
		{dismiss}
		<div className="lh-submit-actions ml-auto flex items-center gap-2">
			{slot && <div ref={slot.ref} hidden={slot.hidden} data-plugin-submit-slot="" className="contents" />}
			{children}
		</div>
	</div>;
}

/** The container handed to one plugin editor as `submitRowContainer`. It is
 *  marked as a plugin's own controls and as its own flash box, so arriving
 *  here doesn't point at the thinking field around it. */
export function createSubmitRowContainer(slot: HTMLElement): HTMLElement {
	const container = slot.ownerDocument.createElement("div");
	container.className = "flex min-w-0 flex-wrap items-center gap-2 rounded-[6px] empty:hidden";
	container.setAttribute("data-plugin-mount", "");
	container.setAttribute("data-lh-flash-box", "");
	// Space presses the focused control and nothing else on the page.
	container.addEventListener("keydown", event => {
		if (event.key === " " && !event.metaKey && !event.ctrlKey && !event.altKey) event.stopPropagation();
	});
	slot.append(container);
	return container;
}
