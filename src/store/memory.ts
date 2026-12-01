import fs from "node:fs";
import { MEMORY_DIR, MEMORY_FILE, MEMORY_USAGE_FILE } from "../../config.ts";
import { emptyMemory, parseMemory, type MemoryUsageEntry } from "../core/memory.ts";
import type { MemoryStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/**
 * Personal memory on disk: data/memory/memory.json (replace-whole, atomic)
 * and data/memory/usage.jsonl (append-only). A missing file reads as an
 * empty memory; an invalid or newer file THROWS so no write can replace
 * what this build does not understand.
 */
export const memoryStore: MemoryStore = {
	read() {
		let raw: string;
		try {
			raw = fs.readFileSync(/* turbopackIgnore: true */ MEMORY_FILE, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyMemory(new Date().toISOString());
			throw error;
		}
		return parseMemory(JSON.parse(raw));
	},
	write(state) {
		const valid = parseMemory(state);
		fs.mkdirSync(/* turbopackIgnore: true */ MEMORY_DIR, { recursive: true });
		writeFileAtomicSync(MEMORY_FILE, JSON.stringify(valid, null, "\t") + "\n");
		emit("memory-changed", {});
	},
	appendUsage(entry) {
		fs.mkdirSync(/* turbopackIgnore: true */ MEMORY_DIR, { recursive: true });
		fs.appendFileSync(/* turbopackIgnore: true */ MEMORY_USAGE_FILE, JSON.stringify(entry) + "\n");
	},
	readUsage() {
		let raw: string;
		try {
			raw = fs.readFileSync(/* turbopackIgnore: true */ MEMORY_USAGE_FILE, "utf8");
		} catch {
			return [];
		}
		const entries: MemoryUsageEntry[] = [];
		for (const line of raw.split("\n")) {
			if (!line.trim()) continue;
			try {
				const entry = JSON.parse(line) as MemoryUsageEntry;
				if (entry && typeof entry.model === "string" && Array.isArray(entry.steps)) entries.push(entry);
			} catch {
				// A torn or hand-edited line costs one run's accounting, never the log.
			}
		}
		return entries;
	},
};
