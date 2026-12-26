"use client";

import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { CheckIcon, CircleHelpIcon, FilmIcon, MinusIcon, XIcon } from "lucide-react";
import { derivedNodeStatus, derivePlanStatuses, type DerivedPlanStatuses, type Phase3, type PlanNodeStatus, type PlanTree, type PluginSurfaceTarget } from "@/src/core";
import { cn } from "@/lib/utils";
import { OverlayScrollArea } from "./overlay-scroll";
import { HostMarkdown } from "./host-markdown";
import { transcriptLearnerSurfaceClass } from "./transcript-entry";
import { QUESTION_TRANSCRIPT_CARD } from "./question-transcript-presentation";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { ARROW_HEAD } from "./plan-block";
import type { PanelIntent } from "./right-panel-layout";
import { DEFAULT_STRUCTURE_FILTERS, rememberStructureFilters, structureFiltersFor } from "./session-structure-filters";
import { overviewPlanVisitTarget, sessionOverview, type OverviewChild, type OverviewDestination, type OverviewEntry, type OverviewPhase, type OverviewQuestionStatus } from "./session-overview-model";
import { overviewPlanRuns } from "./session-overview-plan";
import { useI18n } from "@/components/i18n-provider";

const structureIntent: PanelIntent = { id: ["native-structure"] };
const noSubscribe = () => () => {};
const notShown = () => false;

/** Use the session's remembered layout for the tab, not for its content
 * or filters. Returning to a session restores it without stealing focus. */
export function useSessionStructurePanel(target: PluginSurfaceTarget | undefined) {
	const { t } = useI18n();
	const id = useId();
	const boundary = findSurfaceBoundary(target);
	const panel = boundary?.rightPanel;
	const mount = useRef<{ root: HTMLElement; detach(restoreFocus: boolean): void } | null>(null);
	const [root, setRoot] = useState<HTMLElement | null>(null);
	const shown = useSyncExternalStore(panel?.subscribe ?? noSubscribe, () => {
		const state = panel?.getSnapshot();
		return state?.active === id && state.visible;
	}, notShown);
	const attach = useCallback((opener: HTMLButtonElement | null, fromShortcut = false) => {
		const current = findSurfaceBoundary(target);
		const livePanel = current?.rightPanel;
		const slot = livePanel?.region.querySelector<HTMLElement>("[data-right-panel-mounts]");
		if (!current || !livePanel || !slot || current.signal.aborted || livePanel.getPageLifetime() !== current.signal ||
			(opener && !current.controller.isElementEligible(opener))) return false;
		if (fromShortcut) opener?.focus({ preventScroll: true });
		if (mount.current) {
			if (opener) {
				livePanel.revealEntry(id);
				focusWhenPainted(mount.current.root, opener, fromShortcut);
			}
			return true;
		}
		const intent = current.panelView?.[0] === "session" ? structureIntent : undefined;
		if (!opener && (!intent || !livePanel.isLayoutReady() || !livePanel.getLayout().entries.some(entry => entry.id[0] === intent.id[0]))) return false;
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
			setRoot(existing => existing === entry ? null : existing);
		};
		slot.append(entry);
		mount.current = { root: entry, detach };
		current.signal.addEventListener("abort", expire, { once: true });
		const panelEntry = { id, title: t("structure.title"), root: entry, opener, focusContent: () => focusFirstControl(entry, true), close: () => {
			if (intent) livePanel.forgetIntent(intent.id);
			detach(true);
		} };
		if (intent) livePanel.attachRemembered(panelEntry, intent, Boolean(opener));
		else livePanel.add(panelEntry);
		setRoot(entry);
		if (opener) {
			livePanel.revealEntry(id);
			focusWhenPainted(entry, opener, fromShortcut);
		}
		return true;
	}, [id, target, t]);
	useLayoutEffect(() => {
		const panel = findSurfaceBoundary(target)?.rightPanel;
		const restore = () => attach(null);
		const off = panel?.subscribe(restore);
		restore();
		return () => { off?.(); mount.current?.detach(false); };
	}, [target, attach]);
	return { open: attach, root, shown };
}

function focusWhenPainted(entry: HTMLElement, opener: HTMLElement, scroll: boolean) {
	// First paint the selected tab, then move focus only if the opener still owns it.
	entry.ownerDocument.defaultView?.requestAnimationFrame(() => {
		if (entry.ownerDocument.activeElement === opener) focusFirstControl(entry, scroll);
	});
}

