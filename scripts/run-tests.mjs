import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function discoverTestFiles(rootDir = ROOT) {
	const testsDir = path.join(rootDir, "tests");
	return fs
		.readdirSync(testsDir)
		.filter((name) => name.endsWith(".test.ts") || name.endsWith(".test.tsx"))
		.sort((a, b) => a.localeCompare(b))
		.map((name) => `tests/${name}`);
}

export function buildTestRunnerArgs(cliArgs, rootDir = ROOT) {
	const hasExplicitTarget = cliArgs.some((arg) => !arg.startsWith("-"));
	const targets = hasExplicitTarget ? [] : discoverTestFiles(rootDir);
	return ["--import", "tsx", "--test", ...cliArgs, ...targets];
}

function main() {
	const args = buildTestRunnerArgs(process.argv.slice(2), ROOT);
	const res = spawnSync(process.execPath, args, {
		cwd: ROOT,
		env: { ...process.env, NODE_ENV: "test" },
		stdio: "inherit",
	});
	if (res.error) {
		console.error(res.error);
		process.exit(1);
	}
	process.exit(res.status ?? 1);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) main();
