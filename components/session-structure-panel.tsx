"use client";

import { useId, useLayoutEffect, useRef, useSyncExternalStore, useState, type KeyboardEvent } from "react";
import { CheckIcon, CircleHelpIcon, FilmIcon, MinusIcon, XIcon } from "lucide-react";
import type { Phase3, PluginSurfaceTarget } from "@/src/core";
import { cn } from "@/lib/utils";
import { OverlayScrollArea } from "./overlay-scroll";
import { QUESTION_TRANSCRIPT_CARD } from "./question-transcript-presentation";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import type { OverviewChild, OverviewDestination, OverviewPhase, OverviewQuestionStatus } from "./session-overview-model";

const title = "Session structure";
const noSubscribe = () => () => {};
const notShown = () => false;

/** A page-owned tab: reveal the existing entry on repeated Open, but don't
 * serialize either its opening or its content into session data. */
export function useSessionStructurePanel(target: PluginSurfaceTarget | undefined) {
	const id = useId();
	const boundary = findSurfaceBoundary(target);
	const panel = boundary?.rightPanel;
	const mount = useRef<{ root: HTMLElement; detach(restoreFocus: boolean): void } | null>(null);
	const [root, setRoot] = useState<HTMLElement | null>(null);
	const shown = useSyncExternalStore(panel?.subscribe ?? noSubscribe, () => {
		const state = panel?.getSnapshot();
		return state?.active === id && state.visible;
	}, notShown);
	useLayoutEffect(() => () => mount.current?.detach(false), [target]);

	const open = (opener: HTMLButtonElement) => {
		const current = findSurfaceBoundary(target);
		const livePanel = current?.rightPanel;
		const slot = livePanel?.region.querySelector<HTMLElement>("[data-right-panel-mounts]");
		if (!current || !livePanel || !slot || current.signal.aborted || livePanel.getPageLifetime() !== current.signal ||
			!current.controller.isElementEligible(opener)) return;
		if (mount.current) {
			livePanel.revealEntry(id);
			focusFirstControl(mount.current.root, opener);
			return;
		}
		const entry = slot.ownerDocument.createElement("div");
		entry.className = "relative flex min-h-0 min-w-0 flex-1 flex-col outline-none";
		entry.dataset.rightPanelEntry = "";
		entry.tabIndex = -1;
		const expire = () => detach(false);
		const detach = (restoreFocus: boolean) => {
			if (mount.current?.root !== entry) return;
			mount.current = null;
			current.signal.removeEventListener("abort", expire);
			livePanel.remove(id, restoreFocus);
			entry.remove();
			setRoot(null);
		};
		slot.append(entry);
		mount.current = { root: entry, detach };
		current.signal.addEventListener("abort", expire, { once: true });
		livePanel.add({ id, title, root: entry, opener, close: () => detach(true) });
		livePanel.revealEntry(id);
		setRoot(entry);
		// The portal's first commit paints the controls before focus is sent.
		entry.ownerDocument.defaultView?.requestAnimationFrame(() => {
			if (mount.current?.root === entry) focusFirstControl(entry, opener);
		});
	};
	return { open, root, shown };
}

function focusFirstControl(entry: HTMLElement, opener: HTMLElement) {
	// Don't move focus away from a newer click, editor, layer or view.
	if (!entry.isConnected || entry.closest("[hidden], [inert]") || entry.ownerDocument.activeElement !== opener) return;
	entry.querySelector<HTMLElement>("[data-overview-control]")?.focus({ preventScroll: true });
}

const phaseLabel: Record<Phase3, string> = { probe: "Probing", plan: "Planning", teach: "Teaching" };
const options = [["headings", "Subheadings"], ["previews", "Previews"], ["questions", "Questions"], ["demos", "Demos"]] as const;
export type StructureOptions = Record<typeof options[number][0], boolean>;
const questionIcons: Record<OverviewQuestionStatus, typeof CheckIcon> = {
	correct: CheckIcon, incorrect: XIcon, answered: MinusIcon, dismissed: MinusIcon, pending: CircleHelpIcon, "did not know": MinusIcon,
};

const rowClass = "flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const rowTextClass = "min-w-0 wrap-anywhere";
const reading = "font-prose text-(length:--lh-prose-size) leading-snug";
const readingDetail = "font-prose text-[length:calc(var(--lh-prose-size)*0.875)] leading-snug";
// Use the transcript's configurable Markdown weight without its H1–H6
// display sizes: the outline stays at reading scale even for large headings.
const headingWeight = { fontWeight: "var(--lh-heading-weight, 900)" };

