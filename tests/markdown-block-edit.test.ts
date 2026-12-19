import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	listEditableMarkdownBlocks,
	normalizeEditableBlockSource,
	replaceEditableMarkdownBlock,
	type EditableMarkdownBlockInfo,
} from "../src/core/markdown-block-edit.ts";
import { transformMathDelimiters } from "../src/core/math-delims.ts";

const DOC = [
	"# Title",
	"",
	"Inline $a + b$ and $$c$$ end.",
	"",
	'```ts title="sample"',
	"const x = 1;",
	"```",
	"",
	"```mermaid",
	"graph TD",
	"A --> B",
	"```",
	"",
	"$$",
	"\\int_0^1 x dx",
	"$$",
	"",
	"After.",
].join("\n");

const brief = (block: EditableMarkdownBlockInfo) => `${block.kind}#${block.index}`;

describe("listEditableMarkdownBlocks", () => {
	it("lists blocks in document order with a per-kind index restarting at 0", () => {
		const blocks = listEditableMarkdownBlocks(DOC);
		assert.deepEqual(blocks.map(brief), ["inline-math#0", "inline-math#1", "code#0", "mermaid#0", "display-math#0"]);
	});

	it("reports language and metastring for code and mermaid, empty for math", () => {
		const blocks = listEditableMarkdownBlocks(DOC);
		const code = blocks.find(block => block.kind === "code")!;
		assert.equal(code.language, "ts");
		assert.equal(code.meta, 'title="sample"');
		assert.equal(code.source, "const x = 1;");
		const mermaid = blocks.find(block => block.kind === "mermaid")!;
		assert.equal(mermaid.language, "mermaid");
		assert.equal(mermaid.meta, "");
		assert.equal(mermaid.source, "graph TD\nA --> B");
		const display = blocks.find(block => block.kind === "display-math")!;
		assert.equal(display.language, "");
		assert.equal(display.meta, "");
		assert.equal(display.source, "\\int_0^1 x dx");
		const inline = blocks.filter(block => block.kind === "inline-math");
		assert.deepEqual(inline.map(block => block.source), ["a + b", "c"]);
	});

	it("treats mermaid case-insensitively and keeps the authored language text", () => {
		const blocks = listEditableMarkdownBlocks("```Mermaid\ngraph TD\nA --> B\n```");
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0]!.kind, "mermaid");
		assert.equal(blocks[0]!.language, "Mermaid");
	});

	it("lists indented code as code, sharing the fenced code sequence in document order", () => {
		const blocks = listEditableMarkdownBlocks("paragraph\n\n    const indented = 1;\n\n```js\nconst fenced = 1;\n```\n");
		assert.deepEqual(blocks.map(brief), ["code#0", "code#1"]);
		assert.deepEqual(blocks.map(block => block.source), ["const indented = 1;", "const fenced = 1;"]);
		assert.deepEqual(blocks.map(block => block.language), ["", "js"]);
		assert.deepEqual(blocks.map(block => block.meta), ["", ""]);
	});

	it("strips edge blank lines from a display math body", () => {
		const blocks = listEditableMarkdownBlocks("$$\n\nx + y\n\n$$");
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0]!.source, "x + y");
	});

	it("returns a single display block for a CRLF document", () => {
		const blocks = listEditableMarkdownBlocks("```js\r\nconst a = 1;\r\n```\r\n\r\n$$\r\nx + y\r\n$$\r\n");
		assert.deepEqual(blocks.map(brief), ["code#0", "display-math#0"]);
		assert.equal(blocks[0]!.source, "const a = 1;");
		assert.equal(blocks[1]!.source, "x + y");
	});
});

