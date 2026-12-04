"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useState } from "react";
import { derivedNodeStatus, derivePlanStatuses } from "@/src/core";
import {
	PlanDiagram,
	PlanLayoutProbe,
	GRAPH_PAD,
	latestTree,
	usePlanLayout,
	type PopupMessage,
} from "@/components/plan-block";
import { useAppearance } from "@/components/settings/appearance";

/**
 * THE PLAN MARGINALIA: the plan's ambient presence in the session view —
 * the successor of the old fixed corner card (the plan window, retired
 * with the dock-band placement round). NO container: the bare diagram,
 * meet-fitted into the dock band's right flank — the wrapper (DockOverlay)
 * positions and fades it — so it reads as marginalia on the lesson's
 * page, not a floating widget. Live by construction: statuses derive from
 * the transcript on every render (derivePlanStatuses — calls, not
 * results), so the glow moves the moment a tagged check streams in.
 *
 * Visibile only while a question owns the dock band (the reserved tail's
 * height is the diagram's canvas — quiz open, tall band, full plan);
 * folding the dock fades + blurs the whole thing out of existence. The
 * top-bar plan chip carries access at every width; the popup is the study
 * view. The viewBox pad clears the current node's blurred yellow halo
 * (GLOW_REACH) at the extent edges.
 */

/** Extra margin past GRAPH_PAD. The sum is taken at render, never at module
 *  load: plan-block reaches this module back through an import cycle
 *  (plan-approval-card → dictation → settings → … → chat), so GRAPH_PAD can
 *  still be uninitialized while this module evaluates. */
const MARGIN_EXTRA = 16;

/** True when the transcript holds a plan tree. Gates the marginalia's
 *  clickable flank (chat.tsx): PlanMarginalia renders null without a
 *  tree, but the WRAPPER button must unmount too — a JSX element is
 *  always truthy, so gating on it alone left a phantom click target in
 *  the bottom-right whenever a question was pending with no plan
 *  (owner report, UI round 2026-10-01). */
export function planExists(messages: readonly PopupMessage[]): boolean {
	const tree = latestTree(messages);
	return !!tree && tree.nodes.length > 0;
}

const MARGIN_HIDDEN_KEY = "lh:plan-margin-hidden";
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The learner's choice to tuck the marginalia away to the right (owner,
 *  2026-12-04). Per device and across sessions, like the sidebar: a plan
 *  hidden for one question stays hidden for the next. The top-bar chip
 *  still opens the full plan. */
export function usePlanMarginHidden(): [boolean, (hidden: boolean) => void] {
	const [hidden, setHidden] = useState(false);
	// Before the first paint: a hidden plan must not flash in and slide away.
	useIsoLayoutEffect(() => {
		try { setHidden(window.localStorage.getItem(MARGIN_HIDDEN_KEY) === "1"); } catch { /* storage denied */ }
	}, []);
	const store = useCallback((next: boolean) => {
		setHidden(next);
		try { window.localStorage.setItem(MARGIN_HIDDEN_KEY, next ? "1" : "0"); } catch { /* storage denied */ }
	}, []);
	return [hidden, store];
}

export function PlanMarginalia({ messages }: { messages: readonly PopupMessage[] }) {
	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");
	const tree = useMemo(() => latestTree(messages), [messages]);
	const statuses = useMemo(
		() => (tree ? derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1]) : null),
		[tree, messages],
	);
	const plan = usePlanLayout(tree);
	const { appearance } = useAppearance();
	if (!tree || tree.nodes.length === 0) return null; // no plan yet: nothing in the margin
	const statusOf = (id: string) => (statuses ? derivedNodeStatus(statuses, id) : "upcoming");
	return (
		<>
			<PlanDiagram
				layout={plan.layout}
				nodes={tree.nodes}
				edges={tree.edges}
				statusOf={statusOf}
				glowId={statuses?.current ?? null}
				markerId={markerId}
				pad={GRAPH_PAD + MARGIN_EXTRA}
				textCap={appearance.proseFontSize}
				fill
			/>
			<PlanLayoutProbe probe={plan.probe} />
		</>
	);
}
