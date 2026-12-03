import * as fs from "node:fs";
import * as path from "node:path";
import { FIELD_LIST_FILE, FIELD_TAGS_FILE } from "../../config.ts";
import type { FieldTaxonomy } from "../core/fields.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

// proposition id → field path
export function readFieldTags(): Record<string, string[]> {
	try {
		const parsed = JSON.parse(fs.readFileSync(FIELD_TAGS_FILE, "utf8")) as { version?: number; tags?: unknown };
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

export function writeFieldTags(tags: Record<string, string[]>): void {
	fs.mkdirSync(path.dirname(FIELD_TAGS_FILE), { recursive: true });
	writeFileAtomicSync(FIELD_TAGS_FILE, `${JSON.stringify({ version: 1, tags }, null, "\t")}\n`);
}

export function readFieldListOverride(): FieldTaxonomy | null {
	try {
		const parsed = JSON.parse(fs.readFileSync(FIELD_LIST_FILE, "utf8")) as FieldTaxonomy;
		return Array.isArray(parsed?.tree) ? parsed : null;
	} catch {
		return null;
	}
}

export function writeFieldListOverride(taxonomy: FieldTaxonomy | null): void {
	if (taxonomy === null) {
		fs.rmSync(FIELD_LIST_FILE, { force: true });
		return;
	}
	writeFileAtomicSync(FIELD_LIST_FILE, `${JSON.stringify(taxonomy, null, "\t")}\n`);
}
