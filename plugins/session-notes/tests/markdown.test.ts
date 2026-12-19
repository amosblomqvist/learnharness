import assert from "node:assert/strict";
import { test } from "node:test";
import { projectMarkdown, renderSpans } from "../src/markdown.ts";

test("maps parsed heading, inline code/math, display math, Mermaid and table to exact source offsets", () => {
  const lines = ["# Title ###  ", "Intro 🚀 with `a$b` and $a^2$.", "$$\na + b\n$$", "~~~mermaid\nflowchart LR\nA-->B\n~~~", "| A | B |\n|---|---|\n| 1 | 2 |"];
  const text = lines.join("\n\n");
  const spans = renderSpans(text);
  assert.deepEqual(spans.map(span => [span.block, span.source]), [
    [true, lines[0]], [false, "`a$b`"], [false, "$a^2$"], [true, lines[2]], [true, lines[3]], [true, lines[4]],
  ]);
  for (const [i, span] of spans.entries()) {
    assert.equal(text.slice(span.from, span.to), span.source);
    if (i) assert.ok(spans[i - 1]!.to <= span.from);
  }
});

test("recognizes longer fences and leaves unfinished fences and contextual references as source", () => {
  assert.deepEqual(renderSpans("```ts\nunfinished"), []);
  assert.deepEqual(renderSpans("$$\na^2"), []);
  assert.deepEqual(renderSpans("Escaped \\$5 and unclosed $x").map(span => span.source), ["\\$"]);
  assert.deepEqual(renderSpans("Unclosed \\(x and \\[y"), []);
  assert.deepEqual(renderSpans("# [a][ref]\n\n[ref]: https://example.test/"), []);
  const text = "````text\n```\na\n```\n````";
  assert.deepEqual(renderSpans(text).map(span => span.source), [text]);
});

test("retains nested spans for local reveal without rendering them twice in the inactive parent", () => {
  const text = "Heading **weight and $x$**\n==========================";
  const heading = renderSpans(text)[0]!;
  assert.equal(heading.source, text);
  assert.equal(heading.children[0]?.source, "**weight and $x$**");
  assert.equal(heading.children[0]?.children[0]?.source, "$x$");
});

test("maps glyph boundaries inside headings, code rows and GFM cells, not onto Markdown punctuation", () => {
  const text = "# Proof **heading** &alpha;\n\n```ts\n  const answer = 42;\n```\n\n| Key | Value |\n|---|---|\n| Proof | 42 |";
  const [heading, code, table] = renderSpans(text);
  const name = heading?.caret?.text[0];
  assert.equal(name?.value, "Proof heading α");
  assert.equal(name?.offsets[10], text.indexOf("heading") + 4);
  assert.equal(name?.offsets[14], text.indexOf("&alpha;"));
  assert.equal(code?.caret?.text[0]?.offsets[15], text.indexOf("="));
  assert.equal(table?.caret?.text[3]?.offsets[1], text.lastIndexOf("42") + 1);
});

test("keeps complete legacy math, escapes, entities, multiline code and image source exactly", () => {
  const text = String.raw`Legacy \(a+b\), &alpha;, \* escaped, ![alt](https://example.test/image.png).` +
    "\n\n`line\nspan`\n\n" + String.raw`\[x^2\]`;
  assert.deepEqual(renderSpans(text).map(span => [span.block, text.slice(span.from, span.to)]), [
    [false, String.raw`\(a+b\)`], [false, "&alpha;"], [false, String.raw`\*`],
    [false, "![alt](https://example.test/image.png)"], [false, "`line\nspan`"], [true, String.raw`\[x^2\]`],
  ]);
  assert.deepEqual(renderSpans("`\\(literal\\)`\n\n[link](https://example.test/\\(url\\))").map(span => span.source), [
    "`\\(literal\\)`", "[link](https://example.test/\\(url\\))",
  ]);
});

test("opening a list or quote leaves its untouched inline children available for rendering", () => {
  const text = "> Quote **bold** and $x$.\n>\n> - Second `part` with **more**.";
  const quote = renderSpans(text)[0];
  assert.equal(quote?.block, true);
  assert.deepEqual(quote?.children.map(child => child.source), ["**bold**", "$x$", "`part`", "**more**"]);
});

test("layout metadata tracks quotation, list depth, ordered markers and explicit continuations without moving text", () => {
  const text = "# Heading\n\n> - Outer text.\n>   Continuation.\n>   1. Deeper text.\n>   2. Another.\n> - Back out.";
  const { lines } = projectMarkdown(text);
  assert.equal(lines[0]?.heading, 1);
  assert.equal(lines[1]?.gap, "quote");
  assert.deepEqual(lines.slice(2).map(line => [line.quote, line.list, line.marker, line.top, line.bottom, line.text.slice(0, line.prefix)]), [
    [1, 1, "bullet", 1, 0, "> - "],
    [1, 1, undefined, 0, 0, ">   "],
    [1, 2, "1", 1, 1, ">   1. "],
    [1, 2, "2", 1, 2, ">   2. "],
    [1, 1, "bullet", 1, 1, "> - "],
  ]);
  for (const { from, text: line } of lines) assert.equal(text.slice(from, from + line.length), line);
});

test("keeps block spans from swallowing a following line", () => {
  const cases = [
    ["> ```js\n> x\n- a", [[0, 12], [12, 15]]],
    ["> $$\n> x\n- a", [[0, 9], [9, 12]]],
    ["> ~~~js\n> x\n- a", [[0, 12], [12, 15]]],
  ] as const;
  for (const [text, expected] of cases) {
    const spans = projectMarkdown(text).spans;
    assert.deepEqual(spans.map(span => [span.from, span.to]), expected);
    assert.deepEqual(spans.map(span => span.kind), ["blockquote", "list"]);
    for (const [i, span] of spans.entries()) {
      assert.equal(text.slice(span.from, span.to), span.source);
      if (i) assert.ok(spans[i - 1]!.to <= span.from);
    }
  }
  assert.deepEqual(renderSpans("~~~js\nx\n- a"), []);
});

test("projects exact complete fence bodies and gives only code and revealed diagrams code layout", () => {
  const text = ["🚀 Heading", "  ```TS meta\n  const planet = '🌘';\n\tplanet;\n  ```",
    "~~~mermaid\nflowchart LR\nA-->B\n~~~", "$$\ny^2 = z\n$$", "\\[\na+b\n\\]", "> ```js\n> x\n> ```", "```js\nincomplete"].join("\n\n");
  const { lines, fences, spans } = projectMarkdown(text);
  assert.deepEqual(fences.map(fence => [fence.language, fence.reveal, text.slice(fence.bodyFrom, fence.bodyTo)]), [
    ["TS", false, "  const planet = '🌘';\n\tplanet;"], ["mermaid", true, "flowchart LR\nA-->B"],
  ]);
  assert.deepEqual(lines.filter(line => line.code).map(line => [line.code?.part, line.code?.marker, line.code?.reveal?.kind]), [
    ["open", true, undefined], ["body", false, undefined], ["body", false, undefined], ["close", true, undefined],
    ["open", true, "diagram"], ["body", false, "diagram"], ["body", false, "diagram"], ["close", true, "diagram"],
  ]);
  assert.equal(spans.find(span => span.kind === "math")?.source, "$$\ny^2 = z\n$$");
  assert.equal(spans.find(span => span.source.startsWith("\\["))?.block, true);
});