describe("normalizeEditableBlockSource", () => {
	it("strips exactly one trailing line ending for code and mermaid", () => {
		assert.equal(normalizeEditableBlockSource("code", "a\n"), "a");
		assert.equal(normalizeEditableBlockSource("code", "a\r\n"), "a");
		assert.equal(normalizeEditableBlockSource("code", "a\n\n"), "a\n");
		assert.equal(normalizeEditableBlockSource("code", " a \n"), " a ");
		assert.equal(normalizeEditableBlockSource("code", "a"), "a");
		assert.equal(normalizeEditableBlockSource("code", "line1\r\nline2\r\n"), "line1\nline2");
		assert.equal(normalizeEditableBlockSource("mermaid", "flow\n"), "flow");
	});

	it("strips leading/trailing line endings for display math but keeps interior blank lines", () => {
		assert.equal(normalizeEditableBlockSource("display-math", "\nx\n"), "x");
		assert.equal(normalizeEditableBlockSource("display-math", "\r\nx\r\n\r\n"), "x");
		assert.equal(normalizeEditableBlockSource("display-math", "a\n\nb"), "a\n\nb");
		assert.equal(normalizeEditableBlockSource("display-math", ""), "");
	});

	it("leaves inline math verbatim", () => {
		assert.equal(normalizeEditableBlockSource("inline-math", " x "), " x ");
	});
});

describe("replaceEditableMarkdownBlock — code and mermaid", () => {
	it("replaces a code block, preserving language, meta and every other block", () => {
		const result = replaceEditableMarkdownBlock(DOC, {
			kind: "code", index: 0, expectedSource: "const x = 1;", source: "const y = 2;\nreturn y;",
		});
		assert.ok(result.ok);
		assert.deepEqual(result.block, { kind: "code", index: 0, source: "const y = 2;\nreturn y;", language: "ts", meta: 'title="sample"' });
		assert.equal(result.markdown, DOC.replace("const x = 1;", "const y = 2;\nreturn y;"));
		assert.ok(result.markdown.includes("```mermaid\ngraph TD\nA --> B\n```"));
		assert.ok(result.markdown.includes("$$\n\\int_0^1 x dx\n$$"));
	});

	it("lengthens the backtick fence when the body contains a possible closer", () => {
		const doc = "```js\nold\n```";
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "code", index: 0, expectedSource: "old", source: "line\n```\nline2",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "````js\nline\n```\nline2\n````");
		assert.equal(result.block.source, "line\n```\nline2");
		assert.deepEqual(listEditableMarkdownBlocks(result.markdown).map(block => block.source), ["line\n```\nline2"]);
	});

	it("switches to tilde fences when the info string contains a backtick", () => {
		const doc = "~~~ a`b\nx\n~~~";
		assert.deepEqual(listEditableMarkdownBlocks(doc).map(block => [block.kind, block.language, block.source]), [["code", "a`b", "x"]]);
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "code", index: 0, expectedSource: "x", source: "y",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "~~~ a`b\ny\n~~~");
	});

	it("replaces a mermaid block and keeps its title metastring", () => {
		const doc = '```mermaid title="Chart"\ngraph TD\nA --> B\n```';
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "mermaid", index: 0, expectedSource: "graph TD\nA --> B", source: "graph LR\nB --> A",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, '```mermaid title="Chart"\ngraph LR\nB --> A\n```');
		assert.deepEqual(result.block, { kind: "mermaid", index: 0, source: "graph LR\nB --> A", language: "mermaid", meta: 'title="Chart"' });
	});

	it("round-trips a trailing LF artifact without adding a blank body line", () => {
		const doc = "```js\nconst a = 1;\n```\n";
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "code", index: 0, expectedSource: "const a = 1;", source: "const b = 2;\n",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "```js\nconst b = 2;\n```\n");
		assert.equal(result.block.source, "const b = 2;");
	});

	it("preserves CRLF line endings in the replaced block and untouched surroundings", () => {
		const doc = "```js\r\nconst a = 1;\r\n```\r\n\r\n$$\r\nx + y\r\n$$\r\n";
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "code", index: 0, expectedSource: "const a = 1;", source: "line1\nline2",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "```js\r\nline1\r\nline2\r\n```\r\n\r\n$$\r\nx + y\r\n$$\r\n");
	});

	it("keeps blockquote and list containers around replaced code blocks", () => {
		const quoted = "> ```js\n> old\n> ```\n\n```js\nplain\n```\n";
		assert.deepEqual(listEditableMarkdownBlocks(quoted).map(block => block.source), ["old", "plain"]);
		const quotedResult = replaceEditableMarkdownBlock(quoted, {
			kind: "code", index: 0, expectedSource: "old", source: "new\nline",
		});
		assert.ok(quotedResult.ok);
		assert.equal(quotedResult.markdown, "> ```js\n> new\n> line\n> ```\n\n```js\nplain\n```\n");

		const listed = "- ```js\n  old\n  ```\n";
		const listedResult = replaceEditableMarkdownBlock(listed, {
			kind: "code", index: 0, expectedSource: "old", source: "new",
		});
		assert.ok(listedResult.ok);
		assert.equal(listedResult.markdown, "- ```js\n  new\n  ```\n");
	});
});

