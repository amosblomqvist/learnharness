#!/usr/bin/env node
/**
 * build-native-macos.mjs — build LearnHarness.app, the native macOS shell
 * (Cocoa + WKWebView, no Electron, no Node). Apple Silicon only.
 *
 *   npm run native:mac                  web + server payload, then the app (AOT)
 *   npm run native:mac -- --skip-web    reuse dist-server/standalone
 *   npm run native:mac -- --jit         bun build --compile (JIT) instead of AOT
 *   --bun=PATH                          use this Bun instead of the pinned one
 *   --trim                              Bun's experimental --trim (saves nothing
 *                                       here today: see MISSION.md)
 *
 * Output: dist-native/LearnHarness.app
 *
 *   Contents/MacOS/LearnHarness   native/macos/main.m (clang, ObjC ARC)
 *   Contents/MacOS/lh-server      ONE Bun executable: native/bun/main.mjs, i.e.
 *                                 the host (native/host.cjs + electron/*.cjs),
 *                                 the server (src/http/server.ts), the image
 *                                 workers and every npm dependency, N-API
 *                                 addons and Photon's WASM included
 *   Contents/Resources/bridge.js  window.lh (native/macos/bridge.js)
 *   Contents/Resources/server/    the files the server reads at run time: the
 *                                 web client, prompts, core plugins, the plugin
 *                                 authoring kit, the plugin loader sidecar and
 *                                 pdfjs's standard fonts. No code, no node_modules.
 *   Contents/Resources/server/voice/  the story voice (scripts/build-story-voice.mjs):
 *                                 lh-voice and its libraries (no models: the app downloads them)
 *
 * AOT (default): `bun compile`, Bun's experimental ahead-of-time compiler. It
 * exists only in canary builds, so the build pins one canary from npm (immutable
 * version, SHA-256 below). It won the measurements in MISSION.md: less memory
 * and a faster first window than JIT, for a 29 MB larger app.
 * JIT (--jit): `bun build --compile` with the pinned stable release.
 *
 * Needs: Xcode command line tools (clang, codesign), network access the first
 * time (Bun is cached in .cache/native-bun and checked by SHA-256).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const args = new Set(argv);
const aot = !args.has("--jit");
const bunOverride = argv.find((a) => a.startsWith("--bun="))?.slice("--bun=".length);
const unknown = argv.filter((a) => !["--skip-web", "--jit", "--trim"].includes(a) && !a.startsWith("--bun="));
if (unknown.length) {
	console.error(`[native:mac] unknown option: ${unknown.join(" ")} (options: --skip-web, --jit, --trim, --bun=PATH)`);
	process.exit(2);
}
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

/** The pinned Bun per mode. AOT: an npm canary of @oven/bun-darwin-aarch64
 *  (`bun --revision` 1.5.0-canary.1+11f320e47); JIT: the stable GitHub release. */
const BUNS = {
	aot: {
		version: "1.4.5-canary.20261211.1",
		url: "https://registry.npmjs.org/@oven/bun-darwin-aarch64/-/bun-darwin-aarch64-1.4.5-canary.20261211.1.tgz",
		sha256: "3f3955e82c4f57870e2710daba4bc880879411c24375b73a4cfb08a1ec42fd9b",
		archive: "bun-darwin-aarch64-1.4.5-canary.20261211.1.tgz",
		unpack: (file, dir) => run("tar", ["-xzf", file, "-C", dir]),
		binary: path.join("package", "bin", "bun"),
	},
	jit: {
		version: "1.4.5",
		url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-darwin-aarch64.zip",
		sha256: "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10",
		archive: "bun-darwin-aarch64-1.4.5.zip",
		unpack: (file, dir) => run("unzip", ["-qo", file, "-d", dir]),
		binary: path.join("bun-darwin-aarch64", "bun"),
	},
};

/** Entry points of the executable. The workers must be entries of their own:
 *  lib/bun-standalone.ts starts them as ./native/bun/<name>. */
const BUN_ENTRIES = ["native/bun/main.mjs", "native/bun/resize-worker.mjs", "native/bun/learner-image-worker.mjs"];

/** What the server reads from disk at run time (relative to dist-server/standalone).
 *  The bundles, the image workers and node_modules are NOT copied: they are in the executable. */
const SERVER_FILES = [
	"dist-client",
	"core-plugins",
	"plugin-authoring",
	"scripts/plugin-loader.cjs",
	"src/agent/system-prompt.md",
	"src/agent/prompts",
];

const out = path.join(root, "dist-native");
const app = path.join(out, "LearnHarness.app");
const contents = path.join(app, "Contents");
const resources = path.join(contents, "Resources");
const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { stdio: "inherit", cwd: root, ...opts });
const step = (text) => console.log(`[native:mac] ${text}`);

if (process.platform !== "darwin" || process.arch !== "arm64") {
	console.error("[native:mac] the native shell builds on Apple Silicon macOS only");
	process.exit(1);
}

