"use client";

import { useLayoutEffect, useRef } from "react";
import { XIcon } from "lucide-react";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { ownToolbarTab } from "@/components/plugin-editor-tab";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { useSettingsDialog } from "@/components/settings/settings-dialog";

const SCOPE = "[data-dictation-scope]";
const MIC = '[data-testid="dictation-toggle"], [data-testid="side-dictation-toggle"]';
const ENTRY = `${MIC}, [role="textbox"], textarea, [data-file-path-input]`;

/** Put this in the originating input's layout, outside the clipped mic lane.
 * It shares that surface's paint and eligibility without becoming a layer. */
export function DictationNotice({ error, setupRow, clearError }: {
	error?: string | null;
	setupRow?: string | null;
	clearError: () => void;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const opener = useRef<HTMLElement | null>(null);
	const layers = useOptionalInteractionLayers();
	const { open: openSettings } = useSettingsDialog();
	useLayoutEffect(() => {
		const root = rootRef.current;
		const scope = root?.closest<HTMLElement>(SCOPE);
		if (!root || !scope) return;
		let resume = false;
		const release = ownToolbarTab(event => {
			if (event.key !== "Tab" || event.shiftKey || event.repeat || !isInteractionScopeEligible(root, layers)) return false;
			const origin = event.target as HTMLElement | null;
			if (!origin?.closest || origin !== root.ownerDocument.activeElement || origin.closest(SCOPE) !== scope) return false;
			const buttons = [...root.querySelectorAll<HTMLButtonElement>("button")];
			if (root.contains(origin)) {
				const next = buttons[buttons.indexOf(origin as HTMLButtonElement) + 1];
				if (next) next.focus();
				else {
					resume = returnToInput(root, scope, opener.current, layers);
					if (!resume) return false;
				}
				return true;
			}
			// After leaving the actions, the next Tab from the same input resumes
			// its normal field/choice cycle instead of reentering the notice.
			if (resume) {
				resume = false;
				if (opener.current === origin) return false;
			}
			if ((origin !== scope && !origin.closest(ENTRY)) || !buttons[0] || !isInteractionScopeEligible(origin, layers)) return false;
			opener.current = origin;
			// On explicit entry, reveal the action even if the dock is scrolled.
			buttons[0].focus();
			return true;
		});
		return () => { release(); opener.current = null; };
	}, [error, layers]);

	if (!error) return null;
	const act = (row?: string) => {
		const root = rootRef.current;
		const scope = root?.closest<HTMLElement>(SCOPE);
		if (!root || !scope || !isInteractionScopeEligible(root, layers)) return;
		// Only move focus if the action is about to remove its focused button.
		// Settings can then use its ordinary return-to-opener behavior.
		if (root.contains(root.ownerDocument.activeElement)) returnToInput(root, scope, opener.current, layers);
		clearError();
		if (row) openSettings("keys", row);
	};
	return <div ref={rootRef} data-testid="dictation-error-notice"
		className="mb-2 flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border border-border bg-card p-2 font-ui text-xs"
		onKeyDown={event => {
			// Keep native button activation without submitting or toggling a quiz row.
			if (event.key === "Enter" || event.key === " ") event.stopPropagation();
		}}>
		<p role="alert" className="min-w-0 flex-1 basis-32 text-destructive [overflow-wrap:anywhere]">{error}</p>
		<div className="ml-auto flex max-w-full items-center gap-1">
			{setupRow && <button type="button" data-testid="dictation-notice-settings" onClick={() => act(setupRow)}
				className="min-w-0 rounded-md border border-border/60 px-2 py-0.5 font-medium text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">Open settings</button>}
			<button type="button" aria-label="Dismiss dictation notice" data-testid="dictation-notice-dismiss" onClick={() => act()}
				className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
				<XIcon aria-hidden className="size-3" />
			</button>
		</div>
	</div>;
}

function returnToInput(root: HTMLElement, scope: HTMLElement, opener: HTMLElement | null, layers: ReturnType<typeof useOptionalInteractionLayers>): boolean {
	const candidates = [opener, ...scope.querySelectorAll<HTMLElement>(ENTRY)];
	for (const node of candidates) {
		if (!node || node.closest(SCOPE) !== scope || node.matches(":disabled") || !isInteractionScopeEligible(node, layers)) continue;
		node.focus();
		if (root.ownerDocument.activeElement === node) return true;
	}
	return false;
}
