/**
 * Built-in teaching styles: src/agent/prompts/styles/<id>/style.md (grammar in
 * src/core/teaching-styles.ts) plus optional numeric fragments in the same
 * directory. A style's body composes as
 *
 *   [effective system-prompt.md, when base: true] → style.md body → fragments
 *
 * each trimmed, empties dropped, joined with the segment separator. Style
 * fragments are source-only (not override-able); the base honors its
 * system-prompt.md override switch.
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import {
	DEFAULT_STYLE_ID,
	parseTeachingStyleFile,
	type ResolvedTeachingStyle,
	type TeachingStyleFile,
	type TeachingStyleMeta,
} from "../core/teaching-styles.ts";
import { effectiveBaseText, sourceFragmentTexts } from "./prompt-segments.ts";

const STYLES_DIR = path.join(PATHS.root, "src", "agent", "prompts", "styles");

export { DEFAULT_STYLE_ID };

/** Built-in style ids in display order, default first. */
export const BUILTIN_STYLE_IDS = ["socratic", "guided-lesson", "worked-examples"] as const;

export type BuiltinStyleId = (typeof BUILTIN_STYLE_IDS)[number];

export function isBuiltinStyleId(id: string): id is BuiltinStyleId {
	return (BUILTIN_STYLE_IDS as readonly string[]).includes(id);
}

function readBuiltinStyleFile(id: BuiltinStyleId): TeachingStyleFile {
	return parseTeachingStyleFile(fs.readFileSync(path.join(STYLES_DIR, id, "style.md"), "utf-8"));
}

/** Compose a style's prompt body from its parsed file, extra fragment texts
 *  (built-ins: the style directory's fragments; user styles: none), and the
 *  prompt override switches (for the base). */
export function composeStyleBody(
	file: Pick<TeachingStyleFile, "base" | "body">,
	switches: Record<string, boolean>,
	fragments: readonly string[] = [],
): string {
	return [file.base ? effectiveBaseText(switches) : "", file.body, ...fragments]
		.map((t) => t.trim())
		.filter(Boolean)
		.join("\n\n---\n\n");
}

/** Metadata of every built-in style, in BUILTIN_STYLE_IDS order. */
export function listBuiltinStyles(): TeachingStyleMeta[] {
	return BUILTIN_STYLE_IDS.map((id) => {
		const { name, description, icon } = readBuiltinStyleFile(id);
		return { id, name, description, icon };
	});
}

/** A built-in style with its composed body; null for an unknown id. */
export function resolveBuiltinStyle(id: string, switches: Record<string, boolean> = {}): ResolvedTeachingStyle | null {
	if (!isBuiltinStyleId(id)) return null;
	const file = readBuiltinStyleFile(id);
	return {
		id,
		name: file.name,
		description: file.description,
		icon: file.icon,
		body: composeStyleBody(file, switches, sourceFragmentTexts(`styles/${id}`)),
	};
}

/** Built-in style source detail (for GET /api/styles/[id] / duplicate):
 *  body is style.md body + fragments without the base system-prompt text. */
export function readBuiltinStyleSource(id: string): (TeachingStyleMeta & { base: boolean; body: string }) | null {
	if (!isBuiltinStyleId(id)) return null;
	const file = readBuiltinStyleFile(id);
	return {
		id,
		name: file.name,
		description: file.description,
		icon: file.icon,
		base: file.base,
		body: composeStyleBody({ base: false, body: file.body }, {}, sourceFragmentTexts(`styles/${id}`)),
	};
}
