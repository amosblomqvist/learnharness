"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatClock, type VideoRecord } from "@/src/core";
import { buildGraphModel } from "@/components/graph/graph-model";
import { useGraphSnapshot } from "@/components/graph/use-graph-snapshot";
import { fieldGroupOf, useFieldTags } from "@/components/graph/use-field-tags";
import { Tex } from "@/components/graph/claim-panel";
import { seedPractice } from "@/components/practice/practice-seed";
import { currentSentence } from "./video-view-model";
import { fileUrl, videoActions, type VideoResponse } from "./video-api";

const quiet = "rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover";
const base = (p?: string) => p?.split("/").at(-1) ?? "";

/** Watch: the player, chapters (the scenes), a transcript that follows along, downloads. */
export function WatchView({ data }: { data: VideoResponse }) {
	const v = data.video;
	const router = useRouter();
	const player = useRef<HTMLVideoElement>(null);
	const [t, setT] = useState(0);
	const [shortError, setShortError] = useState("");
	const { snapshot } = useGraphSnapshot();
	const fields = useFieldTags();
	const model = useMemo(() => (snapshot ? buildGraphModel(snapshot, fields.view ? fieldGroupOf(fields.view) : undefined) : null), [snapshot, fields.view]);
	const claims = (v.script?.claims ?? []).flatMap((id) => { const c = model?.byId.get(id); return c ? [c] : []; });
	const playing = base(v.outputs?.captioned ?? v.outputs?.video);
	const now = currentSentence(data.transcript, t);
	const chapter = (v.chapters ?? []).reduce((at, c, i) => (c.start <= t ? i : at), 0);
	const seek = (s: number) => { if (player.current) { player.current.currentTime = s; void player.current.play(); } };
	const vertical = v.kind === "short";
	const practice = () => {
		seedPractice({ topics: claims.length ? [{ label: v.title, claimIds: claims.map((c) => c.id) }] : [{ label: v.title, claimIds: [] }], from: `the video "${v.title}"` });
		router.push("/practice/new");
	};
	return (
		<div className="flex min-h-0 flex-1 gap-7 overflow-auto px-7 py-6">
			<div className="min-w-0 flex-1">
				<div className={`overflow-hidden rounded-md border border-border bg-[#0c0c0f] ${vertical ? "mx-auto max-w-[22rem]" : ""}`}>
					{/* Captions are burned in; the .srt also rides as a track for screen readers. */}
					<video ref={player} controls playsInline preload="metadata" className={`block w-full ${vertical ? "aspect-[9/16]" : "aspect-video"}`}
						src={fileUrl(v.id, playing)} poster={v.outputs?.cover ? fileUrl(v.id, base(v.outputs.cover)) : undefined} onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}>
						{v.outputs?.srt && <track kind="captions" srcLang="en" label="English" src={fileUrl(v.id, base(v.outputs.srt).replace(/\.srt$/, ".vtt"))} />}
					</video>
				</div>
				{data.transcript.length > 0 && (
					<p data-testid="video-transcript" className="mt-5 font-prose text-[17px] leading-7">
						{data.transcript.map((s, i) => (
							<span key={i} onClick={() => seek(s.start)} className={`cursor-pointer ${i === now ? "text-foreground" : i < now ? "text-jlt-mute" : "text-jlt-faint"}`}>{`${s.text} `}</span>
						))}
					</p>
				)}
				<div className="mt-4 flex flex-wrap gap-2">
					<a href={fileUrl(v.id, playing, true)} className={quiet}>Download MP4</a>
					{v.outputs?.srt && <a href={fileUrl(v.id, base(v.outputs.srt), true)} className={quiet}>Download .srt</a>}
					{v.kind === "full" && v.outputs?.video && <a href={fileUrl(v.id, base(v.outputs.video), true)} className={quiet}>Download without captions</a>}
				</div>
			</div>
			<aside className="w-[19rem] shrink-0">
				{(v.chapters?.length ?? 0) > 0 && <>
					<div className="mx-2.5 mb-1.5 font-ui text-[13px] text-jlt-mute">Chapters</div>
					{v.chapters!.map((c, i) => (
						<button key={i} type="button" onClick={() => seek(c.start)} aria-current={i === chapter}
							className={`flex w-full gap-3 rounded-sm px-2.5 py-2 text-left font-ui text-[13px] ${i === chapter ? "bg-jlt-active text-foreground" : "text-jlt-strong hover:bg-jlt-hover"}`}>
							<span className="w-9 shrink-0 font-mono text-[11.5px] text-jlt-faint">{formatClock(c.start * 1000)}</span>{c.title}
						</button>
					))}
				</>}
				{claims.length > 0 && <>
					<div className="mx-2.5 mt-6 mb-2 font-ui text-[13px] text-jlt-mute">Covers these claims</div>
					<div className="flex flex-col gap-1.5 px-1">
						{claims.map((c) => (
							<Link key={c.id} href={`/graph?claim=${encodeURIComponent(c.id)}`} className="flex items-baseline gap-2 rounded-sm border border-border px-2.5 py-2 font-ui text-[12.5px] text-jlt-strong hover:bg-jlt-hover">
								<Tex text={c.statement} className="min-w-0 flex-1" /><span className="shrink-0 text-[11.5px] text-jlt-faint">{c.group.at(-1)}</span>
							</Link>
						))}
					</div>
				</>}
				<div className="mt-6 flex flex-wrap gap-2 px-1">
					{v.kind === "full" && <button type="button" className={quiet} onClick={() => { setShortError(""); videoActions.short(v.id).then((s) => router.push(`/videos/${s.id}`), (e: unknown) => setShortError(e instanceof Error ? e.message : String(e))); }}>Make a short from this</button>}
					<button type="button" className={quiet} onClick={practice}>Practice this</button>
					{shortError && <p className="w-full font-ui text-[12.5px] text-jlt-mute">{shortError}</p>}
				</div>
			</aside>
		</div>
	);
}
