/**
 * Teaching-style file grammar (pure, zero fs). A style file is
 *
 *   ---
 *   name: <text>
 *   description: <text>
 *   icon: <one of TEACHING_STYLE_ICONS>
 *   base: true            (optional; "true" or "false")
 *   ---
 *   <optional markdown body>
 *
 * Frontmatter lines are `key: value`, split at the first colon; the value is
 * trimmed and taken literally (no quoting, no multi-line values). Unknown or
 * duplicate keys, a missing/empty name or description, and an unknown icon
 * are errors. Built-in styles (src/agent/prompts/styles/<id>/style.md) and
 * user styles share this format.
 */

export const TEACHING_STYLE_ICONS = [
	"BookOpen",
	"Brain",
	"Calculator",
	"Code",
	"FlaskConical",
	"GraduationCap",
	"Lightbulb",
	"Network",
	"Puzzle",
	"Target",
] as const;

export type TeachingStyleIcon = (typeof TEACHING_STYLE_ICONS)[number];

export interface TeachingStyleMeta {
	id: string;
	name: string;
	description: string;
	icon: TeachingStyleIcon;
}

/** A style with its composed prompt body. */
export interface ResolvedTeachingStyle extends TeachingStyleMeta {
	body: string;
}

/** One parsed style file: metadata, the base switch, and the trimmed body. */
export interface TeachingStyleFile {
	name: string;
	description: string;
	icon: TeachingStyleIcon;
	/** True: the shared base (system-prompt.md) composes before the body. */
	base: boolean;
	body: string;
}

export class TeachingStyleParseError extends Error {
	override name = "TeachingStyleParseError";
}

export const DEFAULT_STYLE_ID = "socratic";
export const IMPORTED_TEACHER_STYLE_ID = "user-imported-teacher";

export const STYLE_NAME_MAX_LENGTH = 100;
export const STYLE_DESCRIPTION_MAX_LENGTH = 1000;
export const STYLE_BODY_MAX_BYTES = 64 * 1024;
export const PERSONAL_INSTRUCTIONS_MAX_BYTES = 32 * 1024;

export const USER_STYLE_ID_RE = /^user-[a-z0-9][a-z0-9-]{3,63}$/;

export function isValidUserStyleId(id: string): boolean {
	return USER_STYLE_ID_RE.test(id);
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
	return utf8Encoder.encode(text).length;
}

function isStyleIcon(value: string): value is TeachingStyleIcon {
	return (TEACHING_STYLE_ICONS as readonly string[]).includes(value);
}

const KEYS = new Set(["name", "description", "icon", "base"]);

/** Parse a style file. Throws TeachingStyleParseError on any grammar violation. */
export function parseTeachingStyleFile(text: string): TeachingStyleFile {
	const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	const lines = cleaned.replace(/\r\n/g, "\n").split("\n");
	if (lines[0]?.trimEnd() !== "---") throw new TeachingStyleParseError("style file must start with a --- frontmatter line");
	const close = lines.findIndex((line, i) => i >= 1 && line.trimEnd() === "---");
	if (close === -1) throw new TeachingStyleParseError("frontmatter is not closed with a --- line");
	const fields = new Map<string, string>();
	for (const line of lines.slice(1, close)) {
		if (line.trim() === "") continue;
		const colon = line.indexOf(":");
		if (colon === -1) throw new TeachingStyleParseError(`frontmatter line is not "key: value": ${line}`);
		const key = line.slice(0, colon).trim();
		if (!KEYS.has(key)) throw new TeachingStyleParseError(`unknown frontmatter key: ${key}`);
		if (fields.has(key)) throw new TeachingStyleParseError(`duplicate frontmatter key: ${key}`);
		fields.set(key, line.slice(colon + 1).trim());
	}
	const name = fields.get("name");
	if (!name) throw new TeachingStyleParseError("frontmatter needs a non-empty name");
	const description = fields.get("description");
	if (!description) throw new TeachingStyleParseError("frontmatter needs a non-empty description");
	const icon = fields.get("icon");
	if (icon === undefined || !isStyleIcon(icon)) {
		throw new TeachingStyleParseError(`icon must be one of ${TEACHING_STYLE_ICONS.join(", ")}`);
	}
	const baseValue = fields.get("base");
	if (baseValue !== undefined && baseValue !== "true" && baseValue !== "false") {
		throw new TeachingStyleParseError(`base must be true or false, got: ${baseValue}`);
	}
	return {
		name,
		description,
		icon,
		base: baseValue === "true",
		body: lines.slice(close + 1).join("\n").trim(),
	};
}

