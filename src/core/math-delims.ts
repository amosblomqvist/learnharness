/** Shared Markdown/TeX boundaries for legacy delimiter compatibility and
 * display-only tool-content recovery. Source arguments are never rewritten. */
import {
	canParseTex, knownTexCommand, mapMathContent, numericPercentEscape, outsideTexComments,
	readContentSpans, recoverDocumentLayout, texRanges,
} from "./content-reader.ts";

const escaped = (text: string, i: number) => {
	let n = 0; while (i > 0 && text[--i] === "\\") n++;
	return n % 2 === 1;
};

/** Preserve the legacy list-continuation policy: indented display math
 * degrades to inline rather than disrupting list structure. Literal code
 * indentation is already protected by the shared reader. */
function indented(text: string, i: number): boolean {
	const prefix = text.slice(text.lastIndexOf("\n", i - 1) + 1, i);
	return prefix.length > 0 && /^[ \t]+$/.test(prefix);
}
function blockPosition(text: string, i: number): boolean {
	return /^[ \t]*$/.test(text.slice(text.lastIndexOf("\n", i - 1) + 1, i));
}

/** micromark closes native single-dollar spans at escaped dollars too.
 * Replace an intended literal dollar with equivalent dollar-free TeX before
 * tokenization. Code, prose, unbalanced spans and display dollars stay raw. */
function replaceEscapedDollars(content: string): string {
	let out = "";
	for (let i = 0; i < content.length; i++) {
		if (content[i] === "\\" && content[i + 1] === "$" && !escaped(content, i)) {
			out += "\\text{\\textdollar}"; i++;
		} else out += content[i];
	}
	return out;
}

/** Read old \(...\)/\[...\] syntax without touching literal content or
 * reparsing native math as Markdown. Dollar authoring remains native. */
export function transformMathDelimiters(markdown: string): string {
	let offset = 0;
	return readContentSpans(markdown).map(span => {
		const start = offset; offset += span.raw.length;
		if (span.kind !== "math") return span.raw;
		if (span.open === "$") return "$" + replaceEscapedDollars(span.body) + span.close;
		if (span.open !== "\\(" && span.open !== "\\[") return span.raw;
		const body = span.body.trim();
		if (!body) return span.raw;
		if (span.open === "\\(") return `$$${body}$$`;
		if (indented(markdown, start)) return `$$${body.replace(/\s*\n\s*/g, " ")}$$`;
		const before = blockPosition(markdown, start) ? "" : "\n\n";
		const end = start + span.raw.length;
		const after = end === markdown.length || markdown[end] === "\n" ? "" : "\n\n";
		return `${before}$$\n${body}\n$$${after}`;
	}).join("");
}

const DEBRIS: Record<string, string> = {
	"\b": "\\b", "\t": "\\t", "\v": "\\v", "\f": "\\f", "\r": "\\r",
};

/** Recover JSON-swallowed command prefixes only in recognized math, never
 * in code or genuine TeX comments. Restore all debris in one pass. Physical
 * display newlines and CRLF remain source whitespace. Inline LF recovery is
 * limited to complete known n-command names. Under the approved typical-
 * model-authoring policy this includes newline+u→nu in inline math only;
 * already-correct commands are never decoded into whitespace. */
export function restoreMathEscapes(text: string): string {
	if (!/[\b\t\n\v\f\r]/.test(text)) return text;
	return mapMathContent(text, (body, display) => outsideTexComments(body, part => {
		const restored = part.replace(/[\b\t\v\f\r]/g, (char, offset: number) => {
			if (char === "\r" && part[offset + 1] === "\n") return char;
			const suffix = /^[A-Za-z]+/.exec(part.slice(offset + 1))?.[0];
			return suffix && knownTexCommand(DEBRIS[char]!.slice(1) + suffix) ? DEBRIS[char]! : char;
		});
		if (display) return restored;
		return restored.replace(/\n([A-Za-z]+)/g, (whole, suffix: string) =>
			knownTexCommand("n" + suffix) ? "\\n" + suffix : whole);
	}));
}

const commandSymbol = /[,;:!|{}%]/;
const UNIT_TEXT_COMMANDS = new Set([
	"text", "mathrm", "rm", "mathsf", "mathbf",
	"Omega", "mu", "circ", "degree",
]);

