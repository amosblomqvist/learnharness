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

/** THE MODEL CR-HYGIENE PASS (2026-12-02 — the GLM padding wobble):
 * some tool-call arguments arrive with carriage-return padding sprinkled
 * between tokens — as the literal two-char "\r" sequence and, decoded
 * from the model's JSON \r escapes, as REAL CR control characters
 * (U+000D), sometimes both in one call. CommonMark renders a bare CR as
 * a line ending, so quiz option labels broke before every ":,;" while
 * the question field healed. Repair is text-level, deliberately narrow:
 *  - a literal "\r" pair is junk only when neither a backslash precedes
 *    it (a LaTeX row break's second backslash followed by an r-initial
 *    cell, `$…\begin{pmatrix}p&q\\r&s…$`) nor a letter follows it
 *    ("\right", "\rho" keep their slash);
 *  - a bare CR is junk only when no letter follows — CR + letters is the
 *    display-math recovery marker for a CR-split command ("\right"
 *    arriving as CR+"ight") — and CRLF survives as a legitimate break;
 *  - math over-escape is deliberately NOT touched here: doubled
 *    backslashes belong to math-delims' healOverescapedCommands at the
 *    presentation layer, which fully recovers doubled and quadrupled
 *    forms; halving at this seam corrupted heavier shapes into
 *    intermediates the presentation repair cannot recognize.
 * Observed on zai-coding-cn/glm-5.3-flash (the GLM tool-argument lineage
 * here dates to the 2026-10-04 incident); provider-agnostic repair.
 * Prose outside these rules keeps every byte. Well-formed strings pass
 * through unchanged, so unchanged input still returns the same
 * reference. */
function sanitizeModelText(text: string): string {
	let out = text.replace(/(?<!\\)\\r(?![A-Za-z])/g, "");
	out = out.replace(/\r(?![A-Za-z]|\n)/g, "");
	return out;
}

/** Deep CR hygiene over strings, arrays, and plain objects — quiz
 *  options are an array of {label, value} records, and a top-level-only
 *  pass never saw the labels. Identity is preserved whenever nothing
 *  changed. */
function sanitizeModelStrings(value: unknown): { value: unknown; changed: boolean } {
	if (typeof value === "string") {
		const fixed = sanitizeModelText(value);
		return { value: fixed, changed: fixed !== value };
	}
	if (Array.isArray(value)) {
		let arr: unknown[] | null = null;
		value.forEach((item, i) => {
			const r = sanitizeModelStrings(item);
			if (r.changed) {
				arr ??= [...value];
				arr[i] = r.value;
			}
		});
		return arr ? { value: arr, changed: true } : { value, changed: false };
	}
	if (typeof value === "object" && value !== null) {
		let out: Record<string, unknown> | null = null;
		for (const [k, v] of Object.entries(value)) {
			const r = sanitizeModelStrings(v);
			if (r.changed) {
				out ??= { ...(value as Record<string, unknown>) };
				out[k] = r.value;
			}
		}
		return out ? { value: out, changed: true } : { value, changed: false };
	}
	return { value, changed: false };
}

export function healEncodedArguments(
	args: unknown,
	schema: { properties?: Record<string, PropSchema> },
): unknown {
	if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
	const properties = schema.properties;
	if (!properties) return args;
	let healed: Record<string, unknown> | null = null;
	for (const [key, prop] of Object.entries(properties)) {
		const raw = (args as Record<string, unknown>)[key];
		const clean = sanitizeModelStrings(raw);
		if (clean.changed) {
			healed ??= { ...(args as Record<string, unknown>) };
			healed[key] = clean.value;
		}
		if (typeof raw !== "string") continue;
		const parsed = tryParse(raw);
		let fixed: unknown;
		const literals = literalsOf(prop);
		if (literals.length > 0) {
			if (literals.includes(raw)) continue; // already a valid member
			if (literals.includes(parsed)) fixed = parsed;
		}
		// The literal branch does not cover null (Type.Null carries no
		// const) — a union of literals ∪ null must also accept "null".
		if (fixed === undefined && acceptsNull(prop) && parsed === null) fixed = null;
		if (fixed === undefined && prop.type === "boolean" && typeof parsed === "boolean") {
			fixed = parsed;
		}
		if (
			fixed === undefined &&
			(prop.type === "number" || prop.type === "integer") &&
			typeof parsed === "number"
		) {
			fixed = parsed;
		}
		if (fixed === undefined && prop.type === "array" && Array.isArray(parsed)) fixed = parsed;
		if (fixed !== undefined) {
			healed ??= { ...(args as Record<string, unknown>) };
			healed[key] = fixed;
		}
	}
	return healed ?? args;
}
