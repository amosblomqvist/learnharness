import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { sourceFragments } from "../agent/prompt-segments.ts";
import { composeStyleBody, isBuiltinStyleId, listBuiltinStyles, resolveBuiltinStyle, readBuiltinStyleSource } from "../agent/teaching-styles.ts";
import type { ChatRecord, TeachingStyleRef } from "../core/contracts.ts";
import {
	buildImportedStyleFromTeacherOverrides,
	DEFAULT_STYLE_ID,
	IMPORTED_TEACHER_STYLE_ID,
	type ResolvedTeachingStyle,
	type TeachingStyleFile,
	type TeachingStyleMeta,
} from "../core/teaching-styles.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { promptOverrides } from "../store/prompt-overrides.ts";
import { readSettings, settingsAreAbsent, writeSettings } from "../store/settings.ts";
import { effectiveSettings, stores } from "./stores.ts";

const MIGRATION_MARKER = () => path.join(/* turbopackIgnore: true */ PATHS.styles, ".teacher-overrides-migrated");

function hiddenBuiltinStyleSet(): Set<string> {
	return new Set(readSettings()?.teaching?.hiddenBuiltinStyles ?? []);
}

export type StyleCardMeta = TeachingStyleMeta & { builtin: boolean };

/** Active built-in styles (with overrides applied, hidden ones omitted) and
 *  hidden built-in templates (for recovery via "Start from"). */
export function listEffectiveBuiltinStyles(): { active: StyleCardMeta[]; hidden: StyleCardMeta[] } {
	const hiddenSet = hiddenBuiltinStyleSet();
	const active: StyleCardMeta[] = [];
	const hidden: StyleCardMeta[] = [];
	for (const s of listBuiltinStyles()) {
		if (hiddenSet.has(s.id)) {
			hidden.push({ ...s, builtin: true });
			continue;
		}
		const override = stores.teachingStyleStore.getBuiltinOverride(s.id);
		if (override) {
			active.push({ id: s.id, name: override.name, description: override.description, icon: override.icon, builtin: true });
		} else {
			active.push({ ...s, builtin: true });
		}
	}
	return { active, hidden };
}

/** Source detail for a built-in style: returns the active override when present
 *  and not hidden, otherwise the original built-in source (including when hidden). */
export function getBuiltinStyleDetail(id: string): (TeachingStyleMeta & { base: boolean; body: string; builtin: true }) | null {
	if (!isBuiltinStyleId(id)) return null;
	if (!hiddenBuiltinStyleSet().has(id)) {
		const override = stores.teachingStyleStore.getBuiltinOverride(id);
		if (override) return { id, ...override, builtin: true };
	}
	const src = readBuiltinStyleSource(id);
	return src ? { ...src, builtin: true } : null;
}

/** Save an override for an active built-in style. Returns null if unknown or hidden. */
export function updateBuiltinStyle(id: string, file: TeachingStyleFile): StyleCardMeta | null {
	if (!isBuiltinStyleId(id) || hiddenBuiltinStyleSet().has(id)) return null;
	const saved = stores.teachingStyleStore.saveBuiltinOverride(id, file);
	return { id, name: saved.name, description: saved.description, icon: saved.icon, builtin: true };
}

/** Hide a built-in style and remove any override file. Returns false if unknown or already hidden. */
export function deleteBuiltinStyle(id: string): boolean {
	if (!isBuiltinStyleId(id)) return false;
	const current = readSettings();
	if (current === null && !settingsAreAbsent()) return false;
	const prev = current?.teaching?.hiddenBuiltinStyles ?? [];
	if (prev.includes(id)) return false;
	writeSettings({
		version: 1,
		...current,
		teaching: { ...current?.teaching, hiddenBuiltinStyles: [...prev, id] },
	});
	stores.teachingStyleStore.deleteBuiltinOverride(id);
	return true;
}

/**
 * Resolve a built-in or user-created teaching style by id, composing its
 * body against the current effective prompt override switches.
 */
export function resolveTeachingStyle(id: string): ResolvedTeachingStyle | null {
	const switches = effectiveSettings().agent.prompts;
	if (isBuiltinStyleId(id)) {
		if (hiddenBuiltinStyleSet().has(id)) return null;
		const override = stores.teachingStyleStore.getBuiltinOverride(id);
		if (override) {
			return {
				id,
				name: override.name,
				description: override.description,
				icon: override.icon,
				body: composeStyleBody(override, switches),
			};
		}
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
 * the id resolves to nothing. Unedited built-ins keep id and name only;
 * overridden built-ins and user styles snapshot their composed body. */
export function teachingStyleRefFor(id: string): TeachingStyleRef | null {
	const style = resolveTeachingStyle(id);
	if (!style) return null;
	const isUneditedBuiltin = isBuiltinStyleId(id) && !stores.teachingStyleStore.getBuiltinOverride(id);
	return isUneditedBuiltin ? { id: style.id, name: style.name } : { id: style.id, name: style.name, body: style.body };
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