function focusFirstControl(entry: HTMLElement, scroll: boolean): boolean {
	if (!entry.isConnected || entry.closest("[hidden], [inert]")) return false;
	const first = entry.querySelector<HTMLElement>("[data-overview-control]");
	first?.focus({ preventScroll: !scroll });
	return !!first && entry.ownerDocument.activeElement === first;
}

type TranslationKey = Parameters<ReturnType<typeof useI18n>["t"]>[0];
const phaseLabelKey: Record<Phase3, TranslationKey> = { probe: "structure.probing", plan: "structure.planning", teach: "structure.teaching" };
const questionStatusKey: Record<OverviewQuestionStatus, TranslationKey> = {
	correct: "structure.statusCorrect",
	incorrect: "structure.statusIncorrect",
	answered: "structure.statusAnswered",
	dismissed: "structure.statusDismissed",
	pending: "structure.statusPending",
	"did not know": "structure.statusDidNotKnow",
};
const options: readonly (readonly [keyof StructureOptions, TranslationKey])[] = [
	["headings", "structure.headings"], ["subheadings", "structure.subheadings"], ["learner", "structure.learner"],
	["prose", "structure.prose"], ["questions", "structure.questions"], ["demos", "structure.demos"],
];
export type StructureOptions = Record<"headings" | "subheadings" | "learner" | "prose" | "questions" | "demos", boolean>;
const questionIcons: Record<OverviewQuestionStatus, typeof CheckIcon> = {
	correct: CheckIcon, incorrect: XIcon, answered: MinusIcon, dismissed: MinusIcon, pending: CircleHelpIcon, "did not know": MinusIcon,
};

const rowClass = "relative flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent";
const reading = "font-prose text-(length:--lh-prose-size) leading-snug";
const readingDetail = "font-prose text-[length:calc(var(--lh-prose-size)*0.875)] leading-snug";
// Use the transcript's configurable Markdown weight without its H1–H6
// display sizes: the outline stays at reading scale even for large headings.
const headingWeight = { fontWeight: "var(--lh-heading-weight, 900)" };

function OutlineText({ text, markdown, wrap }: { text: string; markdown?: string; wrap?: boolean }) {
	return <div className={cn("lh-structure-markdown min-w-0 flex-1 wrap-anywhere", !wrap && "line-clamp-1")} dir="auto">
		{markdown ? <HostMarkdown text={markdown.replace(/[ \t]*(?:\\)?\r?\n[ \t]*/g, " ")} passiveLinks /> : text}
	</div>;
}

// Keep Markdown's block elements out of the button. The button is the only
// action in a row, even when the source includes a link or an inline formula.
function OutlineRow({ text, markdown, label, icon, className, style, status, level, onClick }: {
	text: string; markdown?: string; label?: string; icon?: ReactNode; className?: string; style?: CSSProperties;
	status?: OverviewQuestionStatus; level?: number; onClick(): void;
}) {
	return <div className={cn(rowClass, className)} style={style} role={level ? "heading" : undefined} aria-level={level}>
		{icon}
		<div aria-hidden="true" className="min-w-0 flex-1"><OutlineText text={text} markdown={markdown} wrap={level !== undefined} /></div>
		<button type="button" data-overview-control="" data-overview-question={status} aria-label={label ?? text}
			className="absolute inset-0 w-full cursor-pointer rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
			onClick={onClick} />
	</div>;
}

