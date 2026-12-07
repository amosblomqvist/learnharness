#!/usr/bin/env node
/**
 * Validates plugins that have changed since the merge-base (scripts/lib/base-ref.mjs) (or all plugins with --all).
 *
 * Usage:
 *   node scripts/check-plugins.mjs [--all] [--base <ref>]
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBase } from "./lib/base-ref.mjs";
import { validatePlugin } from "./validate-plugin.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_PARENT_DIRS = ["plugins", "examples/plugins"];

function runGit(args, cwd) {
	return execFileSync("git", args, {
		cwd,
		encoding: "buffer",
		stdio: ["ignore", "pipe", "pipe"],
	});
}

export function getPluginDirs(root = DEFAULT_ROOT) {
	const dirs = [];
	for (const parent of PLUGIN_PARENT_DIRS) {
		const absParent = path.join(root, parent);
		if (!fs.existsSync(absParent) || !fs.statSync(absParent).isDirectory()) continue;
		for (const entry of fs.readdirSync(absParent, { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
			dirs.push(`${parent}/${entry.name}`);
		}
	}
	return dirs.sort();
}

export function parseGitStatusZ(buf) {
	const paths = [];
	const tokens = buf.toString("utf8").split("\0");
	for (let i = 0; i < tokens.length; i++) {
		const entry = tokens[i];
		if (!entry) continue;
		const xy = entry.slice(0, 2);
		const filePath = entry.slice(3);
		if (filePath) paths.push(filePath);
		if (xy.includes("R") || xy.includes("C")) {
			const origPath = tokens[++i];
			if (origPath) paths.push(origPath);
		}
	}
	return paths;
}

export function getChangedPaths(baseRef, cwd = DEFAULT_ROOT) {
	const changed = new Set();

	try {
		const diffBuf = runGit(["diff", "--name-only", "-z", `${baseRef}...HEAD`], cwd);
		for (const p of diffBuf.toString("utf8").split("\0")) {
			if (p) changed.add(p);
		}
	} catch {
		try {
			const diffBuf = runGit(["diff", "--name-only", "-z", `${baseRef}..HEAD`], cwd);
			for (const p of diffBuf.toString("utf8").split("\0")) {
				if (p) changed.add(p);
			}
		} catch {
			/* ignore diff errors */
		}
	}

	try {
		const statusBuf = runGit(["status", "--porcelain=v1", "-z"], cwd);
		for (const p of parseGitStatusZ(statusBuf)) {
			changed.add(p);
		}
	} catch {
		/* ignore status errors */
	}

	return [...changed];
}

export function mapPathsToPluginDirs(changedPaths, availablePluginDirs) {
	const available = new Set(availablePluginDirs);
	const matched = new Set();

	for (const rawPath of changedPaths) {
		const norm = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
		const parts = norm.split("/");
		let candidate = null;
		if (parts[0] === "plugins" && parts.length >= 2) {
			candidate = `plugins/${parts[1]}`;
		} else if (parts[0] === "examples" && parts[1] === "plugins" && parts.length >= 3) {
			candidate = `examples/plugins/${parts[2]}`;
		}
		if (candidate && available.has(candidate)) {
			matched.add(candidate);
		}
	}

	return [...matched].sort();
}

export function parseArgs(argv) {
	let all = false;
	let base = null;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--all") {
			all = true;
		} else if (arg === "--base") {
			base = argv[++i] ?? null;
			if (!base) throw new Error("--base requires a ref argument");
		} else if (arg.startsWith("--base=")) {
			base = arg.slice("--base=".length);
			if (!base) throw new Error("--base= requires a non-empty ref");
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return { all, base };
}

function buildCorePlugins(cwd) {
	console.log("[check:plugins] building core plugins (npm run plugins:build-core)");
	const result = spawnSync("npm", ["run", "plugins:build-core"], {
		cwd,
		encoding: "utf8",
		shell: process.platform === "win32",
	});
	if (result.status === 0) return true;
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd().split("\n").slice(-30).join("\n");
	console.error(`[check:plugins] error: core plugin build failed (npm run plugins:build-core exited ${result.status ?? result.error?.message}); cannot validate plugins/*`);
	if (output) console.error(output);
	return false;
}

/** plugins/* packages whose declared dependencies are not installed; plugins:setup installs them. */
function pluginsMissingDependencies(cwd, dirs) {
	return dirs.filter((dir) => {
		if (!dir.startsWith("plugins/")) return false;
		const pkgFile = path.join(cwd, dir, "package.json");
		if (!fs.existsSync(pkgFile) || fs.existsSync(path.join(cwd, dir, "node_modules"))) return false;
		try {
			const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
			return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0;
		} catch {
			return false;
		}
	});
}

