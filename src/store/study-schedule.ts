import fs from "node:fs";
import path from "node:path";
import { STUDY_SCHEDULE_FILE } from "../../config.ts";
import { sanitizeStudySchedule, type StudyScheduleConfig } from "../core/study-schedule.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import {
	clearStorageIncident,
	CorruptStoreError,
	recordStorageIncident,
	recoverJsonFromBackupSync,
	writeRollingBackupSync,
} from "./storage-safety.ts";

function validateScheduleObject(parsed: unknown): { valid: true; value: StudyScheduleConfig } | { valid: false } {
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { valid: false };
	return { valid: true, value: sanitizeStudySchedule(parsed) };
}

/** Read the persisted study schedule record, recovering from `.bak` or quarantining corrupt files. */
export function readStudySchedule(filePath = STUDY_SCHEDULE_FILE): StudyScheduleConfig {
	const fileName = path.basename(filePath);
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ filePath, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return sanitizeStudySchedule(null);
		recordStorageIncident({
			store: "study-schedule",
			fileName,
			kind: "unreadable",
			message: `Could not read ${fileName}.`,
		});
		return sanitizeStudySchedule(null);
	}
	try {
		const checked = validateScheduleObject(JSON.parse(raw));
		if (checked.valid) {
			clearStorageIncident("study-schedule", fileName, ["quarantined", "unreadable"]);
			return checked.value;
		}
	} catch {
		// Fall through to backup recovery / quarantine.
	}
	const recovery = recoverJsonFromBackupSync(
		filePath,
		raw,
		validateScheduleObject,
		{ store: "study-schedule", allowInPlaceFallback: true, trailingNewline: true },
	);
	return recovery.recovered ? recovery.value : sanitizeStudySchedule(null);
}

/** Sanitize and atomically persist the study schedule record; refuses to overwrite corrupt files without valid backup. */
export function writeStudySchedule(
	config: StudyScheduleConfig,
	filePath = STUDY_SCHEDULE_FILE,
): StudyScheduleConfig {
	const fileName = path.basename(filePath);
	const stat = fs.lstatSync(/* turbopackIgnore: true */ filePath, { throwIfNoEntry: false });
	if (stat && !stat.isSymbolicLink() && stat.isFile()) {
		let raw: string;
		try {
			raw = fs.readFileSync(/* turbopackIgnore: true */ filePath, "utf-8");
		} catch {
			throw new CorruptStoreError("study-schedule", fileName, `${fileName} is unreadable; refusing to overwrite.`);
		}
		let existingOk = false;
		try {
			existingOk = validateScheduleObject(JSON.parse(raw)).valid;
		} catch {
			existingOk = false;
		}
		if (!existingOk) {
			const recovery = recoverJsonFromBackupSync(
				filePath,
				raw,
				validateScheduleObject,
				{ store: "study-schedule", allowInPlaceFallback: true, trailingNewline: true },
			);
			if (!recovery.recovered) {
				throw new CorruptStoreError(
					"study-schedule",
					fileName,
					`${fileName} is corrupt and has no valid backup; refusing to overwrite.`,
					recovery.quarantineFile,
				);
			}
		}
	}

	const sanitized = sanitizeStudySchedule(config);
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	writeRollingBackupSync(filePath, { validate: (p) => validateScheduleObject(p).valid });
	writeFileAtomicSync(filePath, `${JSON.stringify(sanitized, null, "\t")}\n`, {
		allowInPlaceFallback: true,
	});
	clearStorageIncident("study-schedule", fileName, ["quarantined", "unreadable"]);
	return sanitized;
}
