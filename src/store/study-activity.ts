import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { unionStudySpans, type StudySpan } from "../core/study-activity.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { fileStatSignature } from "./stat-signature.ts";

const file = path.join(/* turbopackIgnore: true */ PATHS.data, "study-activity.json");

interface StudyActivity {
	version: 1;
	startedAt: number | null;
	lessons: Record<string, StudySpan[]>;
}

const EMPTY_ACTIVITY: StudyActivity = { version: 1, startedAt: null, lessons: {} };
let cache: { signature: string; data: StudyActivity } | undefined;

function sameSpans(a: readonly StudySpan[], b: readonly StudySpan[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i]![0] !== b[i]![0] || a[i]![1] !== b[i]![1]) return false;
	}
	return true;
}

export function readStudyActivity(): StudyActivity {
	let stat: fs.Stats | undefined;
	try {
		stat = fs.statSync(file, { throwIfNoEntry: false });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	if (!stat) {
		cache = undefined;
		return { version: 1, startedAt: null, lessons: {} };
	}
	const signature = fileStatSignature(stat);
	if (cache?.signature === signature) return cache.data;
	try {
		const data = JSON.parse(fs.readFileSync(file, "utf8")) as StudyActivity;
		if (data.version !== 1) throw new Error("Unsupported study activity format");
		cache = { signature, data };
		return data;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		cache = undefined;
		return { ...EMPTY_ACTIVITY, lessons: {} };
	}
}

function writeStudyActivity(data: StudyActivity): void {
	fs.mkdirSync(PATHS.data, { recursive: true });
	writeFileAtomicSync(file, JSON.stringify(data), { mode: 0o600 });
	try {
		const stat = fs.statSync(file);
		cache = { signature: fileStatSignature(stat), data };
	} catch {
		cache = undefined;
	}
}

/** Synchronous read/merge/write within the LearnHarness server, like its chat store. */
export function saveStudySpans(chatId: string, spans: StudySpan[]): void {
	if (spans.length === 0) return;
	const activity = readStudyActivity();
	const previous = Object.hasOwn(activity.lessons, chatId) ? activity.lessons[chatId]! : [];
	const merged = unionStudySpans([...previous, ...spans]);
	const startedAt = Math.min(activity.startedAt ?? Infinity, merged[0]![0]);
	if (startedAt === activity.startedAt && sameSpans(merged, previous)) return;
	const next: StudyActivity = { version: 1, startedAt, lessons: { ...activity.lessons } };
	Object.defineProperty(next.lessons, chatId, { value: merged, configurable: true, enumerable: true, writable: true });
	writeStudyActivity(next);
}

export function deleteStudySpans(chatId: string): void {
	const activity = readStudyActivity();
	if (!Object.hasOwn(activity.lessons, chatId)) return;
	const next: StudyActivity = { version: 1, startedAt: activity.startedAt, lessons: { ...activity.lessons } };
	delete next.lessons[chatId];
	writeStudyActivity(next);
}
