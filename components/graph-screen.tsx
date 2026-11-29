"use client";

import { useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary, useSurfaceChromeStyle } from "./plugin-surfaces";
import { GraphView } from "@/components/graph-view";
import { MinimalHome } from "@/components/minimal-home";
import { SidebarToggle } from "@/components/sidebar";

/** The full knowledge graph at /graph (plan 3 rebuilds what is inside). */
export function GraphScreen({ rendering = true }: { rendering?: boolean }) {
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === "/graph", viewKey: "/graph", bodyRef });
	const chromeStyle = useSurfaceChromeStyle(surfaceTarget);
	const [folderFilterSlot, setFolderFilterSlot] = useState<HTMLElement | null>(null);
	const [chainSelectOpen, setChainSelectOpen] = useState(false);
	return (
		<div className="relative h-dvh">
			{/* Window-drag mask first in the DOM so later controls carve out. */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />
			<div ref={bodyRef} className="absolute inset-0">
				<main className="absolute inset-0">
					{rendering ? (
						<GraphView
							folderFilterSlot={folderFilterSlot}
							chainSelectOpen={chainSelectOpen}
							practiceSelection={new Set()}
							onPracticeSelectionChange={() => {}}
							onChainSelectClose={() => setChainSelectOpen(false)}
						/>
					) : (
						<MinimalHome
							chainSelectOpen={chainSelectOpen}
							practiceSelection={new Set()}
							onPracticeSelectionChange={() => {}}
							onChainSelectClose={() => setChainSelectOpen(false)}
						/>
					)}
				</main>
				<SurfaceRegion target={surfaceTarget} />
			</div>
			<header style={chromeStyle} className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<div className="pointer-events-auto contents">
					<SidebarToggle />
				</div>
				<div ref={setFolderFilterSlot} data-testid="graph-folder-filter-slot" className="pointer-events-auto empty:hidden" />
			</header>
		</div>
	);
}