describe("indented code alignment with rendered pre > code order", () => {
	const MIXED = [
		"Intro $a$ math.",
		"",
		"    const indented = 1;",
		"",
		"```js",
		"const fenced = 1;",
		"```",
		"",
		"```mermaid",
		"graph TD",
		"A --> B",
		"```",
		"",
		"$$",
		"y",
		"$$",
		"",
	].join("\n");

	it("numbers indented and fenced code in one sequence, alongside the other kinds", () => {
		const blocks = listEditableMarkdownBlocks(MIXED);
		assert.deepEqual(blocks.map(brief), ["inline-math#0", "code#0", "code#1", "mermaid#0", "display-math#0"]);
		assert.deepEqual(
			blocks.filter(block => block.kind === "code").map(block => block.source),
			["const indented = 1;", "const fenced = 1;"],
		);
	});

	it("replaces the indented block at its code index and leaves the fenced block untouched", () => {
		const result = replaceEditableMarkdownBlock(MIXED, {
			kind: "code", index: 0, expectedSource: "const indented = 1;", source: "const indented = 2;\nconst more = 3;",
		});
		assert.ok(result.ok);
		assert.deepEqual(result.block, {
			kind: "code", index: 0, source: "const indented = 2;\nconst more = 3;", language: "", meta: "",
		});
		assert.equal(result.markdown.includes("    const indented"), false, "the indented node became a fence");
		assert.ok(result.markdown.includes("```\nconst indented = 2;\nconst more = 3;\n```"));
		assert.ok(result.markdown.includes("```js\nconst fenced = 1;\n```"), "the fenced block is byte-identical");
		// Round-trip: the reparsed document keeps the same kinds and indices.
		const reparsed = listEditableMarkdownBlocks(result.markdown);
		assert.deepEqual(reparsed.map(brief), ["inline-math#0", "code#0", "code#1", "mermaid#0", "display-math#0"]);
		assert.deepEqual(
			reparsed.filter(block => block.kind === "code").map(block => block.source),
			["const indented = 2;\nconst more = 3;", "const fenced = 1;"],
		);
	});

	it("numbers an indented block before a later fenced block as 0 and 1", () => {
		const doc = "    const a = 1;\n\n```js\nconst b = 2;\n```\n";
		const blocks = listEditableMarkdownBlocks(doc);
		assert.deepEqual(blocks.map(block => [block.kind, block.index, block.source]), [
			["code", 0, "const a = 1;"],
			["code", 1, "const b = 2;"],
		]);
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "code", index: 1, expectedSource: "const b = 2;", source: "const b = 3;",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "    const a = 1;\n\n```js\nconst b = 3;\n```\n");
	});

	it("round-trips an indented block with interior blank lines", () => {
		const doc = "text\n\n    a\n\n    b\n\nafter\n";
		assert.deepEqual(listEditableMarkdownBlocks(doc).map(block => [block.kind, block.source]), [["code", "a\n\nb"]]);
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "code", index: 0, expectedSource: "a\n\nb", source: "a\n\nc",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "text\n\n```\na\n\nc\n```\n\nafter\n");
		assert.deepEqual(listEditableMarkdownBlocks(result.markdown).map(block => block.source), ["a\n\nc"]);
	});

	it("keeps blockquote and list containers around a converted indented block", () => {
		const quoted = ">     const q = 1;\n>     const r = 2;\n";
		assert.deepEqual(listEditableMarkdownBlocks(quoted).map(block => block.source), ["const q = 1;\nconst r = 2;"]);
		const quotedResult = replaceEditableMarkdownBlock(quoted, {
			kind: "code", index: 0, expectedSource: "const q = 1;\nconst r = 2;", source: "const q = 3;",
		});
		assert.ok(quotedResult.ok);
		assert.equal(quotedResult.markdown, "> ```\n> const q = 3;\n> ```\n");

		const listed = "-     const l = 1;\n      const m = 2;\n";
		assert.deepEqual(listEditableMarkdownBlocks(listed).map(block => block.source), ["const l = 1;\nconst m = 2;"]);
		const listedResult = replaceEditableMarkdownBlock(listed, {
			kind: "code", index: 0, expectedSource: "const l = 1;\nconst m = 2;", source: "const l = 3;",
		});
		assert.ok(listedResult.ok);
		assert.equal(listedResult.markdown, "- ```\n  const l = 3;\n  ```\n");

		// A blank line inside a blockquote body keeps the quote marker.
		const quotedBlank = ">     a\n>\n>     b\n";
		const blankResult = replaceEditableMarkdownBlock(quotedBlank, {
			kind: "code", index: 0, expectedSource: "a\n\nb", source: "a\n\nc",
		});
		assert.ok(blankResult.ok);
		assert.equal(blankResult.markdown, "> ```\n> a\n>\n> c\n> ```\n");
	});

	it("lengthens the fence when indented code content looks like a fence", () => {
		const doc = "    ```js\n    x\n    ```\n";
		assert.deepEqual(listEditableMarkdownBlocks(doc).map(block => [block.kind, block.language, block.source]), [
			["code", "", "```js\nx\n```"],
		]);
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "code", index: 0, expectedSource: "```js\nx\n```", source: "```js\ny\n```",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "````\n```js\ny\n```\n````\n");
	});

	it("lists and replaces case-variant Mermaid fences, preserving the language bytes", () => {
		for (const language of ["Mermaid", "MeRmAid"]) {
			const doc = `\`\`\`${language}\ngraph TD\nA --> B\n\`\`\``;
			const blocks = listEditableMarkdownBlocks(doc);
			assert.deepEqual(blocks.map(block => [block.kind, block.index, block.language, block.source]), [
				["mermaid", 0, language, "graph TD\nA --> B"],
			]);
			const result = replaceEditableMarkdownBlock(doc, {
				kind: "mermaid", index: 0, expectedSource: "graph TD\nA --> B", source: "graph LR\nB --> A",
			});
			assert.ok(result.ok, language);
			assert.equal(result.markdown, `\`\`\`${language}\ngraph LR\nB --> A\n\`\`\``);
			assert.equal(result.block.language, language);
		}
	});
});