function QuestionRow({ child, onJump }: { child: Extract<OverviewChild, { kind: "question" }>; onJump(target: OverviewDestination): void }) {
	const Icon = questionIcons[child.status];
	return <button type="button" data-overview-control="" data-overview-question={child.status}
		className={cn(rowClass, QUESTION_TRANSCRIPT_CARD, readingDetail, "rounded-md font-medium")}
		onClick={() => onJump(child.target)}>
		<Icon aria-hidden="true" className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground", child.status === "correct" && "text-(--lh-success)", child.status === "incorrect" && "text-(--lh-error)")} />
		<span className="sr-only">Question, {child.status}: </span>
		<span className={cn(rowTextClass, "line-clamp-2")}>{child.text}</span>
	</button>;
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
	if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
	const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-overview-control]"));
	const index = controls.indexOf(event.target as HTMLButtonElement);
	if (index < 0) return;
	const next = event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1
		: Math.max(0, Math.min(controls.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
	event.preventDefault();
	event.stopPropagation();
	controls[next]?.focus();
}

export function SessionStructurePanel({ phases, filters, onFilters, onJump }: {
	phases: readonly OverviewPhase[]; filters: StructureOptions; onFilters(next: StructureOptions): void; onJump(target: OverviewDestination): void;
}) {
	const empty = phases.every(phase => !phase.entries.some(entry => entry.kind !== "demo" || filters.demos));
	return <nav aria-label={title} className="flex min-h-0 flex-1 flex-col font-ui" onKeyDown={moveFocus} data-session-structure="">
		<OverlayScrollArea className="px-3 py-3">
			{empty ? <p className="px-2 py-3 text-sm text-muted-foreground">No entries yet.</p> : phases.map(({ phase, entries }) => (
				<section className="mb-4 last:mb-0" key={phase}>
					<h2 className="flex items-center gap-2 px-2 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground after:flex-1 after:border-t after:border-dotted after:border-border">{phaseLabel[phase]}</h2>
					<ol className="space-y-1">
						{entries.map(entry => {
							if (entry.kind === "demo") return filters.demos ? <li key={entry.target.id}>
								<button type="button" data-overview-control="" className={cn(rowClass, "items-center text-xs")} onClick={() => onJump(entry.target)}>
									<FilmIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
									<span className="sr-only">Demo: </span><span className={rowTextClass}>{entry.text}</span>
								</button>
							</li> : null;
							const nested = entry.children.filter(child => child.kind === "heading" ? filters.headings : filters.questions);
							const firstDepth = Math.min(...nested.filter(child => child.kind === "heading").map(child => child.depth));
							const hasHeading = entry.target.heading !== undefined;
							const jump = <button type="button" data-overview-control="" className={cn(rowClass, reading, "flex-col gap-0.5")}
								style={hasHeading ? headingWeight : undefined} onClick={() => onJump(entry.target)}>
								{entry.kind === "learner" && <span className="font-ui text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">You</span>}
								<span className={cn(rowTextClass, "line-clamp-2")}>{entry.text}</span>
							</button>;
							return <li key={entry.id}>
								{hasHeading ? <h3>{jump}</h3> : jump}
								{filters.previews && entry.preview && <p className={cn(rowTextClass, readingDetail, "mb-1 line-clamp-2 px-2 text-muted-foreground")}>{entry.preview}</p>}
								{nested.length > 0 && <ol className="ml-2 space-y-0.5 border-l border-border pl-2">
									{nested.map(child => child.kind === "question" ? <li key={child.target.id}><QuestionRow child={child} onJump={onJump} /></li>
										: <li key={`${child.target.id}:${child.target.heading!.index}`} style={{ marginInlineStart: `${Math.min(3, child.depth - firstDepth) * 0.5}rem` }}>
											<h4><button type="button" data-overview-control="" className={cn(rowClass, readingDetail)}
												style={headingWeight} onClick={() => onJump(child.target)}>
												<span className={cn(rowTextClass, "line-clamp-2")}>{child.text}</span>
											</button></h4>
										</li>)}
								</ol>}
							</li>;
						})}
					</ol>
				</section>
			))}
		</OverlayScrollArea>
		<div role="group" aria-label="Show in session structure" className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border px-3 py-2">
			{options.map(([key, label]) => <button key={key} type="button" data-overview-control="" aria-pressed={filters[key]}
				className={cn("cursor-pointer rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", filters[key] && "bg-accent text-foreground")}
				onClick={() => onFilters({ ...filters, [key]: !filters[key] })}>{label}</button>)}
		</div>
	</nav>;
}
