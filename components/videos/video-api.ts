"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoFile, VideoRecord, VideoSettings, VideoSummary } from "@/src/core";

/** The video routes, from the browser. */

export const VIDEOS_CHANGED = "jlt:videos-changed";
export const notifyVideosChanged = () => window.dispatchEvent(new Event(VIDEOS_CHANGED));

export type VideoResponse = { video: VideoRecord; cost: number | null; frames: string[]; transcript: { text: string; start: number; end: number }[] };

async function json<T>(res: Response): Promise<T> {
	const body = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
	return body;
}
const post = (url: string, body?: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export async function listVideos(): Promise<VideoSummary[]> {
	return (await json<{ videos: VideoSummary[] }>(await fetch("/api/videos", { cache: "no-store" }))).videos;
}

export async function createVideo(settings: VideoSettings): Promise<VideoRecord> {
	const { video } = await json<{ video: VideoRecord }>(await post("/api/videos", settings));
	notifyVideosChanged();
	return video;
}

export async function uploadVideoFile(file: File): Promise<VideoFile> {
	const form = new FormData();
	form.append("file", file, file.name);
	return (await json<{ file: VideoFile }>(await fetch("/api/videos/uploads", { method: "POST", body: form }))).file;
}

export type VideoTools = { ready: boolean; missing: { what: string; install: string }[] };
export async function videoTools(): Promise<VideoTools> {
	return json<VideoTools>(await fetch("/api/videos/tools", { cache: "no-store" }));
}

export const videoActions = {
	edit: async (id: string, edits: { key: string; text: string }[]) => json<VideoResponse>(await fetch(`/api/videos/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ edits }) })),
	revise: async (id: string, feedback: string) => json<{ video: VideoRecord }>(await post(`/api/videos/${id}/revise`, { feedback })),
	approve: async (id: string) => { const out = await json<{ video: VideoRecord }>(await post(`/api/videos/${id}/approve`)); notifyVideosChanged(); return out; },
	stop: async (id: string) => json<{ video: VideoRecord }>(await post(`/api/videos/${id}/stop`)),
	retry: async (id: string) => json<{ video: VideoRecord }>(await post(`/api/videos/${id}/retry`)),
	short: async (id: string) => { const out = await json<{ video: VideoRecord }>(await post(`/api/videos/${id}/short`)); notifyVideosChanged(); return out.video; },
	remove: async (id: string) => { await fetch(`/api/videos/${id}`, { method: "DELETE" }); notifyVideosChanged(); },
};

export const fileUrl = (id: string, name: string, download = false) => `/api/videos/${id}/files/${encodeURIComponent(name)}${download ? "?download=1" : ""}`;

const busy = (v: VideoRecord | undefined) => v?.status === "writing" || v?.status === "queued" || v?.status === "making";

/** A video, polled every 2 s while it's being made. */
export function useVideo(id: string, initial?: VideoResponse | null) {
	const [data, setData] = useState<VideoResponse | null>(initial ?? null);
	const [missing, setMissing] = useState(initial === null);
	const seq = useRef(0);
	const load = useCallback(async () => {
		const mine = ++seq.current;
		try {
			const res = await fetch(`/api/videos/${id}`, { cache: "no-store" });
			if (mine !== seq.current) return;
			if (res.status === 404) { setMissing(true); return; }
			const body = await json<VideoResponse>(res);
			setData((prev) => { if (prev && prev.video.status !== body.video.status) notifyVideosChanged(); return body; });
		} catch { /* keep the last good state */ }
	}, [id]);
	useEffect(() => { void load(); }, [load]);
	const working = busy(data?.video);
	useEffect(() => {
		if (!working) return;
		const t = window.setInterval(() => void load(), 2000);
		return () => window.clearInterval(t);
	}, [working, load]);
	return { data, setData, missing, reload: load };
}
