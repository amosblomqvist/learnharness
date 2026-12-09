"use client";

import { useState, useSyncExternalStore } from "react";
import { FACTORY_SETTINGS, IDLE_TIMEOUT_MINUTES_MAX, IDLE_TIMEOUT_MINUTES_MIN, isIdleTimeoutMinutes, type GeneralSettings } from "@/src/core";
import { CommitInput, SettingsRow, Toggle, type SettingsCommitResult } from "./controls.tsx";

export const IDLE_MODE_HINT = "After this many minutes without input on this PC or your phone, LearnHarness stops its background refreshes and animations. Running sessions, jobs and Mobile Access keep working, and any input resumes normal use.";
export const IDLE_TIMEOUT_ERROR = `Enter whole minutes from ${IDLE_TIMEOUT_MINUTES_MIN} to ${IDLE_TIMEOUT_MINUTES_MAX}.`;

/** Compose the general section with idle mode on or off. Pure — exported for tests. */
export function composeIdleEnabled(general: GeneralSettings | undefined, enabled: boolean): GeneralSettings {
	return { ...general, idleMode: { ...general?.idleMode, enabled } };
}

/** Compose the timeout. "" resets to the factory value; anything outside
 *  whole minutes 1..120 is rejected, never clamped. Pure — exported for tests. */
export function composeIdleTimeout(general: GeneralSettings | undefined, draft: string): { ok: true; settings: GeneralSettings } | { ok: false; error: string } {
	const idleMode = { ...general?.idleMode };
	if (draft.trim() === "") {
		delete idleMode.timeoutMinutes;
		return { ok: true, settings: { ...general, idleMode } };
	}
	const minutes = /^\d+$/.test(draft.trim()) ? Number(draft.trim()) : Number.NaN;
	if (!isIdleTimeoutMinutes(minutes)) return { ok: false, error: IDLE_TIMEOUT_ERROR };
	return { ok: true, settings: { ...general, idleMode: { ...idleMode, timeoutMinutes: minutes } } };
}

/** Idle mode belongs to the desktop app: shown in its window and in the
 *  phone UI that controls it, hidden on a browser-only server. */
export function idleModeAvailable(): boolean {
	return typeof window !== "undefined" && (!!window.lh?.idle || window.lh?.mobileRemote === true);
}
const subscribeMobileReady = (callback: () => void) => {
	window.addEventListener("lh:mobile-ready", callback);
	return () => window.removeEventListener("lh:mobile-ready", callback);
};
/** idleModeAvailable, re-read once the phone UI detects the remote link. */
export function useIdleModeAvailable(): boolean {
	return useSyncExternalStore(subscribeMobileReady, idleModeAvailable, () => false);
}

export function IdleModeSettings({ general, onChange }: {
	general: GeneralSettings | undefined;
	onChange: (next: GeneralSettings) => SettingsCommitResult;
}) {
	const [error, setError] = useState<string | null>(null);
	const enabled = general?.idleMode?.enabled ?? FACTORY_SETTINGS.general.idleMode.enabled;
	return (
		<SettingsRow label="Low-resource idle mode" hint={IDLE_MODE_HINT} testid="row-idle-mode">
			<div className="flex shrink-0 flex-col items-end gap-1">
				<div className="flex items-center gap-2">
					<div
						className="w-16"
						onChangeCapture={() => setError(null)}
						onBlurCapture={(event) => {
							if (event.target instanceof HTMLInputElement && event.target.validity.badInput) {
								event.stopPropagation();
								setError(IDLE_TIMEOUT_ERROR);
							}
						}}
					>
						<CommitInput
							type="number"
							min={IDLE_TIMEOUT_MINUTES_MIN}
							max={IDLE_TIMEOUT_MINUTES_MAX}
							step={1}
							disabled={!enabled}
							value={String(general?.idleMode?.timeoutMinutes ?? "")}
							placeholder={String(FACTORY_SETTINGS.general.idleMode.timeoutMinutes)}
							ariaLabel="Idle timeout in minutes"
							testid="input-idle-timeout"
							onCommit={(value) => {
								const next = composeIdleTimeout(general, value);
								setError(next.ok ? null : next.error);
								return next.ok ? onChange(next.settings) : false;
							}}
						/>
					</div>
					<span className="text-xs text-muted-foreground">min</span>
					<Toggle checked={enabled} label="idle mode" onChange={(on) => void onChange(composeIdleEnabled(general, on))} />
				</div>
				{error && <p role="alert" className="text-xs text-error">{error}</p>}
			</div>
		</SettingsRow>
	);
}