function QuestionRow({ child, onJump }: { child: Extract<OverviewChild, { kind: "question" }>; onJump(target: OverviewDestination): void }) {
	const { t } = useI18n();
	const Icon = questionIcons[child.status];
	return <OutlineRow text={child.text} markdown={child.markdown} label={t("structure.questionLabel", { status: t(questionStatusKey[child.status]), text: child.text })} status={child.status}
		className={cn(QUESTION_TRANSCRIPT_CARD, readingDetail, "rounded-md font-medium")} onClick={() => onJump(child.target)}
		icon={<Icon aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground", child.status === "correct" && "text-(--lh-success)", child.status === "incorrect" && "text-(--lh-error)")} />} />;
}

function LearnerRow({ entry, onJump }: { entry: Extract<OverviewEntry, { kind: "learner" }>; onJump(target: OverviewDestination): void }) {
	const { t } = useI18n();
	return <div className={cn(transcriptLearnerSurfaceClass, "text-xs")}>
		<OutlineRow text={entry.text} label={t("structure.youLabel", { text: entry.text })} className={cn(reading, "rounded-none pl-[14px]")} onClick={() => onJump(entry.target)} />
	</div>;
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

function entryList(entries: readonly OverviewEntry[], phase: Phase3, filters: StructureOptions, level: number, onJump: (target: OverviewDestination) => void, t: ReturnType<typeof useI18n>["t"]) {
	return entries.flatMap(entry => {
		if (entry.kind === "demo") return phase !== "probe" && filters.demos ? [<li key={entry.target.id}>
			<OutlineRow text={entry.text} label={t("structure.demoLabel", { text: entry.text })} className={cn(QUESTION_TRANSCRIPT_CARD, readingDetail, "rounded-md font-medium")} onClick={() => onJump(entry.target)}
				icon={<FilmIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />} />
		</li>] : [];
		if (entry.kind === "learner") return phase !== "probe" && filters.learner ? [<li key={entry.id}><LearnerRow entry={entry} onJump={onJump} /></li>] : [];
		const items = entry.items.flatMap(item => {
			if (item.kind === "question") return filters.questions ? [<li key={item.target.id}><QuestionRow child={item} onJump={onJump} /></li>] : [];
			if (phase === "probe") return [];
			if (item.kind === "prose") return filters.prose ? [<li key={`prose:${item.target.id}`}>
				<OutlineRow text={item.text} markdown={item.markdown} className={cn(readingDetail, "text-muted-foreground")} onClick={() => onJump(item.target)} />
			</li>] : [];
			const main = item === entry.heading;
			if (main ? !filters.headings : !filters.subheadings) return [];
			const depth = main ? 0 : Math.max(1, item.depth - (entry.heading?.depth ?? 0));
			return [<li key={`${item.target.id}:${item.target.heading!.index}`} className={main ? undefined : "border-l border-border pl-2"}
				style={main ? undefined : { marginInlineStart: `${Math.min(5, depth) * 0.5}rem` }}>
				<OutlineRow text={item.text} markdown={item.markdown} className={main ? reading : readingDetail}
					style={headingWeight} level={Math.min(6, level + depth)} onClick={() => onJump(item.target)} />
			</li>];
		});
		return items.length ? [<li key={entry.id}><ol className="space-y-0.5">{items}</ol></li>] : [];
	});
}

// Match the Plan's rectangular boxes, reading font, and status inks.
function PlanNodeLabel({ title, status, onClick }: { title: string; status: PlanNodeStatus; onClick?: () => void }) {
	const { t } = useI18n();
	const boxClass = cn("lh-structure-plan-box relative block w-fit min-w-24 max-w-full border px-4 py-2 text-center wrap-anywhere", reading,
		status === "upcoming" ? "bg-card text-muted-foreground/80" : "bg-background/50 text-line-strong", status === "current" && "font-medium");
	return <h3>{onClick ? <button type="button" data-overview-control="" aria-label={t("structure.goToVisit", { title })}
		className={cn(boxClass, "cursor-pointer transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring")}
		onClick={onClick}>{title}</button> : <span className={boxClass}>{title}</span>}</h3>;
}

function PlanRunArrow() {
	return <div aria-hidden="true" data-overview-plan-arrow="" className="pointer-events-none absolute inset-y-[3px] left-3 w-px">
		<span className="absolute inset-x-0 top-0 bottom-[3px] bg-line-strong" />
		<svg viewBox="0 0 104 50.2" className="absolute bottom-0 left-1/2 h-1.5 w-3 -translate-x-1/2 fill-line-strong">
			<path d={ARROW_HEAD} transform="translate(104 0) rotate(90)" />
		</svg>
	</div>;
}

/** Remembered per session. Only the client-side Structure tab renders these,
 * so reading storage in the first client render can't mismatch server markup. */
export function useSessionStructureFilters(sessionId: string) {
	const [filters, setFilters] = useState<StructureOptions>(() => typeof document === "undefined"
		? { ...DEFAULT_STRUCTURE_FILTERS } : structureFiltersFor(document, sessionId));
	const choose = useCallback((next: StructureOptions) => {
		setFilters(next);
		rememberStructureFilters(document, sessionId, next);
	}, [sessionId]);
	return [filters, choose] as const;
}

interface StructureControls {
	filters: StructureOptions; onFilters(next: StructureOptions): void; onJump(target: OverviewDestination): void;
}

type OverviewInputs = Parameters<typeof sessionOverview>;

// A saved tab can exist without content until first selected. Once painted,
// retain its DOM and scroll position while hidden, but ignore all transcript
// updates until selected again. The right panel makes inactive content inert.
export const SessionStructureTab = memo(function SessionStructureTab({ visible, messages, sideEntries, phaseTimeline, overviewId, plan, ...controls }: StructureControls & {
	visible: boolean; messages: OverviewInputs[0]; sideEntries: OverviewInputs[1]; phaseTimeline: OverviewInputs[2]; overviewId: OverviewInputs[3];
	plan: PlanTree | null;
}) {
	const phases = useMemo(() => visible ? sessionOverview(messages, sideEntries, phaseTimeline, overviewId) : null,
		[visible, messages, sideEntries, phaseTimeline, overviewId]);
	const planStatus = useMemo(() => visible && plan ? derivePlanStatuses(plan, messages) : undefined, [visible, messages, plan]);
	return phases && <SessionStructurePanel {...controls} phases={phases} plan={plan} planStatus={planStatus} />;
}, (_previous, next) => !next.visible);

export function SessionStructurePanel({ phases, plan = null, planStatus, filters, onFilters, onJump }: StructureControls & {
	phases: readonly OverviewPhase[]; plan?: PlanTree | null; planStatus?: DerivedPlanStatuses;
}) {
	const { t } = useI18n();
	const opening = filters.learner ? phases.find(section => section.phase === "probe")?.entries.find(entry => entry.kind === "learner") : undefined;
	const shown = phases.map(({ phase, entries }) => {
		if (phase !== "teach") return { phase, rows: entryList(entries, phase, filters, 3, onJump, t) };
		const runs = overviewPlanRuns(entries, plan);
		const currentRun = runs.findLastIndex(run => run.node?.id === planStatus?.current);
		return { phase, rows: runs.flatMap(({ node, entries: runEntries, arrowToNext }, index) => {
			const rows = entryList(runEntries, phase, filters, node ? 4 : 3, onJump, t);
			if (!node) return rows;
			const status = planStatus ? derivedNodeStatus(planStatus, node.id) : "visited";
			const first = runEntries[0]!;
			const target = overviewPlanVisitTarget(runEntries);
			return [<li key={first.kind === "demo" ? first.target.id : first.id} data-overview-plan-node={node.id}>
				<PlanNodeLabel title={node.title} status={status === "current" && index !== currentRun ? "visited" : status}
					onClick={target ? () => onJump(target) : undefined} />
				<div className="relative pb-5">
					{arrowToNext && <PlanRunArrow />}
					{rows.length > 0 && <ol className="ml-7 space-y-1 pt-2">{rows}</ol>}
				</div>
			</li>];
		}) };
	});
	const empty = !opening && shown.every(phase => !phase.rows.length);
	return <nav aria-label={t("structure.title")} className="flex min-h-0 flex-1 flex-col font-ui" onKeyDown={moveFocus} data-session-structure="">
		{/* Positioned content must stay inside the scroller's containing block. */}
		<OverlayScrollArea className="relative px-3 py-3">
			{empty ? <p className="px-2 py-3 text-sm text-muted-foreground">{t("structure.empty")}</p> : <div className="space-y-3">
				{opening && <LearnerRow entry={opening} onJump={onJump} />}
				{shown.map(({ phase, rows }) => <section className="space-y-3" key={phase}>
					<h2 className="flex items-center gap-2 px-2 text-xs font-medium uppercase tracking-wide text-muted-foreground after:flex-1 after:border-t after:border-dotted after:border-border">{t(phaseLabelKey[phase])}</h2>
					{rows.length > 0 && <ol className={phase === "teach" ? undefined : "space-y-1"}>{rows}</ol>}
				</section>)}
			</div>}
		</OverlayScrollArea>
		<div role="group" aria-label={t("structure.filterGroup")} className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border px-3 py-2">
			{options.map(([key, labelKey]) => <button key={key} type="button" data-overview-control="" aria-pressed={filters[key]}
				className={cn("cursor-pointer rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", filters[key] && "bg-accent text-foreground")}
				onClick={() => onFilters({ ...filters, [key]: !filters[key] })}>{t(labelKey)}</button>)}
		</div>
	</nav>;
}