function isOverescapedControlSpace(
	inner: string,
	offset: number,
	runLength: number,
	allowBareInlineUnit: boolean,
): boolean {
	// A quantity followed by an equally encoded unit-like command is
	// evidence for a control space, not proof of the author's intent.
	if (!/[\d}\])][ \t]*$/.test(inner.slice(0, offset))) return false;
	const afterSpace = inner.slice(offset + runLength + 1);
	const follow = /^(\\+)([A-Za-z]+)/.exec(afterSpace);
	if (follow && follow[1]!.length === runLength) {
		return UNIT_TEXT_COMMANDS.has(follow[2]!) && knownTexCommand(follow[2]!);
	}
	// Bare unit symbols are less distinctive. Only infer them at the end of
	// an inline expression with independent evidence of the same escaping.
	return allowBareInlineUnit && /^[A-Za-z°Ωμ℃]{1,3}(?:\/[A-Za-z°Ωμ℃]{1,3})?(?:\^(?:\{[-+]?\d+\}|\d))?\s*$/.test(afterSpace);
}

/** Decode prefixes and row separators according to ORIGINAL TeX context.
 * A native pair is literal; an encoded pair supplies a factor, so an encoded
 * four-backslash row becomes TWO, never a command prefix. Unknown commands
 * without that structural evidence are left alone. */
function recoverCommandRuns(inner: string, display: boolean): string {
	const ranges = texRanges(inner);
	const inlineFactors = new Set<number>();
	if (!display) for (const m of inner.matchAll(/(\\+)([A-Za-z]+)/g)) {
		if (m[1]!.length % 2 !== 0 || m[2]!.length <= 1) continue;
		if (!ranges.some(r => m.index >= r.start && m.index < r.end) && knownTexCommand(m[2]!)) {
			inlineFactors.add(m[1]!.length);
		}
	}
	const recovered = inner.replace(/\\+/g, (run: string, offset: number) => {
		const contexts = ranges.filter(r => offset >= r.start && offset < r.end);
		if (contexts.some(r => r.kind === "row" || r.kind === "comment") || run.length % 2 !== 0) return run;
		const next = inner[offset + run.length] ?? "";
		const encoded = contexts.filter(r => r.kind === "encoded").at(-1);
		const word = /^[A-Za-z]+/.exec(inner.slice(offset + run.length))?.[0];
		if (encoded) {
			const factor = encoded.factor!;
			const rows = run.length % (2 * factor) === 0;
			const command = word
				? knownTexCommand(word)
				: next === " "
					? run.length === factor && isOverescapedControlSpace(inner, offset, run.length, false)
					: commandSymbol.test(next);
			if (run.length % factor === 0 && (rows || command)) return "\\".repeat(run.length / factor);
			return run;
		}
		if (next === "%") return numericPercentEscape(inner, offset + run.length) ? "\\" : run;
		if (word) return word.length > 1 && knownTexCommand(word) ? "\\" : run;
		if (next === " ") return isOverescapedControlSpace(inner, offset, run.length, inlineFactors.has(run.length)) ? "\\" : run;
		return next && commandSymbol.test(next) ? "\\" : run;
	});
	// Structural evidence is primary (parse success cannot prove row
	// preservation). As an additional guard, never turn parseable source into
	// a parse failure through partial command recovery.
	if (recovered !== inner && !canParseTex(recovered, display) && canParseTex(inner, display)) return inner;
	return recovered;
}

export function healOverescapedCommands(text: string): string {
	return text.includes("\\\\") ? mapMathContent(text, recoverCommandRuns) : text;
}

type EscapedDollar = { start: number; end: number };

function hasUnescapedDollar(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "$" && !escaped(text, i)) return true;
	}
	return false;
}

function balancedTexBraces(text: string): boolean {
	let depth = 0;
	for (let i = 0; i < text.length; i++) {
		if ((text[i] !== "{" && text[i] !== "}") || escaped(text, i)) continue;
		depth += text[i] === "{" ? 1 : -1;
		if (depth < 0) return false;
	}
	return depth === 0;
}

function hasKnownTexCommand(text: string): boolean {
	for (const match of text.matchAll(/\\([A-Za-z]+)/g)) {
		if (knownTexCommand(match[1]!)) return true;
	}
	return false;
}

type DollarPair = "accept" | "skip" | "reject";