// 1) Web client + server payload (the same one electron-builder ships).
const standalone = path.join(root, "dist-server", "standalone");
if (!args.has("--skip-web")) {
	step("building the web client and the server payload");
	run("npm", ["run", "build"]);
	run(process.execPath, ["scripts/build-server.mjs"]);
} else if (!fs.existsSync(path.join(standalone, "server.mjs"))) {
	console.error("[native:mac] --skip-web, but dist-server/standalone is missing");
	process.exit(1);
}

// 2) Bun: the pinned build for the mode (cached, verified), or the one --bun names.
let bun = bunOverride ? path.resolve(bunOverride) : null;
if (!bun) {
	const pin = BUNS[aot ? "aot" : "jit"];
	const dir = path.join(root, ".cache", "native-bun", pin.version);
	const archive = path.join(dir, pin.archive);
	fs.mkdirSync(dir, { recursive: true });
	if (!fs.existsSync(archive)) {
		step(`downloading Bun ${pin.version}`);
		const response = await fetch(pin.url);
		if (!response.ok) throw new Error(`Bun download failed: HTTP ${response.status}`);
		fs.writeFileSync(`${archive}.part`, Buffer.from(await response.arrayBuffer()));
		fs.renameSync(`${archive}.part`, archive);
	}
	const digest = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
	if (digest !== pin.sha256) {
		fs.rmSync(archive);
		throw new Error(`Bun archive SHA-256 mismatch (${digest}); removed it, run again`);
	}
	bun = path.join(dir, pin.binary);
	if (!fs.existsSync(bun)) pin.unpack(archive, dir);
}
const bunVersion = execFileSync(bun, ["--revision"], { encoding: "utf8" }).trim();
if (aot && !execFileSync(bun, ["build", "--help"], { encoding: "utf8" }).includes("--aot")) {
	console.error(
		`[native:mac] AOT needs a Bun with \`bun compile\` (a canary build); ${bun} is ${bunVersion}. Pass one with --bun=PATH, or build with --jit.`,
	);
	process.exit(1);
}

// 2b) The story voice folder (engine, models, lh-voice). The first build downloads and exports
// engine and aligner from source, which takes a while; later builds find it up to date. No voice
// program, no build: a half app would only fail when a learner asks for a story.
step("making the story voice (scripts/build-story-voice.mjs)");
const voiceDir = path.join(root, ".cache", "story-voice");
try {
	run(process.execPath, ["scripts/build-story-voice.mjs"]);
} catch (error) {
	console.error(`[native:mac] the story voice could not be built (${error.message}); fix it, or run: node scripts/build-story-voice.mjs`);
	process.exit(1);
}

// 3) The bundle.
step("assembling dist-native/LearnHarness.app");
fs.rmSync(app, { recursive: true, force: true });
fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
fs.mkdirSync(resources, { recursive: true });

step("compiling native/macos/main.m");
run("clang", [
	"-fobjc-arc",
	"-O2",
	"-Wall",
	"-Wextra",
	"-Wno-unused-parameter",
	"-arch",
	"arm64",
	"-mmacosx-version-min=14.0",
	"native/macos/main.m",
	"-framework",
	"Cocoa",
	"-framework",
	"WebKit",
	"-o",
	path.join(contents, "MacOS", "LearnHarness"),
]);
run("strip", ["-x", path.join(contents, "MacOS", "LearnHarness")]);

const plist = {
	CFBundleDevelopmentRegion: "en",
	CFBundleDisplayName: "LearnHarness",
	CFBundleExecutable: "LearnHarness",
	CFBundleIconFile: "AppIcon",
	// Not the Electron app's id: both can be installed and run side by side.
	CFBundleIdentifier: "com.learnharness.native",
	CFBundleInfoDictionaryVersion: "6.0",
	CFBundleName: "LearnHarness",
	CFBundlePackageType: "APPL",
	CFBundleShortVersionString: pkg.version,
	CFBundleVersion: pkg.version,
	LSApplicationCategoryType: "public.app-category.education",
	LSMinimumSystemVersion: "14.0",
	NSHighResolutionCapable: true,
	NSMicrophoneUsageDescription: "LearnHarness uses the microphone only for speech-to-text input into your sessions.",
	NSPrincipalClass: "NSApplication",
	NSSupportsAutomaticGraphicsSwitching: true,
};
const xml = (value) =>
	typeof value === "boolean"
		? value
			? "<true/>"
			: "<false/>"
		: `<string>${String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`;
fs.writeFileSync(
	path.join(contents, "Info.plist"),
	`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${Object.entries(plist)
	.map(([k, v]) => `\t<key>${k}</key>\n\t${xml(v)}`)
	.join("\n")}
</dict>
</plist>
`,
);
fs.writeFileSync(path.join(contents, "PkgInfo"), "APPL????");
fs.copyFileSync(path.join(root, "build", "icon.icns"), path.join(resources, "AppIcon.icns"));
fs.copyFileSync(path.join(root, "native", "macos", "bridge.js"), path.join(resources, "bridge.js"));

