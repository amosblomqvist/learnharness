import fs from "node:fs";
import path from "node:path";
import { PATHS, STUDY_SCHEDULE_FILE } from "../../config.ts";
import {
	buildStudyScheduleIcs,
	evaluateStudyRoutine,
	isValidDateKey,
	localDateKey,
	parseScheduleTime,
	parseStudySchedulePatch,
	sanitizeStudySchedule,
	type StudyRoutineSummary,
	type StudyScheduleConfig,
} from "../core/study-schedule.ts";
import { readStudySchedule, writeStudySchedule } from "../store/study-schedule.ts";
import { CorruptStoreError } from "../store/storage-safety.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";
import { stores } from "./stores.ts";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const MAX_BODY_BYTES = 16_384;

export interface StudyScheduleOptions {
	scheduleFile?: string;
	dataDir?: string;
}

function flashcardStudyDay(nowMs: number, startHour: number): string {
	const start = new Date(nowMs);
	start.setHours(startHour, 0, 0, 0);
	if (+start > nowMs) {
		start.setDate(start.getDate() - 1);
		start.setHours(startHour, 0, 0, 0);
	}
	return localDateKey(start);
}

/** Count due non-archived Flashcards propositions using FSRS dayStart rollover semantics. */
export function readFlashcardsDueCount(dataDir = PATHS.data, nowMs = Date.now()): number {
	const filePath = path.join(/* turbopackIgnore: true */ dataDir, "core-plugin-data", "flashcards", "flashcards.json");
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(filePath, "utf-8"));
	} catch {
		return 0;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return 0;
	const state = parsed as { settings?: { dayStart?: unknown }; propositions?: unknown };
	if (!state.propositions || typeof state.propositions !== "object" || Array.isArray(state.propositions)) return 0;

	const rawDayStart = state.settings?.dayStart;
	const dayStart = typeof rawDayStart === "number" && Number.isInteger(rawDayStart) && rawDayStart >= 0 && rawDayStart <= 23
		? rawDayStart
		: 4;
	const today = flashcardStudyDay(nowMs, dayStart);

	let count = 0;
	for (const entry of Object.values(state.propositions as Record<string, unknown>)) {
		if (!entry || typeof entry !== "object") continue;
		const prop = entry as {
			archived?: unknown;
			cues?: unknown;
			schedule?: { state?: unknown; due?: unknown; dueDay?: unknown } | null;
		};
		if (prop.archived) continue;
		if (!Array.isArray(prop.cues) || !prop.cues.some((cue) => cue && typeof cue === "object" && !(cue as { deleted?: unknown }).deleted)) {
			continue;
		}
		const schedule = prop.schedule;
		if (!schedule || typeof schedule !== "object" || schedule.state === 0) continue;
		const isDue =
			schedule.state === 2 && typeof schedule.dueDay === "string"
				? today >= schedule.dueDay
				: typeof schedule.due === "number" && schedule.due <= nowMs;
		if (isDue) count++;
	}
	return count;
}

function buildSummary(config: StudyScheduleConfig, now: Date, opts?: StudyScheduleOptions): StudyRoutineSummary {
	const status = evaluateStudyRoutine(config, now);
	let recentTeaching: StudyRoutineSummary["suggestions"]["recentTeaching"] = null;
	try {
		const chats = stores.chatStore
			.listChats()
			.filter((chat) => chat.kind !== "practice")
			.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
		const first = chats[0];
		if (first) {
			recentTeaching = { id: first.id, title: first.title, updatedAt: first.updatedAt };
		}
	} catch {
		recentTeaching = null;
	}

	let graphNodeCount = 0;
	try {
		graphNodeCount = stores.graphStore.readNodes().length;
	} catch {
		graphNodeCount = 0;
	}

	const flashcardsDue = readFlashcardsDueCount(opts?.dataDir ?? PATHS.data, now.getTime());
	return {
		config,
		status,
		suggestions: {
			recentTeaching,
			graphNodeCount,
			flashcardsDue,
		},
	};
}

/** Read current study schedule config, today/weekly evaluation, and cross-surface suggestions. */
export function getStudyRoutineSummary(now = new Date(), opts?: StudyScheduleOptions): StudyRoutineSummary {
	const config = readStudySchedule(opts?.scheduleFile ?? STUDY_SCHEDULE_FILE);
	return buildSummary(config, now, opts);
}

/** Validate and persist a partial schedule update from PUT /api/schedule. */
export function updateStudySchedule(
	body: unknown,
	now = new Date(),
	opts?: StudyScheduleOptions,
): { ok: true; summary: StudyRoutineSummary } | { ok: false; status: number; error: string } {
	const parsed = parseStudySchedulePatch(body);
	if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };

	const scheduleFile = opts?.scheduleFile ?? STUDY_SCHEDULE_FILE;
	const current = readStudySchedule(scheduleFile);
	const merged = sanitizeStudySchedule({
		...current,
		...parsed.patch,
		mix: {
			...current.mix,
			...(parsed.patch.mix ?? {}),
		},
	});
	// Re-apply explicit empty days array because sanitizeStudySchedule preserves explicit empty arrays cleanly,
	// and validate enabled routines require at least one day.
	if (parsed.patch.days !== undefined) {
		merged.days = [...parsed.patch.days];
	}
	if (merged.enabled && merged.days.length === 0) {
		return { ok: false, status: 400, error: "Select at least one study day when the routine is enabled." };
	}
	if (parsed.patch.time !== undefined && !parseScheduleTime(parsed.patch.time)) {
		return { ok: false, status: 400, error: "time must be in 24-hour HH:MM format" };
	}

	const saved = writeStudySchedule(merged, scheduleFile);
	return { ok: true, summary: buildSummary(saved, now, opts) };
}

