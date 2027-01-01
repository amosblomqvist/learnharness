/**
 * Server-side persistence for the graph render settings (the settings-panel
 * controls): graph/render-settings.json under the data root — not a ledger.
 *
 * Both reads and writes use the sanitizer in src/core/render-settings.ts,
 * which preserves valid values for sliders whose bounds are UI-only.
 */

import fs from "node:fs";
import path from "node:path";
import { getRenderSettingsFile } from "../../config.ts";
import { DEFAULT_RENDER_SETTINGS, sanitizeRenderSettings, type GraphRenderSettings } from "../core/render-settings.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** The persisted settings, or null when no file exists yet (first boot). */
export function readRenderSettings(): GraphRenderSettings | null {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	let raw: string;
	try {
		raw = fs.readFileSync(getRenderSettingsFile(), "utf-8");
	} catch {
		return null; // never booted / unreadable → caller uses defaults
	}
	try {
		return sanitizeRenderSettings(JSON.parse(raw));
	} catch {
		return null; // corrupt → defaults, never crash the view
	}
}

/** Persist settings (sanitized). Returns what was written. */
export function writeRenderSettings(raw: unknown): GraphRenderSettings {
	const settings = sanitizeRenderSettings(raw);
	const file = getRenderSettingsFile();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	writeFileAtomicSync(file, JSON.stringify(settings, null, "\t"), { allowInPlaceFallback: true });
	return settings;
}

export { DEFAULT_RENDER_SETTINGS };
