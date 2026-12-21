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

	it("does not print standalone author comments in the text-only bar; literal examples remain", () => {
		assert.doesNotMatch(practiceStatementExcerpt(join("Facts.", marker, marker, "Explain.")), /lh:task/);
		assert.doesNotMatch(practiceStatementExcerpt(join("Facts.", marker, "Bestimme $I$.")), /lh:task/);
		assert.match(practiceStatementExcerpt("~~~html\n" + marker + "\n~~~"), /lh:task/);
	});
});
