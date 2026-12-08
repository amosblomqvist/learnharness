import assert from "node:assert/strict";
import { test } from "node:test";
import { repairMathForDisplay, restoreMathEscapes, transformMathDelimiters } from "../src/core/math-delims.ts";

const math = String.raw;
test("document paragraphs and display framing recover without interpreting n-commands as newlines", () => {
	const source = math`First.\n\nSecond: $\nabla f\neq0$.\n\n$$\n\frac{1}{2}\n$$`;
	assert.equal(repairMathForDisplay(source), "First.\n\nSecond: " + math`$\nabla f\neq0$.` + "\n\n$$\n" + math`\frac{1}{2}` + "\n$$");
});
test("literal document escapes fused to unknown math commands use document context", () => {
	const source = math`Jacobian:\n\n$$\nJ=\begin{pmatrix}1&2\\3&4\end{pmatrix}\n$$`;
	assert.equal(repairMathForDisplay(source), "Jacobian:\n\n$$\n" + math`J=\begin{pmatrix}1&2\\3&4\end{pmatrix}` + "\n$$");
});
test("encoded environment profiles decode row separators by their factor, not to one slash", () => {
	for (const [source, expected] of [
		[math`$\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$`, math`$\begin{pmatrix}a&b\\c&d\end{pmatrix}$`],
		[math`$\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}$`, math`$\begin{pmatrix}1&2\\3&4\end{pmatrix}$`],
		[math`$\\begin{pmatrix}a&b\\\\\\nabla f&d\\end{pmatrix}$`, math`$\begin{pmatrix}a&b\\\nabla f&d\end{pmatrix}$`],
		[math`$\\substack{a\\\\beta}$`, math`$\substack{a\\beta}$`],
	] as const) {
		assert.equal(repairMathForDisplay(source), expected);
		assert.equal(repairMathForDisplay(expected), expected);
	}
});
test("native substack rows and literal document escapes in genuine comments remain literal", () => {
	const source = math`$\substack{a\\beta}$`;
	assert.equal(repairMathForDisplay(source), source);
	const comment = "$x % " + math`literal \n\n` + "\ny$";
	assert.equal(repairMathForDisplay(comment), comment);
});
test("inline lost prefixes recover only known full commands; display newlines remain whitespace", () => {
	assert.equal(repairMathForDisplay("$\nabla f$"), math`$\nabla f$`);
	assert.equal(repairMathForDisplay("$x+\ny$"), "$x+\ny$");
	assert.equal(repairMathForDisplay("$x+\nu$"), math`$x+\nu$`); // approved typical-inline-authoring policy
	assert.equal(repairMathForDisplay("$$\nabla f\n$$"), "$$\nabla f\n$$"); // display source whitespace
});
test("physical display newlines and genuine row breaks/comments survive", () => {
	const source = "$$\n" + math`\begin{aligned}a&=b\\% row comment` + "\nc&=d\end{aligned}\n$$";
	assert.equal(repairMathForDisplay(source), source);
});
test("proper nu survives every context, including fields with document escapes", () => {
	for (const source of [math`$\nu$`, "$$\n" + math`\nu` + "\n$$", math`$\nabla f+\nu+\neq$`]) {
		assert.equal(repairMathForDisplay(source), source);
	}
	assert.equal(repairMathForDisplay(math`First.\n\n$\nu$`), "First.\n\n" + math`$\nu$`);
	assert.equal(repairMathForDisplay("$$\nu\n$$"), "$$\nu\n$$"); // LF + variable u in display
});
test("tabs recover known commands including to, not arbitrary whitespace", () => {
	assert.equal(repairMathForDisplay("$$\nx\t+\ty\n$$"), "$$\nx\t+\ty\n$$");
	assert.equal(repairMathForDisplay("$a\to b$"), math`$a\to b$`);
	assert.equal(repairMathForDisplay("$$\na\to b\n$$"), "$$\n" + math`a\to b` + "\n$$");
	assert.equal(repairMathForDisplay("$$\r\nx+1\r\n$$"), "$$\r\nx+1\r\n$$");
});
test("Markdown containers protect literal code and do not swallow following content", () => {
	for (const source of [
		"> ~~~text\n> " + math`$\\alpha$ \n\n` + "\n> ~~~",
		"> > ~~~text\n> > " + math`$\\alpha$` + "\n> > ~~~",
		"- ~~~text\n  " + math`$\\alpha$` + "\n  ~~~",
		"> ~~~text\n> " + math`$\\alpha$` + "\n\n~~~text\n" + math`$\\beta$` + "\n~~~",
	]) {
		assert.equal(repairMathForDisplay(source), source);
		assert.equal(transformMathDelimiters(source), source);
		assert.equal(repairMathForDisplay(source + "\n\n" + math`$\\gamma$`), source + "\n\n" + math`$\gamma$`);
	}
});
test("numeric percentages recover, including percentages inside text groups", () => {
	for (const [source, expected] of [
		[math`$60\\%$`, math`$60\%$`],
		[math`$50\\%+10\\%=60\\%$`, math`$50\%+10\%=60\%$`],
		[math`$\text{ (50\\%)}$`, math`$\text{ (50\%)}$`],
	] as const) assert.equal(repairMathForDisplay(source), expected);
});
test("numeric row breaks followed by genuine comments are not percentage escapes", () => {
	const source = "$60\\\\% explanation of this row\nx$";
	assert.equal(repairMathForDisplay(source), source);
	const ambiguous = math`$x\\%$`;
	assert.equal(repairMathForDisplay(ambiguous), ambiguous);
});
test("inline and fenced code retain all bytes, including legacy delimiters and actual control characters", () => {
	const code = "```text\n\\(x\nabla\\)\n\\n\\n\n```\n" + "`" + math`\n\n $60\\%$ \(x\)` + "`";
	assert.equal(repairMathForDisplay(code), code);
	assert.equal(restoreMathEscapes(code), code);
});
test("math matching cannot consume a blank paragraph or a code span", () => {
	const source = "Price $5.\n\nThen $x$ and `code` remains.";
	assert.equal(repairMathForDisplay(source), source);
	assert.equal(repairMathForDisplay("$not `code` math$"), "$not `code` math$");
});
test("Windows paths and correctly written n-commands are not document escapes", () => {
	const source = math`Path C:\new\notes; symbols $\nu+\ni+\neq+\nabla f$.\n\nNext paragraph.`;
	assert.equal(repairMathForDisplay(source), math`Path C:\new\notes; symbols $\nu+\ni+\neq+\nabla f$.` + "\n\nNext paragraph.");
});
test("declared n-prefixed macros are commands, not document escapes", () => {
	const source = math`$\newcommand{\nThing}{x}\nThing$.\n\nNext.`;
	assert.equal(repairMathForDisplay(source), math`$\newcommand{\nThing}{x}\nThing$.` + "\n\nNext.");
});
test("partial recovery cannot turn otherwise parseable TeX into a missing-argument error", () => {
	const source = math`$x\\frac{a}$`;
	assert.equal(repairMathForDisplay(source), source);
});
test("legacy compatibility and recovery share code barriers, including tilde and indentation", () => {
	for (const source of ["    " + math`\(x\) \n\n`, "\\[\n~~~tex\n" + math`\n\n \(x\)` + "\n\\]\n~~~"]) {
		assert.equal(repairMathForDisplay(source), source);
		assert.equal(transformMathDelimiters(source), source);
	}
	const comment = "$60% " + math`\n\n` + "\nx$";
	assert.equal(repairMathForDisplay(comment), comment);
});
test("escaped fenced code blocks recover with physical newlines and language tags", () => {
	const sqlQuestion =
		"Consider the following SQL query:\\n\\n```sql\\nSELECT *\\nFROM users u\\nLEFT JOIN orders o ON u.id = o.user_id\\nWHERE o.status = 'PENDING';\\n```\\n\\nWhat is the behavioral impact of the `WHERE o.status = 'PENDING'` clause on this `LEFT JOIN`?";
	const expectedSql =
		"Consider the following SQL query:\n\n```sql\nSELECT *\nFROM users u\nLEFT JOIN orders o ON u.id = o.user_id\nWHERE o.status = 'PENDING';\n```\n\nWhat is the behavioral impact of the `WHERE o.status = 'PENDING'` clause on this `LEFT JOIN`?";
	assert.equal(repairMathForDisplay(sqlQuestion), expectedSql);
	assert.equal(repairMathForDisplay(expectedSql), expectedSql);

	const isolatedFence = "```python\\ndef solve(n):\\n    return n * 2\\n```";
	const expectedPython = "```python\ndef solve(n):\n    return n * 2\n```";
	assert.equal(repairMathForDisplay(isolatedFence), expectedPython);
	assert.equal(repairMathForDisplay(expectedPython), expectedPython);
});
test("recovery converges after one pass, including multiple debris characters", () => {
	for (const source of ["$\forall x,\theta+\to$", math`First.\n\n$$\nJ=\\frac{1}{2}+60\\%\n$$`,
		math`$\begin{pmatrix}a&b\\c&d\end{pmatrix}$`, "```text\n\\(\nabla\\)\n```", "$\nabla f$",
	]) {
		const once = repairMathForDisplay(source);
		assert.equal(repairMathForDisplay(once), once);
	}
});
test("physical display layouts with a formula on a fence line are framed (#388)", () => {
	const framed = "Sum:\n$$\n" + math`\sum\frac{3}{5^n}` + "\n=" + math`\frac35` + "\n$$\nThen $S$.";
	for (const source of [
		"Sum:\n$$" + math`\sum\frac{3}{5^n}` + "\n=" + math`\frac35` + "$$\nThen $S$.", // opener line holds the formula, close ends a line
		"Sum:\n$$\n" + math`\sum\frac{3}{5^n}` + "\n=" + math`\frac35` + "$$\nThen $S$.", // close ends a formula line
		"Sum:\n$$" + math`\sum\frac{3}{5^n}` + "\n=" + math`\frac35` + "\n$$\nThen $S$.", // opener line holds the formula
	]) {
		assert.equal(repairMathForDisplay(source), framed);
		assert.equal(repairMathForDisplay(framed), framed);
	}
	assert.equal(repairMathForDisplay("$$a\n=b$$\ntext\n$$\nc\n=d$$"), "$$\na\n=b\n$$\ntext\n$$\nc\n=d\n$$");
	assert.equal(repairMathForDisplay("$$$a\n=b$$$"), "$$$\na\n=b\n$$$");
});
test("display framing leaves valid, unclosed, nested and literal layouts as written", () => {
	for (const source of [
		"$$\na\n=b\n$$",
		"$$a$$ and text",
		"$$a\n=b", // unclosed, e.g. still streaming
		"$$a\n=b$", // partial close while streaming
		"$$a\n\n=b$$", // a blank line ends the search
		"$$a\n=b$$ and more", // prose after the close
		"$$a\n=b\\$$", // escaped dollar
		"- item\n  $$a\n  =b$$",
		"> $$a\n> =b$$",
		"```\n$$a\n=b$$\n```",
		"`$$a`\n=b$$",
	]) assert.equal(repairMathForDisplay(source), source);
});

