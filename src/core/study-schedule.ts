export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface StudyActivityMix {
	teaching: boolean;
	practice: boolean;
	flashcards: boolean;
}

export interface StudyScheduleConfig {
	version: 1;
	enabled: boolean;
	days: Weekday[];
	time: string;
	durationMinutes: number;
	mix: StudyActivityMix;
	osNotifications: boolean;
	completedDates: string[];
	lastNotifiedDate?: string;
}

export interface StudyTodayStatus {
	todayKey: string;
	scheduledToday: boolean;
	completedToday: boolean;
	nextSessionDate: string | null;
	nextSessionDay: Weekday | null;
	completedThisWeek: number;
	targetThisWeek: number;
	streak: number;
}

export interface StudyRoutineSuggestions {
	recentTeaching: { id: string; title: string; updatedAt: string } | null;
	graphNodeCount: number;
	flashcardsDue: number;
}

export interface StudyRoutineSummary {
	config: StudyScheduleConfig;
	status: StudyTodayStatus;
	suggestions: StudyRoutineSuggestions;
}

export interface StudySchedulePatch {
	enabled?: boolean;
	days?: Weekday[];
	time?: string;
	durationMinutes?: number;
	mix?: Partial<StudyActivityMix>;
	osNotifications?: boolean;
}

export const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const ICS_WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

export const MIN_STUDY_DURATION_MINUTES = 5;
export const MAX_STUDY_DURATION_MINUTES = 180;
const MAX_COMPLETED_DATES = 366;
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const DEFAULT_STUDY_SCHEDULE: StudyScheduleConfig = {
	version: 1,
	enabled: false,
	days: [1, 3, 5],
	time: "20:00",
	durationMinutes: 25,
	mix: {
		teaching: true,
		practice: true,
		flashcards: true,
	},
	osNotifications: false,
	completedDates: [],
};

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

/** Format a local Date as YYYY-MM-DD. */
export function localDateKey(date: Date): string {
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function isValidDateKey(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const match = DATE_KEY_RE.exec(value);
	if (!match) return false;
	const year = Number.parseInt(match[1]!, 10);
	const month = Number.parseInt(match[2]!, 10);
	const day = Number.parseInt(match[3]!, 10);
	const dt = new Date(year, month - 1, day);
	return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
}

/** Parse a 24-hour HH:MM string, or null when invalid. */
export function parseScheduleTime(time: string): { hour: number; minute: number } | null {
	const match = TIME_RE.exec(time);
	if (!match) return null;
	return {
		hour: Number.parseInt(match[1]!, 10),
		minute: Number.parseInt(match[2]!, 10),
	};
}

function isWeekday(value: unknown): value is Weekday {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6;
}

function normalizeDays(rawDays: unknown): Weekday[] {
	if (!Array.isArray(rawDays)) return [...DEFAULT_STUDY_SCHEDULE.days];
	const unique = new Set<Weekday>();
	for (const entry of rawDays) {
		if (isWeekday(entry)) unique.add(entry);
	}
	return [...unique].sort((a, b) => a - b);
}

function normalizeDuration(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_STUDY_SCHEDULE.durationMinutes;
	const rounded = Math.round(raw);
	return Math.min(MAX_STUDY_DURATION_MINUTES, Math.max(MIN_STUDY_DURATION_MINUTES, rounded));
}

function normalizeMix(raw: unknown): StudyActivityMix {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ...DEFAULT_STUDY_SCHEDULE.mix };
	}
	const obj = raw as Record<string, unknown>;
	return {
		teaching: typeof obj.teaching === "boolean" ? obj.teaching : DEFAULT_STUDY_SCHEDULE.mix.teaching,
		practice: typeof obj.practice === "boolean" ? obj.practice : DEFAULT_STUDY_SCHEDULE.mix.practice,
		flashcards: typeof obj.flashcards === "boolean" ? obj.flashcards : DEFAULT_STUDY_SCHEDULE.mix.flashcards,
	};
}

function normalizeCompletedDates(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const unique = new Set<string>();
	for (const entry of raw) {
		if (isValidDateKey(entry)) unique.add(entry);
	}
	const sorted = [...unique].sort();
	return sorted.length > MAX_COMPLETED_DATES ? sorted.slice(-MAX_COMPLETED_DATES) : sorted;
}

