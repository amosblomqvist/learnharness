"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ChatSettings, ModelCatalogEntry, ModelsSettings, UserSettings } from "@/src/core";
import { composeSlotModel } from "@/components/settings/agent-section";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { readChatSettings, readSettings } from "@/components/settings-read";
import { useNewestWins } from "@/components/newest-wins";
import { useOptionalServerEvent, useOptionalServerResync } from "@/components/server-events";
import { useModelCatalog } from "@/components/model-catalog";
import { defaultOrderLevel } from "@/components/thinking-default";

/**
 * Dual-bound session/strong-slot model & thinking-level state and write seams
 * shared by ModelControl.
 */
export function useSessionModelSettings({
	chatId,
	onModelChange,
	onSaved,
}: {
	chatId?: string;
	onModelChange?: (model: string | undefined) => void;
	onSaved?: () => void;
}) {
	const { catalog, refresh } = useModelCatalog();
	const [models, setModels] = useState<ModelsSettings | undefined>();
	const readSession = useCallback(async (): Promise<{ settings?: ChatSettings }> => {
		return { settings: (await readChatSettings(chatId!)).settings };
	}, [chatId]);
	const { value: session, refresh: refreshSession, beginSave: beginSessionSave } =
		useNewestWins<{ settings?: ChatSettings } | undefined>(undefined, readSession);
	const sessionRef = useRef(session);
	sessionRef.current = session;
	const [error, setError] = useState<string | null>(null);
	const recordRevision = useRef(0);
	const writeQueue = useRef(Promise.resolve());
	const enqueueWrite = useCallback((write: () => Promise<void>) => {
		return (writeQueue.current = writeQueue.current.then(write, write));
	}, []);
	const onSavedRef = useRef(onSaved);
	onSavedRef.current = onSaved;

	const readRecord = useCallback(() => {
		const revision = ++recordRevision.current;
		if (chatId) void refreshSession();
		readSettings()
			.then((body) => {
				if (revision === recordRevision.current) setModels(body.settings?.models ?? undefined);
			})
			.catch(() => {
				/* failed fetch leaves the control read-only */
			});
	}, [chatId, refreshSession]);

	useEffect(() => {
		readRecord();
		return () => {
			recordRevision.current++;
		};
	}, [readRecord]);

	useSettingsSaved((section) => {
		if (section === "models") readRecord();
	});
	useOptionalServerEvent("chat-settings-changed", (p) => {
		if (chatId && p.chatId === chatId) void refreshSession();
	});
	useOptionalServerResync(readRecord);
	useEffect(() => {
		const onOnline = () => {
			readRecord();
			refresh();
		};
		window.addEventListener("online", onOnline);
		return () => window.removeEventListener("online", onOnline);
	}, [readRecord, refresh]);

	const strong = models?.strong;
	const override: ChatSettings | undefined = chatId
		? session
			? {
					model: session.settings?.model ?? strong?.model,
					thinkingLevel: session.settings?.thinkingLevel ?? strong?.thinkingLevel,
				}
			: undefined
		: strong;
	const effectiveId = override?.model?.id;
	const effectiveProvider = override?.model?.provider;
	useEffect(() => {
		onModelChange?.(effectiveProvider && effectiveId ? `${effectiveProvider}:${effectiveId}` : undefined);
	}, [effectiveProvider, effectiveId, onModelChange]);
	const storedLevel = override?.thinkingLevel;
	const entry: ModelCatalogEntry | undefined = catalog?.models.find(
		(m) => m.id === effectiveId && m.provider === effectiveProvider,
	);
	const levels = entry?.supportedLevels ?? [];
	const effectiveLevel = storedLevel ?? (entry ? defaultOrderLevel(levels) : undefined);

	const save = useCallback(
		(next: ModelsSettings) =>
			enqueueWrite(async () => {
				recordRevision.current++;
				setError(null);
				try {
					const res = await fetch("/api/settings/models", {
						method: "PUT",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(next),
					});
					if (!res.ok) {
						const body = (await res.json().catch(() => ({}))) as { error?: string };
						setError(body.error ?? `settings rejected (${res.status})`);
						return;
					}
					const stored = ((await res.json().catch(() => null)) as { settings?: UserSettings } | null)?.settings?.models;
					recordRevision.current++;
					setModels(stored ?? next);
					onSavedRef.current?.();
					notifySettingsSaved("models");
				} catch {
					setError("Could not reach the server — try again.");
				}
			}),
		[enqueueWrite],
	);

	const saveChat = useCallback(
		(next: ChatSettings) =>
			enqueueWrite(async () => {
				recordRevision.current++;
				setError(null);
				const applySave = beginSessionSave();
				try {
					const res = await fetch(`/api/chats/${chatId}/settings`, {
						method: "PUT",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(next),
					});
					if (!res.ok) {
						const body = (await res.json().catch(() => ({}))) as { error?: string };
						setError(body.error ?? `settings rejected (${res.status})`);
						return;
					}
					const stored = (await res.json().catch(() => null)) as { settings?: ChatSettings } | null;
					recordRevision.current++;
					applySave({ settings: stored?.settings ?? { ...sessionRef.current?.settings, ...next } });
					onSavedRef.current?.();
				} catch {
					setError("Could not reach the server — try again.");
				}
			}),
		[chatId, enqueueWrite, beginSessionSave],
	);

	const apply = useCallback(
		(provider: string, id: string, level: ThinkingLevel | undefined) => {
			if (chatId) {
				void saveChat({ model: { provider, id }, thinkingLevel: level });
			} else {
				void save(composeSlotModel(models, "strong", provider, id, level ?? ""));
			}
		},
		[chatId, models, save, saveChat],
	);

	const applyLevel = useCallback(
		(level: ThinkingLevel) => {
			if (chatId) void saveChat({ thinkingLevel: level });
			else apply(effectiveProvider ?? "", effectiveId ?? "", level);
		},
		[chatId, saveChat, apply, effectiveProvider, effectiveId],
	);

	return {
		catalog,
		refresh,
		error,
		setError,
		effectiveId,
		effectiveProvider,
		storedLevel,
		entry,
		levels,
		effectiveLevel,
		apply,
		applyLevel,
	};
}