function canParseDollarInner(inner: string): boolean {
	if (canParseTex(inner, false)) return true;
	// Doubled command prefixes (for example `\\begin`/`\\end`) are recovered
	// by the same command heal that runs after delimiter recovery.
	return inner.includes("\\\\") && canParseTex(recoverCommandRuns(inner, false), false);
}

function validDollarPairBody(inner: string): boolean {
	return !!inner && !/\r?\n[ \t]*\r?\n/.test(inner) && !hasUnescapedDollar(inner) &&
		balancedTexBraces(inner) && hasKnownTexCommand(inner) && canParseDollarInner(inner);
}

const MAX_DOLLAR_PARSE_WORK = 64_000;

function isInnerLiteralGap(prose: string, closer: EscapedDollar, next: EscapedDollar): boolean {
	const gap = prose.slice(closer.end, next.start);
	if (/^[+-]?(?:[A-Za-z]|[\d.,]+)$/.test(gap)) return true;
	const core = gap.replace(/^[\s.,;:!?，。；：！？、]+|[\s.,;:!?，。；：！？、]+$/g, "");
	if (!core || core === gap) return false;
	if (hasKnownTexCommand(core)) return true;
	return /^\\[A-Za-z]+$/.test(core) && knownTexCommand(core.slice(1));
}

const TEX_OPERATOR_COMMANDS: Record<string, true> = {
	cdot: true, times: true, div: true, pm: true, mp: true, to: true, rightarrow: true,
	leftarrow: true, leftrightarrow: true, Rightarrow: true, Leftarrow: true, Leftrightarrow: true,
	le: true, leq: true, ge: true, geq: true, ne: true, neq: true, approx: true, equiv: true,
	sim: true, simeq: true, cong: true, propto: true, in: true, notin: true, ni: true,
	cup: true, cap: true, subset: true, supset: true, subseteq: true, supseteq: true,
	land: true, lor: true, neg: true, oplus: true, otimes: true, setminus: true,
};

function endsWithTexOperator(prose: string, opener: EscapedDollar, closer: EscapedDollar): boolean {
	let i = closer.start - 1;
	while (i >= opener.end && /\s/.test(prose[i]!)) i--;
	if (i < opener.end) return false;
	const ch = prose[i]!;
	if ("+-=<>*/|,;:!?&~^_".includes(ch)) return true;
	if (!/[A-Za-z]/.test(ch)) return false;
	let start = i;
	while (start > opener.end && /[A-Za-z]/.test(prose[start - 1]!)) start--;
	return start > opener.end && prose[start - 1] === "\\" && TEX_OPERATOR_COMMANDS[prose.slice(start, i + 1)] === true;
}

function hasPriceAt(prose: string, index: number): boolean {
	let i = index;
	if (prose[i] === "+" || prose[i] === "-") i++;
	const ch = prose[i];
	return ch !== undefined && ch >= "0" && ch <= "9";
}

function startsLiteralAfter(prose: string, index: number): boolean {
	const ch = prose[index];
	return ch !== undefined && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") ||
		(ch >= "0" && ch <= "9") || ch === "\\");
}

type DollarBodyState = {
	length: number;
	blankLine: boolean;
	unescapedDollar: boolean;
	braceDepth: number;
	negativeBrace: boolean;
	knownCommand: boolean;
	slashes: number;
	inWord: boolean;
	word: string;
	lineState: number;
	structure: number;
};

function dollarBodyState(): DollarBodyState {
	return {
		length: 0, blankLine: false, unescapedDollar: false, braceDepth: 0, negativeBrace: false,
		knownCommand: false, slashes: 0, inWord: false, word: "", lineState: 0, structure: 0,
	};
}

function advanceDollarLineState(state: DollarBodyState, ch: string): void {
	switch (state.lineState) {
		case 0:
			if (ch === "\r") state.lineState = 1;
			else if (ch === "\n") state.lineState = 2;
			break;
		case 1:
			if (ch === "\n") state.lineState = 2;
			else if (ch === "\r") state.lineState = 1;
			else state.lineState = 0;
			break;
		case 2:
			if (ch === " " || ch === "\t") break;
			if (ch === "\r") state.lineState = 3;
			else if (ch === "\n") { state.blankLine = true; state.lineState = 2; }
			else state.lineState = 0;
			break;
		case 3:
			if (ch === "\n") { state.blankLine = true; state.lineState = 2; }
			else if (ch === "\r") state.lineState = 1;
			else state.lineState = 0;
			break;
	}
}

