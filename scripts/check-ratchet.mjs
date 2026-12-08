#!/usr/bin/env node
/**
 * Technical-debt ratchet: fails when a debt marker count grows in any file,
 * compared with the merge-base. Only files that differ from the base are parsed.
 *
 * Counters (per file): eslint-suppressions.json entries, eslint-disable directives
 * for lh/* or react-hooks/* (or for every rule), @ts-expect-error/@ts-ignore,
 * skipped/todo tests, and `any` type nodes. Comments and types come from the
 * TypeScript parser, so markers inside strings never count.
 *
 * Usage: node scripts/check-ratchet.mjs [--base <ref>]
 * Base (scripts/lib/base-ref.mjs): merge-base of HEAD with --base, else $LH_RATCHET_BASE,
 * else origin/dev, else dev. Exit 1 on any increase; exit 2 on an unresolvable explicit
 * base; warn and exit 0 when no default base exists.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import ts from "typescript";
import { resolveBase } from "./lib/base-ref.mjs";

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"]);
const EXCLUDED_PREFIXES = ["node_modules/", ".next/", "dist/", "docs/plugin-api/", ".claude/worktrees/"];
const EXCLUDED_SEGMENTS = ["/node_modules/", "/.next/", "/dist/"];
const SUPPRESSIONS_FILE = "eslint-suppressions.json";
const ADD_BATCH = 500;
const TEST_CALLEES = new Set(["it", "test", "describe", "suite"]);
const SKIP_CALLEE_OBJECTS = new Set([...TEST_CALLEES, "t"]);

const COUNTERS = {
	suppressions: {
		label: (rule) => `eslint-suppressions[${rule}]`,
		hint: "eslint-suppressions.json grew: fix the lint error instead of suppressing it (never add entries).",
	},
	eslintDisable: {
		label: () => "eslint-disable (lh/*, react-hooks/* or all rules)",
		hint: "eslint-disable grew: fix the lint error instead of disabling the rule.",
	},
	tsDirective: {
		label: () => "@ts-expect-error/@ts-ignore",
		hint: "@ts-expect-error/@ts-ignore grew: fix the type error instead of silencing it.",
	},
	skippedTests: {
		label: () => "skipped/todo tests",
		hint: "skipped/todo tests grew: make the test pass or ask the user; never skip a failing test.",
	},
	any: {
		label: () => "any",
		hint: "`any` grew: use a precise type, `unknown` plus narrowing, or a generic.",
	},
};

function git(cwd, args, options = {}) {
	return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024, ...options });
}

function tryGit(cwd, args) {
	try {
		return git(cwd, args).trim();
	} catch {
		return null;
	}
}

function parseArgs(argv) {
	let base = null;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--base") {
			base = argv[++i];
			if (!base) throw new Error("--base needs a ref");
		} else if (arg.startsWith("--base=")) {
			base = arg.slice("--base=".length);
		} else {
			throw new Error(`unknown argument: ${arg} (usage: check-ratchet.mjs [--base <ref>])`);
		}
	}
	return { base };
}

function isCodeFile(file) {
	if (!CODE_EXTENSIONS.has(path.extname(file))) return false;
	if (EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix))) return false;
	return !EXCLUDED_SEGMENTS.some((segment) => `/${file}`.includes(segment));
}

/**
 * Changed paths between base and the working tree (tracked, staged and untracked,
 * honoring .gitignore), with rename detection. A throwaway copy of the real index
 * (`git rev-parse --git-path index`, so linked worktrees use their own) keeps files
 * that are staged but ignored (`git add -f`), and gets an intent-to-add entry for each
 * untracked code file (and the suppressions baseline), so they take part in rename
 * detection. The real index is untouched; intent-to-add only writes the empty blob
 * (e69de29). The copy's mtime is set to 1 s after the epoch (0 disables git's check),
 * so every entry is racy and the working-tree diff reads every file: a same-size edit
 * made in the same timestamp tick is still seen (racy-git).
 */