describe("replaceEditableMarkdownBlock — math", () => {
	it("replaces display math and keeps surrounding blocks intact", () => {
		const result = replaceEditableMarkdownBlock(DOC, {
			kind: "display-math", index: 0, expectedSource: "\\int_0^1 x dx", source: "\\int_0^2 y dy",
		});
		assert.ok(result.ok);
		assert.deepEqual(result.block, { kind: "display-math", index: 0, source: "\\int_0^2 y dy", language: "", meta: "" });
		assert.equal(result.markdown, DOC.replace("\\int_0^1 x dx", "\\int_0^2 y dy"));
	});

	it("preserves indentation of an indented display math block", () => {
		const doc = "  $$\n  x\n  $$\n";
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "display-math", index: 0, expectedSource: "x", source: "y\nz",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "  $$\n  y\n  z\n  $$\n");
		assert.equal(result.block.source, "y\nz");
	});

	it("preserves CRLF for a replaced display math block", () => {
		const doc = "```js\r\nconst a = 1;\r\n```\r\n\r\n$$\r\nx + y\r\n$$\r\n";
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "display-math", index: 0, expectedSource: "x + y", source: "a\nb",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "```js\r\nconst a = 1;\r\n```\r\n\r\n$$\r\na\r\nb\r\n$$\r\n");
	});

	it("rejects a display math body containing a closing $$ line", () => {
		const result = replaceEditableMarkdownBlock("$$\nx\n$$", {
			kind: "display-math", index: 0, expectedSource: "x", source: "a\n$$\nb",
		});
		assert.equal(result.ok, false);
		assert.match(result.error, /closing \$\$/);
	});

	it("replaces a blockquote display math block and keeps the quote markers", () => {
		const doc = "> $$\n> x\n> $$";
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "display-math", index: 0, expectedSource: "x", source: "y",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "> $$\n> y\n> $$");
	});

	it("replaces inline math between prose", () => {
		const doc = "before $x + 1$ after";
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "inline-math", index: 0, expectedSource: "x + 1", source: "x + 2",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "before $x + 2$ after");
		assert.equal(result.block.source, "x + 2");
	});

	it("rejects inline math containing an unescaped dollar sign", () => {
		const result = replaceEditableMarkdownBlock("value $x$ here", {
			kind: "inline-math", index: 0, expectedSource: "x", source: "a$b",
		});
		assert.equal(result.ok, false);
		assert.match(result.error, /dollar sign/);
	});

	it("rejects inline math with a newline, an empty body or a trailing backslash", () => {
		const doc = "value $x$ here";
		for (const source of ["a\nb", "", "a\\"]) {
			const result = replaceEditableMarkdownBlock(doc, { kind: "inline-math", index: 0, expectedSource: "x", source });
			assert.equal(result.ok, false, JSON.stringify(source));
		}
	});
});

