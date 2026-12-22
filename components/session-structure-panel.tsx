"use client";

import { useId, useLayoutEffect, useRef, useSyncExternalStore, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { CheckIcon, CircleHelpIcon, FilmIcon, MinusIcon, XIcon } from "lucide-react";
import type { Phase3, PluginSurfaceTarget } from "@/src/core";
import { cn } from "@/lib/utils";
import { OverlayScrollArea } from "./overlay-scroll";
import { HostMarkdown } from "./host-markdown";
import { transcriptLearnerSurfaceClass } from "./transcript-entry";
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
const options = [["headings", "Headings"], ["subheadings", "Subheadings"], ["learner", "Your messages"],
	["prose", "Tutor prose"], ["questions", "Questions"], ["demos", "Demos"]] as const;
export type StructureOptions = Record<typeof options[number][0], boolean>;
const questionIcons: Record<OverviewQuestionStatus, typeof CheckIcon> = {
	correct: CheckIcon, incorrect: XIcon, answered: MinusIcon, dismissed: MinusIcon, pending: CircleHelpIcon, "did not know": MinusIcon,
};

const rowClass = "relative flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent";
const reading = "font-prose text-(length:--lh-prose-size) leading-snug";
const readingDetail = "font-prose text-[length:calc(var(--lh-prose-size)*0.875)] leading-snug";
// Use the transcript's configurable Markdown weight without its H1–H6
// display sizes: the outline stays at reading scale even for large headings.
const headingWeight = { fontWeight: "var(--lh-heading-weight, 900)" };

function OutlineText({ text, markdown }: { text: string; markdown?: string }) {
	return <div className="lh-structure-markdown min-w-0 flex-1 truncate" dir="auto">
		{markdown ? <HostMarkdown text={markdown.replace(/[ \t]*(?:\\)?\r?\n[ \t]*/g, " ")} passiveLinks /> : text}
	</div>;
}

// Keep Markdown's block elements out of the button. The button is the only
// action in a row, even when the source includes a link or an inline formula.
function OutlineRow({ text, markdown, label, icon, className, style, status, level, onClick }: {
	text: string; markdown?: string; label?: string; icon?: ReactNode; className?: string; style?: CSSProperties;
	status?: OverviewQuestionStatus; level?: 3 | 4; onClick(): void;
}) {
	return <div className={cn(rowClass, className)} style={style} role={level ? "heading" : undefined} aria-level={level}>
		{icon}
		<div aria-hidden="true" className="min-w-0 flex-1"><OutlineText text={text} markdown={markdown} /></div>
		<button type="button" data-overview-control="" data-overview-question={status} aria-label={label ?? text}
			className="absolute inset-0 w-full cursor-pointer rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
			onClick={onClick} />
	</div>;
}

function QuestionRow({ child, onJump }: { child: Extract<OverviewChild, { kind: "question" }>; onJump(target: OverviewDestination): void }) {
	const Icon = questionIcons[child.status];
	return <OutlineRow text={child.text} markdown={child.markdown} label={`Question, ${child.status}: ${child.text}`} status={child.status}
		className={cn(QUESTION_TRANSCRIPT_CARD, readingDetail, "rounded-md font-medium")} onClick={() => onJump(child.target)}
		icon={<Icon aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground", child.status === "correct" && "text-(--lh-success)", child.status === "incorrect" && "text-(--lh-error)")} />} />;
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
	const shown = phases.map(({ phase, entries }) => ({ phase, entries: entries.flatMap<OverviewPhase["entries"][number]>(entry => {
		if (entry.kind === "demo") return phase !== "probe" && filters.demos ? [entry] : [];
		if (entry.kind === "learner") return phase !== "probe" && filters.learner ? [entry] : [];
		const heading = phase !== "probe" && filters.headings ? entry.heading : undefined;
		const prose = phase !== "probe" && filters.prose ? entry.prose : undefined;
		const children = entry.children.filter(child => child.kind === "heading" ? phase !== "probe" && filters.subheadings : filters.questions);
		return heading || prose || children.length ? [{ ...entry, heading, prose, children }] : [];
	}) }));
	const empty = shown.every(phase => !phase.entries.length);
	return <nav aria-label={title} className="flex min-h-0 flex-1 flex-col font-ui" onKeyDown={moveFocus} data-session-structure="">
		{/* Keep positioned descendants (including sr-only labels) in the
		    scroller's containing block so offscreen rows cannot scroll the page. */}
		<OverlayScrollArea className="relative px-3 py-3">
			{empty ? <p className="px-2 py-3 text-sm text-muted-foreground">No entries yet.</p> : shown.map(({ phase, entries }) => (
				<section className="mb-4 last:mb-0" key={phase}>
					<h2 className="flex items-center gap-2 px-2 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground after:flex-1 after:border-t after:border-dotted after:border-border">{phaseLabel[phase]}</h2>
					<ol className="space-y-1">
						{entries.map(entry => {
							if (entry.kind === "demo") return <li key={entry.target.id}>
								<OutlineRow text={entry.text} label={`Demo: ${entry.text}`} className="text-xs" onClick={() => onJump(entry.target)}
									icon={<FilmIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />} />
							</li>;
							if (entry.kind === "learner") return <li key={entry.id} className={cn(transcriptLearnerSurfaceClass, "text-xs")}>
								<OutlineRow text={entry.text} label={`You: ${entry.text}`} className={cn(reading, "rounded-none pl-[14px]")} onClick={() => onJump(entry.target)} />
							</li>;
							const { heading, prose, children } = entry;
							const firstDepth = Math.min(...children.filter(child => child.kind === "heading").map(child => child.depth));
							return <li key={entry.id}>
								{heading && <OutlineRow text={heading.text} markdown={heading.markdown} className={reading}
									style={headingWeight} level={3} onClick={() => onJump(heading.target)} />}
								{prose && <OutlineRow text={prose.text} markdown={prose.markdown} className={cn(readingDetail, "text-muted-foreground")}
									onClick={() => onJump(prose.target)} />}
								{children.length > 0 && <ol className="space-y-0.5">
									{children.map(child => child.kind === "question" ? <li key={child.target.id}><QuestionRow child={child} onJump={onJump} /></li>
										: <li key={`${child.target.id}:${child.target.heading!.index}`} className="border-l border-border pl-2"
											style={{ marginInlineStart: `${0.5 + Math.min(3, child.depth - firstDepth) * 0.5}rem` }}>
											<OutlineRow text={child.text} markdown={child.markdown} className={readingDetail}
												style={headingWeight} level={4} onClick={() => onJump(child.target)} />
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