function appendDollarBody(state: DollarBodyState, text: string): void {
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		state.length++;
		if (ch === "\\") {
			if (state.inWord) {
				if (knownTexCommand(state.word)) state.knownCommand = true;
				state.inWord = false;
				state.word = "";
			}
			state.slashes++;
			state.structure++;
			advanceDollarLineState(state, ch);
			continue;
		}
		const hadSlash = state.slashes > 0;
		const escapedChar = state.slashes % 2 === 1;
		state.slashes = 0;
		const letter = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z");
		if (letter) {
			if (state.inWord) state.word += ch;
			else if (hadSlash) {
				state.inWord = true;
				state.word = ch;
			}
		} else if (state.inWord) {
			if (knownTexCommand(state.word)) state.knownCommand = true;
			state.inWord = false;
			state.word = "";
		}
		if (!(ch === " " || ch === "\t" || ch === "\r" || ch === "\n") && !(ch === "$" && escapedChar)) {
			state.structure++;
		}
		if (ch === "$" && !escapedChar) state.unescapedDollar = true;
		else if (!escapedChar && (ch === "{" || ch === "}" || ch === "(" || ch === ")" || ch === "[" || ch === "]")) {
			if (ch === "{") state.braceDepth++;
			else if (ch === "}") {
				state.braceDepth--;
				if (state.braceDepth < 0) state.negativeBrace = true;
			}
		}
		advanceDollarLineState(state, ch);
	}
}

function classifyEscapedDollarPair(
	prose: string,
	opener: EscapedDollar,
	closer: EscapedDollar,
	next: EscapedDollar | undefined,
	nextStartsPair: boolean,
	body: DollarBodyState,
	canParse: () => boolean,
	outerValid: () => boolean,
): DollarPair {
	if (body.length === 0 || body.blankLine || body.unescapedDollar) return "reject";
	const balanced = !body.negativeBrace && body.braceDepth === 0;
	const hasKnown = body.knownCommand || (body.inWord && knownTexCommand(body.word));
	if (!balanced) return hasKnown ? "skip" : "reject";
	if (!hasKnown) {
		// Keep a plausible opener alive for a digit-followed inner price when
		// the opener itself does not look like a literal `\$5` price.
		if (next && hasPriceAt(prose, closer.end) && !hasPriceAt(prose, opener.end)) return "skip";
		return "reject";
	}
	// A closer immediately followed by a number is a literal inner price when
	// the current body ends with an operator/relation or the next token is
	// also another price; this precedes the nextStartsPair guard so trailing
	// formula text cannot be swallowed.
	if (hasPriceAt(prose, closer.end) && next &&
		(hasPriceAt(prose, next.end) || endsWithTexOperator(prose, opener, closer))) return "skip";
	if (next && !nextStartsPair && hasPriceAt(prose, closer.end)) return "skip";
	if (!canParse()) return "skip";
	// Skip a valid closer as inner TeX content only when the next token can
	// close the same outer pair; never look past blank lines or into prose
	// literal dollars (`\$y` / `\$z\$`).
	if (next && !nextStartsPair && !(hasPriceAt(prose, next.end) || startsLiteralAfter(prose, next.end)) &&
		!/\r?\n[ \t]*\r?\n/.test(prose.slice(closer.end, next.start)) &&
		isInnerLiteralGap(prose, closer, next) && outerValid()) return "skip";
	return "accept";
}

/** Over-escaped inline math delimiters: a span authored as `\$…\$` is prose
 * to every span reader — escaped dollars are not openers — so its TeX renders
 * as raw text. Un-escape an inline `\$…\$` pair only when its content carries
 * a known TeX command; literal-dollar prose ("会员价 \$5 和 \$10") carries no
 * evidence and stays escaped. Inner escaped dollars stay TeX literals,
 * escaped display runs are not split, and code spans stay isolated by the
 * shared reader. Adjacent existing math spans (including legacy `\(...\)`
 * delimiters) are not merged into a dollar run. Presentation only: shape
 * parsing and saved identities keep source bytes. */
