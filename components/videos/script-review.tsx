"use client";

import { useEffect, useState } from "react";
import { formatClock, scriptWords, segmentWords, wordTarget, type VideoRecord } from "@/src/core";
import { reviewLength, segmentTags } from "./video-view-model";
import { videoActions, type VideoResponse } from "./video-api";

/** Review the script: outline on the left, the scene's narration on the right. Click a line to edit it. */
export function ScriptReview({ video, onChange }: { video: VideoRecord; onChange: (next: Partial<VideoResponse> & { video: VideoRecord }) => void }) {
	const script = video.script!;
	const [scene, setScene] = useState(0);
	const [editing, setEditing] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [feedback, setFeedback] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => { if (scene >= script.scenes.length) setScene(0); }, [scene, script.scenes.length]);
	const sc = script.scenes[Math.min(scene, script.scenes.length - 1)]!;
	const sceneWords = sc.segments.reduce((n, s) => n + segmentWords(s.text), 0);
	const total = reviewLength(scriptWords(script), wordTarget(video.settings), video.settings.voice);
	const act = async (fn: () => Promise<{ video: VideoRecord } & Partial<VideoResponse>>) => {
		setBusy(true); setError(null);
		try { onChange(await fn()); } catch (e) { setError(e instanceof Error ? e.message : "That didn't work."); }
		setBusy(false);
	};
	const saveEdit = async (key: string) => {
		setEditing(null);
		const before = sc.segments.find((s) => s.key === key)?.text;
		if (draft.trim() && draft.trim() !== before) await act(() => videoActions.edit(video.id, [{ key, text: draft }]));
	};
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex min-h-0 flex-1">
				<nav aria-label="Outline" className="w-[18rem] shrink-0 overflow-auto border-r border-border px-2.5 py-4">
					{(["concepts", "example"] as const).map((part) => (
						<div key={part}>
							<div className="mx-2.5 mt-3.5 mb-1.5 font-ui text-xs text-jlt-faint first:mt-0">{part === "concepts" ? "Concepts" : "Worked example"}</div>
							{script.scenes.map((s, i) => s.part !== part ? null : (
								<button key={s.name} type="button" aria-current={i === scene} onClick={() => setScene(i)}
									className={`flex w-full items-baseline justify-between gap-2.5 rounded-sm px-2.5 py-2 text-left font-ui text-[13px] ${i === scene ? "bg-jlt-active text-foreground" : "text-jlt-strong hover:bg-jlt-hover"}`}>
									<span className="min-w-0 truncate">{`${i + 1}. ${s.title}`}</span>
									<span className="shrink-0 font-mono text-[11.5px] text-jlt-faint">{formatClock(reviewLength(s.segments.reduce((n, x) => n + segmentWords(x.text), 0), 1, video.settings.voice).seconds * 1000)}</span>
								</button>
							))}
						</div>
					))}
				</nav>
				<section data-testid="script-scene" className="min-w-0 flex-1 overflow-auto px-10 pt-6 pb-8">
					<h2 className="mb-1 font-ui text-xl tracking-[-0.3px] text-foreground">{`${scene + 1}. ${sc.title}`}</h2>
					<p className="mb-4 font-ui text-[12.5px] text-jlt-faint">{`${sc.segments.length} segments · ${sceneWords} words · ~${formatClock(reviewLength(sceneWords, 1, video.settings.voice).seconds * 1000)}`}</p>
					{sc.segments.map((sg) => {
						const words = segmentWords(sg.text);
						return (
							<div key={sg.key} className="border-t border-border py-3.5">
								<div className="mb-1.5 flex justify-between font-mono text-[11.5px] text-jlt-faint">
									<span>{sg.key}{sg.edited ? " · edited" : ""}</span>
									<span>{`${words} words · ${formatClock(reviewLength(words, 1, video.settings.voice).seconds * 1000)}`}</span>
								</div>
								{editing === sg.key ? (
									<textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => void saveEdit(sg.key)}
										onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setEditing(null); } if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void saveEdit(sg.key); }}
										aria-label={`Edit ${sg.key}`} className="field-sizing-content w-full resize-none rounded-sm border border-jlt-faint bg-jlt-sunk px-2.5 py-2 font-prose text-[17px] leading-7 text-foreground outline-none" />
								) : (
									<p role="button" tabIndex={0} onClick={() => { setEditing(sg.key); setDraft(sg.text); }} onKeyDown={(e) => { if (e.key === "Enter") { setEditing(sg.key); setDraft(sg.text); } }}
										className="cursor-text rounded-sm font-prose text-[17px] leading-7 text-jlt-strong hover:bg-jlt-hover">
										{segmentTags(sg.text).map((p, i) => p.kind === "cue"
											? <span key={i} className="mx-0.5 rounded-[3px] border border-border px-1 align-[2px] font-mono text-[10.5px] text-jlt-mute">{p.value}</span>
											: <span key={i}>{p.value}</span>)}
									</p>
								)}
								{sg.onScreen && <p className="mt-2 border-l border-jlt-track pl-3 font-ui text-[12.5px] text-jlt-mute">{`On screen: ${sg.onScreen}`}</p>}
							</div>
						);
					})}
					{script.check && scene === script.scenes.findIndex((s) => s.part === "example") && (
						<pre className="mt-4 overflow-auto rounded-md border border-border bg-jlt-sunk px-3 py-2.5 font-mono text-[12.5px] leading-5 text-jlt-strong"><span className="text-jlt-faint">Python check:</span>{"\n"}{script.check}</pre>
					)}
					<div className="mt-6 flex items-center gap-2">
						<input value={feedback} onChange={(e) => setFeedback(e.target.value)} aria-label="Ask for changes" placeholder={'Ask for changes, like "slower in scene 4" or "use a hiker, not a hillside"'}
							onKeyDown={(e) => { if (e.key === "Enter" && feedback.trim()) void act(() => videoActions.revise(video.id, feedback)).then(() => setFeedback("")); }}
							className="h-9 min-w-0 flex-1 rounded-sm border border-border bg-jlt-sunk px-2.5 font-ui text-[13px] text-foreground outline-none placeholder:text-jlt-faint focus:border-jlt-faint" />
						<button type="button" disabled={!feedback.trim() || busy} onClick={() => void act(() => videoActions.revise(video.id, feedback)).then(() => setFeedback(""))}
							className="rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground hover:bg-jlt-hover disabled:text-jlt-faint">Rewrite</button>
					</div>
					{error && <p role="alert" className="mt-2 font-ui text-xs text-error">{error}</p>}
				</section>
			</div>
			<ReviewBar video={video} total={total} busy={busy} onRender={() => void act(() => videoActions.approve(video.id))} />
		</div>
	);
}

function ReviewBar({ video, total, busy, onRender }: { video: VideoRecord; total: ReturnType<typeof reviewLength>; busy: boolean; onRender: () => void }) {
	return (
		<div className="flex shrink-0 items-center justify-end gap-3 border-t border-border px-4 py-2.5">
			<span className={`font-mono text-xs ${total.state === "ok" ? "text-jlt-mute" : "text-foreground"}`}>
				{`${total.words.toLocaleString()} words · ~${formatClock(total.seconds * 1000)}`}{total.state === "over" ? " · long" : total.state === "under" ? " · short" : ""}
			</span>
			<button type="button" data-testid="video-render" disabled={busy || video.status !== "review"} onClick={onRender}
				className="rounded-sm bg-foreground px-3.5 py-1.5 font-ui text-[13px] font-medium text-background hover:opacity-90 disabled:bg-jlt-active disabled:text-jlt-faint">Render</button>
		</div>
	);
}
