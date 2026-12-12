import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("ESLint hygiene configuration", () => {
	const eslint = new ESLint({ cwd: ROOT });

	it("un-ignores electron/ and scripts/ while still ignoring generated core-plugins/", async () => {
		assert.equal(await eslint.isPathIgnored(path.join(ROOT, "electron/main.cjs")), false);
		assert.equal(await eslint.isPathIgnored(path.join(ROOT, "scripts/run-tests.mjs")), false);
		assert.equal(await eslint.isPathIgnored(path.join(ROOT, "core-plugins/example/index.js")), true);
		assert.equal(await eslint.isPathIgnored(path.join(ROOT, "plugins/flashcards/dist/index.js")), true);
	});

	it("enforces react-hooks/rules-of-hooks as error and react-hooks/exhaustive-deps as warn", async () => {
		const sample = [
			'import { useEffect } from "react";',
			"export function LintProbe({ flag, count }: { flag: boolean; count: number }) {",
			"\tif (flag) {",
			"\t\tuseEffect(() => {",
			"\t\t\tconsole.log(count);",
			"\t\t}, []);",
			"\t}",
			"\tuseEffect(() => {",
			"\t\tconsole.log(count);",
			"\t}, []);",
			"\treturn <div>{count}</div>;",
			"}",
		].join("\n");

		const [result] = await eslint.lintText(sample, {
			filePath: path.join(ROOT, "components/__lint_probe__.tsx"),
		});
		assert.ok(result);

		const rulesOfHooks = result.messages.filter((m) => m.ruleId === "react-hooks/rules-of-hooks");
		const exhaustiveDeps = result.messages.filter((m) => m.ruleId === "react-hooks/exhaustive-deps");

		assert.ok(rulesOfHooks.length >= 1, "expected react-hooks/rules-of-hooks message");
		assert.equal(rulesOfHooks[0]!.severity, 2, "rules-of-hooks must be severity error (2)");
		assert.ok(exhaustiveDeps.length >= 1, "expected react-hooks/exhaustive-deps message");
		assert.equal(exhaustiveDeps[0]!.severity, 1, "exhaustive-deps must be severity warn (1)");
	});

	it("reports no-undef errors in electron/*.cjs", async () => {
		const sample = [
			"module.exports = function probe() {",
			"\treturn undeclaredSymbol + 1;",
			"};",
		].join("\n");

		const [result] = await eslint.lintText(sample, {
			filePath: path.join(ROOT, "electron/__lint_probe__.cjs"),
		});
		assert.ok(result);

		const noUndef = result.messages.filter((m) => m.ruleId === "no-undef");
		assert.equal(noUndef.length, 1);
		assert.equal(noUndef[0]!.severity, 2);
	});
});
