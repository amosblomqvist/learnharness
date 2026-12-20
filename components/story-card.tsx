import { useContext } from "react";
import { Clapperboard } from "lucide-react";
import type { StoryNeedsVoiceDetails, StoryToolDetails } from "@/src/core";
import { ChatActionsContext } from "@/components/chat";
import { useStoryRecord } from "./story-client";
import { StoryNeedsVoiceCard } from "./story-voice";

function StoryCard({ id }: { id: string }) {
	const play = useContext(ChatActionsContext)?.playStory;
	const record = useStoryRecord(id);
	// A story that broke off still plays as far as it was made.
	const gone = (record?.status === "failed" || record?.status === "stopped") && !record.scenes.length;
	return (
		<div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="story-card">
			<Clapperboard className="size-3.5 shrink-0" />
			<span className="min-w-0 truncate font-medium text-foreground">{record?.title ?? "Story"}</span>
			{gone ? (
				<span>{record.status === "failed" ? "couldn’t be made" : "stopped"}</span>
			) : (
				<button
					type="button"
					className="rounded-md px-2 py-0.5 hover:bg-accent hover:text-foreground disabled:opacity-40"
					disabled={!record || !play}
					aria-label={`Play ${record?.title ?? "the story"}${record?.outcome ? " again" : ""}`}
					onClick={() => record && play?.(record)}
				>
					{record?.outcome ? "Play again" : "Play"}
				</button>
			)}
		</div>
	);
}

/** The `story` tool call in the transcript: a small card, or the offer to download the voice. */
export function StoryToolCard({ part }: { part: { state: string; output?: unknown } & Record<string, unknown> }) {
	const details = (part.result as { details?: unknown } | undefined)?.details as
		| Partial<StoryToolDetails & StoryNeedsVoiceDetails>
		| undefined;
	if (details?.needsVoice) return <StoryNeedsVoiceCard />;
	if (typeof details?.storyId === "string") return <StoryCard id={details.storyId} />;
	return null;
}
