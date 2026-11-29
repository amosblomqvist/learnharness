import { GraphScreen } from "@/components/graph-screen";
import { readSettingsRecord } from "@/src/server";
import { resolveSettings } from "@/src/core";

// Dynamic: the rendering preference is read per navigation.
export const dynamic = "force-dynamic";

export default function GraphPage() {
	const rendering = resolveSettings(readSettingsRecord() ?? null).graph.rendering;
	return <GraphScreen rendering={rendering} />;
}
