import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compactOverviewText, OVERVIEW_PREVIEW_SOURCE_LIMIT, readOverviewText } from "../components/session-overview-text";

describe("session overview Markdown", () => {
	it("reads ATX and Setext headings in source order without indexing examples", () => {
		const source = [
			"### One **small** point", "", "```md", "# In a fence", "```", "",
			"> # In a quote", "", "- # In a list", "", "Main `term` &amp; $x$", "===", "",
			"Read the [lesson](/chat/test).", "The next line.", "A third line.", "",
			"## Another point",
		].join("\n");
		const summary = readOverviewText(source);
		assert.deepEqual(summary, {
			headings: [
				{ index: 0, depth: 3, text: "One small point", markdown: "One **small** point", offset: 0 },
				{ index: 1, depth: 1, text: "Main term & x", markdown: "Main `term` &amp; $x$", offset: source.indexOf("Main") },
				{ index: 2, depth: 2, text: "Another point", markdown: "Another point", offset: source.indexOf("## Another point") },
			],
			preview: "Read the lesson. The next line.",
			previewMarkdown: "Read the [lesson](/chat/test).\nThe next line.\nA third line.",
			previewOffset: source.indexOf("Read the"),
		});
	});

	it("falls back to the opening prose without formatting or callout markers", () => {
		assert.deepEqual(readOverviewText("> [!IMPORTANT]\n> Keep the **invariant**.\n\n- First step.\n- Second step."), {
			headings: [], preview: "Keep the invariant. First step.", previewMarkdown: "Keep the **invariant**.", previewOffset: 2,
		});
		assert.deepEqual(readOverviewText("```\n# example\n```"), { headings: [], preview: "", previewMarkdown: "", previewOffset: 0 });
	});

	it("keeps empty headings out of the outline without shifting later destinations", () => {
		assert.deepEqual(readOverviewText("##\n\n### Same\n\n### Same").headings, [
			{ depth: 3, index: 1, text: "Same", markdown: "Same", offset: 4 }, { depth: 3, index: 2, text: "Same", markdown: "Same", offset: 14 },
		]);
	});

	it("bounds very long previews without cutting a surrogate pair", () => {
		assert.equal(compactOverviewText("🌱".repeat(201)), "🌱".repeat(199) + "…");
		const title = "🌱".repeat(250);
		assert.equal(readOverviewText(`# ${title}`).headings[0]?.text, title, "headings stay complete");
		const lead = "Use **the invariant** $x$ and ";
		const summary = readOverviewText(lead + "🌱".repeat(800));
		assert.ok(summary.previewMarkdown.startsWith(lead));
		assert.ok(summary.previewMarkdown.endsWith("🌱…"));
		assert.ok(summary.previewMarkdown.length <= OVERVIEW_PREVIEW_SOURCE_LIMIT);
		assert.equal(readOverviewText(`Consider $${"x".repeat(800)}$.`).previewMarkdown, "Consider…", "don't send half a formula to the renderer");
	});
});
