/**
 * THE WEAK-MODEL ARGUMENT HEAL — the pure core (owner, 2026-10-09 —
 * generalize the 2026-10-04 practice heal; see agent/tools/heal.ts for
 * the registry-wide wiring story). Lives in core because BOTH seams need
 * it (the tool-parts law: display parses mirror boundary coercion or a
 * healed-at-boundary call whose record keeps the RAW arguments renders
 * as an invisible pending quiz):
 *
 *   - the agent boundary: pi's prepareArguments seam, BEFORE TypeBox
 *     validation (withArgumentHeal / healToolRecord);
 *   - the display parse: tool-parts' parseQuizInput, before
 *     boundaryParse — the persisted record keeps raw arguments, so the
 *     same wobble heals on read.
 *
 * Born of the GLM incident (owner, 2026-10-04): 19 consecutive rejected
 * `problem` calls, every one carrying `"mode": "\"recall\""` — a
 * JSON-string-encoded enum — while TypeBox's error text `must be equal
 * to constant` never named the expected values, so the model re-emitted
 * the identical payload each time; the 2026-10-09 whitehead session ran
 * the same loop on quiz `type` for ten turns. A STRING value where the
 * schema expects a literal union / boolean / null / number / array is
 * JSON.parse-d and kept when the parsed value satisfies the expectation.
 * Well-formed args pass through UNTOUCHED (same reference); unhealable
 * values stay for validation to reject honestly.
 */

import { knownTexCommand, readContentSpans } from "./content-reader.ts";

/** Code-bearing argument fields whose literal `\r` is deliberate content
 * (regexes, JS/CSS escapes, paths, SQL, plugin payloads), never weak-model
 * padding. The CR pass skips these keys and their subtrees; the other
 * argument heals still apply to schema-expected scalars/arrays. */
const CR_HYGIENE_SKIP_KEYS: Record<string, true> = {
	html: true, probe: true, pattern: true, glob: true, path: true, url: true,
	sql: true, image: true, payload: true, code: true, source: true, script: true,
};


/** One property schema of a TypeBox object (the shapes this fork emits:
 * literal unions carry anyOf[{const}], scalars carry type). */
type PropSchema = {
	type?: string;
	const?: unknown;
	anyOf?: PropSchema[];
};

/** The literal values a property accepts ([] when it is not a literal
 *  union / bare literal). */
function literalsOf(prop: PropSchema): unknown[] {
	if (prop.anyOf) return prop.anyOf.flatMap((m) => literalsOf(m));
	return "const" in prop ? [prop.const] : [];
}

/** Does the property accept null (Type.Null standalone or as a union
 *  member)? */
function acceptsNull(prop: PropSchema): boolean {
	if (prop.type === "null") return true;
	return (prop.anyOf ?? []).some((m) => m.type === "null");
}

/** JSON.parse that never throws (undefined for malformed input). */
function tryParse(raw: string): unknown {
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		return undefined;
	}
}

/** THE MODEL CR-HYGIENE PASS (the GLM padding wobble): weak models sprinkle
 * carriage-return padding inside tool-call argument strings in two encodings —
 * the literal two-character `\r` pair and real CR control characters
 * (U+000D, decoded from the model's JSON `\r` escapes), sometimes both in a
 * single call. CommonMark renders a bare CR as a line ending, so quiz option
 * labels break before every `:`, `,`, `;`. The pass is text-level and narrow:
 *  - a literal `\r` pair survives when a backslash precedes it — a LaTeX row
 *    break's second backslash followed by an r-initial cell,
 *    `$…\begin{pmatrix}p&q\\r&s…$` — or when the letters it abuts complete a
 *    known TeX command name (`\right`, `\rho`); padding abutting a variable
 *    (`\rh=σ`) still leaves the variable's letter behind;
 *  - a real CR survives only as CRLF, or inside a math span as the
 *    display-math recovery marker for a CR-split command: CR + letters
 *    naming a known command (`\right` arriving as CR + `ight`). Prose is
 *    not math recovery: a bare CR before an ordinary word is padding;
 *  - math over-escape is deliberately NOT touched here: doubled backslashes
 *    belong to math-delims' healOverescapedCommands at the presentation
 *    layer, which fully recovers doubled and quadrupled forms.
 * Well-formed strings keep every byte, so unchanged input still returns the
 * same object reference. */
function sanitizeProseText(text: string, inMath: boolean): string {
	let out = text.replace(/(?<!\\)\\r([A-Za-z]*)/g, (match: string, suffix: string) =>
		suffix && knownTexCommand("r" + suffix) ? match : suffix,
	);
	out = out.replace(/\r([A-Za-z]*)/g, (match: string, suffix: string, offset: number) =>
		out[offset + 1] === "\n" || (inMath && suffix && knownTexCommand("r" + suffix)) ? match : suffix,
	);
	return out;
}

