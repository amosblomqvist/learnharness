import test from "node:test";
import assert from "node:assert/strict";
import { boundTexError, CJK_TEXT_ERROR, texErrorMessage, TEX_ERROR_BYTES } from "../src/tex-diagnostics.ts";

function failure(log: string) { return Object.assign(new Error("TeX compilation failed."), { texLog: log }); }
/** The pinned engine's inputenc rejection, as logged: bytes >= 128 print as ^^xx. */
function unicodeFailure(codePoint: number, line: number, before: string, after: string) {
  const bytes = [...new TextEncoder().encode(String.fromCodePoint(codePoint))].map(byte => "^^" + byte.toString(16).padStart(2, "0")).join("");
  const hex = codePoint.toString(16).toUpperCase().padStart(4, "0");
  return failure(`! Package inputenc Error: Unicode character ${bytes} (U+${hex})\n(inputenc)                not set up for use with LaTeX.\n\nSee the inputenc package documentation for explanation.\nType  H <return>  for immediate help.\n ...                                      \n                                          \nl.${line + 1} ${before}${bytes}\n                                ${after}\n? \n! Emergency stop.`);
}
const cjkSource = "\\usepackage{circuitikz}\n\\begin{document}\n\\begin{circuitikz}\n\\node at (0,0) {中文标注};\n\\end{circuitikz}\n\\end{document}";

test("reports the actual TeX error and original source line, without console instructions or the full log", () => {
  const source = "\\usepackage{tikz}\n\\begin{document}\n\\unknowncommand\n\\end{document}";
  const error = failure("private preamble\n! Undefined control sequence.\nl.4 \\unknowncommand\n? \n! Emergency stop.\nprivate transcript tail");
  assert.equal(texErrorMessage(error, source), "TeX compilation failed: Undefined control sequence. Line 3: \\unknowncommand");
  assert.equal(texErrorMessage(failure("! Undefined control sequence.\r\nl.4 \\unknowncommand"), source.replaceAll("\n", "\r\n")), texErrorMessage(error, source));
});

test("keeps wrapped package diagnostics but omits engine help and unrelated transcript text", () => {
  const error = failure("! Package pgfkeys Error: I do not know the key '/tikz/unknown',\n to which you passed 'abc', and I am going to ignore it.\n\nSee the pgfkeys package documentation for explanation.\nType H <return> for immediate help.\n ...\nl.2 \\begin{tikzpicture}[unknown=abc]\n! Emergency stop.");
  const message = texErrorMessage(error, String.raw`\begin{tikzpicture}[unknown=abc]`);
  assert.match(message, /I do not know the key '\/tikz\/unknown', to which you passed 'abc'/);
  assert.match(message, /Line 1:/);
  assert.doesNotMatch(message, /See the|Type H|Emergency stop/);
});

test("missing logs and loader errors retain an honest bounded message; invalid line numbers invent no source context", () => {
  assert.equal(texErrorMessage(new Error("Failed to fetch local asset: 404"), ""), "Failed to fetch local asset: 404");
  assert.equal(texErrorMessage(failure(""), ""), "TeX compilation failed.");
  assert.equal(texErrorMessage(null, ""), "TeX rendering failed.");
  assert.equal(texErrorMessage(failure("! Package example Error: invalid option.\nl.2 \\packageInternalCommand"), "original source line"), "TeX compilation failed: Package example Error: invalid option.");
  for (const location of ["0", "1", "9999999"]) {
    assert.equal(texErrorMessage(failure(`! Undefined control sequence.\nl.${location} token`), "source"), "TeX compilation failed: Undefined control sequence.");
  }
});

test("diagnostics are bounded in UTF-8, remove control characters, and leave markup inert for the host's text boundary", () => {
  for (const text of ["x".repeat(5000), "🙂".repeat(2000), "é".repeat(2000)]) {
    const bounded = boundTexError(text);
    assert.ok(new TextEncoder().encode(bounded).length <= TEX_ERROR_BYTES);
    assert.ok(bounded.endsWith("…"));
    assert.doesNotMatch(bounded, /�/);
  }
  assert.equal(boundTexError("\u0000\u001b<script>alert(1)</script>\ntext"), "<script>alert(1)</script>\ntext");
  const message = texErrorMessage(failure("! " + "🙂".repeat(2000)), "");
  assert.ok(new TextEncoder().encode(message).length <= TEX_ERROR_BYTES);
});

