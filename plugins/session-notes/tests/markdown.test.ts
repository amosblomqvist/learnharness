import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSpans } from "../src/markdown.ts";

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

test("recognizes longer fences and leaves unfinished fences, escapes, and references out of detached widgets", () => {
  assert.deepEqual(renderSpans("```ts\nunfinished"), []);
  assert.deepEqual(renderSpans("$$\na^2"), []);
  assert.deepEqual(renderSpans("Escaped \\$5 and unclosed $x"), []);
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
