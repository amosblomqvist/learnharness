"use client";

import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { useRouter } from "next/navigation";
import {
	Bell, BookOpen, CalendarClock, Check, Download, Dumbbell, Flame, Layers, Settings2, X,
} from "lucide-react";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { HostDialog } from "@/components/host-dialog";
import {
	MAX_STUDY_DURATION_MINUTES,
	MIN_STUDY_DURATION_MINUTES,
	WEEKDAY_LABELS,
	localDateKey,
	shouldFireStudyNotification,
	type StudyActivityMix,
	type StudyRoutineSummary,
	type StudyScheduleConfig,
	type Weekday,
} from "@/src/core";

export const STUDY_SCHEDULE_CHANGED_EVENT = "lh:study-schedule-changed";

const DISPLAY_WEEKDAYS: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];
const DURATION_PRESETS = [15, 25, 45, 60] as const;

const ACTIVITY_OPTIONS: ReadonlyArray<{ key: keyof StudyActivityMix; label: string; description: string }> = [
	{ key: "teaching", label: "Active teaching sessions", description: "Pick up your latest conversation" },
	{ key: "practice", label: "Graph Practice", description: "Guided problems from your knowledge graph" },
	{ key: "flashcards", label: "Flashcards review", description: "Due spaced-repetition cards" },
];

function notifyScheduleChanged(summary: StudyRoutineSummary): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent<StudyRoutineSummary>(STUDY_SCHEDULE_CHANGED_EVENT, { detail: summary }));
}

function getNotificationApi(): typeof Notification | undefined {
	if (typeof window !== "undefined" && "Notification" in window && typeof window.Notification === "function") {
		return window.Notification;
	}
	if (typeof globalThis !== "undefined" && typeof globalThis.Notification === "function") {
		return globalThis.Notification;
	}
	return undefined;
}

function buildScheduleHint(summary: StudyRoutineSummary): string {
	const { config, status } = summary;
	if (status.scheduledToday) {
		return `${config.time} · ${config.durationMinutes}m`;
	}
	if (status.nextSessionDay !== null) {
		return `Next: ${WEEKDAY_LABELS[status.nextSessionDay]} ${config.time}`;
	}
	return `${config.time} · ${config.durationMinutes}m`;
}

