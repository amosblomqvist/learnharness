"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useNotifyHub } from "@/components/server-events";
import { BrailleSpinner } from "@/components/braille-spinner";
import type { RuntimeStatus } from "@/src/server/runtime/setup";

/** The runtime folder's setup progress, from the browser. */

/** The pieces Videos needs (mirrors the server's feature table). */
const VIDEO_PIECES = ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg"];
const DICTATION_PIECES = ["uv", "python", "whisper"];
const FEATURE_PIECES: Record<keyof RuntimeStatus["wanted"], string[]> = { practice: ["tex"], videos: VIDEO_PIECES, dictation: DICTATION_PIECES };

/** Every piece a wanted feature needs is ready; pieces nothing wanted needs stay missing. */
export function wantedReady(status: RuntimeStatus): boolean {
	const ids = new Set((Object.keys(FEATURE_PIECES) as (keyof RuntimeStatus["wanted"])[]).filter((f) => status.wanted[f]).flatMap((f) => FEATURE_PIECES[f]));
	return status.pieces.every((p) => !ids.has(p.id) || p.state === "ready");
}

/** The status, refetched when the server says it changed and after a reconnect. */
export function useRuntimeStatus(): RuntimeStatus | null {
	const hub = useNotifyHub();
	const [status, setStatus] = useState<RuntimeStatus | null>(null);
	const seq = useRef(0);
	const load = useCallback(() => {
		const mine = ++seq.current;
		fetch("/api/runtime", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<RuntimeStatus>) : null))
			.then((s) => { if (s && mine === seq.current) setStatus(s); })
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

let retrying: Promise<void> | null = null;
/** One retry POST at a time, however many buttons are clicked. */
export function retryRuntimeSetup(): Promise<void> {
	retrying ??= fetch("/api/runtime/retry", { method: "POST" }).then(() => {}, () => { /* the next status shows it */ }).finally(() => { retrying = null; });
	return retrying;
}

/** Retry for a button: disabled while the POST is pending. */
export function useRetry(): { pending: boolean; retry: () => void } {
	const [pending, setPending] = useState(false);
	const live = useRef(true);
	useEffect(() => () => { live.current = false; }, []);
	const retry = useCallback(() => {
		if (pending) return;
		setPending(true);
		void retryRuntimeSetup().finally(() => { if (live.current) setPending(false); });
	}, [pending]);
	return { pending, retry };
}

const gb = (bytes: number) => (bytes / 1e9).toFixed(1);
export const setupFailed = (status: RuntimeStatus, ids?: string[]) => status.pieces.some((p) => p.state === "failed" && (!ids || ids.includes(p.id)));

export function RetryButton({ className }: { className?: string }) {
	const { pending, retry } = useRetry();
	return <button type="button" onClick={retry} disabled={pending} className={className ?? "underline underline-offset-2 hover:text-foreground disabled:opacity-50"}>Retry</button>;
}

/** The sidebar line: nothing until every piece is known, or when all is ready or unsupported. */
export function RuntimeSetupView({ status }: { status: RuntimeStatus | null }) {
	if (!status || !status.supported || !status.checked) return null;
	if (setupFailed(status)) {
		return <p data-testid="runtime-setup" className="px-3 pb-1 font-ui text-xs text-jlt-mute">Setup failed · <RetryButton /></p>;
	}
	if (wantedReady(status)) return null;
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
	if (setupFailed(status, VIDEO_PIECES)) return <p role="alert" className="mt-5 font-ui text-[13px] text-jlt-mute">Setup failed · <RetryButton /></p>;
	return <p role="status" className="mt-5 font-ui text-[13px] text-jlt-mute">{`Setting up… (${status.percent.videos}%)`}</p>;
}

/** Dictation's setup, as the button and Settings show it: nothing while unchecked, unsupported or ready. */
export function dictationSetup(status: RuntimeStatus | null): { kind: "failed" } | { kind: "progress"; percent: number } | null {
	if (!status || !status.supported || !status.checked || status.ready.dictation) return null;
	return setupFailed(status, DICTATION_PIECES) ? { kind: "failed" } : { kind: "progress", percent: status.percent.dictation };
}
