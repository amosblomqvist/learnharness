import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { sourceFragments } from "../agent/prompt-segments.ts";
import { composeStyleBody, isBuiltinStyleId, resolveBuiltinStyle } from "../agent/teaching-styles.ts";
import type { ChatRecord, TeachingStyleRef } from "../core/contracts.ts";
import {
	buildImportedStyleFromTeacherOverrides,
	DEFAULT_STYLE_ID,
	IMPORTED_TEACHER_STYLE_ID,
	type ResolvedTeachingStyle,
} from "../core/teaching-styles.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { promptOverrides } from "../store/prompt-overrides.ts";
import { readSettings, settingsAreAbsent, writeSettings } from "../store/settings.ts";
import { effectiveSettings, stores } from "./stores.ts";

const MIGRATION_MARKER = () => path.join(/* turbopackIgnore: true */ PATHS.styles, ".teacher-overrides-migrated");

/**
 * Resolve a built-in or user-created teaching style by id, composing its
 * body against the current effective prompt override switches.
 */
export function resolveTeachingStyle(id: string): ResolvedTeachingStyle | null {
	const switches = effectiveSettings().agent.prompts;
	if (isBuiltinStyleId(id)) {
		return resolveBuiltinStyle(id, switches);
	}
	const userStyle = stores.teachingStyleStore.getStyle(id);
	if (!userStyle) return null;
	return {
		id: userStyle.id,
		name: userStyle.name,
		description: userStyle.description,
		icon: userStyle.icon,
		body: composeStyleBody(userStyle, switches),
	};
}

/** The record to store at creation for a requested style id, or null when
 * the id resolves to nothing. Built-ins keep id and name only; user styles
 * snapshot their composed body. */
export function teachingStyleRefFor(id: string): TeachingStyleRef | null {
	const style = resolveTeachingStyle(id);
	if (!style) return null;
	return isBuiltinStyleId(id) ? { id: style.id, name: style.name } : { id: style.id, name: style.name, body: style.body };
}

/** The teacher prompt body for a session record. Read every turn. Absent
 * field, or an unresolvable built-in id, reads as Socratic. User snapshots
 * return their stored body. */
export function teachingStyleBodyForRecord(
	record: Pick<ChatRecord, "teachingStyle">,
	switches: Record<string, boolean>,
): string {
	const ref = record.teachingStyle;
	if (ref?.body !== undefined) return ref.body;
	const id = ref && isBuiltinStyleId(ref.id) ? ref.id : DEFAULT_STYLE_ID;
	return resolveBuiltinStyle(id, switches)!.body;
}

/** Remember the style of the newest Teach session (preselection). */
export function rememberLastTeachingStyle(id: string): void {
	const current = readSettings();
	if (current === null && !settingsAreAbsent()) return;
	if (current?.teaching?.lastStyleId === id) return;
	writeSettings({ version: 1, ...current, teaching: { ...current?.teaching, lastStyleId: id } });
}

/**
 * One-time idempotent migration: if any legacy teacher pedagogy fragment
 * (matching the Socratic style directory) has an enabled override in settings
 * + override file on disk, create one "Imported" user style with a fixed id
 * (`user-imported-teacher`), skipping creation if that file already exists.
 * Never deletes the old override files.
 */
export function migrateTeacherOverridesToStyle(): boolean {
	const marker = MIGRATION_MARKER();
	if (fs.existsSync(marker)) return false;

	const switches = readSettings()?.agent?.prompts ?? {};
	const socraticFragments = sourceFragments(`styles/${DEFAULT_STYLE_ID}`);
	const socraticFiles = new Set(socraticFragments.map((f) => f.file));

	const ignoredMechanics = Object.entries(switches)
		.filter(
			([segmentPath, enabled]) =>
				enabled === true &&
				segmentPath.startsWith("teacher/") &&
				!socraticFiles.has(segmentPath.slice("teacher/".length)) &&
				promptOverrides.readOverride(segmentPath) !== null,
		)
		.map(([segmentPath]) => segmentPath)
		.sort();
	if (ignoredMechanics.length > 0) {
		console.warn(
			`[styles] Teacher override(s) ${ignoredMechanics.join(", ")} no longer applied; teacher mechanics are fixed.`,
		);
	}

	const importedFile = path.join(/* turbopackIgnore: true */ PATHS.styles, `${IMPORTED_TEACHER_STYLE_ID}.md`);
	let created = false;
	if (!fs.existsSync(importedFile)) {
		const imported = buildImportedStyleFromTeacherOverrides({
			socraticFragments,
			switches,
			readOverride: (segmentPath) => promptOverrides.readOverride(segmentPath),
		});
		if (imported) {
			stores.teachingStyleStore.createStyle(imported, IMPORTED_TEACHER_STYLE_ID);
			created = true;
		}
	}

	fs.mkdirSync(PATHS.styles, { recursive: true });
	writeFileAtomicSync(marker, "1\n", { allowInPlaceFallback: true });
	return created;
}