/** Sanitize any persisted or untrusted study-schedule payload into a safe config. */
export function sanitizeStudySchedule(raw: unknown): StudyScheduleConfig {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return {
			...DEFAULT_STUDY_SCHEDULE,
			days: [...DEFAULT_STUDY_SCHEDULE.days],
			mix: { ...DEFAULT_STUDY_SCHEDULE.mix },
			completedDates: [],
		};
	}
	const obj = raw as Record<string, unknown>;
	const time = typeof obj.time === "string" && parseScheduleTime(obj.time) ? obj.time : DEFAULT_STUDY_SCHEDULE.time;
	const lastNotifiedDate = isValidDateKey(obj.lastNotifiedDate) ? obj.lastNotifiedDate : undefined;
	return {
		version: 1,
		enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_STUDY_SCHEDULE.enabled,
		days: normalizeDays(obj.days),
		time,
		durationMinutes: normalizeDuration(obj.durationMinutes),
		mix: normalizeMix(obj.mix),
		osNotifications: typeof obj.osNotifications === "boolean" ? obj.osNotifications : DEFAULT_STUDY_SCHEDULE.osNotifications,
		completedDates: normalizeCompletedDates(obj.completedDates),
		...(lastNotifiedDate ? { lastNotifiedDate } : {}),
	};
}

/** Validate a PUT /api/schedule partial update body strictly without silent clamping. */
export function parseStudySchedulePatch(
	body: unknown,
): { ok: true; patch: StudySchedulePatch } | { ok: false; error: string } {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return { ok: false, error: "Invalid JSON body" };
	}
	const raw = body as Record<string, unknown>;
	const patch: StudySchedulePatch = {};

	if (raw.enabled !== undefined) {
		if (typeof raw.enabled !== "boolean") return { ok: false, error: "enabled must be a boolean" };
		patch.enabled = raw.enabled;
	}
	if (raw.days !== undefined) {
		if (!Array.isArray(raw.days)) return { ok: false, error: "days must be an array of weekdays (0-6)" };
		const unique = new Set<Weekday>();
		for (const item of raw.days) {
			if (!isWeekday(item)) return { ok: false, error: "days entries must be integers from 0 to 6" };
			unique.add(item);
		}
		patch.days = [...unique].sort((a, b) => a - b);
	}
	if (raw.time !== undefined) {
		if (typeof raw.time !== "string" || !parseScheduleTime(raw.time)) {
			return { ok: false, error: "time must be in 24-hour HH:MM format" };
		}
		patch.time = raw.time;
	}
	if (raw.durationMinutes !== undefined) {
		if (
			typeof raw.durationMinutes !== "number" ||
			!Number.isInteger(raw.durationMinutes) ||
			raw.durationMinutes < MIN_STUDY_DURATION_MINUTES ||
			raw.durationMinutes > MAX_STUDY_DURATION_MINUTES
		) {
			return {
				ok: false,
				error: `durationMinutes must be an integer between ${MIN_STUDY_DURATION_MINUTES} and ${MAX_STUDY_DURATION_MINUTES}`,
			};
		}
		patch.durationMinutes = raw.durationMinutes;
	}
	if (raw.osNotifications !== undefined) {
		if (typeof raw.osNotifications !== "boolean") return { ok: false, error: "osNotifications must be a boolean" };
		patch.osNotifications = raw.osNotifications;
	}
	if (raw.mix !== undefined) {
		if (!raw.mix || typeof raw.mix !== "object" || Array.isArray(raw.mix)) {
			return { ok: false, error: "mix must be an object" };
		}
		const mixRaw = raw.mix as Record<string, unknown>;
		const mixPatch: Partial<StudyActivityMix> = {};
		for (const key of ["teaching", "practice", "flashcards"] as const) {
			if (mixRaw[key] !== undefined) {
				if (typeof mixRaw[key] !== "boolean") return { ok: false, error: `mix.${key} must be a boolean` };
				mixPatch[key] = mixRaw[key];
			}
		}
		patch.mix = mixPatch;
	}

	return { ok: true, patch };
}

function addLocalDays(base: Date, deltaDays: number): Date {
	return new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays);
}

