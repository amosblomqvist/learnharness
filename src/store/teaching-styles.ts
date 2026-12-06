/**
 * User-created teaching styles store: `<id>.md` files under `config.PATHS.styles`
 * implementing `TeachingStyleStore` (src/core/ports.ts).
 */

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { PATHS } from "../../config.ts";
import { isBuiltinStyleId } from "../agent/teaching-styles.ts";
import type { TeachingStyleStore, UserStyleListResult, UserTeachingStyle } from "../core/ports.ts";
import {
	formatTeachingStyleFile,
	isValidUserStyleId,
	parseTeachingStyleFile,
	type TeachingStyleFile,
} from "../core/teaching-styles.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

function fileFor(id: string): string {
	return path.join(/* turbopackIgnore: true */ PATHS.styles, `${id}.md`);
}

function generateUserStyleId(): string {
	return `user-${randomBytes(6).toString("hex")}`;
}

export const teachingStyleStore: TeachingStyleStore = {
	listStyles(): UserStyleListResult {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(PATHS.styles, { withFileTypes: true });
		} catch {
			return { styles: [], invalidFiles: [] };
		}

		const styles: UserTeachingStyle[] = [];
		const invalidFiles: Array<{ file: string; error: string }> = [];

		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
			const id = entry.name.slice(0, -".md".length);
			if (isBuiltinStyleId(id)) continue;
			if (!isValidUserStyleId(id)) {
				invalidFiles.push({ file: entry.name, error: `invalid style id "${id}"` });
				continue;
			}
			try {
				const raw = fs.readFileSync(path.join(/* turbopackIgnore: true */ PATHS.styles, entry.name), "utf-8");
				const parsed = parseTeachingStyleFile(raw);
				styles.push({ id, ...parsed });
			} catch (error) {
				invalidFiles.push({
					file: entry.name,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}

		styles.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
		return { styles, invalidFiles };
	},

	getStyle(id: string): UserTeachingStyle | null {
		if (!isValidUserStyleId(id)) return null;
		try {
			const raw = fs.readFileSync(fileFor(id), "utf-8");
			return { id, ...parseTeachingStyleFile(raw) };
		} catch {
			return null;
		}
	},

	createStyle(file: TeachingStyleFile, id?: string): UserTeachingStyle {
		fs.mkdirSync(PATHS.styles, { recursive: true });
		let targetId = id;
		if (targetId !== undefined) {
			if (!isValidUserStyleId(targetId)) {
				throw new Error(`Invalid user style id "${targetId}"`);
			}
		} else {
			targetId = generateUserStyleId();
			while (fs.existsSync(fileFor(targetId))) {
				targetId = generateUserStyleId();
			}
		}
		writeFileAtomicSync(fileFor(targetId), formatTeachingStyleFile(file), { allowInPlaceFallback: true });
		return { id: targetId, ...file };
	},

	updateStyle(id: string, file: TeachingStyleFile): UserTeachingStyle | null {
		if (!isValidUserStyleId(id)) return null;
		const target = fileFor(id);
		if (!fs.existsSync(target)) return null;
		writeFileAtomicSync(target, formatTeachingStyleFile(file), { allowInPlaceFallback: true });
		return { id, ...file };
	},

	deleteStyle(id: string): boolean {
		if (!isValidUserStyleId(id)) return false;
		const target = fileFor(id);
		if (!fs.existsSync(target)) return false;
		fs.unlinkSync(target);
		removeLeftoverTemps(target);
		return true;
	},

	getBuiltinOverride(id: string): TeachingStyleFile | null {
		if (!isBuiltinStyleId(id)) return null;
		try {
			const raw = fs.readFileSync(fileFor(id), "utf-8");
			return parseTeachingStyleFile(raw);
		} catch {
			return null;
		}
	},

	saveBuiltinOverride(id: string, file: TeachingStyleFile): TeachingStyleFile {
		if (!isBuiltinStyleId(id)) {
			throw new Error(`Invalid built-in style id "${id}"`);
		}
		fs.mkdirSync(PATHS.styles, { recursive: true });
		writeFileAtomicSync(fileFor(id), formatTeachingStyleFile(file), { allowInPlaceFallback: true });
		return file;
	},

	deleteBuiltinOverride(id: string): boolean {
		if (!isBuiltinStyleId(id)) return false;
		const target = fileFor(id);
		if (!fs.existsSync(target)) return false;
		fs.unlinkSync(target);
		removeLeftoverTemps(target);
		return true;
	},
};
