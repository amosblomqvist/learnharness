import fs from "node:fs";
import path from "node:path";
import { STUDY_SCHEDULE_FILE } from "../../config.ts";
import { sanitizeStudySchedule, type StudyScheduleConfig } from "../core/study-schedule.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** Read the persisted study schedule record, falling back to sanitized defaults when absent or corrupt. */
export function readStudySchedule(filePath = STUDY_SCHEDULE_FILE): StudyScheduleConfig {
	let raw: string;
	try {
		raw = fs.readFileSync(filePath, "utf-8");
	} catch {
		return sanitizeStudySchedule(null);
	}
	try {
		return sanitizeStudySchedule(JSON.parse(raw));
	} catch {
		return sanitizeStudySchedule(null);
	}
}

/** Sanitize and atomically persist the study schedule record. */
export function writeStudySchedule(
	config: StudyScheduleConfig,
	filePath = STUDY_SCHEDULE_FILE,
): StudyScheduleConfig {
	const sanitized = sanitizeStudySchedule(config);
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	writeFileAtomicSync(filePath, `${JSON.stringify(sanitized, null, "\t")}\n`, {
		allowInPlaceFallback: true,
	});
	return sanitized;
}
