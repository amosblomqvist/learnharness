"use client";

import { useEffect, useState } from "react";
import { SettingsRow, Toggle } from "./controls.tsx";

const HINT = "Notify you when a reply finishes or fails while LearnHarness isn't in focus.";
const BLOCKED = "Notifications are blocked. Allow them for this site in your browser settings.";

/** Request browser permission from the switch's click before saving opt-in. */
export function ReplyNotificationSettings({ enabled, onChange }: {
	enabled: boolean;
	onChange: (on: boolean) => void;
}) {
	const [permission, setPermission] = useState<NotificationPermission | "desktop" | null>(null);
	const [blocked, setBlocked] = useState(false);
	useEffect(() => {
		setPermission(window.lh ? "desktop" : window.Notification?.permission ?? "denied");
	}, []);

	const toggle = async (on: boolean) => {
		setBlocked(false);
		if (!on || window.lh) {
			onChange(on);
			return;
		}
		const notifications = window.Notification;
		let next = notifications?.permission ?? "denied";
		try {
			if (notifications) next = await notifications.requestPermission();
		} catch {
			next = notifications?.permission ?? "denied";
		}
		setPermission(next);
		if (next === "granted") onChange(true);
		else if (next === "denied") setBlocked(true);
	};

	return (
		<SettingsRow label="Reply notifications" testid="row-reply-notifications" hint={
			<>{HINT}{blocked && <span className="block" role="status">{BLOCKED}</span>}</>
		}>
			<Toggle checked={enabled && (permission === "desktop" || permission === "granted")} label="reply notifications" onChange={on => void toggle(on)} />
		</SettingsRow>
	);
}
