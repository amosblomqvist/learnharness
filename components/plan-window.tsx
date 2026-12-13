"use client";

import { useMemo } from "react";
import { derivedNodeStatus, derivePlanStatuses } from "@/src/core";
import {
	GRAPH_PAD,
	PlanDiagramSvg,
	latestTree,
	usePlanDiagram,
	type PopupMessage,
} from "@/components/plan-block";
import { useAppearance } from "@/components/settings/appearance";

/**
 * THE PLAN MARGINALIA: the plan's ambient presence in the session view.
 * NO container: the bare diagram, meet-fitted into the dock band's right
 * flank — the wrapper (DockOverlay) positions and fades it — so it reads as
 * marginalia on the lesson's page, not a floating widget. Live by
 * construction: statuses derive from the transcript on every render
 * (derivePlanStatuses — calls, not results), so the glow moves the moment a
 * tagged check streams in.
 *
 * Visible only while a question owns the dock band; folding the dock fades
 * and blurs the whole thing out (chat.tsx's wrapper carries both). The
 * top-bar plan chip carries access at every width;
 * the popup is the study view. The viewBox pad clears the current node's
 * glow at the extent edges.
 */

const MARGIN_PAD = GRAPH_PAD + 16;

/** True when the transcript holds a plan tree. Gates the marginalia's
 *  clickable flank (chat.tsx): PlanMarginalia renders null without a
 *  tree, but the WRAPPER button must unmount too — a JSX element is
 *  always truthy, so gating on it alone left a phantom click target in
 *  the bottom-right whenever a question was pending with no plan. */
export function planExists(messages: readonly PopupMessage[]): boolean {
	const tree = latestTree(messages);
	return !!tree && tree.nodes.length > 0;
}

export function PlanMarginalia({ messages }: { messages: readonly PopupMessage[] }) {
	const tree = useMemo(() => latestTree(messages), [messages]);
	const statuses = useMemo(() => {
		if (!tree) return undefined;
		const derived = derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1]);
		return new Map(tree.nodes.map((n) => [n.id, derivedNodeStatus(derived, n.id)] as const));
	}, [tree, messages]);
	const diagram = usePlanDiagram(tree, { statuses, padding: MARGIN_PAD });
	const { appearance } = useAppearance();
	if (!tree || tree.nodes.length === 0) return null; // no plan yet: nothing in the margin
	return <PlanDiagramSvg diagram={diagram} textCap={appearance.proseFontSize} fill />;
}
