"use client";

import type { GraphSettings } from "@/src/core";
import { SettingsRow, Toggle } from "./controls.tsx";

export function GraphSection({
	graph,
	onSectionChange,
}: {
	graph: GraphSettings | undefined;
	onSectionChange: (next: GraphSettings) => boolean | Promise<boolean>;
}) {
	return (
		<>
			<SettingsRow label="Build the graph from lessons" hint="When off, lessons stop adding claims" testid="graph-row-enabled">
				<Toggle
					checked={graph?.enabled ?? true}
					label="extraction enabled"
					onChange={(on) =>
						// Compose so the row doesn't drop sibling fields such as a stored budget.
						onSectionChange({ ...graph, enabled: on })
					}
				/>
			</SettingsRow>
		</>
	);
}