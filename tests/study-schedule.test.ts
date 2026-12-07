import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	DEFAULT_STUDY_SCHEDULE,
	buildStudyScheduleIcs,
	evaluateStudyRoutine,
	localDateKey,
	parseStudySchedulePatch,
	sanitizeStudySchedule,
	shouldFireStudyNotification,
	type StudyScheduleConfig,
} from "../src/core/index.ts";
import { readStudySchedule, writeStudySchedule } from "../src/store/study-schedule.ts";
import {
	mutateStudyScheduleAction,
	readFlashcardsDueCount,
	studyScheduleIcsResponse,
	updateStudySchedule,
} from "../src/server/index.ts";

function localDate(y: number, m: number, d: number, hh = 10, mm = 0): Date {
	return new Date(y, m - 1, d, hh, mm, 0, 0);
}

describe("sanitizeStudySchedule", () => {
	it("returns defaults for empty or corrupt input and normalizes valid fields", () => {
		assert.deepEqual(sanitizeStudySchedule(null), DEFAULT_STUDY_SCHEDULE);
		assert.deepEqual(sanitizeStudySchedule("bad"), DEFAULT_STUDY_SCHEDULE);
		assert.deepEqual(sanitizeStudySchedule([]), DEFAULT_STUDY_SCHEDULE);

		const dates = Array.from({ length: 370 }, (_, i) => {
			const dt = new Date(2025, 0, 1 + i);
			return localDateKey(dt);
		});
		const sanitized = sanitizeStudySchedule({
			enabled: true,
			days: [5, 1, 5, 99, -1, "2", 3],
			time: "25:99",
			durationMinutes: 999,
			mix: { teaching: false, practice: "yes", flashcards: true },
			osNotifications: true,
			completedDates: [...dates, "bad-date", dates[0]],
			lastNotifiedDate: "invalid",
		});

		assert.equal(sanitized.enabled, true);
		assert.deepEqual(sanitized.days, [1, 3, 5]);
		assert.equal(sanitized.time, "20:00");
		assert.equal(sanitized.durationMinutes, 180);
		assert.deepEqual(sanitized.mix, { teaching: false, practice: true, flashcards: true });
		assert.equal(sanitized.osNotifications, true);
		assert.equal(sanitized.completedDates.length, 366);
		assert.equal(sanitized.completedDates.at(-1), dates.at(-1));
		assert.equal(sanitized.lastNotifiedDate, undefined);

		assert.equal(sanitizeStudySchedule({ durationMinutes: 1 }).durationMinutes, 5);
	});
});

describe("parseStudySchedulePatch", () => {
	it("accepts valid partial patches and rejects invalid fields", () => {
		const ok = parseStudySchedulePatch({
			enabled: true,
			days: [5, 1, 1],
			time: "09:30",
			durationMinutes: 30,
			osNotifications: true,
			mix: { practice: false },
		});
		assert.equal(ok.ok, true);
		if (ok.ok) {
			assert.deepEqual(ok.patch.days, [1, 5]);
			assert.equal(ok.patch.time, "09:30");
			assert.equal(ok.patch.durationMinutes, 30);
			assert.deepEqual(ok.patch.mix, { practice: false });
		}

		for (const bad of [
			null,
			[],
			{ enabled: "yes" },
			{ days: "mon" },
			{ days: [7] },
			{ time: "24:00" },
			{ time: "9:00" },
			{ durationMinutes: 4 },
			{ durationMinutes: 181 },
			{ osNotifications: 1 },
			{ mix: [] },
			{ mix: { teaching: "no" } },
		]) {
			assert.equal(parseStudySchedulePatch(bad).ok, false, `Expected rejection for ${JSON.stringify(bad)}`);
		}
	});
});

