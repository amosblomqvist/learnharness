import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { practiceRetryStatement, practiceStatementExcerpt } from "../components/practice-retry-statement.ts";

const marker = "<!-- lh:task -->";
const join = (...blocks: string[]) => blocks.join("\n\n");

describe("native retry problem boundary", () => {
	it("retains the original source prefix: units, constraints, captions and the ordered Markdown", () => {
		const prefix = join("Messwerte in kPa; runde auf zwei Stellen.", "| A | B |\n|---|---|\n| 2 | 4 |", "Caption: normalized at 15 °C.", "- Required method\n  - Use the second reading.");
		for (const nl of ["\n", "\r\n"]) {
			const source = join(prefix, marker, "Bestimme den Druck.").replaceAll("\n", nl) + nl;
			assert.deepEqual(practiceRetryStatement(source), {
				context: (prefix + "\n\n").replaceAll("\n", nl),
				full: source,
			});
		}
	});

	it("trusts the marked questions rather than matching expressions to the givens", () => {
		const prefix = "Let `ticks = 7` and `step = 3`. Use integer arithmetic.";
		for (const task of [
			"Evaluate `ticks % step` and `ticks + 2 * step`. Explain your result.",
			"1. Evaluate **`ticks % step`**.\n2. Compare your result with $2s$.",
			"Which expression changes?  \nWhy?\n\nExplain your reasoning.",
			"Find the result of `ticks\n% step`. Then [check the rule](/rule).",
			"丸め方を**説明（例つき）。**で示して。", "~~Estimate.~~ Instead, calculate the result.",
			"What result does this expression produce?\n\n~~~js\nticks % step\n~~~",
		]) {
			const full = join(prefix, marker, task);
			assert.deepEqual(practiceRetryStatement(full), { full, context: prefix + "\n\n" }, task);
		}
	});

	it("accepts a standalone marker without demanding blank lines, exact horizontal spaces, or column one", () => {
		for (const nl of ["\n", "\r\n"]) for (const token of [marker, "   " + marker + "\t", "<!--lh:task-->", "<!--\tlh:task  -->"]) {
			const prefix = `# Scale: 2 mV per division${nl}`;
			const full = `${prefix}${token}${nl}- Read the first value.${nl}- Explain the difference.`;
			assert.deepEqual(practiceRetryStatement(full), { full, context: prefix }, full);
			assert.doesNotMatch(practiceStatementExcerpt(full), /lh:task/);
		}
	});

	it("distinguishes author metadata from literal, nested, or ambiguous comments", () => {
		for (const prefix of [
			"Print `" + marker + "` unchanged.", "~~~html\n" + marker + "\n~~~", "$$\nx\n" + marker + "\ny\n$$",
			"[A](https://example.org) with H<sub>2</sub>O.", "A distance.<br/>", "<p>Temperature: <b>20 °C</b>.</p>", "A distance.\n\n<!-- editorial note -->",
			"<details>\n\n" + marker + "\n\nLab notes.\n\n</details>\n\nRead the scales.",
			"Literal in legacy math:\n\n\\[\nx\n\n" + marker + "\n\ny\\]",
		]) {
			const full = join(prefix, marker, "Describe the notation.");
			assert.deepEqual(practiceRetryStatement(full), { full, context: prefix + "\n\n" }, full);
		}
		for (const full of [
			join("In °C.", "Give the answer to two decimals."), join("Facts.", marker, marker, "Explain."),
			join(marker, "Explain."), join("#", marker, "Explain."), join("[ref]: /help", marker, "Explain."),
			join("Facts.", marker), join("Facts.", marker, "<!-- unused -->"), join("Facts.", marker, "[ref]: /help"),
			join("Facts.", "> " + marker, "Explain."), join("Facts.", "- " + marker, "Explain."),
			join("Facts.", "    " + marker, "Explain."), join("Facts.", "~~~text\n" + marker + "\n~~~", "Explain."),
			join("Facts.", "$$\nx\n\n" + marker + "\n\ny\n$$"), join("Facts.", "\\[\nx\n\n" + marker + "\n\ny\\]"),
			join("Facts.", marker + " not on its own line", "Explain."), join("<details open>\nFacts.", marker, "Explain.</details>"),
			join("Facts.", "<div>\nOpen", marker, "Which value?"),
			join("<template>Only hidden content.</template>", marker, "Explain."),
		]) assert.deepEqual(practiceRetryStatement(full), { full, context: null }, full);
	});

	it("folds self-contained references but never drops a definition or a visible footnote", () => {
		for (const [prefix, task] of [
			["Given [scale][s] and a tolerance.[^1]\n\n[s]: /scale\n\n[^1]: Round to two places.", "Compute using [scale][s].[^1]"],
			["Measured: 12 mL.\n\n[s]: /survey", "Read [the survey][s]."],
			["[^p]\n\n[^p]: Assumed slope: 2.", "Compute the result."],
		] as const) {
			const full = join(prefix, marker, task);
			assert.deepEqual(practiceRetryStatement(full), { full, context: prefix + "\n\n" }, full);
		}
		for (const [prefix, task] of [
			["Given [scale][s].", "Compute it.\n\n[s]: /scale"],
			["Given ![scale][s].", "Compute it.\n\n[s]: /scale.png"],
			["Given a tolerance.[^1]", "Compute it.\n\n[^1]: Round to two places."],
			["Measured: 12 mL.\n\n[^1]: Round to two places.", "Compute it.[^1]"],
			["Given a tolerance.[^a]\n\n[^a]: See [^b].", "Compute it.\n\n[^b]: Round to two places."],
		] as const) {
			const full = join(prefix, marker, task);
			assert.deepEqual(practiceRetryStatement(full), { full, context: null }, full);
		}
	});

	it("keeps recovered layout even when the complete document supplied the evidence for it", () => {
		const prefix = String.raw`Read the example.\n- Retain the units.`;
		const full = join(prefix, marker, String.raw`What is the result?\nExplain.`);
		assert.deepEqual(practiceRetryStatement(full), { full, context: "Read the example.\n- Retain the units.\n\n" });
	});

	it("removes comment tokens from the plain excerpt, not adjacent text, literal examples or original math", () => {
		for (const [source, expected] of [
			[marker + " \t", " \t"],
			["> " + marker, "> "], ["- " + marker, "- "],
			["Before " + marker + " after.", "Before  after."],
			[marker + " Round to two places.", " Round to two places."],
			[marker + " " + marker + " Rule.", "  Rule."],
			[String.raw`Before \(x\).` + " " + marker + " End.", String.raw`Before \(x\).  End.`],
			["`" + marker + "` and " + marker, "`" + marker + "` and "],
			[join("~~~html\n" + marker + "\n~~~", marker), join("~~~html\n" + marker + "\n~~~", "")],
			[join("\\[\nx\n\n" + marker + "\n\ny\\]", marker), join("\\[\nx\n\n" + marker + "\n\ny\\]", "")],
			['<span title="' + marker + '">', '<span title="' + marker + '">'],
		] as const) assert.equal(practiceStatementExcerpt(source), expected, source);
	});

	it("does not confuse a marker synthesized inside repaired math with an original comment or code literal", () => {
		const code = "`" + marker + "`";
		for (const prefix of [
			"  \\[ x <!--\n lh:task --> y \\]",
			"```html\\n\\u003c!-- lh:task --\\u003e\\n```",
			"Literal label lhExcerpt and <!-- lhExcerpt1 -->.",
		]) assert.equal(practiceStatementExcerpt(join(prefix, "Before " + marker + " after " + code)),
			join(prefix, "Before  after " + code));
	});

	it("does not print standalone author comments in the text-only bar; literal examples remain", () => {
		assert.doesNotMatch(practiceStatementExcerpt(join("Facts.", marker, marker, "Explain.")), /lh:task/);
		assert.doesNotMatch(practiceStatementExcerpt(join("Facts.", marker, "Bestimme $I$.")), /lh:task/);
		assert.match(practiceStatementExcerpt("~~~html\n" + marker + "\n~~~"), /lh:task/);
	});
});
