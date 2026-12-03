/**
 * Fork-owned persistence for <DATA_ROOT>/model-picker.json.
 * Stores favorites, per-provider displayed models, account badges, and
 * additional Claude Code / Antigravity accounts outside upstream settings.json.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PATHS } from "../../config.ts";
import { sanitizeModelPickerConfig, type ModelPickerConfig } from "../core/model-picker-config.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { fileStatSignature } from "./stat-signature.ts";

type Patch = Partial<Omit<ModelPickerConfig, "version">>;

export interface ModelPickerConfigStore {
	read(): ModelPickerConfig;
	update(patch: Patch | ((current: ModelPickerConfig) => Patch)): ModelPickerConfig;
}

export function createModelPickerConfigStore(file: string): ModelPickerConfigStore {
	let cache: { key: string; record: ModelPickerConfig } | undefined;
	const read = (): ModelPickerConfig => {
		let stat: fs.Stats | undefined;
		try {
			stat = fs.statSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false });
		} catch {
			stat = undefined;
		}
		if (!stat) return sanitizeModelPickerConfig(undefined);
		const key = fileStatSignature(stat);
		if (cache?.key === key) return structuredClone(cache.record);
		let record: ModelPickerConfig;
		try {
			record = sanitizeModelPickerConfig(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")));
		} catch {
			record = sanitizeModelPickerConfig(undefined);
		}
		cache = { key, record };
		return structuredClone(record);
	};
	return {
		read,
		update(patch) {
			const current = read();
			const next = sanitizeModelPickerConfig({
				...current,
				...(typeof patch === "function" ? patch(current) : patch),
			});
			if (JSON.stringify(next) === JSON.stringify(current)) return next;
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
			writeFileAtomicSync(file, `${JSON.stringify(next, null, "\t")}\n`);
			cache = undefined;
			return next;
		},
	};
}

/** Expand leading ~/ against the user's home directory. */
export function resolveAccountPath(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === "~") return os.homedir();
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
		return path.join(os.homedir(), trimmed.slice(2));
	}
	return path.resolve(trimmed);
}

export function managedClaudeCodeDir(id: string): string {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "claude-code-accounts", id);
}

export function managedAntigravityDir(id: string): string {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "antigravity-accounts", id);
}

export const MODEL_PICKER_CONFIG_FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "model-picker.json");
export const modelPickerConfigStore = createModelPickerConfigStore(MODEL_PICKER_CONFIG_FILE);