function StudyRoutineDialogForm({
	config,
	headingRef,
	onClose,
	onSaved,
}: {
	config: StudyScheduleConfig;
	headingRef: RefObject<HTMLHeadingElement | null>;
	onClose: () => void;
	onSaved: (next: StudyRoutineSummary) => void;
}) {
	const headingId = useId();
	const [enabled, setEnabled] = useState<boolean>(() => (config.enabled ? config.enabled : true));
	const [days, setDays] = useState<Weekday[]>(() => [...config.days]);
	const [time, setTime] = useState(() => config.time);
	const [durationMinutes, setDurationMinutes] = useState(() => config.durationMinutes);
	const [mix, setMix] = useState<StudyActivityMix>(() => ({ ...config.mix }));
	const [osNotifications, setOsNotifications] = useState(() => config.osNotifications);
	const [notificationHint, setNotificationHint] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	const toggleDay = (day: Weekday) => {
		setError(null);
		setDays((prev) => {
			if (prev.includes(day)) {
				return prev.length > 1 ? prev.filter((d) => d !== day) : prev;
			}
			return [...prev, day].sort((a, b) => a - b);
		});
	};

	const handleToggleNotifications = async (checked: boolean) => {
		setNotificationHint(null);
		if (!checked) {
			setOsNotifications(false);
			return;
		}
		const NotificationApi = getNotificationApi();
		if (!NotificationApi) {
			setOsNotifications(false);
			setNotificationHint("Desktop notifications are unavailable in this browser.");
			return;
		}
		if (NotificationApi.permission === "default") {
			try {
				const result = await NotificationApi.requestPermission();
				if (result !== "granted") {
					setOsNotifications(false);
					setNotificationHint("Notification permission was not granted.");
					return;
				}
			} catch {
				setOsNotifications(false);
				setNotificationHint("Could not request notification permission.");
				return;
			}
		} else if (NotificationApi.permission === "denied") {
			setOsNotifications(false);
			setNotificationHint("Notifications are blocked; enable them in system settings.");
			return;
		}
		setOsNotifications(true);
	};

	const handleSave = async () => {
		setSaving(true);
		setError(null);
		const clampedDuration = Math.min(
			MAX_STUDY_DURATION_MINUTES,
			Math.max(MIN_STUDY_DURATION_MINUTES, Math.round(Number(durationMinutes) || config.durationMinutes)),
		);
		try {
			const res = await fetch("/api/schedule", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					enabled,
					days,
					time,
					durationMinutes: clampedDuration,
					mix,
					osNotifications,
				}),
			});
			const data = (await res.json()) as StudyRoutineSummary & { error?: string };
			if (!res.ok) {
				setError(data.error ?? "Failed to save study schedule.");
				setSaving(false);
				return;
			}
			notifyScheduleChanged(data);
			onSaved(data);
			onClose();
		} catch {
			setError("Failed to save study schedule.");
			setSaving(false);
		}
	};

	return (
		<div className="space-y-4">
			<div className="flex items-start justify-between gap-3">
				<div>
					<h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-semibold text-foreground outline-none">
						Study routine
					</h2>
					<p className="mt-0.5 text-xs text-muted-foreground">
						Build a steady weekly rhythm. Missed days roll forward gently without overdue backlogs.
					</p>
				</div>
				<button
					type="button"
					onClick={(e) => { blurAfterPointerClick(e); onClose(); }}
					aria-label="Close study routine settings"
					className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
				>
					<X className="size-4" />
				</button>
			</div>

			<label className="flex cursor-pointer items-center justify-between rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-sm">
				<span className="font-medium text-foreground">Enable study routine</span>
				<input
					type="checkbox"
					data-testid="schedule-enabled"
					checked={enabled}
					onChange={(e) => setEnabled(e.target.checked)}
					className="size-4 accent-primary"
				/>
			</label>

			<div>
				<span className="mb-1.5 block text-xs font-medium text-muted-foreground">Days</span>
				<div className="grid grid-cols-7 gap-1">
					{DISPLAY_WEEKDAYS.map((day) => {
						const active = days.includes(day);
						return (
							<button
								key={day}
								type="button"
								data-testid={`schedule-day-${day}`}
								aria-pressed={active}
								onClick={() => toggleDay(day)}
								className={`rounded-md border px-1 py-1.5 text-xs font-medium transition-colors ${
									active
										? "border-primary bg-primary text-primary-foreground"
										: "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
								}`}
							>
								{WEEKDAY_LABELS[day]}
							</button>
						);
					})}
				</div>
			</div>

			<div className="grid grid-cols-2 gap-3">
				<label className="block">
					<span className="mb-1.5 block text-xs font-medium text-muted-foreground">Preferred time</span>
					<input
						type="time"
						data-testid="schedule-time"
						value={time}
						onChange={(e) => setTime(e.target.value)}
						className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
					/>
				</label>

				<div>
					<span className="mb-1.5 block text-xs font-medium text-muted-foreground">Target (min)</span>
					<div className="flex items-center gap-1">
						{DURATION_PRESETS.map((mins) => (
							<button
								key={mins}
								type="button"
								data-testid={`schedule-duration-${mins}`}
								aria-pressed={durationMinutes === mins}
								onClick={() => setDurationMinutes(mins)}
								className={`flex-1 rounded-md border py-1.5 text-xs font-medium transition-colors ${
									durationMinutes === mins
										? "border-primary bg-primary text-primary-foreground"
										: "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
								}`}
							>
								{mins}
							</button>
						))}
					</div>
				</div>
			</div>

			<div>
				<span className="mb-1.5 block text-xs font-medium text-muted-foreground">Study mix</span>
				<div className="space-y-1.5">
					{ACTIVITY_OPTIONS.map((option) => (
						<label
							key={option.key}
							className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-1.5 text-xs hover:bg-muted/30"
						>
							<span className="min-w-0">
								<span className="block font-medium text-foreground">{option.label}</span>
								<span className="block text-[11px] text-muted-foreground">{option.description}</span>
							</span>
							<input
								type="checkbox"
								data-testid={`schedule-mix-${option.key}`}
								checked={mix[option.key]}
								onChange={(e) => setMix((prev) => ({ ...prev, [option.key]: e.target.checked }))}
								className="size-4 shrink-0 accent-primary"
							/>
						</label>
					))}
				</div>
			</div>

			<div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
				<label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
					<span className="flex items-center gap-2 font-medium text-foreground">
						<Bell className="size-3.5 text-muted-foreground" />
						OS reminder notifications
					</span>
					<input
						type="checkbox"
						data-testid="schedule-notifications-toggle"
						checked={osNotifications}
						onChange={(e) => { void handleToggleNotifications(e.target.checked); }}
						className="size-4 accent-primary"
					/>
				</label>
				{notificationHint && (
					<p className="text-[11px] text-amber-500">{notificationHint}</p>
				)}
				<div className="pt-1">
					<a
						href="/api/schedule/ics"
						download="learnharness-study-routine.ics"
						data-testid="study-routine-export-ics"
						className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
					>
						<Download className="size-3.5" />
						Export calendar (.ics)
					</a>
				</div>
			</div>

			{error && (
				<p role="alert" className="text-xs text-destructive">{error}</p>
			)}

			<div className="flex items-center justify-end gap-2 pt-1">
				<button
					type="button"
					onClick={(e) => { blurAfterPointerClick(e); onClose(); }}
					className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
				>
					Cancel
				</button>
				<button
					type="button"
					data-testid="schedule-save"
					disabled={saving}
					onClick={() => { void handleSave(); }}
					className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
				>
					{saving ? "Saving…" : "Save routine"}
				</button>
			</div>
		</div>
	);
}

