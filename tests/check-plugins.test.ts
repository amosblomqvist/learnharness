import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import {
	getChangedPaths,
	getPluginDirs,
	mapPathsToPluginDirs,
	parseGitStatusZ,
	runCheckPlugins,
} from "../scripts/check-plugins.mjs";
import { resolveBase } from "../scripts/lib/base-ref.mjs";

function git(args: string[], cwd: string) {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

function writeValidPlugin(root: string, relDir: string, id: string) {
	const dir = path.join(root, relDir);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, "manifest.json"),
		JSON.stringify({ apiVersion: 1, id, name: `Plugin ${id}`, main: "main.js" }),
	);
	fs.writeFileSync(path.join(dir, "main.js"), `export function registerModeRenderer() { return () => {}; }\n`);
}

describe("check-plugins", () => {
	// The temp repos below use their own `dev` base; an LH_RATCHET_BASE from the caller (CI sets it) would not resolve there.
	const savedBase = process.env.LH_RATCHET_BASE;
	before(() => {
		delete process.env.LH_RATCHET_BASE;
	});
	after(() => {
		if (savedBase !== undefined) process.env.LH_RATCHET_BASE = savedBase;
	});

	it("maps changed paths to existing plugin dirs and ignores non-plugin files", () => {
		const available = ["plugins/flashcards", "examples/plugins/algo-visualizer"];
		const mapped = mapPathsToPluginDirs(
			[
				"plugins/flashcards/src/index.ts",
				"plugins/flashcards/manifest.json",
				"examples/plugins/algo-visualizer/dist/main.js",
				"examples/plugins/example-ui.test.js",
				"plugins/deleted-plugin/manifest.json",
				"src/core/plugins.ts",
			],
			available,
		);
		assert.deepEqual(mapped, ["examples/plugins/algo-visualizer", "plugins/flashcards"]);
	});

	it("parses NUL-delimited git status including renames", () => {
		const raw = Buffer.from(" M plugins/a/x.ts\0R  plugins/b/new.ts\0plugins/b/old.ts\0?? examples/plugins/c/f.js\0");
		const parsed = parseGitStatusZ(raw);
		assert.deepEqual(parsed, [
			"plugins/a/x.ts",
			"plugins/b/new.ts",
			"plugins/b/old.ts",
			"examples/plugins/c/f.js",
		]);
	});

	it("resolves base, detects committed + untracked plugin changes, and validates", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-check-plugins-"));
		try {
			git(["init", "-b", "dev"], tmp);
			git(["config", "user.email", "test@example.com"], tmp);
			git(["config", "user.name", "Test"], tmp);

			writeValidPlugin(tmp, "plugins/alpha", "alpha");
			writeValidPlugin(tmp, "examples/plugins/beta", "beta");
			fs.writeFileSync(path.join(tmp, "examples/plugins/example-ui.test.js"), "// test\n");
			git(["add", "."], tmp);
			git(["commit", "-m", "init"], tmp);

			git(["checkout", "-b", "feat/test"], tmp);

			assert.deepEqual(getPluginDirs(tmp), ["examples/plugins/beta", "plugins/alpha"]);
			const base = resolveBase(tmp);
			assert.ok(base && "sha" in base);
			assert.equal(getChangedPaths(base.sha, tmp).length, 0);
			assert.equal(runCheckPlugins([], tmp, { build: false }), 0);

			// Untracked file inside plugin alpha
			fs.writeFileSync(path.join(tmp, "plugins/alpha/extra.js"), "export const x = 1;\n");
			assert.equal(runCheckPlugins([], tmp, { build: false }), 0);

			// Break manifest in plugins/alpha -> should fail with exit code 1
			fs.writeFileSync(path.join(tmp, "plugins/alpha/manifest.json"), "{ invalid json");
			assert.equal(runCheckPlugins([], tmp, { build: false }), 1);

			// An unresolvable explicit base is a usage error
			assert.equal(runCheckPlugins(["--base", "nonexistent-ref-12345"], tmp, { build: false }), 2);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("asks for plugins:setup before building when a plugin's dependencies are not installed", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-check-plugins-deps-"));
		const errors: string[] = [];
		const logError = console.error;
		console.error = (...args: unknown[]) => errors.push(args.join(" "));
		try {
			writeValidPlugin(tmp, "plugins/alpha", "alpha");
			fs.writeFileSync(path.join(tmp, "plugins/alpha/package.json"), JSON.stringify({ dependencies: { "@codemirror/view": "6.0.0" } }));
			assert.equal(runCheckPlugins(["--all"], tmp), 1);
			assert.ok(errors.some((line) => line.includes("plugins/alpha") && line.includes("npm run plugins:setup")));
		} finally {
			console.error = logError;
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("checks every core plugin's dependencies when only one core plugin changed", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-check-plugins-core-deps-"));
		const errors: string[] = [];
		const logError = console.error;
		console.error = (...args: unknown[]) => errors.push(args.join(" "));
		try {
			git(["init", "-b", "dev"], tmp);
			git(["config", "user.email", "test@example.com"], tmp);
			git(["config", "user.name", "Test"], tmp);
			writeValidPlugin(tmp, "plugins/alpha", "alpha");
			writeValidPlugin(tmp, "plugins/beta", "beta");
			fs.writeFileSync(path.join(tmp, "plugins/beta/package.json"), JSON.stringify({ dependencies: { "@codemirror/view": "6.0.0" } }));
			fs.writeFileSync(path.join(tmp, "core-plugins.json"), JSON.stringify(["alpha", "beta"]));
			git(["add", "."], tmp);
			git(["commit", "-m", "init"], tmp);
			git(["checkout", "-b", "feat/test"], tmp);
			fs.writeFileSync(path.join(tmp, "plugins/alpha/main.js"), `export function registerModeRenderer() { return () => null; }\n`);
			assert.equal(runCheckPlugins([], tmp), 1);
			assert.ok(errors.some((line) => line.includes("plugins/beta") && line.includes("npm run plugins:setup")));
		} finally {
			console.error = logError;
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("skips the dependency check when nothing is built", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-check-plugins-nobuild-"));
		try {
			writeValidPlugin(tmp, "plugins/alpha", "alpha");
			fs.writeFileSync(path.join(tmp, "plugins/alpha/package.json"), JSON.stringify({ dependencies: { "@codemirror/view": "6.0.0" } }));
			assert.equal(runCheckPlugins(["--all"], tmp, { build: false }), 0);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("fails with a clear message when the core plugin build fails", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-check-plugins-build-"));
		try {
			writeValidPlugin(tmp, "plugins/alpha", "alpha");
			assert.equal(runCheckPlugins(["--all"], tmp), 1);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
