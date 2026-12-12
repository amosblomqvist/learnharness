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
function isSecretEntryName(name) {
	if (name === "antigravity-profile") return true;
	if (/^auth\.json/.test(name)) return true;
	if (/^(chatgpt|github-copilot|xai)-credentials\.json/.test(name)) return true;
	if (/^\.env(\.|$)/.test(name) && !name.endsWith(".example")) return true;
	return false;
}

function findLeakedSecret(rootDir) {
	const stack = [rootDir];
	while (stack.length > 0) {
		const dir = stack.pop();
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (isSecretEntryName(entry.name)) return full;
			if (!entry.isSymbolicLink() && entry.isDirectory()) {
				stack.push(full);
			}
		}
	}
	return null;
}

function assertNoLeakedSecrets() {
	const leaked = findLeakedSecret(STANDALONE);
	if (leaked) {
		console.error(
			`[build-server] REFUSING: standalone contains ${path.relative(STANDALONE, leaked)} — dev secrets would ship in the app.`,
		);
		console.error("             Check outputFileTracingExcludes in next.config.ts.");
		process.exit(1);
	}
}

assertNoLeakedSecrets();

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

// The Turbopack instrumentation trace can include these exact repository
// tests even with route-level excludes. Inspect the whole tests subtree
// before deleting any file. Unexpected paths, directories and links are
// left for the repository-entry guard; never prune tests recursively.
function removeKnownTracedTests() {
	const tests = path.join(STANDALONE, "tests");
	if (!fs.lstatSync(tests, { throwIfNoEntry: false })?.isDirectory()) return;
	const skillFiles = new Set(["README.md", "test_data_helpers.py", "test_graph.py", "test_sessions.py", "test_skill.py"]);
	const removable = [];
	let skills;
	for (const entry of fs.readdirSync(tests, { withFileTypes: true })) {
		const target = path.join(tests, entry.name);
		if (entry.name === "gemini-thought-signature.test.ts" && entry.isFile()) {
			removable.push(target);
		} else if (entry.name === "skills" && entry.isDirectory()) {
			for (const fixture of fs.readdirSync(target, { withFileTypes: true })) {
				if (!skillFiles.has(fixture.name) || !fixture.isFile()) return;
				removable.push(path.join(target, fixture.name));
			}
			skills = target;
		} else {
			return;
		}
	}
	for (const file of removable) fs.unlinkSync(file);
	if (skills) fs.rmdirSync(skills);
	fs.rmdirSync(tests);
	console.log(`[build-server] removed ${removable.length} known traced test files`);
}
removeKnownTracedTests();

// A dynamic path can widen Turbopack's trace to the entire repository (#1206).
// These repo-root entries are not runtime assets: application code is bundled
// in .next, the desktop shell ships separately, and authoring docs have their
// own curated directory. Fail instead of masking a trace regression by pruning.
const curatedEntries = fs.readdirSync(STANDALONE).sort();
console.log(`[build-server] curated payload roots (${curatedEntries.length}): ${curatedEntries.join(", ")}`);
for (const extra of curatedEntries) {
	if (["AGENTS.md", "app", "components", "docs", "electron", "tests"].includes(extra)) {
		console.error(`[build-server] REFUSING: standalone contains unexpected repository entry: ${extra}`);
		process.exit(1);
	}
}

// 2d) External-module links (#897): Next links each externalized server
// package into .next/node_modules/<name>-<hash>,
// a symlink to the traced package. The Windows installer copies that link as
// a plain directory, so the package then finds its dependencies only by
// walking up to standalone/node_modules. That works when the target is a
// top-level package there. A nested target (0.7.0: shiki under
// @streamdown/code/node_modules) loses its sibling dependencies. The server
// 500s on Windows while every symlink-preserving smoke passes.
const externalLinks = (directory) =>
	!exists(directory)
		? []
		: fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
				const full = path.join(directory, entry.name);
				if (entry.isSymbolicLink()) return [full];
				return entry.isDirectory() && entry.name.startsWith("@") ? externalLinks(full) : [];
			});
