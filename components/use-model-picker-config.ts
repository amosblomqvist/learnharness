"use client";
/**
 * Fork-owned client store & mutations for /api/model-picker.
 * Used by Settings → Providers (full status + unified account CRUD) and by the
 * T3-style model picker (optimistic favorite toggles).
 */
import { useCallback, useEffect, useState } from "react";
import type { ModelPickerApiResponse, ModelPickerConfig } from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

let apiCache: ModelPickerApiResponse | undefined;
let apiInflight: Promise<ModelPickerApiResponse | undefined> | undefined;
let apiGeneration = 0;
let stopSignals: (() => void) | undefined;
const listeners = new Set<() => void>();

function publish(): void {
	for (const fn of listeners) fn();
}

function isPickerApiResponse(value: unknown): value is ModelPickerApiResponse {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const v = value as Partial<ModelPickerApiResponse>;
	return Boolean(v.config && typeof v.config === "object" && Array.isArray(v.accounts));
}

function fetchSnapshot(force = false): Promise<ModelPickerApiResponse | undefined> {
	if (force) {
		apiGeneration++;
		apiInflight = undefined;
	}
	if (apiInflight) return apiInflight;
	const gen = apiGeneration;
	apiInflight = fetch("/api/model-picker", { cache: "no-store" })
		.then(async (res) => {
			if (!res.ok) return undefined;
			const data: unknown = await res.json().catch(() => undefined);
			if (!isPickerApiResponse(data)) return undefined;
			if (gen === apiGeneration) {
				apiCache = data;
				publish();
			}
			return data;
		})
		.catch(() => undefined)
		.finally(() => {
			if (gen === apiGeneration) apiInflight = undefined;
		});
	return apiInflight;
}

export async function saveModelPickerPreferences(
	patch: Partial<Pick<ModelPickerConfig, "favorites" | "hiddenModels" | "modelOrder">>,
): Promise<ModelPickerApiResponse> {
	const res = await fetch("/api/model-picker", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(patch),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Failed to save model picker preferences (${res.status})`);
	}
	const data = (await res.json()) as ModelPickerApiResponse;
	apiGeneration++;
	apiCache = data;
	publish();
	notifySettingsSaved("models");
	return data;
}

export async function runModelPickerAccountAction(payload: Record<string, unknown>): Promise<ModelPickerApiResponse> {
	const res = await fetch("/api/model-picker", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(payload),
	});
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Account action failed (${res.status})`);
	}
	const data = (await res.json()) as ModelPickerApiResponse;
	apiGeneration++;
	apiCache = data;
	publish();
	notifySettingsSaved("keys");
	return data;
}

/** Full /api/model-picker state hook for Settings → Providers. */
export function useModelPickerAdmin() {
	const [data, setData] = useState<ModelPickerApiResponse | undefined>(() => apiCache);
	useEffect(() => {
		const first = listeners.size === 0;
		const read = () => setData(apiCache);
		listeners.add(read);
		if (first) {
			stopSignals = onSettingsSaved((section) => {
				if (section === "keys" || section === "claudeCode" || section === "models") {
					void fetchSnapshot(true);
				}
			});
			void fetchSnapshot(true);
		} else {
			void fetchSnapshot();
		}
		read();
		return () => {
			listeners.delete(read);
			if (listeners.size === 0) {
				stopSignals?.();
				stopSignals = undefined;
			}
		};
	}, []);
	const refresh = useCallback(() => {
		void fetchSnapshot(true);
	}, []);
	return { data, refresh };
}
