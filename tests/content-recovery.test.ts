import assert from "node:assert/strict";
import { test } from "node:test";
import { repairMathForDisplay, restoreMathEscapes, transformMathDelimiters } from "../src/core/math-delims.ts";

const math = String.raw;
test("over-escaped dollar delimiters with TeX evidence reopen as inline math", () => {
	// the weak-model dollar wobble: `$…$` authored as `\$…\$` is prose to
	// every span reader; a known command between the pair is the evidence.
	assert.equal(repairMathForDisplay(math`梯度 \$\nabla L\$ 指向损失上升最快的方向`), math`梯度 $\nabla L$ 指向损失上升最快的方向`);
	assert.equal(repairMathForDisplay(math`自洽: \$\theta \leftarrow \theta\$ 成立`), math`自洽: $\theta \leftarrow \theta$ 成立`);
	assert.equal(repairMathForDisplay(math`两个: \$\alpha\$ 与 \$\beta\$`), math`两个: $\alpha$ 与 $\beta$`);
	const once = repairMathForDisplay(math`梯度 \$\nabla L\$ 指向`);
	assert.equal(repairMathForDisplay(once), once);
	// The existing doubled-command heal still applies once the span is math.
	assert.equal(repairMathForDisplay(math`\$\\nabla L\$`), math`$\nabla L$`);
	// Inner escaped dollars remain literal TeX dollars, not closers.
	assert.equal(repairMathForDisplay(math`\$\text{Price: \$5}\$`), math`$\text{Price: \$5}$`);
	assert.equal(repairMathForDisplay(math`\$x = \alpha \cdot \$5\$`), math`$x = \alpha \cdot \$5$`);
	assert.equal(repairMathForDisplay(math`\$x = \alpha \$y\$`), math`$x = \alpha \$y$`);
	assert.equal(repairMathForDisplay(math`\$x = \alpha \$-5\$`), math`$x = \alpha \$-5$`);
	assert.equal(repairMathForDisplay(math`\$\alpha \$ \beta\$`), math`$\alpha \$ \beta$`);
	assert.equal(repairMathForDisplay(math`\$\sqrt \$ 2\$`), math`$\sqrt \$ 2$`);
	assert.equal(repairMathForDisplay(math`\$x = \alpha \$5 + \beta\$`), math`$x = \alpha \$5 + \beta$`);
	assert.equal(repairMathForDisplay(math`\$x = \$5 + \alpha\$`), math`$x = \$5 + \alpha$`);
	assert.equal(repairMathForDisplay(math`\$x = \$5 + \beta\$`), math`$x = \$5 + \beta$`);
	assert.equal(repairMathForDisplay(math`\$\text{cost} = \$5 + \$10\$`), math`$\text{cost} = \$5 + \$10$`);
	assert.equal(repairMathForDisplay(math`\$\text{cost} = \$5 + \$10 + \beta\$`), math`$\text{cost} = \$5 + \$10 + \beta$`);
	const eightInner = math`\$\left( ` + math`\alpha \$`.repeat(8) + math` \right)\$`;
	assert.equal(repairMathForDisplay(eightInner), math`$\left( ` + math`\alpha \$`.repeat(8) + math` \right)$`);
	const longInner = math`\$\left( ` + "x".repeat(2100) + math` \$ + \beta \right)\$`;
	assert.equal(repairMathForDisplay(longInner), math`$\left( ` + "x".repeat(2100) + math` \$ + \beta \right)$`);
	assert.equal(repairMathForDisplay(math`\$\sqrt \$ \$`), math`$\sqrt \$ $`);
	assert.equal(repairMathForDisplay(math`\$\frac{1} \$ \$`), math`$\frac{1} \$ $`);
	// Doubled over-escaped environments become valid after command healing.
	assert.equal(
		repairMathForDisplay(math`\$\\begin{matrix}1&2\\end{matrix}\$`),
		math`$\begin{matrix}1&2\end{matrix}$`,
	);
	// Valid adjacent pairs separated by amounts stay separate pairs.
	assert.equal(repairMathForDisplay(math`\$\alpha\$,\$\beta\$`), math`$\alpha$,$\beta$`);
	assert.equal(repairMathForDisplay(math`\$\alpha\$5\$\beta\$`), math`$\alpha$5$\beta$`);
	// A soft line break is still inline math; a blank paragraph boundary is not.
	assert.equal(repairMathForDisplay("\\$\\nabla\nf\\$"), "$\\nabla\nf$");
});
test("long unparseable escaped-dollar runs avoid repeated full parses", () => {
	const source = math`\$\alpha \left( ` + math`\$ `.repeat(6000);
	assert.equal(repairMathForDisplay(source), source);
});
test("repeated parseable inner-price candidates stay bounded and idempotent", () => {
	const source = math`\$\alpha ` + math`\$5`.repeat(1000);
	const healed = repairMathForDisplay(source);
	assert.equal(healed, math`$\alpha ` + math`\$5`.repeat(999) + "$5");
	assert.equal(repairMathForDisplay(healed), healed);
});
test("literal-dollar prose and escaped display dollars stay untouched", () => {
	const prices = math`会员价 \$5 和 \$10`;
	assert.equal(repairMathForDisplay(prices), prices);
	const lone = math`仅一个 \$,无配对`;
	assert.equal(repairMathForDisplay(lone), lone);
	const unknown = math`\$5 和 \unknowncommand\$`;
	assert.equal(repairMathForDisplay(unknown), unknown);
	const display = math`\$\$\nabla f\$\$`;
	assert.equal(repairMathForDisplay(display), display);
	const blankLine = "\\$\\nabla\n\nf\\$";
	assert.equal(repairMathForDisplay(blankLine), blankLine);
	const literalThenMath = math`\$5 和 \$\nabla L\$`;
	assert.equal(repairMathForDisplay(literalThenMath), math`\$5 和 $\nabla L$`);
	const mixedPrices = math`\$5 和 \$\alpha\$`;
	assert.equal(repairMathForDisplay(mixedPrices), math`\$5 和 $\alpha$`);
	const mixedPricesOr = math`\$5 and \$10 or \$\alpha\$`;
	assert.equal(repairMathForDisplay(mixedPricesOr), math`\$5 and \$10 or $\alpha$`);
	const pairThenPrice = math`\$\nabla L\$ x \$5`;
	assert.equal(repairMathForDisplay(pairThenPrice), math`$\nabla L$ x \$5`);
	const pairThenNumber = math`\$\theta\$ 5 \$10`;
	assert.equal(repairMathForDisplay(pairThenNumber), math`$\theta$ 5 \$10`);
	const unbalancedOpen = math`\$5 { \$\alpha\$`;
	assert.equal(repairMathForDisplay(unbalancedOpen), math`\$5 { $\alpha$`);
	const unbalancedClose = math`\$5 } \$\alpha\$`;
	assert.equal(repairMathForDisplay(unbalancedClose), math`\$5 } $\alpha$`);
	const priceThenFormula = math`Price \$5, formula \$2\sqrt{x}\$`;
	assert.equal(repairMathForDisplay(priceThenFormula), math`Price \$5, formula $2\sqrt{x}$`);
	const priceThenDigitFormula = math`\$5 and \$10\alpha\$`;
	assert.equal(repairMathForDisplay(priceThenDigitFormula), math`\$5 and $10\alpha$`);
	const pairThenLiteralPair = math`\$\alpha\$ x \$z\$`;
	assert.equal(repairMathForDisplay(pairThenLiteralPair), math`$\alpha$ x \$z\$`);
	const pairThenLoneLiteral = math`\$\nabla L\$ x \$y`;
	assert.equal(repairMathForDisplay(pairThenLoneLiteral), math`$\nabla L$ x \$y`);
	const pairThenSpacedLone = math`\$\nabla L\$ x \$ y`;
	assert.equal(repairMathForDisplay(pairThenSpacedLone), math`$\nabla L$ x \$ y`);
	const pairThenSpacedPrice = math`\$\alpha\$ x \$ 5`;
	assert.equal(repairMathForDisplay(pairThenSpacedPrice), math`$\alpha$ x \$ 5`);
	const innerLiteralTrailingProse = math`\$\alpha \$ \beta\$ x`;
	assert.equal(repairMathForDisplay(innerLiteralTrailingProse), math`$\alpha \$ \beta$ x`);
	const blankBoundaryPair = math`\$\alpha\$` + "\n\nx\n\n" + math`\$z\$`;
	assert.equal(repairMathForDisplay(blankBoundaryPair), math`$\alpha$` + "\n\nx\n\n" + math`\$z\$`);
	const workingMath = math`$x = \$5$`;
	assert.equal(repairMathForDisplay(workingMath), workingMath);
	// Unescaped dollars in or adjacent to prose must not merge with healed spans.
	const adjacentAfter = math`$x$\$\alpha\$`;
	assert.equal(repairMathForDisplay(adjacentAfter), adjacentAfter);
	const adjacentBefore = math`\$\alpha\$$x$`;
	assert.equal(repairMathForDisplay(adjacentBefore), adjacentBefore);
	const unescapedCurrency = "价格 $5 和 " + math`\$\alpha\$`;
	assert.equal(repairMathForDisplay(unescapedCurrency), unescapedCurrency);
	const spacedMath = math`$x$ \$\alpha\$`;
	assert.equal(repairMathForDisplay(spacedMath), math`$x$ $\alpha$`);
	// Adjacent legacy math spans are never merged into an adjacent dollar run.
	const legacyAfter = math`\$\alpha\$\(\beta\)`;
	assert.equal(repairMathForDisplay(legacyAfter), legacyAfter);
	const legacyBefore = math`\(\beta\)\$\alpha\$`;
	assert.equal(repairMathForDisplay(legacyBefore), legacyBefore);
	const spacedLegacy = math`\$\alpha\$ \(\beta\)`;
	assert.equal(repairMathForDisplay(spacedLegacy), math`$\alpha$ \(\beta\)`);
});
test("code spans keep over-escaped dollars literal", () => {
	const source = "写法: `" + math`\$\theta\$` + "` 原样保留";
	assert.equal(repairMathForDisplay(source), source);
	const fence = "```text\n" + math`\$\theta\$` + "\n```";
	assert.equal(repairMathForDisplay(fence), fence);
});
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