test("over-escaped control spaces before units recover while genuine row breaks stay intact", () => {
	const unitQuestion = math`某材料电导率 $\\sigma = 10^{6}\\ \\text{S/m}$（课件 p. 91 第一题的数值）。用它做一根长 $l = 2\\ \\text{m}$、横截面积 $A = 10^{-6}\\ \\text{m}^2$（$1\\ \\text{mm}^2$）的导线，电阻 $R$ 是多少？`;
	const expectedQuestion = math`某材料电导率 $\sigma = 10^{6}\ \text{S/m}$（课件 p. 91 第一题的数值）。用它做一根长 $l = 2\ \text{m}$、横截面积 $A = 10^{-6}\ \text{m}^2$（$1\ \text{mm}^2$）的导线，电阻 $R$ 是多少？`;
	assert.equal(repairMathForDisplay(unitQuestion), expectedQuestion);
	assert.equal(repairMathForDisplay(expectedQuestion), expectedQuestion);

	for (const [source, expected] of [
		[math`$R = 2\\times10^{12}\\ \\Omega$`, math`$R = 2\times10^{12}\ \Omega$`],
		[math`$\\lambda = 1.55\\ \\mu\\text{m}$`, math`$\lambda = 1.55\ \mu\text{m}$`],
		["$$\n" + math`p = \\frac{10^{20}}{10^{16}} = 10^{4}\\ \\text{cm}^{-3}` + "\n$$", "$$\n" + math`p = \frac{10^{20}}{10^{16}} = 10^{4}\ \text{cm}^{-3}` + "\n$$"],
		[math`$l = 2\\\\ \\\\text{m}$`, math`$l = 2\ \text{m}$`],
		[math`$\\begin{aligned} l &= 2\\ \\text{m} \\\\ A &= 10^{-6}\\ \\text{m}^2 \\end{aligned}$`, math`$\begin{aligned} l &= 2\ \text{m} \\ A &= 10^{-6}\ \text{m}^2 \end{aligned}$`],
		[math`$\\sigma = 10^{6}\\ S/m$`, math`$\sigma = 10^{6}\ S/m$`],
	] as const) {
		const repaired = repairMathForDisplay(source);
		assert.equal(repaired, expected);
		assert.equal(repairMathForDisplay(repaired), repaired);
	}

	assert.equal(repairMathForDisplay(math`$a \\ \text{where } b$`), math`$a \\ \text{where } b$`);
	assert.equal(repairMathForDisplay(math`$a \\ 2$`), math`$a \\ 2$`);
	assert.equal(
		repairMathForDisplay("$$\n" + math`\\begin{pmatrix}1 & 2 \\ 3 & 4\\end{pmatrix}` + "\n$$"),
		"$$\n" + math`\begin{pmatrix}1 & 2 \\ 3 & 4\end{pmatrix}` + "\n$$",
	);
});