describe("evaluateStudyRoutine", () => {
	const baseConfig: StudyScheduleConfig = {
		...DEFAULT_STUDY_SCHEDULE,
		enabled: true,
		days: [1, 3, 5], // Mon, Wed, Fri
		time: "19:30",
		durationMinutes: 30,
	};

	it("marks scheduledToday when today is in days and rolls forward upon completion", () => {
		// 2026-12-07 is a Monday (day 1)
		const monday = localDate(2026, 12, 7, 18, 0);
		const uncompleted = evaluateStudyRoutine(baseConfig, monday);
		assert.equal(uncompleted.todayKey, "2026-12-07");
		assert.equal(uncompleted.scheduledToday, true);
		assert.equal(uncompleted.completedToday, false);
		assert.equal(uncompleted.nextSessionDate, "2026-12-07");
		assert.equal(uncompleted.nextSessionDay, 1);

		const completed = evaluateStudyRoutine({ ...baseConfig, completedDates: ["2026-12-07"] }, monday);
		assert.equal(completed.completedToday, true);
		assert.equal(completed.nextSessionDate, "2026-12-09");
		assert.equal(completed.nextSessionDay, 3);
		assert.equal(completed.completedThisWeek, 1);
		assert.equal(completed.targetThisWeek, 3);
	});

	it("gently rolls missed earlier days forward without overdue backlog and computes streak", () => {
		// 2026-12-10 is Thursday (day 4). Mon (7) and Wed (9) passed; Fri (11) is next.
		const thursday = localDate(2026, 12, 10, 12, 0);
		const missedWeek = evaluateStudyRoutine(baseConfig, thursday);
		assert.equal(missedWeek.scheduledToday, false);
		assert.equal(missedWeek.nextSessionDate, "2026-12-11");
		assert.equal(missedWeek.nextSessionDay, 5);
		assert.equal(missedWeek.completedThisWeek, 0);
		assert.equal(missedWeek.targetThisWeek, 3);
		assert.equal(missedWeek.streak, 0);

		// Completed Fri 12-04, Mon 12-07, Wed 12-09 => 3-day scheduled streak up to Thu 12-10
		const withStreak = evaluateStudyRoutine(
			{ ...baseConfig, completedDates: ["2026-12-04", "2026-12-07", "2026-12-09"] },
			thursday,
		);
		assert.equal(withStreak.completedThisWeek, 2);
		assert.equal(withStreak.streak, 3);
	});
});

describe("shouldFireStudyNotification", () => {
	const baseConfig: StudyScheduleConfig = {
		...DEFAULT_STUDY_SCHEDULE,
		enabled: true,
		osNotifications: true,
		days: [1], // Monday
		time: "20:00",
	};

	it("fires once on or after scheduled local time on an uncompleted scheduled day", () => {
		assert.equal(shouldFireStudyNotification(baseConfig, localDate(2026, 12, 7, 19, 59)), false);
		assert.equal(shouldFireStudyNotification(baseConfig, localDate(2026, 12, 7, 20, 0)), true);
		assert.equal(shouldFireStudyNotification({ ...baseConfig, enabled: false }, localDate(2026, 12, 7, 20, 5)), false);
		assert.equal(shouldFireStudyNotification({ ...baseConfig, osNotifications: false }, localDate(2026, 12, 7, 20, 5)), false);
		assert.equal(shouldFireStudyNotification({ ...baseConfig, completedDates: ["2026-12-07"] }, localDate(2026, 12, 7, 20, 5)), false);
		assert.equal(shouldFireStudyNotification({ ...baseConfig, lastNotifiedDate: "2026-12-07" }, localDate(2026, 12, 7, 20, 5)), false);
		assert.equal(shouldFireStudyNotification(baseConfig, localDate(2026, 12, 8, 20, 5)), false); // Tuesday
	});
});

describe("buildStudyScheduleIcs", () => {
	it("builds CRLF RFC 5545 VCALENDAR with VEVENT, RRULE, DURATION, VALARM, and enabled mix items", () => {
		const ics = buildStudyScheduleIcs(
			{
				...DEFAULT_STUDY_SCHEDULE,
				enabled: true,
				days: [1, 3, 5],
				time: "19:45",
				durationMinutes: 45,
				mix: { teaching: true, practice: false, flashcards: true },
			},
			localDate(2026, 12, 7, 10, 0),
		);

		assert.ok(ics.includes("\r\n"), "uses CRLF line endings");
		assert.ok(ics.includes("BEGIN:VCALENDAR\r\n"));
		assert.ok(ics.includes("BEGIN:VEVENT\r\n"));
		assert.ok(ics.includes("UID:learnharness-study-routine@local\r\n"));
		assert.ok(ics.includes("DTSTART:20261207T194500\r\n"));
		assert.ok(ics.includes("DURATION:PT45M\r\n"));
		assert.ok(ics.includes("RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR\r\n"));
		assert.ok(ics.includes("BEGIN:VALARM\r\n"));
		assert.ok(ics.includes("TRIGGER:-PT10M\r\n"));
		assert.match(ics, /DESCRIPTION:.*Teaching/);
		assert.match(ics, /DESCRIPTION:.*Flashcards/);
		assert.doesNotMatch(ics, /DESCRIPTION:.*Graph Practice/);
		assert.ok(ics.includes("END:VCALENDAR\r\n"));
	});
});

