import { VideoScreen } from "@/components/videos/video-screen";
import { getVideo, readVideoDurations, reviewFrames, videoCost } from "@/src/server";
import { transcriptFrom } from "@/src/core";

// Read per request: a video changes while it's being made.
export const dynamic = "force-dynamic";

export default async function VideoPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const video = getVideo(id);
	if (!video) return <VideoScreen id={id} initial={null} />;
	const durations = video.status === "ready" ? readVideoDurations(video) : null;
	return <VideoScreen id={id} initial={{ video, cost: videoCost(video), frames: reviewFrames(id), transcript: durations && video.script ? transcriptFrom(durations, video.script) : [] }} />;
}