/** Apply completion or notification-tracking actions from POST /api/schedule. */
export function mutateStudyScheduleAction(
	body: unknown,
	now = new Date(),
	opts?: StudyScheduleOptions,
): { ok: true; summary: StudyRoutineSummary } | { ok: false; status: number; error: string } {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return { ok: false, status: 400, error: "Invalid JSON body" };
	}
	const raw = body as { op?: unknown; completed?: unknown; date?: unknown };
	const scheduleFile = opts?.scheduleFile ?? STUDY_SCHEDULE_FILE;
	const current = readStudySchedule(scheduleFile);

	if (raw.op === "complete") {
		if (typeof raw.completed !== "boolean") {
			return { ok: false, status: 400, error: "completed must be a boolean" };
		}
		if (raw.date !== undefined && !isValidDateKey(raw.date)) {
			return { ok: false, status: 400, error: "date must be in YYYY-MM-DD format" };
		}
		const dateKey = (raw.date as string | undefined) ?? localDateKey(now);
		const completedSet = new Set(current.completedDates);
		if (raw.completed) completedSet.add(dateKey);
		else completedSet.delete(dateKey);
		const saved = writeStudySchedule({ ...current, completedDates: [...completedSet] }, scheduleFile);
		return { ok: true, summary: buildSummary(saved, now, opts) };
	}

	if (raw.op === "notified") {
		if (raw.date !== undefined && !isValidDateKey(raw.date)) {
			return { ok: false, status: 400, error: "date must be in YYYY-MM-DD format" };
		}
		const dateKey = (raw.date as string | undefined) ?? localDateKey(now);
		const saved = writeStudySchedule({ ...current, lastNotifiedDate: dateKey }, scheduleFile);
		return { ok: true, summary: buildSummary(saved, now, opts) };
	}

	return { ok: false, status: 400, error: "Unknown schedule action." };
}

export function studyScheduleGetResponse(now = new Date(), opts?: StudyScheduleOptions): Response {
	return Response.json(getStudyRoutineSummary(now, opts), { headers: NO_STORE_HEADERS });
}

export async function studySchedulePutResponse(
	request: Request,
	now = new Date(),
	opts?: StudyScheduleOptions,
): Promise<Response> {
	let body: unknown;
	try {
		body = await readBoundedJson(request, MAX_BODY_BYTES);
	} catch (error) {
		const status = error instanceof CustomBodyLimitError ? 413 : 400;
		const message = error instanceof CustomBodyLimitError ? "Request too large." : "Invalid JSON body";
		return Response.json({ error: message }, { status, headers: NO_STORE_HEADERS });
	}
	try {
		const result = updateStudySchedule(body, now, opts);
		if (!result.ok) {
			return Response.json({ error: result.error }, { status: result.status, headers: NO_STORE_HEADERS });
		}
		return Response.json(result.summary, { headers: NO_STORE_HEADERS });
	} catch (error) {
		if (error instanceof CorruptStoreError) {
			return Response.json({ error: error.message, code: error.code }, { status: 409, headers: NO_STORE_HEADERS });
		}
		throw error;
	}
}

export async function studySchedulePostResponse(
	request: Request,
	now = new Date(),
	opts?: StudyScheduleOptions,
): Promise<Response> {
	let body: unknown;
	try {
		body = await readBoundedJson(request, MAX_BODY_BYTES);
	} catch (error) {
		const status = error instanceof CustomBodyLimitError ? 413 : 400;
		const message = error instanceof CustomBodyLimitError ? "Request too large." : "Invalid JSON body";
		return Response.json({ error: message }, { status, headers: NO_STORE_HEADERS });
	}
	try {
		const result = mutateStudyScheduleAction(body, now, opts);
		if (!result.ok) {
			return Response.json({ error: result.error }, { status: result.status, headers: NO_STORE_HEADERS });
		}
		return Response.json(result.summary, { headers: NO_STORE_HEADERS });
	} catch (error) {
		if (error instanceof CorruptStoreError) {
			return Response.json({ error: error.message, code: error.code }, { status: 409, headers: NO_STORE_HEADERS });
		}
		throw error;
	}
}

/** Export the recurring study routine as an RFC 5545 .ics calendar attachment. */
export function studyScheduleIcsResponse(now = new Date(), opts?: StudyScheduleOptions): Response {
	const config = readStudySchedule(opts?.scheduleFile ?? STUDY_SCHEDULE_FILE);
	if (config.days.length === 0) {
		return Response.json(
			{ error: "Select at least one study day before exporting a calendar." },
			{ status: 400, headers: NO_STORE_HEADERS },
		);
	}
	return new Response(buildStudyScheduleIcs(config, now), {
		status: 200,
		headers: {
			"Content-Type": "text/calendar; charset=utf-8",
			"Content-Disposition": 'attachment; filename="learnharness-study-routine.ics"',
			...NO_STORE_HEADERS,
		},
	});
}
