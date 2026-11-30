"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { HostDialog } from "@/components/host-dialog";
import { useServerResync } from "@/components/server-events";
import { formatClock, type VideoSummary } from "@/src/core";
import { VIDEOS_CHANGED, listVideos, videoActions } from "./video-api";

/** The sidebar's right-hand note for a video. Pure, for tests. */
export function videoRowMeta(v: Pick<VideoSummary, "status" | "durationSeconds">): string {
	switch (v.status) {
		case "writing": return "writing";
		case "review": return "script";
		case "queued": return "queued";
		case "making": return "making";
		case "failed": return "failed";
		case "stopped": return "stopped";
		case "ready": return v.durationSeconds ? formatClock(v.durationSeconds * 1000) : "ready";
	}
}

/** Videos, kept fresh: refetched when one changes here, polled while one is being made. */
export function useVideoSummaries(enabled: boolean): VideoSummary[] | null {
	const [videos, setVideos] = useState<VideoSummary[] | null>(null);
	const refresh = useCallback(() => { listVideos().then(setVideos).catch(() => setVideos((prev) => prev ?? [])); }, []);
	useEffect(() => { if (enabled) refresh(); }, [enabled, refresh]);
	useEffect(() => {
		window.addEventListener(VIDEOS_CHANGED, refresh);
		return () => window.removeEventListener(VIDEOS_CHANGED, refresh);
	}, [refresh]);
	useServerResync(refresh);
	const working = videos?.some((v) => v.status === "writing" || v.status === "making" || v.status === "queued") ?? false;
	useEffect(() => {
		if (!working || !enabled) return;
		const t = window.setInterval(refresh, 4000);
		return () => window.clearInterval(t);
	}, [working, enabled, refresh]);
	return videos;
}

export function VideoRows({ videos }: { videos: VideoSummary[] }) {
	const pathname = usePathname();
	const router = useRouter();
	const [menuFor, setMenuFor] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<VideoSummary | null>(null);
	const anchor = useRef<HTMLElement | null>(null);
	return (
		<>
			{videos.map((v) => (
				<button key={v.id} type="button" data-testid="video-row" onClick={() => router.push(`/videos/${v.id}`)}
					onContextMenu={(e) => { e.preventDefault(); anchor.current = e.currentTarget; setMenuFor(v.id); }}
					className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors duration-100 hover:bg-jlt-hover ${pathname === `/videos/${v.id}` ? "bg-jlt-active text-foreground" : "text-jlt-strong"}`}>
					<span className="min-w-0 flex-1 truncate">{v.title}</span>
					<span className="shrink-0 font-mono text-[11px] text-jlt-faint">{videoRowMeta(v)}</span>
				</button>
			))}
			{menuFor && (
				<MenuShell onClose={() => { setMenuFor(null); return "closed"; }} anchorRef={anchor} testid="video-context-menu" preferredSide="down"
					menuClass="lh-pop flex w-44 flex-col gap-0.5 rounded-lg border bg-card p-1.5 text-sm">
					<button type="button" onClick={() => { setDeleting(videos.find((x) => x.id === menuFor) ?? null); setMenuFor(null); }}
						className="flex items-center rounded-sm px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-jlt-hover">Delete</button>
				</MenuShell>
			)}
			<HostDialog open={deleting !== null} onClose={() => { setDeleting(null); return "closed"; }} aria-label="Delete video"
				backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
				frame={<div className="w-[400px] max-w-[90vw] rounded-lg border border-border bg-background p-5" onClick={(e) => e.stopPropagation()} />}>
				<h2 className="mb-1.5 font-ui text-[15px] font-medium text-foreground">{`Delete "${deleting?.title ?? ""}"?`}</h2>
				<p className="mb-5 font-ui text-sm text-jlt-mute">The video, its script, audio and every rendered file go with it.</p>
				<div className="flex justify-end gap-2">
					<button type="button" onClick={() => setDeleting(null)} className="rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground hover:bg-jlt-hover">Cancel</button>
					<button type="button" onClick={() => {
						const target = deleting;
						setDeleting(null);
						if (target) void videoActions.remove(target.id).then(() => { if (pathname === `/videos/${target.id}`) router.push("/"); });
					}} className="rounded-sm bg-foreground px-3 py-1.5 font-ui text-[13px] font-medium text-background hover:opacity-90">Delete</button>
				</div>
			</HostDialog>
		</>
	);
}
