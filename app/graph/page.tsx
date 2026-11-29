import { GraphScreen } from "@/components/graph-screen";
import { readSettingsRecord } from "@/src/server";
import { slotsConfigured } from "@/src/core";

// Dynamic: the configured state is read per navigation (the practice guards).
export const dynamic = "force-dynamic";

export default function GraphPage() {
	return <GraphScreen initialConfigured={slotsConfigured(readSettingsRecord()?.models)} />;
}
