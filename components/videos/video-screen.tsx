"use client";

import Link from "next/link";
import { TopBar } from "@/components/top-bar";
import { formatClock } from "@/src/core";
import { costLabel } from "@/components/practice/practice-screen";
import { useVideo, type VideoResponse } from "./video-api";
import { ScriptReview } from "./script-review";
import { MakingView } from "./making-view";
import { WatchView } from "./watch-view";

const shortModel = (m?: string) => m?.split(":").slice(1).join(":") || null;

/** /videos/[id]: review, making or watch, by status. */
export function VideoScreen({ id, initial }: { id: string; initial?: VideoResponse | null }) {
	const { data, setData, missing } = useVideo(id, initial);
	const v = data?.video;
	const merge = (next: Partial<VideoResponse> & { video: VideoResponse["video"] }) => setData((prev) => (prev ? { ...prev, ...next } : { cost: null, frames: [], transcript: [], ...next }));
	const made = v?.steps.script?.startedAt && v.steps.captions?.endedAt ? Date.parse(v.steps.captions.endedAt) - Date.parse(v.steps.script.startedAt) : null;
	return (
		<div className="flex h-dvh flex-col">
			<TopBar>
				<nav aria-label="Breadcrumb" className="flex min-w-0 items-center font-ui text-[13px]">
					<Link href="/videos/new" className="text-jlt-mute transition-colors hover:text-foreground">Videos</Link>
					<span aria-hidden="true" className="mx-1.5 text-jlt-faint">/</span>
					<span data-testid="video-title" className="truncate font-medium text-foreground">{v?.title ?? (missing ? "Not found" : "")}</span>
				</nav>
			</TopBar>
			<div className="relative flex min-h-0 flex-1 flex-col">
				{missing && <p className="m-auto font-ui text-sm text-jlt-mute">That video is gone. <Link href="/videos/new" className="text-foreground underline-offset-2 hover:underline">Make a new one</Link></p>}
				{v?.status === "review" && v.script && <ScriptReview video={v} onChange={merge} />}
				{v?.status === "writing" && !v.script && <p className="m-auto font-ui text-sm text-foreground">{v.progress ?? "Writing the script"}</p>}
				{data && v && (v.status === "making" || v.status === "queued" || v.status === "failed" || v.status === "stopped" || (v.status === "writing" && v.script)) && <MakingView data={data} onChange={merge} />}
				{data && v?.status === "ready" && <WatchView data={data} />}
			</div>
			<footer className="flex h-[26px] shrink-0 items-center justify-end gap-[18px] border-t border-border px-3.5 font-mono text-[11px] text-jlt-faint">
				{made !== null && made > 0 && <span>{`Made in ${formatClock(made)}`}</span>}
				{shortModel(v?.models?.coder ?? v?.models?.writer) && <span>{shortModel(v?.models?.coder ?? v?.models?.writer)}</span>}
				{v && <span>{v.settings.voice === "am_puck" ? "Kokoro, male" : "Kokoro, female"}</span>}
				{costLabel(data?.cost ?? null) && <span>{costLabel(data?.cost ?? null)}</span>}
			</footer>
		</div>
	);
}