test("control-space recovery requires unit-like evidence and keeps genuine rows and comments", () => {
	for (const [source, expected] of [
		[math`$a \\ \\frac{b}{c}$`, math`$a \\ \frac{b}{c}$`],
		[math`$2\\ \\alpha$`, math`$2\\ \alpha$`],
		[math`$2\\ \\;$`, math`$2\\ \;$`],
		[math`$\\sigma = 2\\ x=3$`, math`$\sigma = 2\\ x=3$`],
		[math`$\\sigma = 2\\\\ m$`, math`$\sigma = 2\\\\ m$`],
		[math`$\\begin{aligned} x &= 1\\\\ \\text{m} &= 2\\end{aligned}$`, math`$\begin{aligned} x &= 1\\ \text{m} &= 2\end{aligned}$`],
	] as const) {
		assert.equal(repairMathForDisplay(source), expected);
		assert.equal(repairMathForDisplay(expected), expected);
	}
	for (const source of [
		math`$2\\ m$`,
		math`$2\\ \text{m}$`,
		math`$\begin{aligned} x &= 1\\ \text{m} &= 2\end{aligned}$`,
		math`$\substack{1\\ \text{m}}$`,
		"$$\nx % " + math`2\\ \\text{m}` + "\ny\n$$",
		"`" + math`$2\\ \\text{m}$` + "`",
	]) assert.equal(repairMathForDisplay(source), source);
});
