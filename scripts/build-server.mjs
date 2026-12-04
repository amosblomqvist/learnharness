/**
 * build-server.mjs — curate the Electron shell's server payload.
 *
 * `next build` (output: "standalone") produces .next/standalone/ with
 * server.js + the traced node_modules subset, but leaves two pieces
 * outside that the docs require us to copy: public/ and .next/static/.
 * This script finishes the job and sanity-checks the result — including
 * the exclusion that keeps the repo's real data/ OUT of the bundle
 * (see next.config.ts outputFileTracingExcludes). It also removes exact
 * build-only paths the tracer sweeps in: plugin authoring projects,
 * old installers and the development Electron runtime. Broad trace exclusions break externals.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { validateCorePackages } from "./build-core-plugins.mjs";
import { buildPluginAuthoring } from "./build-plugin-authoring.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE = path.join(ROOT, ".next", "standalone");

const copyTree = (from, to) => {
	fs.cpSync(from, to, { recursive: true });
};

const exists = (p) => fs.existsSync(p);

if (!exists(path.join(STANDALONE, "server.js"))) {
	console.error("[build-server] .next/standalone/server.js missing — run `next build` first (output: 'standalone').");
	process.exit(1);
}

// 1) Static assets: public/ → standalone/public, .next/static → standalone/.next/static
const staticFrom = path.join(ROOT, ".next", "static");
const staticTo = path.join(STANDALONE, ".next", "static");
if (!exists(staticFrom)) {
	console.error("[build-server] .next/static missing — the build looks incomplete.");
	process.exit(1);
}
copyTree(staticFrom, staticTo);
if (exists(path.join(ROOT, "public"))) {
	copyTree(path.join(ROOT, "public"), path.join(STANDALONE, "public"));
}

// 2) Safety: the repo's real data/ must NEVER ride along in the bundle.
const leakedData = path.join(STANDALONE, "data");
if (exists(leakedData)) {
	console.error("[build-server] REFUSING: standalone contains a data/ directory — repo session data would ship in the app.");
	console.error("             Check outputFileTracingExcludes in next.config.ts.");
	process.exit(1);
}

// 2b) Safety: the repo's dev SECRETS must never ride along either — the
// same trace sweep that catches data/ shipped the repo-root auth.json
// (the DEV BYOK key store, 0600) byte-identical into the DMG (caught in
// the 2026-10-08 payload audit; excluded in next.config.ts — this guard
// makes a regression loud instead of silent).
const subscriptionSecrets = fs.readdirSync(STANDALONE).filter((name) => /^(chatgpt|github-copilot|xai)-credentials\.json/.test(name));
for (const secret of ["auth.json", ...subscriptionSecrets, ".env", ".env.local"]) {
	if (exists(path.join(STANDALONE, secret))) {
		console.error(`[build-server] REFUSING: standalone contains ${secret} — dev secrets would ship in the app.`);
		console.error("             Check outputFileTracingExcludes in next.config.ts.");
		process.exit(1);
	}
}

// Assemble plugin assets only after refusing unsafe traced data/credentials.
// Runtime native plugin loader is deliberately outside Next's module graph.
// Copy it explicitly: external plugin entries must be loaded by native Node,
// not interpreted as build-time imports by webpack/Turbopack.
copyTree(path.join(ROOT, "scripts", "plugin-loader.cjs"), path.join(STANDALONE, "scripts", "plugin-loader.cjs"));
try {
	const core = path.join(ROOT, "core-plugins"), packagedCore = path.join(STANDALONE, "core-plugins");
	validateCorePackages(ROOT, core);
	fs.rmSync(packagedCore, { recursive: true, force: true });
	copyTree(core, packagedCore);
	validateCorePackages(ROOT, packagedCore);
} catch (error) {
	console.error("[build-server] REFUSING: Core plugin payload is missing or unsafe. Run npm run plugins:build-core.", error);
	process.exit(1);
}

// Reassemble from current source, never reuse a potentially stale dev download.
// Ship the complete portable skill plus its static ZIP; no application toolchain.
buildPluginAuthoring({ root: ROOT, standalone: true });

// 2c) Payload curation (2026-10-11): the trace sweep can copy repo-root
// plugins/ (authoring sources/tests), dist/ (previous installers), and the development Electron
// runtime (the demo helper's dev-only require). Neither belongs in the
// server: packaged helpers use process.execPath, the app's own binary.
// Remove ONLY these standalone-root paths AFTER tracing — excluding a
// generic dist/** earlier broke pi-ai / pi-agent-core's runtime dist/.
// Never touch ROOT/dist or ROOT/node_modules/electron (the running app
// and the build runtime); native canvas/resvg packages stay untouched.
for (const extra of ["plugins", "dist", path.join("node_modules", "electron")]) {
	const target = path.join(STANDALONE, extra);
	if (exists(target)) {
		fs.rmSync(target, { recursive: true, force: true });
		console.log(`[build-server] removed build-only payload: ${extra}`);
	}
}

// 2d) Hashed external aliases (.next/node_modules/<pkg>-<hash>) are symlinks
// into the traced node_modules. Packaging may copy them as plain folders
// (electron-builder on Windows does), and a copy cut off from its original
// place can no longer resolve the packages installed NEXT to it: shiki, nested
// under @streamdown/code/node_modules, lost @shikijs/core ("Failed to load
// external module shiki-…"). An alias whose target sits in a nested
// node_modules becomes a real copy carrying those neighbours in its own
// node_modules/; aliases of top-level packages resolve fine and stay links.
// (Upstream #899 hoists shiki to the top level and refuses nested targets;
// here a nested target is still made to work, and only a link whose target
// is gone is refused.)
const aliasRoot = path.join(STANDALONE, ".next", "node_modules");
const topModules = path.join(STANDALONE, "node_modules");
/** Alias names under a directory, scoped ones as @scope/name. */
const aliasNames = (directory, prefix = "") =>
	fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		if (entry.isSymbolicLink()) return [path.join(prefix, entry.name)];
		return entry.isDirectory() && entry.name.startsWith("@") ? aliasNames(path.join(directory, entry.name), entry.name) : [];
	});