function changedFiles(root, base) {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ratchet-"));
	const tmpIndex = path.join(tmpDir, "index");
	try {
		const realIndex = path.resolve(root, git(root, ["rev-parse", "--git-path", "index"]).trim());
		if (fs.existsSync(realIndex)) {
			fs.copyFileSync(realIndex, tmpIndex);
			fs.utimesSync(tmpIndex, 1, 1);
		}
		const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
		const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"], { env })
			.split("\0")
			.filter((file) => file && (isCodeFile(file) || file === SUPPRESSIONS_FILE));
		for (let i = 0; i < untracked.length; i += ADD_BATCH) {
			git(root, ["add", "--intent-to-add", "--", ...untracked.slice(i, i + ADD_BATCH)], { env });
		}
		const out = git(root, ["diff", "--no-ext-diff", "-M", "--name-status", "-z", base, "--"], { env });
		const parts = out.split("\0");
		const changes = [];
		for (let i = 0; i < parts.length - 1; ) {
			const status = parts[i++];
			if (status.startsWith("R")) {
				changes.push({ status: "R", oldPath: parts[i], path: parts[i + 1] });
				i += 2;
			} else if (status.startsWith("C")) {
				changes.push({ status: "A", oldPath: null, path: parts[i + 1] });
				i += 2;
			} else {
				changes.push({ status: status[0], oldPath: status[0] === "A" ? null : parts[i], path: parts[i] });
				i += 1;
			}
		}
		return changes;
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

/** Reads many `<base>:<path>` blobs with one `git cat-file --batch`; missing paths map to null. */
function readBaseBlobs(root, base, paths) {
	const result = new Map();
	if (paths.length === 0) return result;
	const out = execFileSync("git", ["cat-file", "--batch"], {
		cwd: root,
		input: paths.map((p) => `${base}:${p}\n`).join(""),
		maxBuffer: 1024 * 1024 * 1024,
	});
	let offset = 0;
	for (const p of paths) {
		const headerEnd = out.indexOf(0x0a, offset);
		const header = out.subarray(offset, headerEnd).toString("utf8");
		offset = headerEnd + 1;
		const match = /^\S+ (\S+) (\d+)$/.exec(header);
		if (!match) {
			result.set(p, null);
			continue;
		}
		const size = Number(match[2]);
		result.set(p, match[1] === "blob" ? out.subarray(offset, offset + size).toString("utf8") : null);
		offset += size + 1;
	}
	return result;
}

function readWorkingFile(root, file) {
	const full = path.join(root, file);
	try {
		const stat = fs.lstatSync(full);
		return stat.isFile() ? fs.readFileSync(full, "utf8") : null;
	} catch {
		return null;
	}
}

function scriptKind(file) {
	switch (path.extname(file)) {
		case ".tsx":
			return ts.ScriptKind.TSX;
		case ".jsx":
			return ts.ScriptKind.JSX;
		case ".js":
		case ".mjs":
		case ".cjs":
			return ts.ScriptKind.JS;
		default:
			return ts.ScriptKind.TS;
	}
}

function isTestFile(file) {
	const base = path.basename(file);
	return file.startsWith("tests/") || base.includes(".test.") || base.includes(".e2e.");
}

/** Every real comment in the file, found in the trivia before each token (strings, templates and JSX text are tokens, not trivia). */
function collectComments(sourceFile) {
	const text = sourceFile.text;
	const seen = new Map();
	const addRanges = (ranges) => {
		for (const range of ranges ?? []) {
			if (!seen.has(range.pos)) seen.set(range.pos, range);
		}
	};
	const visit = (node) => {
		if (node.kind === ts.SyntaxKind.JsxText) return;
		const children = node.getChildren(sourceFile);
		if (children.length === 0) {
			addRanges(ts.getTrailingCommentRanges(text, node.pos));
			addRanges(ts.getLeadingCommentRanges(text, node.pos));
			return;
		}
		for (const child of children) visit(child);
	};
	visit(sourceFile);
	return [...seen.values()].map((range) => ({
		kind: range.kind,
		text: text.slice(range.pos, range.end),
	}));
}

function commentBody(comment) {
	return comment.kind === ts.SyntaxKind.SingleLineCommentTrivia ? comment.text.slice(2) : comment.text.slice(2, -2);
}

const DISABLE_DIRECTIVE = /^\s*(eslint-disable(?:-next-line|-line)?)(?=\s|$)([\s\S]*)$/;

function isCountedDisable(comment) {
	const match = DISABLE_DIRECTIVE.exec(commentBody(comment));
	if (!match) return false;
	// ESLint ignores a file-level `eslint-disable` written as a line comment.
	if (match[1] === "eslint-disable" && comment.kind === ts.SyntaxKind.SingleLineCommentTrivia) return false;
	const rules = match[2].split(/\s--\s|\s--$/)[0].split(",").map((rule) => rule.trim()).filter(Boolean);
	return rules.length === 0 || rules.some((rule) => rule.startsWith("lh/") || rule.startsWith("react-hooks/"));
}

const TS_DIRECTIVE = /^[\s/*]*@ts-(?:expect-error|ignore)\b/;

function isTsDirective(comment) {
	return commentBody(comment)
		.split("\n")
		.some((line) => TS_DIRECTIVE.test(line));
}

function propertyName(prop) {
	if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop) && !ts.isMethodDeclaration(prop)) return null;
	const name = prop.name;
	if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
	return null;
}

function isSkipOption(prop) {
	const name = propertyName(prop);
	if (name !== "skip" && name !== "todo") return false;
	return !(ts.isPropertyAssignment(prop) && prop.initializer.kind === ts.SyntaxKind.FalseKeyword);
}

function isSkippedTestCall(node) {
	const callee = node.expression;
	if (
		ts.isPropertyAccessExpression(callee) &&
		ts.isIdentifier(callee.expression) &&
		SKIP_CALLEE_OBJECTS.has(callee.expression.text) &&
		(callee.name.text === "skip" || callee.name.text === "todo")
	) {
		return true;
	}
	if (ts.isIdentifier(callee) && TEST_CALLEES.has(callee.text)) {
		return node.arguments.some((arg) => ts.isObjectLiteralExpression(arg) && arg.properties.some(isSkipOption));
	}
	return false;
}

function countMarkers(file, text) {
	const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
	const counts = { eslintDisable: 0, tsDirective: 0, skippedTests: 0, any: 0 };
	for (const comment of collectComments(sourceFile)) {
		if (isCountedDisable(comment)) counts.eslintDisable++;
		if (isTsDirective(comment)) counts.tsDirective++;
	}
	const testFile = isTestFile(file);
	const visit = (node) => {
		if (node.kind === ts.SyntaxKind.AnyKeyword) counts.any++;
		else if (testFile && ts.isCallExpression(node) && isSkippedTestCall(node)) counts.skippedTests++;
		ts.forEachChild(node, visit);
	};
	visit(sourceFile);
	return counts;
}

function parseSuppressions(text, where) {
	if (text === null) return {};
	try {
		return JSON.parse(text);
	} catch (error) {
		throw new Error(`${SUPPRESSIONS_FILE} (${where}) is not valid JSON: ${error.message}`);
	}
}

function compareSuppressions(baseText, nowText, renamedFrom) {
	const base = parseSuppressions(baseText, "base");
	const now = parseSuppressions(nowText, "working tree");
	const increases = [];
	let decreased = false;
	for (const [file, rules] of Object.entries(now)) {
		const baseRules = base[file] ?? base[renamedFrom.get(file) ?? ""] ?? {};
		for (const [rule, entry] of Object.entries(rules ?? {})) {
			const before = baseRules[rule]?.count ?? 0;
			const after = entry?.count ?? 0;
			if (after > before) increases.push({ file, counter: "suppressions", label: COUNTERS.suppressions.label(rule), before, after });
			else if (after < before) decreased = true;
		}
	}
	if (!decreased) {
		const nowFiles = new Set(Object.keys(now).map((file) => renamedFrom.get(file) ?? file));
		decreased = Object.keys(base).some((file) => !nowFiles.has(file));
	}
	return { increases, decreased };
}

function main() {
	let args;
	try {
		args = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`check-ratchet: ${error.message}`);
		return 2;
	}
	const root = tryGit(process.cwd(), ["rev-parse", "--show-toplevel"]);
	if (!root) {
		console.error("check-ratchet: not inside a git repository");
		return 2;
	}
	const base = resolveBase(root, { explicit: args.base, tool: "check-ratchet" });
	if (base === null) return 0;
	if (base.error) {
		console.error(`check-ratchet: ${base.error}`);
		return 2;
	}

	const changes = changedFiles(root, base.sha).filter((change) => change.status !== "D");
	const renamedFrom = new Map(changes.filter((c) => c.status === "R").map((c) => [c.path, c.oldPath]));
	const codeChanges = changes.filter((change) => isCodeFile(change.path));
	const suppressionsChanged = changes.some((change) => change.path === SUPPRESSIONS_FILE);

	const basePaths = codeChanges.filter((c) => c.oldPath).map((c) => c.oldPath);
	if (suppressionsChanged) basePaths.push(SUPPRESSIONS_FILE);
	const baseBlobs = readBaseBlobs(root, base.sha, [...new Set(basePaths)]);

	const increases = [];
	let suppressionsDecreased = false;
	const baseSuppressions = baseBlobs.get(SUPPRESSIONS_FILE) ?? null;
	if (suppressionsChanged && baseSuppressions === null) {
		console.log(`check-ratchet: the base has no ${SUPPRESSIONS_FILE}; this change introduces the baseline, so its counts are not compared.`);
	} else if (suppressionsChanged) {
		const result = compareSuppressions(baseSuppressions, readWorkingFile(root, SUPPRESSIONS_FILE), renamedFrom);
		increases.push(...result.increases);
		suppressionsDecreased = result.decreased;
	}

	for (const change of codeChanges) {
		const nowText = readWorkingFile(root, change.path);
		if (nowText === null) continue;
		const now = countMarkers(change.path, nowText);
		const baseText = change.oldPath ? baseBlobs.get(change.oldPath) : null;
		const before = baseText != null ? countMarkers(change.oldPath, baseText) : { eslintDisable: 0, tsDirective: 0, skippedTests: 0, any: 0 };
		const shown = change.status === "R" ? `${change.path} (was ${change.oldPath})` : change.path;
		for (const counter of Object.keys(now)) {
			if (now[counter] > before[counter]) {
				increases.push({ file: shown, counter, label: COUNTERS[counter].label(), before: before[counter], after: now[counter] });
			}
		}
	}

	const baseShort = base.sha.slice(0, 8);
	if (increases.length === 0) {
		console.log(`check-ratchet: ok (${codeChanges.length} changed code file(s) checked against ${base.label} ${baseShort})`);
		if (suppressionsDecreased) console.log("check-ratchet: eslint-suppressions.json shrank. Commit it; `npm run lint:prune-suppressions` keeps it tight.");
		return 0;
	}
	console.log(`check-ratchet: technical debt grew compared with ${base.label} ${baseShort}:`);
	for (const inc of increases) console.log(`  ${inc.file}: ${inc.label} ${inc.before}→${inc.after}`);
	console.log("");
	for (const counter of new Set(increases.map((inc) => inc.counter))) console.log(`hint: ${COUNTERS[counter].hint}`);
	return 1;
}

try {
	process.exitCode = main();
} catch (error) {
	console.error(`check-ratchet: ${error.message}`);
	process.exitCode = 2;
}
