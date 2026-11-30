"use client";

import { useCallback, useEffect, useState } from "react";
import { useNotifyHub } from "@/components/server-events";
import { BrailleSpinner } from "@/components/braille-spinner";
import type { RuntimeStatus } from "@/src/server/runtime/setup";

/** The runtime folder's setup progress, from the browser. */

/** The pieces Videos needs (mirrors the server's feature table). */
const VIDEO_PIECES = ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg"];

/** The status, refetched when the server says it changed and after a reconnect. */
export function useRuntimeStatus(): RuntimeStatus | null {
	const hub = useNotifyHub();
	const [status, setStatus] = useState<RuntimeStatus | null>(null);
	const load = useCallback(() => {
		fetch("/api/runtime", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<RuntimeStatus>) : null))
			.then((s) => { if (s) setStatus(s); })
			.catch(() => { /* keep the last good status */ });
	}, []);
	useEffect(() => {
		load();
		if (!hub) return;
		const offEvent = hub.subscribe("runtime-changed", load);
		const offResync = hub.onResync(load);
		return () => { offEvent(); offResync(); };
	}, [hub, load]);
	return status;
}

export async function retryRuntimeSetup(): Promise<void> {
	try { await fetch("/api/runtime/retry", { method: "POST" }); } catch { /* the next status shows it */ }
}

const gb = (bytes: number) => (bytes / 1e9).toFixed(1);
const failed = (status: RuntimeStatus, ids?: string[]) => status.pieces.some((p) => p.state === "failed" && (!ids || ids.includes(p.id)));

function RetryButton({ className }: { className?: string }) {
	return <button type="button" onClick={() => void retryRuntimeSetup()} className={className ?? "underline underline-offset-2 hover:text-foreground"}>Retry</button>;
}

/** The sidebar line: nothing until every piece is known, or when all is ready or unsupported. */
export function RuntimeSetupView({ status }: { status: RuntimeStatus | null }) {
	if (!status || !status.supported || !status.checked) return null;
	if (failed(status)) {
		return <p data-testid="runtime-setup" className="px-3 pb-1 font-ui text-xs text-jlt-mute">Setup failed · <RetryButton /></p>;
	}
	if (status.pieces.every((p) => p.state === "ready")) return null;
	return (
		<p data-testid="runtime-setup" className="flex items-center gap-1.5 px-3 pb-1 font-ui text-xs text-jlt-mute">
			<BrailleSpinner label="Setting up" className="text-jlt-mute" />
			{`Setting up · ${gb(status.doneBytes)} of ${gb(status.totalBytes)} GB`}
		</p>
	);
}

export function RuntimeSetupLine() {
	return <RuntimeSetupView status={useRuntimeStatus()} />;
}

/** Whether Create must wait: unsupported, or Videos' pieces not ready. Unchecked + already ready is fine. */
export function videosBlocked(status: RuntimeStatus | null): boolean {
	if (!status) return true;
	return !status.ready.videos;
}

/** What the Videos form says about setup; nothing while unchecked or ready. */
export function VideoSetupNote({ status }: { status: RuntimeStatus | null }) {
	if (!status || !status.checked || status.ready.videos) return null;
	if (!status.supported) return <p role="alert" className="mt-5 font-ui text-[13px] text-jlt-mute">Videos need a Mac with Apple silicon.</p>;
	if (failed(status, VIDEO_PIECES)) return <p role="alert" className="mt-5 font-ui text-[13px] text-jlt-mute">Setup failed · <RetryButton /></p>;
	return <p role="status" className="mt-5 font-ui text-[13px] text-jlt-mute">{`Setting up… (${status.percent.videos}%)`}</p>;
}
