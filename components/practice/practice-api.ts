"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { InAppAnswer, PracticeConfig, PracticeFile, PracticeSet, PracticeSummary } from "@/src/core";

/** The practice routes, from the browser. */

export const PRACTICE_CHANGED = "jlt:practice-changed";
export const notifyPracticeChanged = () => window.dispatchEvent(new Event(PRACTICE_CHANGED));

export type SetResponse = { set: PracticeSet; cost: number | null };

async function json<T>(res: Response): Promise<T> {
	const body = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
	return body;
}

export async function listPractice(): Promise<PracticeSummary[]> {
	return (await json<{ sets: PracticeSummary[] }>(await fetch("/api/practice", { cache: "no-store" }))).sets;
}

export async function createPractice(config: PracticeConfig): Promise<PracticeSet> {
	const { set } = await json<{ set: PracticeSet }>(await fetch("/api/practice", {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(config),
	}));
	notifyPracticeChanged();
	return set;
}

export async function uploadPracticeFile(file: File): Promise<PracticeFile> {
	const form = new FormData();
	form.append("file", file, file.name);
	return (await json<{ file: PracticeFile }>(await fetch("/api/practice/uploads", { method: "POST", body: form }))).file;
}

const post = (url: string, body?: unknown) => fetch(url, {
	method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
});

export const practiceActions = {
	get: async (id: string) => json<SetResponse>(await fetch(`/api/practice/${id}`, { cache: "no-store" })),
	start: async (id: string) => json<SetResponse>(await fetch(`/api/practice/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: true }) })),
	rename: async (id: string, title: string) => {
		const out = await json<SetResponse>(await fetch(`/api/practice/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) }));
		notifyPracticeChanged();
		return out;
	},
	remove: async (id: string) => {
		const res = await fetch(`/api/practice/${id}`, { method: "DELETE" });
		if (!res.ok && res.status !== 404) throw new Error("Couldn't delete it.");
		notifyPracticeChanged();
	},
	handIn: async (id: string, files: PracticeFile[]) => json<SetResponse>(await post(`/api/practice/${id}/work`, { files })),
	answer: async (id: string, answers: Record<string, InAppAnswer>) => json<SetResponse>(await post(`/api/practice/${id}/answers`, { answers })),
	retry: async (id: string) => json<SetResponse>(await post(`/api/practice/${id}/retry`)),
	retake: async (id: string) => {
		const out = await json<{ set: PracticeSet }>(await post(`/api/practice/${id}/retake`));
		notifyPracticeChanged();
		return out.set;
	},
};

const busy = (set: PracticeSet | null) => set?.status === "generating" || set?.status === "grading";

/** A set, polled every 1.5 s while it is generating or grading. */
export function usePracticeSet(id: string, initial?: SetResponse | null) {
	const [data, setData] = useState<SetResponse | null>(initial ?? null);
	const [missing, setMissing] = useState(initial === null);
	const [error, setError] = useState<string | null>(null);
	const seq = useRef(0);
	const load = useCallback(async () => {
		const mine = ++seq.current;
		try {
			const res = await fetch(`/api/practice/${id}`, { cache: "no-store" });
			if (mine !== seq.current) return;
			if (res.status === 404) { setMissing(true); return; }
			const body = await json<SetResponse>(res);
			setData((prev) => {
				if (prev && prev.set.status !== body.set.status) notifyPracticeChanged();
				return body;
			});
			setError(null);
		} catch (e) {
			if (mine === seq.current) setError(e instanceof Error ? e.message : "Couldn't load it.");
		}
	}, [id]);
	useEffect(() => { void load(); }, [load]);
	const working = busy(data?.set ?? null);
	useEffect(() => {
		if (!working) return;
		const t = window.setInterval(() => void load(), 1500);
		return () => window.clearInterval(t);
	}, [working, load]);
	return { data, setData, missing, error, reload: load };
}