/** Evaluate today's routine status, gentle next-session rollover, weekly progress, and streak. */
export function evaluateStudyRoutine(config: StudyScheduleConfig, now = new Date()): StudyTodayStatus {
	const todayKey = localDateKey(now);
	const todayDay = now.getDay() as Weekday;
	const daySet = new Set(config.days);
	const completedSet = new Set(config.completedDates);
	const scheduledToday = daySet.has(todayDay);
	const completedToday = completedSet.has(todayKey);

	let nextSessionDate: string | null = null;
	let nextSessionDay: Weekday | null = null;
	if (config.days.length > 0) {
		if (scheduledToday && !completedToday) {
			nextSessionDate = todayKey;
			nextSessionDay = todayDay;
		} else {
			for (let offset = 1; offset <= 7; offset++) {
				const candidate = addLocalDays(now, offset);
				const candidateDay = candidate.getDay() as Weekday;
				if (daySet.has(candidateDay)) {
					nextSessionDate = localDateKey(candidate);
					nextSessionDay = candidateDay;
					break;
				}
			}
		}
	}

	// Count completions within the current local Mon-Sun study week.
	const mondayOffset = (now.getDay() + 6) % 7;
	const weekStartKey = localDateKey(addLocalDays(now, -mondayOffset));
	const weekEndKey = localDateKey(addLocalDays(now, 6 - mondayOffset));
	let completedThisWeek = 0;
	for (const dateKey of completedSet) {
		if (dateKey >= weekStartKey && dateKey <= weekEndKey) completedThisWeek++;
	}

	let streak = 0;
	if (config.days.length > 0) {
		for (let offset = 0; offset < MAX_COMPLETED_DATES; offset++) {
			const candidate = addLocalDays(now, -offset);
			const key = localDateKey(candidate);
			if (offset === 0) {
				if (completedSet.has(key)) streak++;
				continue;
			}
			const day = candidate.getDay() as Weekday;
			if (!daySet.has(day)) continue;
			if (completedSet.has(key)) streak++;
			else break;
		}
	}

	return {
		todayKey,
		scheduledToday,
		completedToday,
		nextSessionDate,
		nextSessionDay,
		completedThisWeek,
		targetThisWeek: config.days.length,
		streak,
	};
}

/** True when an OS reminder notification should fire at the given local wall-clock time. */
export function shouldFireStudyNotification(config: StudyScheduleConfig, now = new Date()): boolean {
	if (!config.enabled || !config.osNotifications) return false;
	const parsed = parseScheduleTime(config.time);
	if (!parsed) return false;
	const todayKey = localDateKey(now);
	if (!config.days.includes(now.getDay() as Weekday)) return false;
	if (config.completedDates.includes(todayKey)) return false;
	if (config.lastNotifiedDate === todayKey) return false;
	const currentMinutes = now.getHours() * 60 + now.getMinutes();
	const scheduledMinutes = parsed.hour * 60 + parsed.minute;
	return currentMinutes >= scheduledMinutes;
}

function escapeIcsText(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function formatIcsUtcStamp(date: Date): string {
	return (
		`${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
		`T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`
	);
}

/** Build an RFC 5545 recurring weekly iCalendar (.ics) file for the configured routine. */
export function buildStudyScheduleIcs(config: StudyScheduleConfig, now = new Date()): string {
	const days = normalizeDays(config.days);
	const time = parseScheduleTime(config.time) ?? { hour: 20, minute: 0 };

	let startDay = addLocalDays(now, 0);
	if (days.length > 0) {
		const daySet = new Set(days);
		for (let offset = 0; offset <= 7; offset++) {
			const candidate = addLocalDays(now, offset);
			if (daySet.has(candidate.getDay() as Weekday)) {
				startDay = candidate;
				break;
			}
		}
	}

	const dtStart =
		`${startDay.getFullYear()}${pad2(startDay.getMonth() + 1)}${pad2(startDay.getDate())}` +
		`T${pad2(time.hour)}${pad2(time.minute)}00`;
	const byDay = (days.length > 0 ? days : DEFAULT_STUDY_SCHEDULE.days).map((d) => ICS_WEEKDAY_CODES[d]).join(",");

	const activities: string[] = [];
	if (config.mix.teaching) activities.push("Teaching session");
	if (config.mix.practice) activities.push("Graph Practice");
	if (config.mix.flashcards) activities.push("Flashcards review");
	const description = activities.length > 0
		? `Planned study mix: ${activities.join(", ")}.`
		: "LearnHarness scheduled study block.";

	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//LearnHarness//Study Routine//EN",
		"CALSCALE:GREGORIAN",
		"BEGIN:VEVENT",
		"UID:learnharness-study-routine@local",
		`DTSTAMP:${formatIcsUtcStamp(now)}`,
		`DTSTART:${dtStart}`,
		`DURATION:PT${normalizeDuration(config.durationMinutes)}M`,
		`RRULE:FREQ=WEEKLY;BYDAY=${byDay}`,
		"SUMMARY:LearnHarness Study Routine",
		`DESCRIPTION:${escapeIcsText(description)}`,
		"BEGIN:VALARM",
		"ACTION:DISPLAY",
		"DESCRIPTION:Time for your LearnHarness study routine",
		"TRIGGER:-PT10M",
		"END:VALARM",
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	];
	return lines.join("\r\n");
}