test("Chinese, Japanese and Korean text inside a diagram gets a plain explanation, keeping the saved source line", () => {
  assert.equal(CJK_TEXT_ERROR, "Chinese, Japanese and Korean characters are not supported inside diagrams — keep labels in ASCII/LaTeX and put that text outside the block.");
  const node = String.raw`\node at (0,0) {`;
  assert.equal(texErrorMessage(unicodeFailure(0x4e2d, 4, node, "};"), cjkSource), `${CJK_TEXT_ERROR} Line 4: \\node at (0,0) {中文标注};`);
  // Full-width punctuation, CJK symbols, rarer ideographs, kana, Hangul and unit squares are CJK text too.
  for (const [codePoint, label] of [[0xff08, "（x）"], [0x3002, "x。"], [0x3400, "㐀"], [0x20bb7, "𠮷"], [0x2f00, "⼀"],
    [0x304b, "かな"], [0x30ab, "x カナ"], [0xac00, "가"], [0x33a1, "10 ㎡"], [0xff76, "ｶﾅ"]] as const) {
    const source = cjkSource.replace("中文标注", label);
    const before = node + label.slice(0, label.indexOf(String.fromCodePoint(codePoint)));
    assert.equal(texErrorMessage(unicodeFailure(codePoint, 4, before, "};"), source), `${CJK_TEXT_ERROR} Line 4: ${node}${label}};`, codePoint.toString(16));
  }
  // Block edges: Hangul jamo; strokes and katakana extensions; parenthesized Hangul and ideographs; circled Hangul,
  // ideographs and katakana; the Reiwa square and CJK compatibility squares; Hangul jamo extensions and syllables;
  // vertical and half-width punctuation; half-width katakana and Hangul; full-width signs; historic, small and squared kana.
  for (const codePoint of [0x1100, 0x11ff, 0x3040, 0x30ff, 0x3131, 0x318f, 0x31c0, 0x31f0, 0x31ff, 0x3200, 0x321e, 0x3220, 0x3247,
    0x3260, 0x327f, 0x3280, 0x32b0, 0x32c0, 0x32cc, 0x32cf, 0x32d0, 0x32fe, 0x32ff, 0x3300, 0x33ff, 0xa960, 0xa97f, 0xd7a3, 0xd7b0, 0xd7fb,
    0xfe10, 0xff01, 0xff64, 0xff65, 0xff9f, 0xffa0, 0xffdc, 0xffe5, 0x1aff0, 0x1b000, 0x1b122, 0x1b167, 0x1f200, 0x1f202]) {
    const label = "x" + String.fromCodePoint(codePoint);
    const source = cjkSource.replace("中文标注", label);
    assert.equal(texErrorMessage(unicodeFailure(codePoint, 4, node + "x", "};"), source), `${CJK_TEXT_ERROR} Line 4: ${node}${label}};`, codePoint.toString(16));
  }
  // A line the engine's excerpt does not match is never invented.
  assert.equal(texErrorMessage(unicodeFailure(0x4e2d, 4, node, "};"), "unrelated source"), CJK_TEXT_ERROR);
  const long = cjkSource.replace("中文标注", "中".repeat(1000));
  const bounded = texErrorMessage(unicodeFailure(0x4e2d, 4, node, "};"), long);
  assert.ok(bounded.startsWith(CJK_TEXT_ERROR + " Line 4: "));
  assert.ok(new TextEncoder().encode(bounded).length <= TEX_ERROR_BYTES);
});

test("other unsupported characters keep the package diagnostic, now matched to their source line", () => {
  // Scripts that sit beside the Hangul blocks are not CJK text.
  const neighbours = [0x10ff, 0x1200, 0xa95f, 0xa980,
    // Gaps left inside the CJK blocks: Hangul/ideograph leftovers, the lone 0x321f, circled numbers, half-width symbols.
    0x3190, 0x319f, 0x321f, 0x3248, 0x325f, 0x32b1, 0x32bf, 0xffdd, 0xffe8].map(codePoint => [codePoint, String.fromCodePoint(codePoint)] as const);
  for (const [codePoint, label] of [[0x0416, "Ж"], [0x03b1, "α"], [0x1f600, "😀"], ...neighbours] as const) {
    const message = texErrorMessage(unicodeFailure(codePoint, 4, String.raw`\node at (0,0) {`, "};"), cjkSource.replace("中文标注", label));
    assert.match(message, /^TeX compilation failed: Package inputenc Error: Unicode character (\^\^[0-9a-f]{2})+ \(U\+[0-9A-F]+\) \(inputenc\)\s+not set up for use with LaTeX\./);
    assert.ok(message.endsWith(` Line 4: \\node at (0,0) {${label}};`), message);
  }
});

test("a shortened engine excerpt that starts inside a ^^ run still finds its source line", () => {
  const escaped = (text: string) => [...new TextEncoder().encode(text)].map(byte => byte < 128 ? String.fromCharCode(byte) : "^^" + byte.toString(16).padStart(2, "0")).join("");
  const node = String.raw`\node at (0,0) {`;
  const label = "xxx" + "é".repeat(10) + "咖";
  const source = cjkSource.replace("中文标注", label);
  // TeX drops the start of a long excerpt and prints "..." instead; the cut can land anywhere in an escape.
  const printed = escaped(node + label.slice(0, -1));
  for (let cut = printed.indexOf("x"); cut < printed.length; cut++) {
    assert.equal(texErrorMessage(unicodeFailure(0x5496, 4, "..." + printed.slice(cut), "};"), source), `${CJK_TEXT_ERROR} Line 4: ${node}${label}};`, printed.slice(cut));
  }
  // Only a fragment of the offending character left: nothing to match, so no line is claimed.
  const fragment = failure("! Package inputenc Error: Unicode character ^^e5^^92^^96 (U+5496)\n(inputenc)                not set up for use with LaTeX.\nl.5 ...^^92^^96\n                };");
  assert.equal(texErrorMessage(fragment, source), CJK_TEXT_ERROR);
});
