/**
 * Hanson's fork: <DATA_ROOT>/antigravity.json, the Antigravity provider's
 * own record (docs/antigravity.md). Kept out of the upstream settings
 * schema on purpose. Everything read is sanitized; writes are atomic.
 */
import fs from "node:fs";
import path from "node:path";

import { PATHS } from "../../config.ts";
import { isAgentVersion, sanitizeLevels, sanitizeModelEntry } from "../core/contracts/antigravity.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { fileStatSignature } from "./stat-signature.ts";

export interface AntigravityModelEntry {
	id: string;
	name: string;
	/** Thinking levels the agent offered for this model at the last Check connection ([] = none, or never learned). */
	levels: string[];
	defaultLevel?: string;
}

export interface AntigravityRecord {
	version: 1;
	/** The user's opt-in. Off unless the file says exactly `true`. */
	enabled: boolean;
	/** The last model list the agent reported. */
	models: AntigravityModelEntry[];
	agentVersion?: string;
	checkedAt?: string;
}

const MAX_MODELS = 200;

export function sanitizeAntigravityRecord(raw: unknown): AntigravityRecord {
	const record = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
	const seen = new Set<string>();
	const models = (Array.isArray(record.models) ? record.models : []).flatMap((entry): AntigravityModelEntry[] => {
		const value = typeof entry === "object" && entry !== null ? entry as Record<string, unknown> : {};
		// The agent layer's own rule (core/contracts/antigravity.ts), so a stored entry is exactly what a session would have accepted.
		const model = sanitizeModelEntry(value.id, value.name);
		if (!model || seen.has(model.id)) return [];
		const { id, name: named } = model;
		seen.add(id);
		const offered = sanitizeLevels(value.levels);
		const defaultLevel = typeof value.defaultLevel === "string" && offered.includes(value.defaultLevel) ? value.defaultLevel : undefined;
		return [{ id, name: named, levels: offered, ...(defaultLevel ? { defaultLevel } : {}) }];
	}).slice(0, MAX_MODELS);
	const agentVersion = isAgentVersion(record.agentVersion) ? record.agentVersion : undefined;
	const checkedAt = typeof record.checkedAt === "string" && !Number.isNaN(Date.parse(record.checkedAt)) ? record.checkedAt : undefined;
	return { version: 1, enabled: record.enabled === true, models, ...(agentVersion ? { agentVersion } : {}), ...(checkedAt ? { checkedAt } : {}) };
}

type Patch = Partial<Omit<AntigravityRecord, "version">>;

export interface AntigravityStore {
	read(): AntigravityRecord;
	/** A patch, or a function of the current record (one read) that returns one. */
	update(patch: Patch | ((current: AntigravityRecord) => Patch)): AntigravityRecord;
}

export function createAntigravityStore(file: string): AntigravityStore {
	// The catalog reads this on every model lookup; re-parse only when the file changes.
	let cache: { key: string; record: AntigravityRecord } | undefined;
	const read = (): AntigravityRecord => {
		let stat: fs.Stats | undefined;
		try { stat = fs.statSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false }); } catch { stat = undefined; }
		if (!stat) return sanitizeAntigravityRecord(undefined);
		const key = fileStatSignature(stat);
		if (cache?.key === key) return structuredClone(cache.record);
		let record: AntigravityRecord;
		try { record = sanitizeAntigravityRecord(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8"))); }
		catch { record = sanitizeAntigravityRecord(undefined); }
		cache = { key, record };
		return structuredClone(record);
	};
	return {
		read,
		update(patch) {
			const current = read();
			const next = sanitizeAntigravityRecord({ ...current, ...(typeof patch === "function" ? patch(current) : patch) });
			// Lesson turns save the model list each time: skip the write when nothing changed.
			if (JSON.stringify(next) === JSON.stringify(current)) return next;
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
			writeFileAtomicSync(file, `${JSON.stringify(next, null, "\t")}\n`);
			cache = undefined;
			return next;
		},
	};
}

export const ANTIGRAVITY_FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "antigravity.json");
export const antigravityStore = createAntigravityStore(ANTIGRAVITY_FILE);
