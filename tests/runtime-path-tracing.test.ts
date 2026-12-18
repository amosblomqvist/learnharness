/** Source guard for the experimentally verified Turbopack privacy boundary.
 * Path producers can trace data even without reads, and a later join can
 * reintroduce assets despite an upstream opt-out. Actual deployment behavior
 * is checked by the production payload guard and source-free smoke.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function paths(relative: string) {
	const text = fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
	const file = ts.createSourceFile(relative, text, ts.ScriptTarget.Latest, true);
	const calls: ts.CallExpression[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
			&& node.expression.expression.getText(file) === "path"
			&& ["join", "resolve"].includes(node.expression.name.text)) calls.push(node);
		ts.forEachChild(node, visit);
	};
	visit(file);
	const ignored = (call: ts.CallExpression) => /\/\*\s*turbopackIgnore:\s*true\s*\*\//.test(
		text.slice(call.expression.end, call.arguments[0]!.getStart(file)),
	);
	return { file, calls, ignored };
}

test("config opts out each mutable path producer, retaining the shipped prompt asset", () => {
	const { file, calls, ignored } = paths("config.ts");
	const prompt = calls.filter(call => ts.isPropertyAssignment(call.parent) && call.parent.name.getText(file) === "teacherPrompt");
	assert.equal(prompt.length, 1);
	assert.equal(ignored(prompt[0]!), false, "the built-in teacher prompt must remain traceable");
	const mutable = calls.filter(call => !prompt.includes(call));
	assert.ok(mutable.length > 0);
	for (const call of mutable) assert.ok(ignored(call), `Runtime path must not ship: ${call.getText(file)}`);
});

test("selected/imported custom theme filenames never become deployment assets", () => {
	const { file, calls, ignored } = paths("src/store/themes.ts");
	assert.equal(calls.length, 1);
	assert.ok(ignored(calls[0]!), `Runtime theme path must not ship: ${calls[0]!.getText(file)}`);
});

test("plugin runtime and background capture paths never become deployment assets", () => {
	for (const relative of ["src/server/plugins.ts", "src/agent/background-capture.ts"]) {
		const { file, calls, ignored } = paths(relative);
		const runtime = calls;
		assert.equal(runtime.length, relative === "src/server/plugins.ts" ? 5 : 2);
		for (const call of runtime) assert.ok(ignored(call), `Runtime path must not ship: ${call.getText(file)}`);
	}
});

test("independent plugin-data and provider-debug filename producers retain their opt-outs", () => {
	for (const [relative, matches, count] of [
		["src/store/plugin-data-paths.ts", (_call: ts.CallExpression) => true, 3],
		["src/store/plugin-task-records.ts", (call: ts.CallExpression) => call.arguments.length === 2 && ts.isStringLiteral(call.arguments[1]!) && call.arguments[1]!.text === "tasks", 2],
		["src/server/plugin-inference.ts", (call: ts.CallExpression) => call.arguments.length === 2 && ts.isStringLiteral(call.arguments[1]!) && call.arguments[1]!.text === "usage.jsonl", 1],
		["src/agent/provider-events.ts", (call: ts.CallExpression, file: ts.SourceFile) => call.arguments[0]?.getText(file) === "providerEventsDir.current", 1],
		["src/agent/tools/pdf-read.ts", (call: ts.CallExpression, file: ts.SourceFile) => call.arguments[0]?.getText(file) === "dir", 3],
	] as const) {
		const { file, calls, ignored } = paths(relative);
		const matched = calls.filter(call => matches(call, file));
		assert.equal(matched.length, count, `${relative}: expected independently traced runtime producers`);
		for (const call of matched) assert.ok(ignored(call), `${relative}: runtime data must not be traced`);
	}
});

test("headless browser-service spawn keeps its turbopackIgnore opt-out", () => {
	const text = fs.readFileSync(new URL("../src/agent/subagents/headless.ts", import.meta.url), "utf8");
	const file = ts.createSourceFile("src/agent/subagents/headless.ts", text, ts.ScriptTarget.Latest, true);
	const spawns: ts.CallExpression[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "spawn") spawns.push(node);
		ts.forEachChild(node, visit);
	};
	visit(file);
	assert.equal(spawns.length, 1);
	assert.match(text.slice(spawns[0]!.expression.end, spawns[0]!.arguments[0]!.getStart(file)), /\/\*\s*turbopackIgnore:\s*true\s*\*\//);
});

test("pdf-cache and pdf-ops runtime path producers opt out of Turbopack tracing while retaining pdfjs assets", () => {
	const cache = paths("src/agent/subagents/pdf-cache.ts");
	assert.ok(cache.calls.length >= 11, `expected all pdf-cache path calls, found ${cache.calls.length}`);
	for (const call of cache.calls) {
		assert.ok(cache.ignored(call), `pdf-cache runtime path must not be traced: ${call.getText(cache.file)}`);
	}

	const cacheText = fs.readFileSync(new URL("../src/agent/subagents/pdf-cache.ts", import.meta.url), "utf8");
	const cacheFile = ts.createSourceFile("src/agent/subagents/pdf-cache.ts", cacheText, ts.ScriptTarget.Latest, true);
	const fsCalls: ts.CallExpression[] = [];
	const visitFs = (node: ts.Node) => {
		if (
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression) &&
			node.expression.expression.getText(cacheFile) === "fs" &&
			["stat", "lstat", "open", "readdir", "mkdir", "unlink", "utimes", "rename"].includes(node.expression.name.text)
		) {
			fsCalls.push(node);
		}
		ts.forEachChild(node, visitFs);
	};
	visitFs(cacheFile);
	assert.ok(fsCalls.length > 0, "expected dynamic fs.* calls in pdf-cache.ts");
	for (const call of fsCalls) {
		assert.match(
			cacheText.slice(call.expression.end, call.arguments[0]!.getStart(cacheFile)),
			/\/\*\s*turbopackIgnore:\s*true\s*\*\//,
			`pdf-cache fs call must opt out of tracing: ${call.getText(cacheFile)}`,
		);
	}

	const ops = paths("src/agent/subagents/pdf-ops.ts");
	const shippedAssets = ops.calls.filter(call => call.getText(ops.file).includes("pdfjs-dist"));
	assert.equal(shippedAssets.length, 2, "standardFontsDir and pdfWasmDir must remain traceable");
	for (const call of shippedAssets) {
		assert.equal(ops.ignored(call), false, `pdfjs asset must remain traceable: ${call.getText(ops.file)}`);
	}
	const runtimeOps = ops.calls.filter(call => !shippedAssets.includes(call));
	assert.ok(runtimeOps.length >= 1, "expected runtime path calls in pdf-ops.ts");
	for (const call of runtimeOps) {
		assert.ok(ops.ignored(call), `pdf-ops runtime path must not be traced: ${call.getText(ops.file)}`);
	}
});
