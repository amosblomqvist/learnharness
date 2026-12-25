"use client";

import { useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import type { ServerEvents, UserSettings } from "@/src/core";
import { useServerEvent } from "./server-events";

type ReplyNotificationOutcome = "completed" | "failed";
type ReplyNotificationDependencies = {
	hasFocus: () => boolean;
	isEnabled: () => Promise<boolean>;
	wait: (ms: number) => Promise<void>;
	withAvailableLock?: (name: string, run: () => Promise<void>) => Promise<void>;
	show: (chatId: string, outcome: ReplyNotificationOutcome) => void;
};

/** Let a focused tab suppress notifications before background tabs compete. */
export async function notifyReply(
	{ chatId, outcome }: ServerEvents["turn-settled"],
	{ hasFocus, isEnabled, wait, withAvailableLock, show }: ReplyNotificationDependencies,
): Promise<void> {
	if (!withAvailableLock || (outcome !== "completed" && outcome !== "failed")) return;
	const lockName = `lh-reply-notification:${chatId}`;
	if (hasFocus()) {
		await withAvailableLock(lockName, () => wait(5000));
		return;
	}
	if (!await isEnabled().catch(() => false)) return;
	await wait(500);
	if (hasFocus()) return;
	await withAvailableLock(lockName, async () => {
		show(chatId, outcome);
		// Background timers can be delayed, so keep the claim for slower tabs.
		await wait(5000);
	});
}

/** Listen for settled replies for the lifetime of the app window. */
export function ReplyNotifications() {
	const router = useRouter();
	const openReply = useCallback((chatId: string) => {
		const path = `/chat/${encodeURIComponent(chatId)}`;
		if (window.location.pathname !== path) router.push(path);
	}, [router]);
	useEffect(() => window.lh?.onOpenReply?.(openReply), [openReply]);

	useServerEvent("turn-settled", event => {
		const locks = navigator.locks;
		void notifyReply(event, {
			hasFocus: () => document.hasFocus(),
			isEnabled: async () => {
				const res = await fetch("/api/settings", { cache: "no-store" });
				if (!res.ok) return false;
				const data: { settings?: UserSettings | null } | null = await res.json();
				return data?.settings?.general?.replyNotifications === true;
			},
			wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
			withAvailableLock: locks && (async (name, run) => {
				await locks.request(name, { ifAvailable: true }, async lock => {
					if (lock) await run();
				});
			}),
			show(chatId, outcome) {
				if (window.lh) {
					window.lh.showReplyNotification?.(chatId, outcome);
					return;
				}
				if (!("Notification" in window) || window.Notification.permission !== "granted") return;
				const body = outcome === "completed" ? "Your reply is ready." : "A reply couldn't be completed.";
				const notification = new window.Notification("LearnHarness", { body, tag: `lh-reply:${chatId}` });
				notification.onclick = () => {
					window.focus();
					notification.close();
					openReply(chatId);
				};
			},
		}).catch(() => {});
	});
	return null;
}