/** Serialize a TeachingStyleFile back to frontmatter + markdown body. */
export function formatTeachingStyleFile(file: TeachingStyleFile): string {
	const header = [
		"---",
		`name: ${file.name.trim()}`,
		`description: ${file.description.trim()}`,
		`icon: ${file.icon}`,
		`base: ${file.base ? "true" : "false"}`,
		"---",
	].join("\n");
	const body = file.body.trim();
	return body ? `${header}\n\n${body}\n` : `${header}\n`;
}

export type TeachingStyleValidationResult =
	| { ok: true; file: TeachingStyleFile }
	| { ok: false; error: string };

/** Validate a style payload from POST /api/styles or PUT /api/styles/[id]. */
export function validateTeachingStyleInput(raw: unknown): TeachingStyleValidationResult {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "body must be a JSON object" };
	}
	const record = raw as Record<string, unknown>;
	if (typeof record.name !== "string") {
		return { ok: false, error: "name must be a non-empty string" };
	}
	const name = record.name.trim();
	if (!name || name.length > STYLE_NAME_MAX_LENGTH) {
		return { ok: false, error: `name must contain 1 to ${STYLE_NAME_MAX_LENGTH} characters` };
	}
	if (/[\r\n]/.test(name)) {
		return { ok: false, error: "name must be a single line" };
	}

	if (typeof record.description !== "string") {
		return { ok: false, error: "description must be a non-empty string" };
	}
	const description = record.description.trim();
	if (!description || description.length > STYLE_DESCRIPTION_MAX_LENGTH) {
		return { ok: false, error: `description must contain 1 to ${STYLE_DESCRIPTION_MAX_LENGTH} characters` };
	}
	if (/[\r\n]/.test(description)) {
		return { ok: false, error: "description must be a single line" };
	}

	if (typeof record.icon !== "string" || !isStyleIcon(record.icon)) {
		return { ok: false, error: `icon must be one of ${TEACHING_STYLE_ICONS.join(", ")}` };
	}

	if (record.base !== undefined && typeof record.base !== "boolean") {
		return { ok: false, error: "base must be a boolean" };
	}

	if (typeof record.body !== "string") {
		return { ok: false, error: "body must be a string" };
	}
	const body = record.body.trim();
	if (utf8ByteLength(body) > STYLE_BODY_MAX_BYTES) {
		return { ok: false, error: `body must not exceed ${STYLE_BODY_MAX_BYTES} bytes` };
	}

	return {
		ok: true,
		file: {
			name,
			description,
			icon: record.icon,
			base: record.base ?? false,
			body,
		},
	};
}

/** Build an "Imported" user style when any legacy teacher pedagogy
 *  fragment (matching the Socratic style directory) has an enabled override;
 *  returns null if none are enabled. */
export function buildImportedStyleFromTeacherOverrides(params: {
	socraticFragments: ReadonlyArray<{ file: string; text: string }>;
	switches: Record<string, boolean>;
	readOverride: (segmentPath: string) => string | null;
}): TeachingStyleFile | null {
	let hasAnyOverride = false;
	const parts: string[] = [];

	for (const { file, text: socraticText } of params.socraticFragments) {
		const segmentPath = `teacher/${file}`;
		const override = params.switches[segmentPath] === true ? params.readOverride(segmentPath) : null;
		if (override !== null) {
			hasAnyOverride = true;
		}
		const text = (override ?? socraticText).trim();
		if (text) parts.push(text);
	}

	if (!hasAnyOverride) return null;

	return {
		name: "Imported",
		description: "Your previous teacher prompt edits, converted to a style.",
		icon: "Lightbulb",
		base: true,
		body: parts.join("\n\n---\n\n"),
	};
}
