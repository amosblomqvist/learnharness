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
				full: join(prefix, "Bestimme den Druck.").replaceAll("\n", nl) + nl,
			});
		}
	});

	it("leaves all legacy, literal, incomplete or ambiguous statements intact", () => {
		const examples = [
			join("In °C.", "Give the answer to two decimals."),
			join("Facts.", marker, marker, "Explain."),
			join(marker, "Explain."), join("# Heading", marker, "Explain."),
			join("[ref]: /help", marker, "Explain."),
			join("Facts.", marker), join("Facts.", marker, "Explain.", "Footnote."),
			join("Facts.", marker, "First line\nsecond line."),
			join("Facts.", marker, "Bestimme $I$."),
			join("Facts.", marker, "- First task"),
			"Facts.\n" + marker + "\n\nExplain.", "Facts.\n\n" + marker + "\nExplain.",
			join("Facts.", "> " + marker, "Explain."),
			join("Facts.", "~~~text\n" + marker + "\n~~~", "Explain."),
			join("Facts.", "$$\nx\n\n" + marker + "\n\ny\n$$"),
			join("Use this formula.", "\\[\nx\n\n" + marker + "\n\ny\\]"),
			join("Facts.", "<div>\nOpen", marker, "Which value?"),
		];
		for (const full of examples) assert.deepEqual(practiceRetryStatement(full), { full, context: null }, full);
	});

	it("only folds plain GFM requests when the prefix can stand alone", () => {
		for (const full of [
			join("Given a measurement.", "[^1]: Round to two places.", marker, "Calculate it.[^1]"),
			join("[^1]: Normalized at 15 °C.", marker, "Calculate it."),
			join("Given a measurement.", marker, "Explain ~~this~~ result."),
			join("Given a measurement.", marker, "Use example.org or www.example.org."),
			join("丸めは指定どおりに。", marker, "報告は~~旧規則（2桁）。~~新規則（4桁）で。"),
			join("Given a measurement.", marker, "**条件（4桁）。**で答えて。"),
		]) assert.deepEqual(practiceRetryStatement(full), { full, context: null }, full);

		assert.equal(practiceRetryStatement(join("温度は15度。", marker, "測定値を計算して。")).context, "温度は15度。\n\n");
		const prefix = join("Given a measurement.[^1]", "[^1]: Round to two places.");
		assert.equal(practiceRetryStatement(join(prefix, marker, "Calculate it.")).context, prefix + "\n\n");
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
