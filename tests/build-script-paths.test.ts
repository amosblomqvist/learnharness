import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { it } from "node:test";
import { pathToFileURL } from "node:url";
import { canonicalPath, isMainModule, isSameOrAncestor } from "../scripts/lib/path-guard.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const linkType = process.platform === "win32" ? "junction" : "dir";

function swapDriveCase(value: string) {
	const letter = value[0]!;
	return (letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase()) + value.slice(1);
}

function withAlias(run: (base: string, root: string, link: string) => void) {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "lh-path-guard-"));
	const root = path.join(base, "root");
	fs.mkdirSync(root);
	const link = path.join(base, "alias");
	fs.symlinkSync(root, link, linkType);
	try { run(base, root, link); }
	finally { fs.rmSync(base, { recursive: true, force: true }); }
}

it("rejects ROOT or an ancestor regardless of drive case or symlink/junction alias", () => {
	assert.equal(isSameOrAncestor(repoRoot, repoRoot), true);
	assert.equal(isSameOrAncestor(path.dirname(repoRoot), repoRoot), true);
	if (process.platform === "win32") {
		const aliasedRoot = swapDriveCase(repoRoot), aliasedParent = swapDriveCase(path.dirname(repoRoot));
		assert.notEqual(aliasedRoot, repoRoot);
		assert.equal(isSameOrAncestor(aliasedRoot, repoRoot), true);
		assert.equal(isSameOrAncestor(aliasedParent, repoRoot), true);
	}
	withAlias((base, root, link) => {
		assert.equal(canonicalPath(link), canonicalPath(root));
		assert.equal(isSameOrAncestor(link, root), true);
		assert.equal(isSameOrAncestor(root, link), true);
		assert.equal(isSameOrAncestor(base, root), true);
		assert.equal(isSameOrAncestor(path.join(link, ".."), root), true);
	});
});

it("allows legitimate output directories including non-existent nested paths", () => {
	assert.equal(isSameOrAncestor(path.join(repoRoot, "dist", "plugin-sdk"), repoRoot), false);
	assert.equal(isSameOrAncestor(path.join(repoRoot, "dist", "new", "nested"), repoRoot), false);
	assert.equal(isSameOrAncestor(repoRoot + "-sibling", repoRoot), false);
	withAlias((_base, root, link) => {
		const output = path.join(link, "dist", "plugin-sdk");
		assert.equal(isSameOrAncestor(output, root), false);
		assert.equal(canonicalPath(output), path.join(canonicalPath(root), "dist", "plugin-sdk"));
	});
});

it("detects direct invocation through an alias path", () => {
	withAlias((_base, root, link) => {
		const script = path.join(root, "scripts", "entry.mjs");
		fs.mkdirSync(path.dirname(script));
		fs.writeFileSync(script, "");
		const url = pathToFileURL(script).href;
		assert.equal(isMainModule(url, path.join(link, "scripts", "entry.mjs")), true);
		assert.equal(isMainModule(url, path.join(root, "scripts", "other.mjs")), false);
		assert.equal(isMainModule(url, undefined), false);
		if (process.platform === "win32") assert.equal(isMainModule(url, swapDriveCase(script)), true);
	});
});

it("build-plugin-types refuses aliased ROOT/ancestor outputs before writing anything", () => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "lh-path-guard-script-"));
	const root = path.join(base, "fixture");
	const link = path.join(base, "alias");
	try {
		fs.mkdirSync(path.join(root, "scripts", "lib"), { recursive: true });
		fs.copyFileSync(new URL("../scripts/build-plugin-types.mjs", import.meta.url), path.join(root, "scripts", "build-plugin-types.mjs"));
		fs.copyFileSync(new URL("../scripts/lib/path-guard.mjs", import.meta.url), path.join(root, "scripts", "lib", "path-guard.mjs"));
		const packageJson = JSON.stringify({ name: "fixture-root-sentinel" });
		fs.writeFileSync(path.join(root, "package.json"), packageJson);
		fs.writeFileSync(path.join(root, "README.md"), "fixture readme");
		fs.symlinkSync(root, link, linkType);
		const targets = [root, link, base];
		if (process.platform === "win32") targets.push(swapDriveCase(root));
		for (const target of targets) {
			const result = spawnSync(process.execPath, [path.join(root, "scripts", "build-plugin-types.mjs"), target], { cwd: base, encoding: "utf8" });
			assert.notEqual(result.status, 0, `expected rejection for ${target}`);
			assert.match(result.stderr, /Refusing to emit API declarations/);
			assert.equal(fs.readFileSync(path.join(root, "package.json"), "utf8"), packageJson);
			assert.equal(fs.readFileSync(path.join(root, "README.md"), "utf8"), "fixture readme");
			assert.equal(fs.existsSync(path.join(root, "index.d.ts")), false);
		}
	} finally { fs.rmSync(base, { recursive: true, force: true }); }
});

it("setup-plugins runs its main entry when invoked through a junction/symlink alias", () => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "lh-path-guard-main-"));
	const root = path.join(base, "fixture");
	const link = path.join(base, "alias");
	try {
		fs.mkdirSync(path.join(root, "scripts", "lib"), { recursive: true });
		fs.copyFileSync(new URL("../scripts/setup-plugins.mjs", import.meta.url), path.join(root, "scripts", "setup-plugins.mjs"));
		fs.copyFileSync(new URL("../scripts/lib/path-guard.mjs", import.meta.url), path.join(root, "scripts", "lib", "path-guard.mjs"));
		fs.symlinkSync(root, link, linkType);
		const result = spawnSync(process.execPath, [path.join(link, "scripts", "setup-plugins.mjs")], { cwd: base, encoding: "utf8" });
		assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
		assert.match(result.stderr, /\[plugin-setup\]/);
	} finally { fs.rmSync(base, { recursive: true, force: true }); }
});
