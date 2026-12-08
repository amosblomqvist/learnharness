#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBase } from "./lib/base-ref.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(args) {
	return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
}

function getChangedFiles(base) {
	const files = new Set();

	// 1. Uncommitted changes (staged, unstaged, untracked); NUL-separated so paths are never quoted.
	try {
		const tokens = git(["status", "--porcelain=v1", "-z"]).split("\0");
		for (let i = 0; i < tokens.length; i++) {
			const entry = tokens[i];
			if (entry.length < 4) continue;
			const xy = entry.slice(0, 2);
			files.add(entry.slice(3));
			if (xy.includes("R") || xy.includes("C")) i++;
		}
	} catch {
		/* git status failed */
	}

	// 2. Committed branch changes against the base
	if (base) {
		try {
			for (const line of git(["diff", "--name-only", "-z", `${base.sha}...HEAD`]).split("\0")) {
				if (line) files.add(line);
			}
		} catch {
			/* diff failed */
		}
	}

	return Array.from(files);
}

function findMatchingTests(changedFiles) {
	const testDir = path.join(ROOT, "tests");
	if (!fs.existsSync(testDir)) return [];

	const allTests = fs
		.readdirSync(testDir)
		.filter((f) => f.endsWith(".test.ts") || f.endsWith(".test.tsx"))
		.map((f) => path.join("tests", f));

	const matched = new Set();

	for (const file of changedFiles) {
		// If the changed file itself is a test file
		if (file.startsWith("tests/") && (file.endsWith(".test.ts") || file.endsWith(".test.tsx"))) {
			if (fs.existsSync(path.join(ROOT, file))) {
				matched.add(file);
			}
			continue;
		}

		const baseName = path.basename(file).replace(/\.(ts|tsx|js|mjs|jsx|json)$/, "");
		if (!baseName || baseName === "index" || baseName === "page" || baseName === "layout") {
			continue;
		}

		// Direct matching by filename conventions (e.g., sidebar.test.ts, sidebar-*.test.ts, *-sidebar.test.ts)
		for (const testFile of allTests) {
			const testBase = path.basename(testFile);
			if (
				testBase === `${baseName}.test.ts` ||
				testBase === `${baseName}.test.tsx` ||
				testBase.startsWith(`${baseName}-`) ||
				testBase.startsWith(`${baseName}.`) ||
				testBase.includes(`-${baseName}.test.`)
			) {
				matched.add(testFile);
			}
		}
	}

	return Array.from(matched).sort();
}

const base = resolveBase(ROOT, { tool: "test:changed" });
if (base?.error) {
	console.error(`test:changed: ${base.error}`);
	process.exit(2);
}
const changed = getChangedFiles(base);
if (changed.length === 0) {
	console.log("No modified or untracked files detected in working tree.");
	process.exit(0);
}

const matchedTests = findMatchingTests(changed);
if (matchedTests.length === 0) {
	const sources = changed.filter((file) => /\.(?:ts|tsx|js|mjs|cjs|jsx)$/.test(file) && !file.startsWith("tests/"));
	if (sources.length > 0) {
		console.log(`[test:changed] no matching tests for: ${sources.join(", ")}`);
		console.log("[test:changed] run the relevant test:* script (e.g. npm run test:settings), `node scripts/run-tests.mjs tests/<name>.test.ts`, or `npm test`.");
	} else {
		console.log(`[test:changed] ${changed.length} changed file(s), none of them source code with tests.`);
	}
	process.exit(0);
}

const forwardArgs = process.argv.slice(2);

console.log(`\x1b[36mRunning ${matchedTests.length} test file(s) matching ${changed.length} changed file(s):\x1b[0m`);
for (const t of matchedTests) {
	console.log(`  - ${t}`);
}
console.log("");

const runner = path.join(ROOT, "scripts", "run-tests.mjs");
const child = spawn(process.execPath, [runner, ...matchedTests, ...forwardArgs], {
	cwd: ROOT,
	stdio: "inherit",
});

child.on("exit", (code, signal) => {
	if (signal) process.exit(1);
	process.exit(code ?? 0);
});
