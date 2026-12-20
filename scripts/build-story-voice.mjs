#!/usr/bin/env node
/**
 * build-story-voice.mjs — makes the story voice folder: <repo>/.cache/story-voice
 *
 *   lh-voice                          native/voice/lh-voice.cpp (the helper the server starts)
 *   libpocket_tts, libonnxruntime     the speech engine
 *   libaudiocpp (+ its own libraries) the word aligner library
 *   licenses/                         everything above
 *
 * No models: the app downloads them (the voice models, michael.kv and the aligner model) into the
 * data folder, and `lh-voice --models <dir>` reads them there.
 *
 * Everything but lh-voice comes from github.com/sargon17/pocket-reader (MIT) at the pinned commit:
 * its scripts build the engine and the aligner on a Mac (Apple Silicon). On Linux (development
 * only, CPU, x86_64) this script does the same steps with plain cmake, because those scripts use
 * macOS tools. Needs git, a C++17 compiler, and cmake or uvx.
 *
 *   node scripts/build-story-voice.mjs          make it (quick when nothing changed)
 *   node scripts/build-story-voice.mjs --force  make it again
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const POCKET_READER = { url: "https://github.com/sargon17/pocket-reader", commit: "13e8a85e129e0c8f60672283ea03f3d88784e175" };
const mac = process.platform === "darwin";
if (!(mac && process.arch === "arm64") && !(process.platform === "linux" && process.arch === "x64")) {
	console.error(
		`[story-voice] builds on Apple Silicon macOS (the app) and x86_64 Linux (development), not ${process.platform}/${process.arch}`,
	);
	process.exit(1);
}
const ext = mac ? "dylib" : "so";
const cache = path.join(root, ".cache");
const src = path.join(cache, "pocket-reader");
const out = path.join(cache, "story-voice");
const helperSource = path.join(root, "native", "voice", "lh-voice.cpp");
const step = (text) => console.log(`[story-voice] ${text}`);
const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { stdio: "inherit", cwd: src, ...opts });
const text = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { encoding: "utf8", cwd: src, ...opts }).trim();

const stamp = createHash("sha256")
	.update(fs.readFileSync(import.meta.filename))
	.update(fs.readFileSync(helperSource))
	.update(POCKET_READER.commit)
	.digest("hex");
const wanted = [`lh-voice`, `libpocket_tts.${ext}`, `libaudiocpp.${ext}`];
if (
	!process.argv.includes("--force") &&
	fs.existsSync(path.join(out, ".stamp")) &&
	fs.readFileSync(path.join(out, ".stamp"), "utf8") === stamp &&
	wanted.every((f) => fs.existsSync(path.join(out, f)))
) {
	step(`up to date: ${out}`);
	process.exit(0);
}

// 1) pocket-reader at the pinned commit. Git checks the content against the commit id.
fs.mkdirSync(src, { recursive: true });
const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: src, encoding: "utf8" }).stdout?.trim();
if (head !== POCKET_READER.commit) {
	step(`fetching pocket-reader ${POCKET_READER.commit.slice(0, 7)}`);
	run("git", ["init", "-q"]);
	run("git", ["fetch", "-q", "--depth", "1", POCKET_READER.url, POCKET_READER.commit]);
	run("git", ["-c", "advice.detachedHead=false", "checkout", "-q", "--force", "FETCH_HEAD"]);
}

// 2) cmake from PATH, else from uvx. Both pocket-reader scripts do the same.
const cmake = spawnSync("cmake", ["--version"]).status === 0 ? ["cmake"] : ["uvx", "--from", "cmake", "cmake"];
const jobs = String(os.cpus().length);
const cmakeBuild = (source, build, defs, target) => {
	run(cmake[0], [...cmake.slice(1), "-S", source, "-B", build, "-DCMAKE_BUILD_TYPE=Release", ...defs]);
	run(cmake[0], [...cmake.slice(1), "--build", build, "--target", target, "-j", jobs]);
};

const build = path.join(src, "build");
const aligner = path.join(build, "aligner-src");
const engineLibs = path.join(build, "engine");
const alignerLibs = path.join(build, "aligner");
const exists = (...p) => fs.existsSync(path.join(...p));

// The audio.cpp commit is pinned in pocket-reader's own script; read it from there.
const alignerCommit = fs.readFileSync(path.join(src, "scripts", "build-aligner.sh"), "utf8").match(/^COMMIT="([0-9a-f]{40})"/m)?.[1];
if (!alignerCommit) throw new Error("no audio.cpp commit in pocket-reader's build-aligner.sh");

step("speech engine");
if (mac) run("bash", ["scripts/build-engine.sh"]);
else {
	const cm = path.join(build, "engine-cmake");
	cmakeBuild("third_party/PocketTTS.cpp", cm, ["-DBUILD_SHARED_LIB=ON", "-DFETCHCONTENT_QUIET=ON"], "pocket-tts-lib");
	fs.rmSync(engineLibs, { recursive: true, force: true });
	fs.mkdirSync(engineLibs, { recursive: true });
	fs.copyFileSync(path.join(cm, `libpocket_tts.${ext}`), path.join(engineLibs, `libpocket_tts.${ext}`));
	// The engine asks for libonnxruntime.so.1: copy the file and its links.
	const ortLib = path.join(cm, "_deps", "onnxruntime-src", "lib");
	for (const f of fs.readdirSync(ortLib).filter((n) => n.startsWith("libonnxruntime.so")))
		fs.cpSync(path.join(ortLib, f), path.join(engineLibs, f), { verbatimSymlinks: true });
	fs.copyFileSync(path.join(cm, "_deps", "onnxruntime-src", "LICENSE"), path.join(engineLibs, "onnxruntime-LICENSE.txt"));
	fs.copyFileSync(
		path.join(cm, "_deps", "onnxruntime-src", "ThirdPartyNotices.txt"),
		path.join(engineLibs, "onnxruntime-ThirdPartyNotices.txt"),
	);
}

step("word aligner");
if (mac) run("bash", ["scripts/build-aligner.sh"]);
else {
	if (text("git", ["-C", aligner, "rev-parse", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }) !== alignerCommit) {
		fs.rmSync(aligner, { recursive: true, force: true });
		fs.mkdirSync(aligner, { recursive: true });
		run("git", ["-C", aligner, "init", "-q"]);
		run("git", ["-C", aligner, "fetch", "-q", "--depth", "1", "https://github.com/pingdotgg/audio.cpp", alignerCommit]);
		run("git", ["-C", aligner, "-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"]);
	}
	const cm = path.join(build, "aligner-cmake");
	// Only the MMS aligner, as on the Mac: the full audio.cpp also links eSpeak-ng (GPL-3.0).
	cmakeBuild(
		aligner,
		cm,
		[
			"-DAUDIOCPP_BUILD_C_API=ON",
			"-DAUDIOCPP_DEPLOYMENT_BUILD=ON",
			"-DAUDIOCPP_STATIC_ESPEAK=OFF",
			"-DAUDIOCPP_MODEL_SET=custom",
			"-DAUDIOCPP_MODELS=mms_forced_aligner",
			"-DENGINE_ENABLE_OPENMP=OFF",
			"-DENGINE_ENABLE_NATIVE_CPU=OFF",
		],
		"audiocpp",
	);
	fs.rmSync(alignerLibs, { recursive: true, force: true });
	fs.mkdirSync(alignerLibs, { recursive: true });
	const bin = path.join(cm, "bin");
	for (const f of fs.readdirSync(bin).filter((n) => n.endsWith(".so") || n.includes(".so.")))
		fs.cpSync(path.join(bin, f), path.join(alignerLibs, f), { verbatimSymlinks: true });
}

// 3) The helper. It loads both libraries itself, so there is nothing to link.
step("compiling lh-voice");
const work = `${out}.tmp`;
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(work, "licenses"), { recursive: true });
const compile = mac ? ["clang++", "-arch", "arm64", "-mmacosx-version-min=14.0"] : [process.env.CXX || "c++"];
run(compile[0], [
	...compile.slice(1),
	"-std=c++17",
	"-O2",
	"-Wall",
	"-Wextra",
	"-I",
	path.join(aligner, "include"),
	helperSource,
	...(mac ? [] : ["-ldl", "-pthread"]),
	"-o",
	path.join(work, "lh-voice"),
]);

// 4) Assemble.
step("assembling");
for (const f of fs.readdirSync(engineLibs).filter((n) => !n.startsWith(".") && !n.includes("LICENSE") && !n.includes("Notices")))
	fs.cpSync(path.join(engineLibs, f), path.join(work, f), { verbatimSymlinks: true });
for (const f of fs.readdirSync(alignerLibs).filter((n) => n.includes(".dylib") || n.includes(".so")))
	fs.cpSync(path.join(alignerLibs, f), path.join(work, f), { verbatimSymlinks: true });
// Licences: pocket-reader's notices say what is in the folder and what each licence is.
const lic = path.join(work, "licenses");
fs.copyFileSync(path.join(src, "THIRD_PARTY_NOTICES.md"), path.join(lic, "THIRD_PARTY_NOTICES.md"));
for (const [from, to] of [
	[path.join(src, "third_party", "PocketTTS.cpp", "LICENSE"), "PocketTTS.cpp-LICENSE.txt"],
	[path.join(src, "third_party", "PocketTTS.cpp", "PATCHES.md"), "PocketTTS.cpp-PATCHES.md"],
	[path.join(engineLibs, "onnxruntime-LICENSE.txt"), "onnxruntime-LICENSE.txt"],
	[path.join(engineLibs, "onnxruntime-ThirdPartyNotices.txt"), "onnxruntime-ThirdPartyNotices.txt"],
	[path.join(aligner, "LICENSE"), "audio.cpp-LICENSE.txt"],
])
	fs.copyFileSync(from, path.join(lic, to));
let notices = "";
for (const part of ["ggml", "sentencepiece", "utf8proc", "lz4", "cJSON", "libyaml", "llama_tokenizer"]) {
	const dir = path.join(aligner, "external", part);
	const file = fs.readdirSync(dir).find((n) => /^licen[cs]e/i.test(n));
	if (file) notices += `===== ${part} =====\n\n${fs.readFileSync(path.join(dir, file), "utf8")}\n\n`;
}
fs.writeFileSync(path.join(lic, "audio.cpp-ThirdPartyNotices.txt"), notices);
fs.writeFileSync(
	path.join(lic, "README.txt"),
	"Third-party software in this folder. The models the app downloads (Kyutai Pocket TTS, CC BY 4.0, converted to\n" +
		"ONNX, partly INT8 and partly in 8-bit blocks; the MMS word-timing model, CC BY-NC 4.0) are described in THIRD_PARTY_NOTICES.md.\n",
);

if (mac) {
	// Moving files and thinning them breaks signatures; arm64 code must be signed to run.
	for (const f of fs.readdirSync(work).filter((n) => n === "lh-voice" || n.endsWith(".dylib")))
		run("codesign", ["--force", "--sign", "-", path.join(work, f)]);
}
fs.writeFileSync(path.join(work, ".stamp"), stamp);
fs.rmSync(out, { recursive: true, force: true });
fs.renameSync(work, out);
step(`done: ${out} (${text("du", ["-sh", out]).split(/\s/)[0]})`);
