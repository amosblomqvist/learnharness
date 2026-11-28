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
import { spawnSync } from "node:child_process";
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

// 3) Sanity: the runtime-read prompt assets must be present (the teacher
//    agent reads them from disk at request time).
for (const asset of [
	path.join("scripts", "plugin-loader.cjs"),
	path.join("public", "plugin-loader.js"),
	path.join("src", "agent", "system-prompt.md"),
	path.join("src", "server", "local-stt", "worker.cjs"),
	path.join("src", "server", "local-stt", "split.cjs"),
	path.join("node_modules", "sherpa-onnx-node", "addon.js"),
	path.join("src", "agent", "prompts", "teacher", "20-teaching.md"),
	path.join("src", "agent", "prompts", "side-chat", "00-base.md"),
	path.join("src", "agent", "prompts", "side-chat", "90-style.md"),
]) {
	if (!exists(path.join(STANDALONE, asset))) {
		console.error(`[build-server] prompt asset missing from the trace: ${asset}`);
		process.exit(1);
	}
}

// On-device dictation's native addon: the trace must carry this build's own
// platform package (sherpa-onnx names Windows "win").
const sherpaPlatform = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
if (!exists(path.join(STANDALONE, "node_modules", sherpaPlatform, "sherpa-onnx.node"))) {
	console.error(`[build-server] native dictation addon missing from the trace: node_modules/${sherpaPlatform}`);
	process.exit(1);
}
// sherpa-onnx-node finds its platform package as a sibling directory. The
// Windows installer (NSIS) flattens symlinks, which broke that lookup when
// the app bundle imported sherpa through Next's hashed .next/node_modules
// link (reported on #478). Only the dictation worker may load it, from
// real directories.
for (const pkg of ["sherpa-onnx-node", sherpaPlatform]) {
	if (fs.lstatSync(path.join(STANDALONE, "node_modules", pkg)).isSymbolicLink()) {
		console.error(`[build-server] REFUSING: node_modules/${pkg} is a symlink; the Windows installer would break its sibling lookup.`);
		process.exit(1);
	}
}
const hashedModules = path.join(STANDALONE, ".next", "node_modules");
const hashedSherpa = exists(hashedModules) ? fs.readdirSync(hashedModules).filter((name) => name.startsWith("sherpa-onnx")) : [];
if (hashedSherpa.length > 0) {
	console.error(`[build-server] REFUSING: the app bundle imports sherpa-onnx (.next/node_modules/${hashedSherpa[0]}); only src/server/local-stt/worker.cjs may load it.`);
	process.exit(1);
}

console.log("[build-server] server payload ready:", STANDALONE);
// Apple's on-device speech recognizer (macOS 26+): keyless dictation runs
// bin/apple-speech wherever macOS has SpeechAnalyzer (src/server/local-stt/
// apple.ts). It needs an SDK from Xcode 26 or later. Without one the app
// still works and uses the Parakeet model instead, so only a build that sets
// LH_REQUIRE_APPLE_SPEECH=1 (the release) fails here.
if (process.platform === "darwin") {
	const appleSpeechSource = path.join(ROOT, "src", "server", "local-stt", "apple-speech.swift");
	const out = path.join(STANDALONE, "bin", "apple-speech");
	let built = false;
	if (exists(appleSpeechSource)) {
		const { appleSpeechSwiftcArgs } = await import("../src/server/local-stt/apple.ts");
		fs.mkdirSync(path.dirname(out), { recursive: true });
		built = spawnSync("xcrun", [...appleSpeechSwiftcArgs(), appleSpeechSource, "-o", out], { stdio: "inherit" }).status === 0;
	}
	if (built) {
		console.log("[build-server] built bin/apple-speech");
	} else if (process.env.LH_REQUIRE_APPLE_SPEECH === "1") {
		console.error("[build-server] REFUSING: bin/apple-speech did not compile (LH_REQUIRE_APPLE_SPEECH=1). Select Xcode 26 or later.");
		process.exit(1);
	} else {
		fs.rmSync(out, { force: true });
		console.warn("[build-server] bin/apple-speech did not compile (needs Xcode 26+); keyless dictation will use the Parakeet model on this build.");
	}
}
