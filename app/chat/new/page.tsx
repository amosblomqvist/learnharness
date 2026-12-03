import { NewSession } from "@/components/new-session";
import { readSettingsRecord } from "@/src/server";
import { slotsConfigured } from "@/src/core";

export const dynamic = "force-dynamic";

// No session exists until the first message is sent.
export default async function NewSessionPage({
	searchParams,
}: {
	searchParams: Promise<{ mode?: string; topic?: string }>;
}) {
	const { mode, topic } = await searchParams;
	return (
		<NewSession
			initialConfigured={slotsConfigured(readSettingsRecord()?.models)}
			mode={mode === "practice" ? "practice" : "teach"}
			initialTopic={typeof topic === "string" ? topic.slice(0, 2000) : undefined}
		/>
	);
}