describe("math fences share the display-math sequence", () => {
	const MIXED_MATH = [
		"$$",
		"a",
		"$$",
		"",
		"```math",
		"b",
		"```",
		"",
		"$$",
		"c",
		"$$",
		"",
		"inline $d$ math",
	].join("\n");

	it("numbers $$ and ```math blocks in one display-math sequence in document order", () => {
		const blocks = listEditableMarkdownBlocks(MIXED_MATH);
		assert.deepEqual(blocks.filter(block => block.kind === "display-math").map(block => [block.index, block.source]), [
			[0, "a"],
			[1, "b"],
			[2, "c"],
		]);
		assert.deepEqual(blocks.filter(block => block.kind === "inline-math").map(block => block.source), ["d"]);
		assert.deepEqual(blocks.filter(block => block.kind === "code"), [], "a math fence is not code");
	});

	it("normalizes a math fence body like display math", () => {
		assert.deepEqual(listEditableMarkdownBlocks("```math\n\nx + y\n\n```").map(block => [block.kind, block.source]), [
			["display-math", "x + y"],
		]);
	});

	it("replaces the middle math fence as a fence, keeping neighbors and never emitting $$", () => {
		const result = replaceEditableMarkdownBlock(MIXED_MATH, {
			kind: "display-math", index: 1, expectedSource: "b", source: "b^2",
		});
		assert.ok(result.ok);
		assert.deepEqual(result.block, { kind: "display-math", index: 1, source: "b^2", language: "", meta: "" });
		assert.equal(result.markdown, MIXED_MATH.replace("```math\nb\n```", "```math\nb^2\n```"));
		assert.ok(result.markdown.includes("$$\na\n$$"));
		assert.ok(result.markdown.includes("$$\nc\n$$"));
		assert.equal(result.markdown.includes("$$b^2$$"), false);
		const reparsed = listEditableMarkdownBlocks(result.markdown).filter(block => block.kind === "display-math");
		assert.deepEqual(reparsed.map(block => [block.index, block.source]), [[0, "a"], [1, "b^2"], [2, "c"]]);
	});

	it("no-op replacement of a math fence reproduces the document", () => {
		const result = replaceEditableMarkdownBlock(MIXED_MATH, {
			kind: "display-math", index: 1, expectedSource: "b", source: "b",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, MIXED_MATH);
	});

	it("still emits $$ when the target is a dollar display math block", () => {
		const result = replaceEditableMarkdownBlock(MIXED_MATH, {
			kind: "display-math", index: 2, expectedSource: "c", source: "c + 1",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, MIXED_MATH.replace("$$\nc\n$$", () => "$$\nc + 1\n$$"));
		assert.ok(result.markdown.includes("```math\nb\n```"), "the math fence is untouched");
	});

	it("keeps a case-variant Math fence in the code sequence and preserves its info string", () => {
		const doc = '```Math title="eq"\nx\n```';
		assert.deepEqual(listEditableMarkdownBlocks(doc).map(block => [block.kind, block.index, block.language, block.meta, block.source]), [
			["code", 0, "Math", 'title="eq"', "x"],
		]);
		const result = replaceEditableMarkdownBlock(doc, {
			kind: "code", index: 0, expectedSource: "x", source: "line\n```\nline2",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, '````Math title="eq"\nline\n```\nline2\n````');
		assert.equal(result.block.kind, "code");
		assert.equal(result.block.language, "Math");
		assert.equal(result.block.source, "line\n```\nline2");
	});

	it("still shares the display-math sequence between a lowercase math fence and $$ blocks", () => {
		const blocks = listEditableMarkdownBlocks("```math\na\n```\n\n$$\nb\n$$\n");
		assert.deepEqual(blocks.map(block => [block.kind, block.index, block.source]), [
			["display-math", 0, "a"],
			["display-math", 1, "b"],
		]);
	});

	it("numbers a Math fence and a following js fence as code while $$ stays display math", () => {
		const doc = "```Math\na\n```\n\n```js\nb\n```\n\n$$\nx\n$$\n";
		const blocks = listEditableMarkdownBlocks(doc);
		assert.deepEqual(blocks.map(brief), ["code#0", "code#1", "display-math#0"]);
		assert.deepEqual(blocks.filter(block => block.kind === "code").map(block => [block.index, block.language, block.source]), [
			[0, "Math", "a"],
			[1, "js", "b"],
		]);
		assert.deepEqual(blocks.filter(block => block.kind === "display-math").map(block => [block.index, block.source]), [
			[0, "x"],
		]);
	});
});

describe("replaceEditableMarkdownBlock — validation and no-op", () => {
	it("rejects a stale expectedSource", () => {
		const result = replaceEditableMarkdownBlock(DOC, {
			kind: "code", index: 0, expectedSource: "const stale = 1;", source: "const y = 2;",
		});
		assert.equal(result.ok, false);
		assert.equal(result.error, "The block changed. Reload and try again.");
	});

	it("rejects an out-of-range index", () => {
		const result = replaceEditableMarkdownBlock(DOC, {
			kind: "code", index: 5, expectedSource: "const x = 1;", source: "const y = 2;",
		});
		assert.equal(result.ok, false);
		assert.match(result.error, /no longer exists/);
	});

	it("rejects a negative or non-integer index and an unknown kind", () => {
		for (const index of [-1, 1.5]) {
			const result = replaceEditableMarkdownBlock(DOC, { kind: "code", index, expectedSource: "const x = 1;", source: "y" });
			assert.equal(result.ok, false);
		}
		const unknown = replaceEditableMarkdownBlock(DOC, {
			kind: "unknown" as never, index: 0, expectedSource: "x", source: "y",
		});
		assert.equal(unknown.ok, false);
		assert.match(unknown.error, /Unknown block kind/);
	});

	it("no-op replacement reproduces the same source and identical markdown", () => {
		const simple = "para\n\n```js meta=1\ncode\n```\n\n$$\nx\n$$\n\nend $y$ tail\n";
		const blocks = listEditableMarkdownBlocks(simple);
		let markdown = simple;
		for (const block of blocks) {
			const result = replaceEditableMarkdownBlock(markdown, {
				kind: block.kind, index: block.index, expectedSource: block.source, source: block.source,
			});
			assert.ok(result.ok, `${block.kind}#${block.index}`);
			assert.equal(result.block.source, block.source);
			assert.equal(result.markdown, simple);
			markdown = result.markdown;
		}
	});
});

describe("legacy math delimiter alignment", () => {
	it("aligns display math indices with the transformed markdown the client renders", () => {
		const raw = "\\[x\\]\n\n$$\ny\n$$";
		const transformed = transformMathDelimiters(raw);
		assert.equal(transformed, "$$\nx\n$$\n\n$$\ny\n$$");
		const client = listEditableMarkdownBlocks(transformed);
		const server = listEditableMarkdownBlocks(raw);
		assert.deepEqual(server.map(block => [block.kind, block.index, block.source]), [
			["display-math", 0, "x"],
			["display-math", 1, "y"],
		]);
		assert.deepEqual(server.map(block => [block.kind, block.index, block.source]), client.map(block => [block.kind, block.index, block.source]));

		const result = replaceEditableMarkdownBlock(raw, {
			kind: "display-math", index: 1, expectedSource: "y", source: "z",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "\\[x\\]\n\n$$\nz\n$$");
		assert.equal(result.block.index, 1);
		assert.equal(result.block.source, "z");
	});

	it("heals a raw-index mismatch by locating the unique block with the expected source", () => {
		const raw = "\\[x\\]\n\n$$\ny\n$$";
		const result = replaceEditableMarkdownBlock(raw, {
			kind: "display-math", index: 0, expectedSource: "y", source: "z",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "\\[x\\]\n\n$$\nz\n$$");
		assert.equal(result.block.index, 1);
	});

	it("replaces a legacy inline span locally without touching other legacy spans", () => {
		const raw = "a \\(b\\) and $c$ and \\(d\\)";
		const blocks = listEditableMarkdownBlocks(raw);
		assert.deepEqual(blocks.filter(block => block.kind === "inline-math").map(block => block.source), ["b", "c", "d"]);
		const result = replaceEditableMarkdownBlock(raw, {
			kind: "inline-math", index: 0, expectedSource: "b", source: "e",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "a $e$ and $c$ and \\(d\\)");
		assert.equal(result.block.source, "e");
	});

	it("treats an indented legacy display span as inline math (matching the transform)", () => {
		const raw = "- item\n\n  \\[x\\]\n";
		assert.equal(transformMathDelimiters(raw), "- item\n\n  $$x$$\n");
		const blocks = listEditableMarkdownBlocks(raw);
		assert.deepEqual(blocks.map(block => [block.kind, block.source]), [["inline-math", "x"]]);
		const result = replaceEditableMarkdownBlock(raw, {
			kind: "inline-math", index: 0, expectedSource: "x", source: "y",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "- item\n\n  $y$\n");
	});

	it("ignores empty legacy spans (left untouched by the transform)", () => {
		assert.deepEqual(listEditableMarkdownBlocks("\\[\\]"), []);
		assert.deepEqual(listEditableMarkdownBlocks("\\(\\)"), []);
	});

	it("leaves unrelated legacy spans byte-identical when editing a code block", () => {
		const raw = "\\[x\\]\n\n```js\nold\n```\n\n\\(y\\) tail";
		const result = replaceEditableMarkdownBlock(raw, {
			kind: "code", index: 0, expectedSource: "old", source: "new",
		});
		assert.ok(result.ok);
		assert.equal(result.markdown, "\\[x\\]\n\n```js\nnew\n```\n\n\\(y\\) tail");
	});
});