function healOverescapedDollarDelimiters(text: string): string {
	if (!text.includes("\\$")) return text;
	const heal = (prose: string, beforeDollar: boolean, afterDollar: boolean): string => {
		const tokens: EscapedDollar[] = [];
		for (let i = 1; i < prose.length; i++) {
			if (prose[i] === "$" && prose[i - 1] === "\\" && !escaped(prose, i - 1)) {
				tokens.push({ start: i - 1, end: i + 1 });
			}
		}
		if (tokens.length < 2) return prose;
		// Adjacent escaped dollars are an escaped display run (`\$\$`):
		// never pair across or partially rewrite them.
		const display = new Array<boolean>(tokens.length).fill(false);
		for (let i = 0; i < tokens.length;) {
			let runEnd = i + 1;
			while (runEnd < tokens.length && tokens[runEnd]!.start === tokens[runEnd - 1]!.end) runEnd++;
			if (runEnd - i > 1) for (let k = i; k < runEnd; k++) display[k] = true;
			i = runEnd;
		}
		const drop = new Set<number>();
		let opener = -1;
		let state = dollarBodyState();
		let scannedTo = 0;
		let failedParseVersion = -1;
		let parseWork = 0;
		let parseCalls = 0;
		const setOpener = (index: number) => {
			opener = index;
			state = dollarBodyState();
			scannedTo = tokens[index]!.end;
			failedParseVersion = -1;
			parseWork = 0;
			parseCalls = 0;
		};
		const reserveParse = (innerLength: number): boolean => {
			if (parseCalls > 0 && parseWork + innerLength > MAX_DOLLAR_PARSE_WORK) return false;
			parseCalls++;
			parseWork += innerLength;
			return true;
		};
		for (let i = 0; i < tokens.length; i++) {
			if (display[i]) { opener = -1; continue; }
			if (opener < 0) { setOpener(i); continue; }
			appendDollarBody(state, prose.slice(scannedTo, tokens[i]!.start));
			scannedTo = tokens[i]!.start;
			const nextIndex = i + 1;
			const next = tokens[nextIndex];
			const afterNext = tokens[nextIndex + 1];
			const nextStartsPair = !!next && !display[nextIndex] && !!afterNext && !display[nextIndex + 1] &&
				validDollarPairBody(prose.slice(next.end, afterNext.start));
			const canParse = () => {
				if (failedParseVersion === state.structure) return false;
				const innerLength = tokens[i]!.start - tokens[opener]!.end;
				if (!reserveParse(innerLength)) return false;
				if (canParseDollarInner(prose.slice(tokens[opener]!.end, tokens[i]!.start))) return true;
				failedParseVersion = state.structure;
				return false;
			};
			const outerValid = () => {
				if (!next) return false;
				const innerLength = next.start - tokens[opener]!.end;
				if (!reserveParse(innerLength)) return false;
				return validDollarPairBody(prose.slice(tokens[opener]!.end, next.start));
			};
			const outcome = classifyEscapedDollarPair(
				prose,
				tokens[opener]!,
				tokens[i]!,
				next && !display[nextIndex] ? next : undefined,
				nextStartsPair,
				state,
				canParse,
				outerValid,
			);
			const touchesDollar = (tokens[opener]!.start === 0 && beforeDollar) ||
				(tokens[i]!.end === prose.length && afterDollar);
			if (outcome === "accept" && !touchesDollar) {
				drop.add(tokens[opener]!.start);
				drop.add(tokens[i]!.start);
				opener = -1;
			} else if (outcome === "accept" || outcome === "reject") setOpener(i);
		}
		if (!drop.size) return prose;
		let out = "";
		for (let i = 0; i < prose.length; i++) if (!drop.has(i)) out += prose[i];
		return out;
	};
	const spans = readContentSpans(text);
	let offset = 0;
	return spans.map((span, index) => {
		const start = offset; offset += span.raw.length;
		if (span.kind !== "prose" || hasUnescapedDollar(span.raw)) return span.raw;
		const end = start + span.raw.length;
		const beforeMath = index > 0 && spans[index - 1]?.kind === "math";
		const afterMath = index + 1 < spans.length && spans[index + 1]?.kind === "math";
		const beforeDollar = beforeMath || (start > 0 && text[start - 1] === "$" && !escaped(text, start - 1));
		const afterDollar = afterMath || (end < text.length && text[end] === "$" && !escaped(text, end));
		return heal(span.raw, beforeDollar, afterDollar);
	}).join("");
}

/** Presentation-only, language-independent recovery. Shape parsing, saved
 * identities, grading and model history must use the unprojected source. */
export function repairMathForDisplay(text: string): string {
	return healOverescapedCommands(restoreMathEscapes(healOverescapedDollarDelimiters(recoverDocumentLayout(text))));
}