const tracedModules = path.join(fs.realpathSync(STANDALONE), "node_modules");
for (const link of externalLinks(path.join(STANDALONE, ".next", "node_modules"))) {
	let target;
	try {
		target = path.relative(tracedModules, fs.realpathSync(link));
	} catch {
		console.error(`[build-server] REFUSING: external module link ${path.relative(STANDALONE, link)} has an unresolvable target.`);
		process.exit(1);
	}
	const parts = target.split(path.sep);
	const topLevel = !path.isAbsolute(target) && parts[0] !== ".." && parts.length === (parts[0].startsWith("@") ? 2 : 1);
	if (!topLevel) {
		console.error(`[build-server] REFUSING: external module link ${path.relative(STANDALONE, link)} → node_modules/${target} is not a top-level package.`);
		console.error("             Installers that copy links as directories leave it unable to load its nested dependencies.");
		console.error("             Make the package resolvable from the project root (e.g. a direct dependency).");
		process.exit(1);
	}
}

// 3) Sanity: prove the smaller trace still contains runtime-read assets.
// Compare the dynamically discovered files with the build's source tree,
// not the (possibly incomplete) traced tree. Do not require all source files.
const sourceFiles = (directory, pattern) => fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true })
	.filter((entry) => entry.isFile() && pattern.test(entry.name))
	.map((entry) => path.join(directory, entry.name));
let requiredAssetCount = 0;
const requireAsset = (asset) => {
	if (!fs.statSync(path.join(STANDALONE, asset), { throwIfNoEntry: false })?.isFile()) {
		console.error(`[build-server] runtime asset missing from the trace: ${asset}`);
		process.exit(1);
	}
	requiredAssetCount++;
};
const promptDir = "src/agent/prompts";
const pdfjs = "node_modules/pdfjs-dist";
const photon = "node_modules/@silvia-odwyer/photon-node";
const pi = "node_modules/@earendil-works/pi-ai/dist";
for (const asset of [
	"scripts/plugin-loader.cjs",
	"public/plugin-loader.js",
	"public/fonts/cmunbx.ttf",
	"public/siwc/chatgpt-logo-white.svg",
	"public/worklets/pcm-capture.js",
	"public/plugin-authoring/learnharness-plugins.zip",
	"src/agent/system-prompt.md",
	// Same fragment grammar as src/core/prompt-segments.ts; all five roles/appendices.
	...["teacher", "prober", "practice", "shared", "side-chat"].flatMap((dir) => sourceFiles(`${promptDir}/${dir}`, /^\d+-[\w.-]+\.md$/)),
	// All runtime imports select the explicit legacy .mjs subpath, not the
	// package's default main. The worker is also a relative .mjs import.
	`${pdfjs}/legacy/build/pdf.mjs`, `${pdfjs}/legacy/build/pdf.worker.mjs`,
	...sourceFiles(`${pdfjs}/standard_fonts`, /\.(?:ttf|pfb)$/),
	...["jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm", "jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js"].map((file) => `${pdfjs}/wasm/${file}`),
	...["package.json", "index.js", "js-binding.js", "geometry.js", "load-image.js"].map((file) => `node_modules/@napi-rs/canvas/${file}`),
	...["package.json", "index.js", "js-binding.js"].map((file) => `node_modules/@resvg/resvg-js/${file}`),
	...sourceFiles("src/agent/image-processing", /\.mjs$/),
	"src/agent/image-processing/LICENSE",
	`${photon}/package.json`, `${photon}/photon_rs.js`, `${photon}/photon_rs_bg.wasm`,
	...sourceFiles("node_modules/@puppeteer/browsers/lib/browser-data", /\.js$/),
	...sourceFiles(`${pi}/providers/data`, /\.json$/),
	...["load", "github-copilot", "xai", "device-code", "trusted-url"].map((file) => `${pi}/auth/oauth/${file}.js`),
	`${pi}/utils/sleep.js`,
	...fs.globSync("node_modules/@earendil-works/pi-agent-core/dist/**/*.json", { cwd: ROOT }),
	"node_modules/gcp-metadata/package.json", "node_modules/gcp-metadata/build/src/index.js", "node_modules/gcp-metadata/build/src/gcp-residency.js",
	"node_modules/json-bigint/package.json", "node_modules/json-bigint/index.js", "node_modules/json-bigint/lib/parse.js", "node_modules/json-bigint/lib/stringify.js",
	"node_modules/bignumber.js/package.json", "node_modules/bignumber.js/bignumber.js",
].map((asset) => path.normalize(asset))) requireAsset(asset);

