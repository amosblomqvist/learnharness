/**
 * The prompt-override STORE (settings-storage wave, 2026-09-19; P2
 * reconciliation same day): the override-file CRUD behind the core port —
 * list/read/write/delete under config.PROMPTS_OVERRIDE_DIR.
 *
 * The CANONICAL segment discovery + resolution (listSourceSegments,
 * effectivePromptSegments, allSegmentPaths) lives in the agent layer
 * (src/agent/prompt-segments.ts) — composition is an agent concern, and
 * the architecture law pins the layers apart (store may not import agent;
 * agent may not import store). Both sides share the pure path grammar
 * (src/core/prompt-segments.ts); the store's readOverride and the agent's
 * readPromptOverride read the SAME mirror layout.
 *
 * SEGMENTS: a prompt composes from the SHARED base
 * (src/agent/system-prompt.md), the shared/ fragments (composed by both
 * agents), plus every numeric-prefix *.md fragment in the agent's own
 * directory — see the agent module for the full rules.
 *
 * OVERRIDES: override files mirror the source layout under
 * config.PROMPTS_OVERRIDE_DIR — "system-prompt.md" at the root,
 * "shared/<file>" and "prober/<file>" (POSIX-relative paths, the same
 * keys as the settings record's agent.prompts switches). Legacy
 * "teacher/<file>" keys are read only by the one-time migration
 * (migrateTeacherOverridesToStyle).
 * File presence is NOT the override: the switch is (owner decision) — the
 * user keeps their file and flips back to the source default to compare.
 *
 * Path discipline: only .md under the override dir, no traversal (no "..",
 * absolute, or empty segments) — a hand-crafted path outside the mirror
 * layout is rejected (null / no-op), never written.
 */

import fs from "node:fs";
import path from "node:path";
import { PROMPTS_OVERRIDE_DIR } from "../../config.ts";
import { personalInstructionsPath } from "../agent/prompt-segments.ts";
import { isValidSegmentPath } from "../core/prompt-segments.ts";
import type { PromptOverrideStore } from "../core/ports.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

/** Absolute path for an override file (unchecked — validate first). */
function overrideFileFor(segmentPath: string): string {
	return path.join(PROMPTS_OVERRIDE_DIR, ...segmentPath.split("/"));
}

/** The store adapter (core/ports.ts). */
export const promptOverrides: PromptOverrideStore = {
	listOverrides(): string[] {
		const out: string[] = [];
		const walk = (dir: string, prefix: string) => {
			let entries: fs.Dirent[];
			try {
				entries = fs.readdirSync(dir, { withFileTypes: true });
			} catch {
				return; // no dir yet = no overrides
			}
			for (const entry of entries) {
				const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
				if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
				else if (entry.isFile() && entry.name.endsWith(".md") && isValidSegmentPath(rel)) out.push(rel);
			}
		};
		walk(PROMPTS_OVERRIDE_DIR, "");
		return out.sort();
	},

	readOverride(segmentPath: string): string | null {
		if (!isValidSegmentPath(segmentPath)) return null;
		try {
			return fs.readFileSync(overrideFileFor(segmentPath), "utf-8");
		} catch {
			return null;
		}
	},

	writeOverride(segmentPath: string, text: string): void {
		if (!isValidSegmentPath(segmentPath)) return;
		const file = overrideFileFor(segmentPath);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		writeFileAtomicSync(file, text, { allowInPlaceFallback: true });
	},

	deleteOverride(segmentPath: string): void {
		if (!isValidSegmentPath(segmentPath)) return;
		try {
			fs.unlinkSync(overrideFileFor(segmentPath));
		} catch {
			// absent already = done
		}
		removeLeftoverTemps(overrideFileFor(segmentPath));
	},
};

export function readPersonalInstructionsFile(): string {
	try {
		return fs.readFileSync(personalInstructionsPath(), "utf-8");
	} catch {
		return "";
	}
}

export function writePersonalInstructionsFile(text: string): string {
	const target = personalInstructionsPath();
	if (text.trim() === "") {
		fs.rmSync(target, { force: true });
		removeLeftoverTemps(target);
		return "";
	}
	fs.mkdirSync(PROMPTS_OVERRIDE_DIR, { recursive: true });
	writeFileAtomicSync(target, text, { allowInPlaceFallback: true });
	return text;
}