const executable = path.join(contents, "MacOS", "lh-server");
const compileArgs = aot
	? // --aot-allow-code-from-disk: plugin backends (core-plugins/*/backend.cjs and
		// the user's own plugins) and scripts/plugin-loader.cjs load from disk.
		["compile", "--aot-allow-code-from-disk", ...(args.has("--trim") ? ["--trim"] : [])]
	: ["build", "--compile", ...(args.has("--trim") ? ["--trim"] : [])];
step(`compiling lh-server with Bun ${bunVersion} (${aot ? "AOT: bun compile" : "JIT: bun build --compile"})`);
const started = Date.now();
// electron: headless.ts asks for the dev Electron binary through require("electron");
// the bundle must not carry that package (its index.js downloads Electron).
run(bun, [...compileArgs, "--external", "electron", "--root", ".", ...BUN_ENTRIES, "--outfile", executable]);
step(`lh-server compiled in ${((Date.now() - started) / 1000).toFixed(1)} s`);
fs.mkdirSync(path.join(resources, "licenses"), { recursive: true });
fs.copyFileSync(path.join(root, "docs", "compaction-accounting.md"), path.join(resources, "licenses", "pi-compaction.md"));

step("copying the server's run-time files");
const serverDir = path.join(resources, "server");
for (const rel of SERVER_FILES)
	fs.cpSync(path.join(standalone, rel), path.join(serverDir, rel), { recursive: true, verbatimSymlinks: true });
fs.cpSync(path.join(root, "node_modules", "pdfjs-dist", "standard_fonts"), path.join(serverDir, "vendor", "pdfjs-dist", "standard_fonts"), {
	recursive: true,
});

step("copying the story voice");
const voiceApp = path.join(serverDir, "voice");
fs.cpSync(voiceDir, voiceApp, { recursive: true, verbatimSymlinks: true });
// Each Mach-O file is signed by itself: the app's --deep pass below does not look in Resources.
for (const f of fs.readdirSync(voiceApp).filter((n) => n === "lh-voice" || n.endsWith(".dylib")))
	if (!fs.lstatSync(path.join(voiceApp, f)).isSymbolicLink()) run("codesign", ["--force", "--sign", "-", path.join(voiceApp, f)]);

// The executable checks its own workers, N-API addons and pdfjs (native/bun/selftest.mjs).
step("self-test of lh-server");
const selftestData = fs.mkdtempSync(path.join(os.tmpdir(), "lh-selftest-"));
try {
	run(executable, [], {
		cwd: serverDir,
		env: {
			...process.env,
			LH_NATIVE_ROLE: "selftest",
			LH_APP_ROOT: serverDir,
			LH_DATA_DIR: selftestData,
			LH_SELFTEST_PDF: path.join(root, "tests", "fixtures", "sample-3page.pdf"),
		},
	});
} finally {
	fs.rmSync(selftestData, { recursive: true, force: true });
}

// 4) Ad-hoc signature (local builds; Developer ID signing is not wired yet).
step("signing (ad hoc)");
run("codesign", ["--force", "--deep", "--sign", "-", app]);

// The signed app's voice program must load its libraries. Without models it exits with a usage or
// "models missing" message; a missing library says so differently ("cannot load").
step("checking the story voice in the signed app");
{
	const probe = spawnSync(path.join(voiceApp, "lh-voice"), ["--models", path.join(os.tmpdir(), "lh-no-models")], {
		input: "",
		encoding: "utf8",
		timeout: 60_000,
	});
	if (
		probe.status !== 1 ||
		/cannot load|Library not loaded|killed|signal/i.test(probe.stderr + (probe.signal ?? "")) ||
		!/models missing/.test(probe.stderr)
	)
		throw new Error(
			`lh-voice does not run in the app (status ${probe.status}, ${probe.signal ?? "no signal"}): ${probe.stderr.slice(0, 300)}`,
		);
}
run("codesign", ["--verify", "--deep", "--strict", app]);

const electronNamed = execFileSync("find", [app, "-iname", "*electron*"], { encoding: "utf8" }).trim();
if (electronNamed) throw new Error(`the bundle holds Electron-named files:\n${electronNamed}`);
const nodeLeft = execFileSync(
	"find",
	[app, "(", "-name", "node", "-type", "f", ")", "-o", "(", "-name", "node_modules", "-type", "d", ")"],
	{ encoding: "utf8" },
).trim();
if (nodeLeft) throw new Error(`the bundle holds a Node runtime or node_modules:\n${nodeLeft}`);
const size = execFileSync("du", ["-sh", app], { encoding: "utf8" }).trim();
step(`done: ${size}`);
step(`open it: open "${path.relative(root, app)}"`);
