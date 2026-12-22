import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compactOverviewText, readOverviewText } from "../components/session-overview-text";

describe("session overview Markdown", () => {
	it("reads ATX and Setext headings in source order without indexing examples", () => {
		const source = [
			"### One **small** point", "", "```md", "# In a fence", "```", "",
			"> # In a quote", "", "- # In a list", "", "Main `term` &amp; $x$", "===", "",
			"Read the [lesson](/chat/test).", "The next line.", "A third line.", "",
			"## Another point",
		].join("\n");
		assert.deepEqual(readOverviewText(source), {
			headings: [
				{ index: 0, depth: 3, text: "One small point" },
				{ index: 1, depth: 1, text: "Main term & x" },
				{ index: 2, depth: 2, text: "Another point" },
			],
			preview: "Read the lesson. The next line.",
		});
	});

	it("falls back to the opening prose without formatting or callout markers", () => {
		assert.deepEqual(readOverviewText("> [!IMPORTANT]\n> Keep the **invariant**.\n\n- First step.\n- Second step."), {
			headings: [], preview: "Keep the invariant. First step.",
		});
		assert.deepEqual(readOverviewText("```\n# example\n```"), { headings: [], preview: "" });
	});

	it("keeps empty headings out of the outline without shifting later destinations", () => {
		assert.deepEqual(readOverviewText("##\n\n### Same\n\n### Same").headings, [
			{ depth: 3, index: 1, text: "Same" }, { depth: 3, index: 2, text: "Same" },
		]);
	});

	it("bounds very long previews without cutting a surrogate pair", () => {
		assert.equal(compactOverviewText("🌱".repeat(201)), "🌱".repeat(199) + "…");
	});
});
