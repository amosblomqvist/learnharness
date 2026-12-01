"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoFile, VideoRecord, VideoSettings, VideoSummary, VoiceSummary } from "@/src/core";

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

// ── cloned voices ──

export const VOICES_CHANGED = "jlt:voices-changed";
const notifyVoicesChanged = () => window.dispatchEvent(new Event(VOICES_CHANGED));
/** The server refuses bigger uploads with the same words. */
export const MAX_VOICE_UPLOAD_BYTES = 25 * 1024 * 1024;

export async function listVoices(): Promise<VoiceSummary[]> {
	return (await json<{ voices: VoiceSummary[] }>(await fetch("/api/voices", { cache: "no-store" }))).voices;
}

export async function addVoice(name: string, file: File): Promise<VoiceSummary> {
	const form = new FormData();
	form.append("name", name);
	form.append("file", file, file.name);
	const { voice } = await json<{ voice: VoiceSummary }>(await fetch("/api/voices", { method: "POST", body: form }));
	notifyVoicesChanged();
	return voice;
}

export async function deleteVoice(id: string): Promise<void> {
	await json<unknown>(await fetch(`/api/voices/${encodeURIComponent(id)}`, { method: "DELETE" }));
	notifyVoicesChanged();
}

/** The saved voices (null until loaded), refetched whenever one is added or deleted. */
export function useVoices(): VoiceSummary[] | null {
	const [voices, setVoices] = useState<VoiceSummary[] | null>(null);
	useEffect(() => {
		let latest = 0;
		let live = true;
		const load = () => {
			const mine = ++latest;
			listVoices().then((v) => { if (live && mine === latest) setVoices(v); }, () => { /* keep the last list */ });
		};
		load();
		window.addEventListener(VOICES_CHANGED, load);
		return () => { live = false; window.removeEventListener(VOICES_CHANGED, load); };
	}, []);
	return voices;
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
