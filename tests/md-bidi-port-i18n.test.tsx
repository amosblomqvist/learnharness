/** Port guards for increment 19: PR #1382 (by pechter-roei41, AGPL-3.0) adapted
 *  onto feature/i18n. Their own tests/md-bidi.test.tsx pins RENDER BEHAVIOR;
 *  THIS file pins the shapes theirs cannot see:
 *   1. plugin pipeline ORDER in message.tsx (defaults/sanitize -> harden ->
 *      glue -> bidi; Streamdown appends rehype-katex after the list);
 *   2. md-bidi.ts semantic constants (skip rules, majority/tie/auto logic);
 *   3. Arabic + Russian content directions (scripts their suite never renders);
 *   4. CSS logical-property / KaTeX-isolate / quiz-row-mirror shapes;
 *   5. conflict resolutions: answered-card keeps the upstream dismissal
 *      delegation AND our dir=auto layers (the skipped-question prompt surface
 *      carries the block-level isolation); question-option-
 *      presentation keeps #1404's numberHint removal AND wires useRtlRowMark to
 *      BOTH row kinds;
 *   6. dir="auto" on learner inputs;
 *   7. practiceCards.skippedDash EN stays byte-verbatim vs the literal replaced;
 *   8. useRtlRowMark stays BYTE-IDENTICAL to upstream PR #1382 (option-B purity
 *      ruling: the counter fix lives in the test mock, never in the ported hook).
 * Isolation law honored: LH_DATA_DIR scratch BEFORE any import reaching config.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { translateIn } from "../src/core/i18n.ts";
import { MessageResponse } from "../components/ai-elements/message.tsx";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-inc19-data-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(DATA, "auth.json");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const readSrc = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

test("message.tsx pipeline order: defaults+harden, then glue, then bidi (katex appended later by Streamdown)", () => {
	const src = readSrc("components/ai-elements/message.tsx");
	assert.ok(src.includes('import { rehypeBidi } from "@/components/md-bidi";'), "rehypeBidi import missing");
	const arrStart = src.indexOf("export const streamdownRehypePlugins = [");
	assert.ok(arrStart >= 0, "plugin array not found");
	const arrEnd = src.indexOf("] as NonNullable", arrStart);
	const arr = src.slice(arrStart, arrEnd);
	const iDefaults = arr.indexOf("...Object.values({");
	const iHardened = arr.indexOf("harden: [hardenPlugin");
	const iGlue = arr.indexOf("rehypeGluePunctuation,");
	const iBidi = arr.indexOf("rehypeBidi,");
	assert.ok(iDefaults >= 0 && iHardened > iDefaults && iGlue > iHardened && iBidi > iGlue,
		"plugin order drifted: expected defaults -> hardened -> glue -> bidi, got indices " + [iDefaults, iHardened, iGlue, iBidi].join(","));
});

test("md-bidi.ts keeps its semantic constants (skip rules, majority tally, tie->first, none->auto)", () => {
	const src = readSrc("components/md-bidi.ts");
	for (const tag of ['"p"', '"ul"', '"ol"', '"li"', '"blockquote"', '"h1"', '"h6"', '"table"', '"thead"', '"tbody"', '"tr"', '"th"', '"td"']) {
		assert.ok(src.includes(tag), "DIR_TAGS lost " + tag);
	}
	assert.ok(src.includes('node.tagName === "pre" || node.tagName === "code" || node.tagName === "svg"'), "tag skip rule drifted");
	assert.ok(src.includes("/^(math|katex|language-math)/"), "class skip rule drifted");
	assert.ok(src.includes("if (t.rtl > t.ltr) return \"rtl\";"), "majority rule drifted");
	assert.ok(src.includes("return t.first ?? \"auto\";"), "tie/no-letter fallback drifted");
	assert.ok(src.includes('child.properties = { ...child.properties, dir: direction(child) };'), "dir assignment shape drifted");
});

test("Arabic and Russian content get correct directions (scripts their suite never renders)", () => {
	const render = (md: string) => {
		const html = renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
		return parseHTML(`<div id="r">${html}</div>`).document.getElementById("r")!;
	};
	const ar = render("هذه فقرة عربية تحتوي على نص كامل.");
	assert.equal(ar.querySelector("p")!.getAttribute("dir"), "rtl", "Arabic paragraph must be rtl");
	const ruRoot = render("Русский текст абзаца остаётся левосторонним.");
	assert.equal(ruRoot.querySelector("p")!.getAttribute("dir"), "ltr", "Russian paragraph must stay ltr");
	const mixed = render("The term שלום appears once inside English prose here.");
	assert.equal(mixed.querySelector("p")!.getAttribute("dir"), "ltr", "single foreign word must not flip an English block");
});

test("globals.css keeps logical list padding, KaTeX isolation and quiz-row mirroring", () => {
	const css = readSrc("app/globals.css");
	const norm = css.replace(/\s+/g, " ");
	assert.ok(/\.lh-prose :where\(ul, ol, \[data-lh-md-list\]\) \{ --lh-md-list-inset: 1\.5rem; padding-inline-start: var\(--lh-md-list-inset\); \}/.test(norm), "top-level list logical padding drifted");
	assert.ok(/\.lh-prose :where\(li ul, li ol\) \{ padding-left: 0; padding-inline-start: 1\.5rem; \}/.test(norm), "nested-list override drifted");
	assert.ok(/\.lh-prose \.katex \{ unicode-bidi: isolate; direction: ltr; \}/.test(norm), "inline katex isolation drifted");
	assert.ok(/\.lh-prose \.katex-display \{ direction: ltr; \}/.test(norm), "display katex direction drifted");
	assert.ok(/\.qc-opt-row\[data-rtl\] \{ flex-direction: row-reverse; \}/.test(norm), "quiz-row mirror drifted");
	assert.ok(/\.qc-opt-row\[data-rtl\] > \.qc-opt-label \{ flex: 1 1 0%; \}/.test(norm), "quiz-row label flex drifted");
});

test("answered-card conflict resolution keeps BOTH layers: upstream dismissal delegation AND our dir=auto layers", () => {
	const src = readSrc("components/answered-card.tsx");
	assert.ok(src.includes("props.answer.dismissed ? <DismissedNativeQuestionCard {...props} /> : <AnsweredQuestion {...props} />"),
		"dismissed delegation to the upstream card drifted");
	assert.ok(!src.includes("practiceCards.skippedDash"), "inline dismissed branch survived the upstream extraction");
	assert.ok(src.includes("<span dir=\"auto\" className=\"whitespace-pre-wrap\">“<PathText text={answer.other} />”</span>"), "answered-other dir=auto missing");
	assert.ok(src.includes("{answer.text && <div dir=\"auto\" className=\"lh-prose mt-2 whitespace-pre-wrap\">"), "learner-answer dir=auto missing");
	// The upstream extraction moved the skipped question into DismissedQuestionCard →
	// QuestionTranscriptPrompt; the block-level dir=auto isolation lives there now.
	const prompt = readSrc("components/question-transcript-presentation.tsx");
	assert.ok(prompt.includes("<div ref={questionRef} dir=\"auto\" className=\"mb-3 font-medium\">"), "question prompt surface lost dir=auto");
});

test("question-option-presentation resolution keeps #1404 removal AND wires useRtlRowMark to both rows", () => {
	const src = readSrc("components/question-option-presentation.tsx");
	assert.ok(!/QC_NUMBER_HINT|numberHint/.test(src), "#1404 numberHint removal was resurrected by the port");
	assert.ok(src.includes("row.toggleAttribute(\"data-rtl\", view.getComputedStyle(first).direction === \"rtl\");"), "useRtlRowMark core shape drifted");
	assert.equal(src.split("ref={labelRef}").length - 1, 2, "both QuestionOptionRow and AnsweredOptionRow must carry the rtl ref");
	assert.ok(src.includes("qc-opt-row") && src.includes("text-start"), "QC_OPTION_ROW lost logical/mirror classes");
	assert.ok(src.includes("qc-opt-label"), "QC_OPTION_LABEL lost its mirror hook class");
});

test("learner inputs carry dir=\"auto\"", () => {
	for (const rel of ["components/path-input.tsx", "components/ui/input.tsx", "components/ui/textarea.tsx"]) {
		assert.ok(readSrc(rel).includes("dir=\"auto\""), rel + " lacks dir=auto");
	}
});

test("practiceCards.skippedDash EN stays byte-verbatim vs the literal the port replaced", () => {
	assert.equal(translateIn(en, "practiceCards.skippedDash"), " \u2014 skipped", "EN mirror drifted from the original JSX text node");
	assert.notEqual(translateIn(ru, "practiceCards.skippedDash"), translateIn(en, "practiceCards.skippedDash"), "RU must differ");
});

// Option-B purity ruling (Google, increment 19): the measurement-counter fix
// lives in question-layout-dock.test.tsx's mock; the ported hook itself must
// stay byte-identical to PR #1382 so future upstream merges stay clean.
const UPSTREAM_HOOK_BLOCK = "/** Marks the row `data-rtl` when its label text resolves right-to-left, so the\n *  CSS can mirror the row (mark on the right). Reads the BROWSER's resolved\n *  `direction` of the first text block (dir=\"auto\", components/md-bidi.ts):\n *  CSS `:dir()` can't be used — the CSS build lowers it to `:lang()`, which\n *  ignores dir=\"auto\". Runs every render; toggling an attribute is cheap. */\nfunction useRtlRowMark() {\n\tconst label = useRef<HTMLSpanElement>(null);\n\tuseLayoutEffect(() => {\n\t\tconst el = label.current;\n\t\tconst row = el?.parentElement;\n\t\tif (!el || !row) return;\n\t\tconst first = el.querySelector(\"p, li, h1, h2, h3, h4, h5, h6\") ?? el;\n\t\tconst view = el.ownerDocument.defaultView;\n\t\tif (typeof view?.getComputedStyle !== \"function\") return; // non-browser DOM (tests)\n\t\trow.toggleAttribute(\"data-rtl\", view.getComputedStyle(first).direction === \"rtl\");\n\t});\n\treturn label;\n}";

test("useRtlRowMark stays byte-identical to PR #1382 (option-B purity)", () => {
	const src = readSrc("components/question-option-presentation.tsx");
	const start = src.indexOf("/** Marks the row");
	assert.ok(start >= 0, "hook docblock not found");
	const end = src.indexOf("\n}", start);
	assert.ok(end > start, "hook body terminator not found");
	assert.equal(src.slice(start, end + 2), UPSTREAM_HOOK_BLOCK, "ported hook drifted from upstream #1382");
});
