import * as fs from "node:fs";
import * as path from "node:path";
import { FIELD_LIST_FILE, FIELD_TAGS_FILE } from "../../config.ts";
import type { FieldTaxonomy } from "../core/fields.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** proposition id → field path. Absent file = nothing tagged yet. */
export function readFieldTags(file = FIELD_TAGS_FILE): Record<string, string[]> {
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { version?: number; tags?: unknown };
		if (!parsed || typeof parsed.tags !== "object" || parsed.tags === null) return {};
		const out: Record<string, string[]> = {};
		for (const [id, path] of Object.entries(parsed.tags as Record<string, unknown>)) {
			if (Array.isArray(path) && path.length > 0 && path.every((p) => typeof p === "string")) out[id] = path as string[];
		}
		return out;
	} catch {
		return {};
	}
}

export function writeFieldTags(tags: Record<string, string[]>, file = FIELD_TAGS_FILE): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify({ version: 1, tags }, null, "\t")}\n`);
}

/** The learner's edited list, or null when they have not edited it. */
export function readFieldListOverride(file = FIELD_LIST_FILE): FieldTaxonomy | null {
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as FieldTaxonomy;
		return Array.isArray(parsed?.tree) ? parsed : null;
	} catch {
		return null;
	}
}

export function writeFieldListOverride(taxonomy: FieldTaxonomy | null, file = FIELD_LIST_FILE): void {
	if (taxonomy === null) {
		fs.rmSync(file, { force: true });
		return;
	}
	writeFileAtomicSync(file, `${JSON.stringify(taxonomy, null, "\t")}\n`);
}
