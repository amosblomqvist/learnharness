"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

type Counts = { claims: number; chains: number };

/** Home's right column: what you know so far, opening the full graph.
 *  (Plan 3 replaces the counts with a live preview of the graph.) */
export function HomeKnowledge() {
	const [counts, setCounts] = useState<Counts | null>(null);
	useEffect(() => {
		let live = true;
		const load = () => fetch("/api/graph", { cache: "no-store" })
			.then((r) => r.json())
			.then((d: { propositions?: unknown[]; chains?: unknown[] }) => { if (live) setCounts({ claims: d.propositions?.length ?? 0, chains: d.chains?.length ?? 0 }); })
			.catch(() => { if (live) setCounts({ claims: 0, chains: 0 }); });
		void load();
		window.addEventListener("lh:graph-revision", load);
		return () => { live = false; window.removeEventListener("lh:graph-revision", load); };
	}, []);
	return (
		<Link
			href="/graph"
			data-testid="home-knowledge"
			className="group relative flex min-h-80 flex-col rounded-md border border-border bg-jlt-sunk p-4 transition-colors duration-100 hover:border-jlt-faint"
		>
			<div className="flex items-baseline justify-between">
				<span className="font-mono text-[11px] tracking-wide text-jlt-faint">WHAT YOU KNOW</span>
				<span className="text-xs text-jlt-body transition-colors group-hover:text-foreground">Open graph ↗</span>
			</div>
			<div className="mt-auto flex gap-8">
				<div>
					<div className="font-mono text-[26px] text-foreground">{counts?.claims ?? "—"}</div>
					<div className="text-xs text-jlt-mute">claims</div>
				</div>
				<div>
					<div className="font-mono text-[26px] text-foreground">{counts?.chains ?? "—"}</div>
					<div className="text-xs text-jlt-mute">links between them</div>
				</div>
			</div>
		</Link>
	);
}