describe("study schedule store, server actions, and Electron permission", () => {
	it("persists study-schedule.json atomically and quarantines/blocks unrecovered corrupt files", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sched-store-"));
		const file = path.join(tmp, "study-schedule.json");
		try {
			assert.deepEqual(readStudySchedule(file), DEFAULT_STUDY_SCHEDULE);
			const written = writeStudySchedule(
				{ ...DEFAULT_STUDY_SCHEDULE, enabled: true, days: [2, 4], time: "08:15", durationMinutes: 45 },
				file,
			);
			assert.equal(written.enabled, true);
			assert.deepEqual(readStudySchedule(file).days, [2, 4]);
			assert.equal(readStudySchedule(file).time, "08:15");

			// Corrupt without backup quarantines copy, returns defaults on read, and refuses overwrite.
			fs.writeFileSync(file, "{corrupt json", "utf-8");
			assert.deepEqual(readStudySchedule(file), DEFAULT_STUDY_SCHEDULE);
			assert.equal(fs.readdirSync(tmp).some((f) => f.startsWith("study-schedule.json.corrupt-")), true);
			assert.throws(
				() => writeStudySchedule({ ...DEFAULT_STUDY_SCHEDULE, enabled: true }, file),
				{ name: "CorruptStoreError" },
			);
			assert.equal(fs.readFileSync(file, "utf-8"), "{corrupt json");
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("counts only non-archived, non-deleted, due Flashcards propositions respecting dayStart", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sched-fc-"));
		try {
			assert.equal(readFlashcardsDueCount(tmp, Date.now()), 0);
			const dir = path.join(tmp, "core-plugin-data", "flashcards");
			fs.mkdirSync(dir, { recursive: true });
			const now = localDate(2026, 12, 7, 10, 0).getTime();
			fs.writeFileSync(
				path.join(dir, "flashcards.json"),
				JSON.stringify({
					settings: { dayStart: 4 },
					propositions: {
						dueReview: {
							archived: false,
							cues: [{ id: "c1", deleted: false }],
							schedule: { state: 2, dueDay: "2026-12-07", due: now + 86400_000 },
						},
						futureReview: {
							archived: false,
							cues: [{ id: "c2", deleted: false }],
							schedule: { state: 2, dueDay: "2026-12-08", due: now + 86400_000 },
						},
						dueLearning: {
							archived: false,
							cues: [{ id: "c3", deleted: false }],
							schedule: { state: 1, due: now - 1000 },
						},
						newCard: {
							archived: false,
							cues: [{ id: "c4", deleted: false }],
							schedule: { state: 0, due: now - 1000 },
						},
						archivedCard: {
							archived: true,
							cues: [{ id: "c5", deleted: false }],
							schedule: { state: 2, dueDay: "2026-12-01" },
						},
						deletedCuesOnly: {
							archived: false,
							cues: [{ id: "c6", deleted: true }],
							schedule: { state: 2, dueDay: "2026-12-01" },
						},
					},
				}),
				"utf-8",
			);
			assert.equal(readFlashcardsDueCount(tmp, now), 2);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("validates updates, toggles completions/notifications, and generates .ics responses", async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sched-srv-"));
		const scheduleFile = path.join(tmp, "study-schedule.json");
		const now = localDate(2026, 12, 7, 20, 5);
		try {
			const invalidEnable = updateStudySchedule({ enabled: true, days: [] }, now, { scheduleFile, dataDir: tmp });
			assert.equal(invalidEnable.ok, false);
			if (!invalidEnable.ok) assert.equal(invalidEnable.status, 400);

			const emptyIcs = studyScheduleIcsResponse(now, { scheduleFile: writeTempNoDays(scheduleFile) });
			assert.equal(emptyIcs.status, 400);

			const updated = updateStudySchedule(
				{ enabled: true, days: [1, 4], time: "18:30", durationMinutes: 30, osNotifications: true },
				now,
				{ scheduleFile, dataDir: tmp },
			);
			assert.equal(updated.ok, true);
			if (updated.ok) {
				assert.equal(updated.summary.config.enabled, true);
				assert.deepEqual(updated.summary.config.days, [1, 4]);
			}

			const completed = mutateStudyScheduleAction({ op: "complete", completed: true }, now, { scheduleFile, dataDir: tmp });
			assert.equal(completed.ok, true);
			if (completed.ok) {
				assert.equal(completed.summary.status.completedToday, true);
				assert.deepEqual(completed.summary.config.completedDates, ["2026-12-07"]);
			}

			const notified = mutateStudyScheduleAction({ op: "notified" }, now, { scheduleFile, dataDir: tmp });
			assert.equal(notified.ok, true);
			if (notified.ok) {
				assert.equal(notified.summary.config.lastNotifiedDate, "2026-12-07");
			}

			const icsRes = studyScheduleIcsResponse(now, { scheduleFile });
			assert.equal(icsRes.status, 200);
			assert.match(icsRes.headers.get("content-type") ?? "", /text\/calendar/);
			assert.match(icsRes.headers.get("content-disposition") ?? "", /learnharness-study-routine\.ics/);
			const icsText = await icsRes.text();
			assert.ok(icsText.includes("RRULE:FREQ=WEEKLY;BYDAY=MO,TH"));
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("permits notifications on own origin in electron/main.cjs", () => {
		const mainSource = fs.readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf-8");
		assert.match(mainSource, /allowedPermissions\s*=\s*new Set\(\[[^\]]*"notifications"/);
	});
});

function writeTempNoDays(filePath: string): string {
	writeStudySchedule({ ...DEFAULT_STUDY_SCHEDULE, enabled: false, days: [] }, filePath);
	return filePath;
}