function sanitizeModelText(text: string): string {
	if (!text.includes("\r") && !text.includes("\\r")) return text;
	// Code spans and fenced blocks are content, not prose padding: keep
	// their bytes intact and sanitize only the prose/math spans around them.
	return readContentSpans(text)
		.map(span => span.kind === "code"
			? span.raw
			: sanitizeProseText(span.raw, span.kind === "math"))
		.join("");
}

/** Deep CR hygiene over strings, arrays, and plain objects — quiz options
 * are an array of `{label, value}` records, and a top-level-only pass never
 * saw the labels. Code-bearing keys skip the pass; identity is preserved
 * whenever nothing changed. */
function sanitizeModelStrings(value: unknown, skip = false): { value: unknown; changed: boolean } {
	if (skip) return { value, changed: false };
	if (typeof value === "string") {
		const fixed = sanitizeModelText(value);
		return { value: fixed, changed: fixed !== value };
	}
	if (Array.isArray(value)) {
		let arr: unknown[] | null = null;
		value.forEach((item, i) => {
			const clean = sanitizeModelStrings(item);
			if (clean.changed) {
				arr ??= [...value];
				arr[i] = clean.value;
			}
		});
		return arr ? { value: arr, changed: true } : { value, changed: false };
	}
	if (typeof value === "object" && value !== null) {
		let out: Record<string, unknown> | null = null;
		for (const [key, item] of Object.entries(value)) {
			const clean = sanitizeModelStrings(item, CR_HYGIENE_SKIP_KEYS[key] === true);
			if (clean.changed) {
				out ??= { ...(value as Record<string, unknown>) };
				out[key] = clean.value;
			}
		}
		return out ? { value: out, changed: true } : { value, changed: false };
	}
	return { value, changed: false };
}

/** The schema-expected value a JSON.parse result satisfies, or undefined
 * when it is not a member/scalar/array shape the heal may substitute. */
function expectedValue(prop: PropSchema, parsed: unknown): unknown {
	const literals = literalsOf(prop);
	if (literals.length > 0 && literals.includes(parsed)) return parsed;
	// The literal branch does not cover null (Type.Null carries no
	// const) — a union of literals ∪ null must also accept "null".
	if (acceptsNull(prop) && parsed === null) return null;
	if (prop.type === "boolean" && typeof parsed === "boolean") return parsed;
	if (
		(prop.type === "number" || prop.type === "integer") &&
		typeof parsed === "number"
	) return parsed;
	if (prop.type === "array" && Array.isArray(parsed)) return parsed;
	return undefined;
}

export function healEncodedArguments(
	args: unknown,
	schema: { properties?: Record<string, PropSchema> },
): unknown {
	if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
	const properties = schema.properties;
	if (!properties) return args;
	const record = args as Record<string, unknown>;
	let healed: Record<string, unknown> | null = null;
	const set = (key: string, value: unknown) => {
		healed ??= { ...record };
		healed[key] = value;
	};
	for (const [key, prop] of Object.entries(properties)) {
		const raw = record[key];
		const skipCr = CR_HYGIENE_SKIP_KEYS[key] === true;
		if (typeof raw === "string") {
			if (literalsOf(prop).includes(raw)) continue; // already a valid member
			// Parse BEFORE any text sanitizing: a JSON-encoded value's CR
			// escapes are decoded by JSON.parse into real CR/CRLF content,
			// then the parsed result is deep-sanitized (CRLF survives, padding
			// leaves) exactly like the array/object boundary shape.
			const parsedRaw = tryParse(raw);
			const fixedRaw = expectedValue(prop, parsedRaw);
			if (fixedRaw !== undefined) {
				set(key, sanitizeModelStrings(fixedRaw, skipCr).value);
				continue;
			}
			const clean = sanitizeModelStrings(raw, skipCr);
			if (clean.changed) {
				// Padding may also wrap a JSON-encoded schema value (quoted
				// enum, stringified array) that only parses after cleanup.
				const parsedClean = tryParse(typeof clean.value === "string" ? clean.value : raw);
				const fixedClean = expectedValue(prop, parsedClean);
				set(key, fixedClean !== undefined
					? sanitizeModelStrings(fixedClean, skipCr).value
					: clean.value);
			}
			continue;
		}
		const clean = sanitizeModelStrings(raw, skipCr);
		if (clean.changed) set(key, clean.value);
	}
	return healed ?? args;
}
