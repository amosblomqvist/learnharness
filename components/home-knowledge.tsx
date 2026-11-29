"use client";

import { useMemo } from "react";
import Link from "next/link";
import { buildGraphModel } from "@/components/graph/graph-model";
import { GraphStage } from "@/components/graph/graph-stage";
import { useGraphSnapshot } from "@/components/graph/use-graph-snapshot";
import { fieldGroupOf, useFieldTags } from "@/components/graph/use-field-tags";

/** Home's right column: a small live preview of the knowledge graph,
 *  opening the full graph on click. Only the heading shows until there
 *  is something to preview. */
export function HomeKnowledge() {
	const { snapshot } = useGraphSnapshot();
	const fields = useFieldTags();
	const model = useMemo(() => (snapshot && (fields.view || fields.failed) ? buildGraphModel(snapshot, fields.view ? fieldGroupOf(fields.view) : undefined) : null), [snapshot, fields.view, fields.failed]);
	const hasClaims = !!model && model.claims.length > 0;
	return (
		<Link
			href="/graph"
			data-testid="home-knowledge"
			className="group flex flex-col rounded-md border border-border bg-jlt-sunk transition-colors duration-100 hover:border-jlt-faint"
		>
			<div className="flex items-baseline justify-between px-4 pt-3.5">
				<span className="font-ui text-xs text-jlt-mute">What you know</span>
				<span className="font-ui text-xs text-jlt-body transition-colors group-hover:text-foreground">Open graph ↗</span>
			</div>
			{hasClaims && (
				<>
					<div className="pointer-events-none relative h-72" aria-hidden="true">
						<GraphStage model={model} preview />
					</div>
					<div className="flex gap-[18px] px-4 pb-3 font-mono text-[11px] text-jlt-faint">
						<span>{`${model.claims.length} ${model.claims.length === 1 ? "claim" : "claims"}`}</span>
						<span>{`${model.args.length} ${model.args.length === 1 ? "link" : "links"}`}</span>
					</div>
				</>
			)}
			{!hasClaims && <div className="h-3" />}
		</Link>
	);
}