function readCoreIds(cwd) {
	try {
		const ids = JSON.parse(fs.readFileSync(path.join(cwd, "core-plugins.json"), "utf8"));
		return Array.isArray(ids) ? ids : [];
	} catch {
		return [];
	}
}

/** Non-core plugins/* packages build into their own dist/ (the installable package), which is what gets validated. */
function buildStandalonePlugin(cwd, dir) {
	const pkgFile = path.join(cwd, dir, "package.json");
	if (!fs.existsSync(pkgFile)) return { ok: true, validateDir: dir };
	let hasBuild = false;
	try {
		hasBuild = typeof JSON.parse(fs.readFileSync(pkgFile, "utf8")).scripts?.build === "string";
	} catch {
		/* validatePlugin reports the broken package */
	}
	if (!hasBuild) return { ok: true, validateDir: dir };
	console.log(`[check:plugins] building ${dir} (npm run build)`);
	const result = spawnSync("npm", ["--prefix", path.join(cwd, dir), "run", "build"], {
		encoding: "utf8",
		shell: process.platform === "win32",
	});
	if (result.status !== 0) {
		const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd().split("\n").slice(-30).join("\n");
		console.error(`[check:plugins] error: build of ${dir} failed (exit ${result.status ?? result.error?.message}); run npm run plugins:setup if its dependencies are missing`);
		if (output) console.error(output);
		return { ok: false, validateDir: dir };
	}
	const dist = `${dir}/dist`;
	return { ok: true, validateDir: fs.existsSync(path.join(cwd, dist, "manifest.json")) ? dist : dir };
}

export function runCheckPlugins(argv = process.argv.slice(2), cwd = DEFAULT_ROOT, options = {}) {
	const { all, base } = parseArgs(argv);
	const allPluginDirs = getPluginDirs(cwd);

	let targets;
	if (all) {
		targets = allPluginDirs;
	} else {
		const resolvedBase = resolveBase(cwd, { explicit: base, tool: "[check:plugins]" });
		if (resolvedBase?.error) {
			console.error(`[check:plugins] error: ${resolvedBase.error}`);
			return 2;
		}
		if (!resolvedBase) {
			console.warn("[check:plugins] skipping plugin validation (no base)");
			return 0;
		}
		const changed = getChangedPaths(resolvedBase.sha, cwd);
		targets = mapPathsToPluginDirs(changed, allPluginDirs);
		if (targets.length === 0) {
			console.log("[check:plugins] no plugin changes");
			return 0;
		}
	}

	if (targets.length === 0) {
		console.log("[check:plugins] no plugin directories found");
		return 0;
	}

	const build = options.build !== false;
	const coreIds = new Set(readCoreIds(cwd));
	const buildsCore = build && targets.some((dir) => dir.startsWith("plugins/"));
	if (build) {
		// plugins:build-core builds every core plugin, so all of them need their dependencies, not only the changed ones.
		const toBuild = buildsCore ? [...new Set([...targets, ...[...coreIds].map((id) => `plugins/${id}`)])] : targets;
		const missing = pluginsMissingDependencies(cwd, toBuild);
		if (missing.length > 0) {
			console.error(`[check:plugins] error: dependencies are not installed for ${missing.join(", ")}; run npm run plugins:setup first`);
			return 1;
		}
	}

	if (buildsCore && !buildCorePlugins(cwd)) {
		return 1;
	}

	let anyFailed = false;
	for (const dir of targets) {
		let validateDir = dir;
		if (build && dir.startsWith("plugins/") && !coreIds.has(dir.slice("plugins/".length))) {
			const built = buildStandalonePlugin(cwd, dir);
			if (!built.ok) {
				console.log(`[check:plugins] ${dir}: FAIL (build failed)`);
				anyFailed = true;
				continue;
			}
			validateDir = built.validateDir;
		}
		const result = validatePlugin(path.join(cwd, validateDir));
		const status = result.ok ? "PASS" : "FAIL";
		console.log(`[check:plugins] ${dir}: ${status} (${result.errors} errors, ${result.warnings} warnings)`);
		if (!result.ok) anyFailed = true;
	}

	return anyFailed ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	try {
		process.exit(runCheckPlugins());
	} catch (error) {
		console.error(`[check:plugins] error: ${error.message}`);
		process.exit(1);
	}
}
