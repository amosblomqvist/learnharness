"use client";

import { type VideoRecord } from "@/src/core";
import { makingSteps } from "./video-view-model";
import { fileUrl, videoActions, type VideoResponse } from "./video-api";

/** Making: the steps with their times, the layout-check frames, Stop / Try again. */
export function MakingView({ data, onChange }: { data: VideoResponse; onChange: (next: { video: VideoRecord }) => void }) {
	const v = data.video;
	const steps = makingSteps(v);
	const stoppable = v.status === "making" || v.status === "queued" || v.status === "writing";
	const resumable = v.status === "failed" || v.status === "stopped";
	return (
		<div className="flex min-h-0 flex-1 justify-center overflow-auto px-8 py-8">
			<div className="w-full max-w-[34rem]">
				{v.status === "queued" && <p className="mb-4 font-ui text-sm text-jlt-mute">{v.progress}</p>}
				<ol data-testid="making-steps">
					{steps.map((s, i) => (
						<li key={s.step}>
							<div data-state={s.state} className={`flex items-baseline gap-3.5 border-b border-border py-2.5 font-ui text-sm ${s.state === "done" ? "text-jlt-strong" : s.state === "now" || s.state === "failed" ? "text-foreground" : "text-jlt-faint"}`}>
								<span className="w-3.5 shrink-0 text-right font-mono text-[11.5px] text-jlt-faint">{i + 1}</span>
								<span>{s.label}</span>
								<span className={`ml-auto min-w-0 truncate text-right font-mono text-xs ${s.state === "now" || s.state === "failed" ? "text-foreground" : "text-jlt-mute"}`}>{s.note}</span>
							</div>
							{s.step === "layout" && data.frames.length > 0 && (
								<div className="mt-2.5 mb-1 grid grid-cols-6 gap-1.5">
									{data.frames.slice(0, 18).map((f) => (
										// eslint-disable-next-line @next/next/no-img-element -- a local review frame
										<img key={f} src={fileUrl(v.id, f)} alt={f.replace(/^review__|\.png$/g, "")} className="aspect-video w-full rounded-[2px] border border-border bg-[#0c0c0f] object-cover" />
									))}
								</div>
							)}
						</li>
					))}
				</ol>
				<div className="mt-6 flex items-center gap-3">
					{stoppable && <button type="button" onClick={() => void videoActions.stop(v.id).then(onChange)} className="rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground hover:bg-jlt-hover">Stop</button>}
					{resumable && <button type="button" onClick={() => void videoActions.retry(v.id).then(onChange)} className="rounded-sm bg-foreground px-3.5 py-1.5 font-ui text-[13px] font-medium text-background hover:opacity-90">Try again</button>}
					{v.status === "failed" && v.error && <p role="alert" className="min-w-0 font-ui text-xs text-jlt-mute">{v.error.message}</p>}
				</div>
				{stoppable && <p className="mt-4 font-ui text-xs text-jlt-faint">Your Mac stays usable; rendering runs on the CPU.</p>}
			</div>
		</div>
	);
}