/** Compact sidebar card surfacing today's mixed study routine and inline configuration modal. */
export function StudyRoutineCard({ initialSummary }: { initialSummary?: StudyRoutineSummary | null }) {
	const router = useRouter();
	const headingRef = useRef<HTMLHeadingElement>(null);
	const [summary, setSummary] = useState<StudyRoutineSummary | null>(initialSummary ?? null);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [savingDone, setSavingDone] = useState(false);

	useEffect(() => {
		if (initialSummary !== undefined) return;
		let cancelled = false;
		fetch("/api/schedule")
			.then((res) => (res.ok ? (res.json() as Promise<StudyRoutineSummary>) : null))
			.then((data) => {
				if (!cancelled && data) setSummary(data);
			})
			.catch(() => {});
		return () => { cancelled = true; };
	}, [initialSummary]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onChanged = (event: Event) => {
			const custom = event as CustomEvent<StudyRoutineSummary>;
			if (custom.detail) setSummary(custom.detail);
		};
		window.addEventListener(STUDY_SCHEDULE_CHANGED_EVENT, onChanged);
		return () => window.removeEventListener(STUDY_SCHEDULE_CHANGED_EVENT, onChanged);
	}, []);

	const handleToggleDone = useCallback(async () => {
		if (!summary || savingDone) return;
		setSavingDone(true);
		try {
			const res = await fetch("/api/schedule", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ op: "complete", completed: !summary.status.completedToday }),
			});
			if (res.ok) {
				const next = (await res.json()) as StudyRoutineSummary;
				setSummary(next);
				notifyScheduleChanged(next);
			}
		} catch {
			// Preserve existing state when offline or transient failure occurs.
		} finally {
			setSavingDone(false);
		}
	}, [summary, savingDone]);

	if (!summary) return null;

	const { config, status, suggestions } = summary;
	const closeDialog = () => setDialogOpen(false);

	return (
		<>
			{!config.enabled ? (
				<div className="mx-3 mb-3 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2">
					<div className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-2">
							<CalendarClock className="size-3.5 shrink-0 text-muted-foreground" />
							<div className="min-w-0">
								<div className="truncate text-xs font-medium text-foreground">Study routine</div>
								<div className="truncate text-[11px] text-muted-foreground">Set a weekly rhythm</div>
							</div>
						</div>
						<button
							type="button"
							data-testid="study-routine-configure"
							onClick={(e) => { blurAfterPointerClick(e); setDialogOpen(true); }}
							className="shrink-0 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
						>
							Set up
						</button>
					</div>
				</div>
			) : (
				<div className="mx-3 mb-3 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2">
					<div className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-1.5">
							<CalendarClock className="size-3.5 shrink-0 text-primary" />
							<span className="truncate text-xs font-medium text-foreground">
								{status.scheduledToday || status.completedToday ? "Today's routine" : "Study routine"}
							</span>
						</div>
						<button
							type="button"
							data-testid="study-routine-configure"
							aria-label="Configure study routine"
							onClick={(e) => { blurAfterPointerClick(e); setDialogOpen(true); }}
							className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
						>
							<Settings2 className="size-3.5" />
						</button>
					</div>

					<div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
						<span>{status.completedThisWeek}/{status.targetThisWeek} wk</span>
						<span className="inline-flex items-center gap-0.5 text-amber-500">
							<Flame className="size-3" />
							{status.streak}d streak
						</span>
						<span className="truncate">{buildScheduleHint(summary)}</span>
					</div>

					<div className="mt-2 space-y-1">
						{config.mix.teaching && (
							<button
								type="button"
								data-testid="study-action-teaching"
								onClick={() => router.push(suggestions.recentTeaching ? `/chat/${suggestions.recentTeaching.id}` : "/chat/new")}
								className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-foreground/85 transition-colors hover:bg-muted"
							>
								<BookOpen className="size-3 shrink-0 text-muted-foreground" />
								<span className="min-w-0 flex-1 truncate">
									{suggestions.recentTeaching ? suggestions.recentTeaching.title : "New teaching session"}
								</span>
							</button>
						)}
						{config.mix.practice && (
							<button
								type="button"
								data-testid="study-action-practice"
								onClick={() => router.push("/chat/new?mode=practice")}
								className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-foreground/85 transition-colors hover:bg-muted"
							>
								<Dumbbell className="size-3 shrink-0 text-muted-foreground" />
								<span className="min-w-0 flex-1 truncate">Graph Practice</span>
								{suggestions.graphNodeCount > 0 && (
									<span className="shrink-0 text-[10px] text-muted-foreground">{suggestions.graphNodeCount}</span>
								)}
							</button>
						)}
						{config.mix.flashcards && (
							<button
								type="button"
								data-testid="study-action-flashcards"
								onClick={() => router.push("/plugins/flashcards/library")}
								className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-foreground/85 transition-colors hover:bg-muted"
							>
								<Layers className="size-3 shrink-0 text-muted-foreground" />
								<span className="min-w-0 flex-1 truncate">Flashcards</span>
								{suggestions.flashcardsDue > 0 && (
									<span className="shrink-0 text-[10px] text-muted-foreground">{suggestions.flashcardsDue} due</span>
								)}
							</button>
						)}
					</div>

					<div className="mt-2 flex items-center justify-end">
						<button
							type="button"
							data-testid="study-routine-toggle-done"
							disabled={savingDone}
							onClick={() => { void handleToggleDone(); }}
							className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
								status.completedToday
									? "border-primary/40 bg-primary/10 text-primary"
									: "border-border bg-background text-foreground hover:bg-muted"
							}`}
						>
							<Check className="size-3" />
							{status.completedToday ? "Done today" : "Mark done"}
						</button>
					</div>
				</div>
			)}

			<HostDialog
				open={dialogOpen}
				onClose={() => { closeDialog(); return "closed"; }}
				layerId="study-routine-dialog"
				headingRef={headingRef}
				aria-label="Study routine"
				frame={<div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl" />}
			>
				{dialogOpen && (
					<StudyRoutineDialogForm
						config={config}
						headingRef={headingRef}
						onClose={closeDialog}
						onSaved={(next) => setSummary(next)}
					/>
				)}
			</HostDialog>
		</>
	);
}

/** Background watcher that triggers opt-in OS study reminders at most once per scheduled day. */
export function StudyReminderWatcher({
	initialConfig,
	now = () => new Date(),
}: {
	initialConfig?: StudyScheduleConfig;
	now?: () => Date;
}) {
	const [config, setConfig] = useState<StudyScheduleConfig | null>(initialConfig ?? null);
	const firedDateRef = useRef<string | null>(initialConfig?.lastNotifiedDate ?? null);
	const nowRef = useRef(now);
	useEffect(() => { nowRef.current = now; }, [now]);

	useEffect(() => {
		if (initialConfig !== undefined) return;
		let cancelled = false;
		fetch("/api/schedule")
			.then((res) => (res.ok ? (res.json() as Promise<StudyRoutineSummary>) : null))
			.then((data) => {
				if (!cancelled && data) setConfig(data.config);
			})
			.catch(() => {});
		return () => { cancelled = true; };
	}, [initialConfig]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onChanged = (event: Event) => {
			const custom = event as CustomEvent<StudyRoutineSummary>;
			if (custom.detail?.config) {
				setConfig(custom.detail.config);
				if (custom.detail.config.lastNotifiedDate) {
					firedDateRef.current = custom.detail.config.lastNotifiedDate;
				}
			}
		};
		window.addEventListener(STUDY_SCHEDULE_CHANGED_EVENT, onChanged);
		return () => window.removeEventListener(STUDY_SCHEDULE_CHANGED_EVENT, onChanged);
	}, []);

	useEffect(() => {
		if (!config) return;
		const checkAndNotify = () => {
			const NotificationApi = getNotificationApi();
			if (!NotificationApi || NotificationApi.permission !== "granted") return;
			const currentNow = nowRef.current();
			const todayKey = localDateKey(currentNow);
			if (firedDateRef.current === todayKey) return;
			if (!shouldFireStudyNotification(config, currentNow)) return;

			firedDateRef.current = todayKey;
			new NotificationApi("LearnHarness Study Routine", {
				body: `Time for your ${config.durationMinutes}-minute study session.`,
			});
			void fetch("/api/schedule", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ op: "notified", date: todayKey }),
			})
				.then((res) => (res.ok ? (res.json() as Promise<StudyRoutineSummary>) : null))
				.then((next) => {
					if (next) {
						setConfig(next.config);
						notifyScheduleChanged(next);
					}
				})
				.catch(() => {});
		};

		checkAndNotify();
		const intervalId = setInterval(checkAndNotify, 60_000);
		return () => clearInterval(intervalId);
	}, [config]);

	return null;
}