// Canvas and resvg load platform-specific optional packages. Read their
// installed package manifests for the binary path (GNU/musl/MSVC variants,
// and macOS universal when installed), rather than assume a host suffix.
for (const [scope, name] of [["@napi-rs", "canvas"], ["@resvg", "resvg-js"]]) {
	const directory = path.join("node_modules", scope);
	const packages = fs.readdirSync(path.join(ROOT, directory)).filter((pkg) =>
		pkg.startsWith(`${name}-${process.platform}-${process.arch}`) ||
		(process.platform === "darwin" && pkg === `${name}-darwin-universal`));
	if (packages.length === 0) {
		console.error(`[build-server] runtime native package missing from build: ${scope}/${name}-${process.platform}-${process.arch}`);
		process.exit(1);
	}
	for (const pkg of packages) {
		const manifest = path.join(directory, pkg, "package.json");
		requireAsset(manifest);
		const { main } = JSON.parse(fs.readFileSync(path.join(ROOT, manifest), "utf8"));
		requireAsset(path.join(directory, pkg, main));
	}
}

// The native dictation worker is outside Next's module graph. The pinned
// addon expects its platform package as a sibling; check the actual closure
// (including the shared libraries) rather than merely the .node entrypoint.
const sherpaPlatform = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
const sherpaLibs = process.platform === "win32"
	? ["onnxruntime_providers_shared.dll", "onnxruntime.dll", "sherpa-onnx-c-api.dll", "sherpa-onnx-cxx-api.dll"]
	: ["libonnxruntime", "libsherpa-onnx-c-api", "libsherpa-onnx-cxx-api"].map((name) => `${name}.${process.platform === "darwin" ? "dylib" : "so"}`);
const sherpaFiles = [
	"package.json", "addon.js", "addon-static-import.js", "sherpa-onnx.js", "audio-tagg.js", "keyword-spotter.js",
	"non-streaming-asr.js", "non-streaming-speaker-diarization.js", "non-streaming-speech-denoiser.js", "non-streaming-tts.js",
	"online-speech-denoiser.js", "punctuation.js", "resampler.js", "speaker-identification.js", "spoken-language-identification.js",
	"streaming-asr.js", "types.js", "vad.js",
];
for (const asset of [
	"src/server/local-stt/worker.cjs", "src/server/local-stt/split.cjs",
	...sherpaFiles.map((name) => `node_modules/sherpa-onnx-node/${name}`),
	...["sherpa-onnx.node", "package.json", ...sherpaLibs].map((name) => `node_modules/${sherpaPlatform}/${name}`),
]) {
	const target = path.join(STANDALONE, asset);
	if (!exists(target) || !fs.lstatSync(target).isFile()) {
		console.error(`[build-server] native dictation asset missing or not a regular file: ${asset}`);
		process.exit(1);
	}
	requiredAssetCount++;
}
for (const pkg of ["sherpa-onnx-node", sherpaPlatform]) {
	if (!fs.lstatSync(path.join(STANDALONE, "node_modules", pkg)).isDirectory()) {
		console.error(`[build-server] REFUSING: node_modules/${pkg} is not a real directory; installer link flattening would break its sibling lookup.`);
		process.exit(1);
	}
}
const hashedModules = path.join(STANDALONE, ".next", "node_modules");
if (exists(hashedModules) && fs.readdirSync(hashedModules).some((name) => name.startsWith("sherpa-onnx"))) {
	console.error("[build-server] REFUSING: app bundle imports sherpa-onnx; only the unbundled worker may load it.");
	process.exit(1);
}

// Re-check secrets after assembling plugin payloads and removing build-only artifacts.
assertNoLeakedSecrets();

console.log(`[build-server] verified ${requiredAssetCount} required runtime files (core packages validated separately)`);
console.log("[build-server] server payload ready:", STANDALONE);