if (exists(aliasRoot)) {
	for (const name of aliasNames(aliasRoot)) {
		const alias = path.join(aliasRoot, name);
		let target;
		try {
			target = fs.realpathSync(alias);
		} catch {
			console.error(`[build-server] REFUSING: external module link ${path.relative(STANDALONE, alias)} has an unresolvable target.`);
			process.exit(1);
		}
		// The node_modules dirs Node searches from the original location,
		// nearest first, stopping before the top level (reachable anyway).
		const neighbours = [];
		for (let dir = path.dirname(target); dir.startsWith(topModules + path.sep); dir = path.dirname(dir)) {
			if (path.basename(dir) === "node_modules") neighbours.push(dir);
		}
		if (neighbours.length === 0) continue;
		fs.rmSync(alias, { force: true });
		fs.cpSync(target, alias, { recursive: true, dereference: true });
		const own = path.join(alias, "node_modules");
		for (const dir of neighbours) {
			// Packages one level down, scoped ones as @scope/name.
			const packages = fs.readdirSync(dir).flatMap((entry) =>
				entry.startsWith("@") ? fs.readdirSync(path.join(dir, entry)).map((child) => path.join(entry, child)) : [entry],
			);
			for (const pkg of packages) {
				const from = path.join(dir, pkg);
				const to = path.join(own, pkg);
				// Skip the package itself and the .bin shims; nearer wins.
				if (from === target || pkg === ".bin" || exists(to)) continue;
				fs.cpSync(from, to, { recursive: true, dereference: true });
			}
		}
		const deps = Object.keys(JSON.parse(fs.readFileSync(path.join(alias, "package.json"), "utf8")).dependencies ?? {});
		const missing = deps.filter((dep) => !dep.startsWith("@types/") && !exists(path.join(own, dep)) && !exists(path.join(topModules, dep)));
		if (missing.length > 0) {
			console.error(`[build-server] external alias ${name} cannot resolve: ${missing.join(", ")}`);
			process.exit(1);
		}
		console.log(`[build-server] materialized external alias ${name} with its nested dependencies`);
	}
}

// 3) Sanity: the runtime-read prompt assets must be present (the teacher
//    agent reads them from disk at request time).
for (const asset of [
	path.join("scripts", "plugin-loader.cjs"),
	path.join("public", "plugin-loader.js"),
	path.join("src", "agent", "system-prompt.md"),
	path.join("src", "agent", "prompts", "teacher", "20-teaching.md"),
	path.join("src", "agent", "prompts", "side-chat", "00-base.md"),
	path.join("src", "agent", "prompts", "side-chat", "90-style.md"),
	path.join("src", "agent", "prompts", "question-assist", "hint.md"),
	path.join("src", "agent", "prompts", "question-assist", "grade.md"),
]) {
	if (!exists(path.join(STANDALONE, asset))) {
		console.error(`[build-server] prompt asset missing from the trace: ${asset}`);
		process.exit(1);
	}
}

console.log("[build-server] server payload ready:", STANDALONE);