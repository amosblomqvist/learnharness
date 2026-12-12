/** Run the real payload-curation script in throwaway repository fixtures. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { createPluginHost } from "../src/server/plugin-host.ts";
import { createPluginSmokeFixture } from "../scripts/smoke-plugin-runtime.mjs";
import { seedAuthoringReferenceFixture } from "./helpers/plugin-authoring-fixture.ts";

const source = fs.readFileSync(new URL("../scripts/build-server.mjs", import.meta.url), "utf8");
const STANDALONE = path.join(".next", "standalone");
const PROMPT = path.join("src", "agent", "system-prompt.md");
const NATIVE_VARIANT = `${process.platform}-${process.arch}${process.platform === "win32" ? "-msvc" : process.platform === "linux" ? "-gnu" : ""}`;
const CANVAS_BINARY = `node_modules/@napi-rs/canvas-${NATIVE_VARIANT}/skia.${NATIVE_VARIANT}.node`;
const RESVG_BINARY = `node_modules/@resvg/resvg-js-${NATIVE_VARIANT}/resvgjs.${NATIVE_VARIANT}.node`;
const SHERPA_PLATFORM = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
const SHERPA_LIBS = process.platform === "win32"
	? ["onnxruntime_providers_shared.dll", "onnxruntime.dll", "sherpa-onnx-c-api.dll", "sherpa-onnx-cxx-api.dll"]
	: ["libonnxruntime", "libsherpa-onnx-c-api", "libsherpa-onnx-cxx-api"].map((name) => `${name}.${process.platform === "darwin" ? "dylib" : "so"}`);
const AUTHORING_DOCS = [
	"plugin-authoring.md", "plugin-architecture.md", "plugin-question-contract.md",
	"plugin-problem-contract.md", "plugin-session-extension-contract.md", "plugin-tree-contract.md",
	"plugin-view-context.md", "dialog-overlay-contract.md", "plugin-examples.md",
];

function withPayload(test: (fixture: {
	root: string;
	write: (relative: string, content?: string) => void;
	run: () => ReturnType<typeof spawnSync>;
}) => void) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-payload-test-"));
	const write = (relative: string, content = "fixture") => {
		const target = path.join(root, relative);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, content);
	};
	try {
		seedAuthoringReferenceFixture(root);
		write(path.join("scripts", "build-server.mjs"), source);
		write("scripts/build-plugin-authoring.mjs", fs.readFileSync(new URL("../scripts/build-plugin-authoring.mjs", import.meta.url), "utf8"));
		write("scripts/install-plugin-local.mjs", fs.readFileSync(new URL("../scripts/install-plugin-local.mjs", import.meta.url), "utf8"));
		write("package.json", JSON.stringify({ version: "0.4.1" }));
		write("LICENSE", "AGPL-3.0-only fixture");
		write("core-plugins.json", fs.readFileSync(new URL("../core-plugins.json", import.meta.url), "utf8"));
		write("scripts/build-core-plugins.mjs", fs.readFileSync(new URL("../scripts/build-core-plugins.mjs", import.meta.url), "utf8"));
		write("src/core/plugins.ts", fs.readFileSync(new URL("../src/core/plugins.ts", import.meta.url), "utf8"));
		for (const id of JSON.parse(fs.readFileSync(new URL("../core-plugins.json", import.meta.url), "utf8")) as string[]) {
			write(`core-plugins/${id}/manifest.json`, JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", main: "main.js" }));
			write(`core-plugins/${id}/main.js`, "export function activate() {};");
			write(`core-plugins/${id}/assets/font.woff`, "bundled-font");
			write(`core-plugins/${id}/LICENSE`, "bundled-license");
		}
		write(path.join("scripts", "plugin-loader.cjs"), "exports.load = () => {};\n");
		// Declaration generation is tested separately. This fixture tests payload
		// curation, not the TypeScript compiler or the full application sources.
		write(path.join("scripts", "build-plugin-types.mjs"), `import fs from 'node:fs'; import path from 'node:path'; fs.mkdirSync(process.argv[2], {recursive:true}); fs.writeFileSync(path.join(process.argv[2], 'index.d.ts'), 'export interface Example {}'); fs.writeFileSync(path.join(process.argv[2], 'package.json'), JSON.stringify({version:'1.0.0'}));`);
		write(path.join("public", "plugin-loader.js"), "export {};\n");
		for (const file of AUTHORING_DOCS) {
			write(path.join("docs", file), fs.readFileSync(new URL(`../docs/${file}`, import.meta.url), "utf8"));
		}
		for (const id of ["hello-plugin", "managed-agent", "teaching-extension"]) {
			write(`examples/plugins/${id}/README.md`, fs.readFileSync(new URL(`../examples/plugins/${id}/README.md`, import.meta.url), "utf8"));
			write(`examples/plugins/${id}/dist/manifest.json`, JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.3.7", main: "main.js" }));
			write(`examples/plugins/${id}/dist/main.js`, "export function activate() {};");
		}
		for (const file of ["SKILL.md", "README.md"]) write(`skills/learnharness-plugins/${file}`, fs.readFileSync(new URL(`../skills/learnharness-plugins/${file}`, import.meta.url), "utf8"));
		write(path.join(STANDALONE, "server.js"));
		write(path.join(".next", "static", "runtime.js"));
		for (const file of ["asset.txt", "fonts/cmunbx.ttf", "siwc/chatgpt-logo-white.svg", "worklets/pcm-capture.js"]) write(path.join("public", file));
		write(path.join(STANDALONE, PROMPT));
		// These assets are discovered from source at build time, rather than a
		// hard-coded list of which fragments or provider files exist today.
		for (const file of [
			"src/agent/prompts/teacher/20-teaching.md", "src/agent/prompts/prober/10-probe-doctrine.md",
			"src/agent/prompts/practice/00-base.md", "src/agent/prompts/shared/10-voice.md",
			"src/agent/prompts/side-chat/00-base.md", "src/agent/prompts/side-chat/90-style.md",
			"src/agent/image-processing/resize-worker.mjs", "src/agent/image-processing/learner-image-worker.mjs",
			"node_modules/pdfjs-dist/standard_fonts/FoxitFixed.pfb",
			"node_modules/@puppeteer/browsers/lib/browser-data/browser-data.js",
			"node_modules/@earendil-works/pi-ai/dist/providers/data/google.json",
		]) {
			write(file);
			write(path.join(STANDALONE, file));
		}
		for (const file of [
			"node_modules/pdfjs-dist/legacy/build/pdf.mjs", "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
			...["jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm", "jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js"].map((name) => `node_modules/pdfjs-dist/wasm/${name}`),
			...["package.json", "index.js", "js-binding.js", "geometry.js", "load-image.js"].map((name) => `node_modules/@napi-rs/canvas/${name}`),
			...["package.json", "index.js", "js-binding.js"].map((name) => `node_modules/@resvg/resvg-js/${name}`),
			"src/agent/image-processing/LICENSE",
			...["package.json", "photon_rs.js", "photon_rs_bg.wasm"].map((name) => `node_modules/@silvia-odwyer/photon-node/${name}`),
			...["load", "github-copilot", "xai", "device-code", "trusted-url"].map((name) => `node_modules/@earendil-works/pi-ai/dist/auth/oauth/${name}.js`),
			"node_modules/@earendil-works/pi-ai/dist/utils/sleep.js",
			"node_modules/gcp-metadata/package.json", "node_modules/gcp-metadata/build/src/index.js", "node_modules/gcp-metadata/build/src/gcp-residency.js",
			"node_modules/json-bigint/package.json", "node_modules/json-bigint/index.js", "node_modules/json-bigint/lib/parse.js", "node_modules/json-bigint/lib/stringify.js",
			"node_modules/bignumber.js/package.json", "node_modules/bignumber.js/bignumber.js",
		]) write(path.join(STANDALONE, file));
		for (const binary of [CANVAS_BINARY, RESVG_BINARY]) {
			const manifest = path.join(path.dirname(binary), "package.json");
			const metadata = JSON.stringify({ main: path.basename(binary) });
			write(manifest, metadata);
			write(path.join(STANDALONE, manifest), metadata);
			write(path.join(STANDALONE, binary));
		}
		for (const file of ["worker.cjs", "split.cjs"]) write(path.join(STANDALONE, "src/server/local-stt", file));
		for (const file of [
			"package.json", "addon.js", "addon-static-import.js", "sherpa-onnx.js", "audio-tagg.js", "keyword-spotter.js",
			"non-streaming-asr.js", "non-streaming-speaker-diarization.js", "non-streaming-speech-denoiser.js", "non-streaming-tts.js",
			"online-speech-denoiser.js", "punctuation.js", "resampler.js", "speaker-identification.js", "spoken-language-identification.js",
			"streaming-asr.js", "types.js", "vad.js",
		]) write(path.join(STANDALONE, "node_modules/sherpa-onnx-node", file));
		for (const file of ["package.json", "sherpa-onnx.node", ...SHERPA_LIBS]) write(path.join(STANDALONE, "node_modules", SHERPA_PLATFORM, file));
		test({ root, write, run: () => spawnSync(process.execPath, [path.join(root, "scripts", "build-server.mjs")], {
			cwd: root, encoding: "utf8", timeout: 10_000,
		}) });
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

/** Mirror Turbopack's .next/node_modules/<name>-<hash> link to a traced server external. */
function linkExternal(root: string, write: (relative: string, content?: string) => void, name: string, target: string) {
	const traced = path.join(root, STANDALONE, "node_modules", target);
	write(path.join(STANDALONE, "node_modules", target, "package.json"), "{}");
	const link = path.join(root, STANDALONE, ".next", "node_modules", name);
	fs.mkdirSync(path.dirname(link), { recursive: true });
	fs.symlinkSync(process.platform === "win32" ? traced : path.relative(path.dirname(link), traced), link, "junction");
}

describe("desktop standalone payload", () => {
	it("refuses missing native dictation worker, addon or runtime library", () => {
		for (const asset of ["src/server/local-stt/worker.cjs", `node_modules/${SHERPA_PLATFORM}/sherpa-onnx.node`, `node_modules/${SHERPA_PLATFORM}/${SHERPA_LIBS[0]}`]) {
			withPayload(({ root, run }) => {
				fs.rmSync(path.join(root, STANDALONE, asset));
				const result = run();
				assert.equal(result.status, 1);
				assert.match(String(result.stderr), /native dictation asset missing/);
			});
		}
	});

	it("refuses the Next external alias for sherpa even if its target is top-level", () => {
		withPayload(({ root, write, run }) => {
			linkExternal(root, write, "sherpa-onnx-node-hash", "sherpa-onnx-node");
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /only the unbundled worker/);
		});
	});
	it("ships no-build examples that the fixed-dist host discovers without evaluating code", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-example-layout-"));
		const directory = path.join(root, "plugins");
		fs.cpSync(path.resolve("examples/plugins"), directory, { recursive: true });
		const host = createPluginHost({ directory, appVersion: "0.4.1", createServices() { throw Error("disabled examples must not create services"); } });
		try {
			await host.initialize();
			assert.deepEqual(host.list().map(plugin => [plugin.id, plugin.status]), [["hello-plugin", "disabled"], ["managed-agent", "disabled"], ["teaching-extension", "disabled"]]);
			for (const plugin of host.list()) {
				assert.ok(fs.existsSync(path.join(directory, plugin.id, "dist", "manifest.json")));
				assert.equal(fs.existsSync(path.join(directory, plugin.id, "manifest.json")), false);
			}
		} finally { await host.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
	});

	it("seeds packaged smoke fixtures with code in dist and persistent data beside it", async () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-smoke-layout-"));
		const pluginRoot = createPluginSmokeFixture(home);
		const directory = path.join(home, "data", "plugins");
		const host = createPluginHost({ directory, appVersion: "0.4.1", createServices() { throw Error("disabled smoke fixtures must not activate"); } });
		try {
			await host.initialize();
			assert.deepEqual(host.list().map(plugin => [plugin.id, plugin.status]), [["native-smoke", "disabled"], ["native-smoke-picker-settings", "disabled"]]);
			assert.equal(fs.readFileSync(path.join(pluginRoot, "data", "private.json"), "utf8"), '{"private":true}\n');
			assert.equal(fs.existsSync(path.join(pluginRoot, "dist", "data")), false);
			assert.equal(fs.existsSync(path.join(pluginRoot, "data", "activated.txt")), false);
		} finally { await host.dispose(); fs.rmSync(home, { recursive: true, force: true }); }
	});

	it("removes traced authoring sources/installers/dev Electron, preserving runtime modules and native binaries", () => {
		withPayload(({ root, write, run }) => {
			for (const extra of [path.join("dist", "old.app", "nested.dmg"), path.join("node_modules", "electron", "dist", "electron.exe"), path.join("plugins", "rich-code-blocks", "tests", "browser.mjs")]) {
				// BOTH copies exist: curation must not touch the real repo's build/runtime.
				write(extra);
				write(path.join(STANDALONE, extra));
			}
			const runtime = [
				"node_modules/@earendil-works/pi-ai/dist/index.js",
				"node_modules/@earendil-works/pi-agent-core/dist/index.js",
				"node_modules/@napi-rs/canvas-darwin-arm64/skia.darwin-arm64.node",
				"node_modules/@resvg/resvg-js-win32-x64-msvc/resvgjs.win32-x64-msvc.node",
				"node_modules/electron-updater/out/main.js",
			];
			for (const file of runtime) write(path.join(STANDALONE, file));
			const result = run();
			assert.equal(result.status, 0, String(result.stderr));
			assert.equal(fs.existsSync(path.join(root, STANDALONE, "dist")), false);
			assert.equal(fs.existsSync(path.join(root, STANDALONE, "plugins")), false);
			assert.ok(fs.existsSync(path.join(root, "plugins", "rich-code-blocks", "tests", "browser.mjs")));
			assert.deepEqual(fs.readdirSync(path.join(root, STANDALONE, "core-plugins")).sort(), ["coding-questions", "drawing-pad", "flashcards", "rich-code-blocks"]);
			assert.equal(fs.readFileSync(path.join(root, STANDALONE, "core-plugins", "flashcards", "assets", "font.woff"), "utf8"), "bundled-font");
			assert.equal(fs.existsSync(path.join(root, STANDALONE, "node_modules", "electron")), false);
			assert.ok(fs.existsSync(path.join(root, "dist", "old.app", "nested.dmg")));
			assert.ok(fs.existsSync(path.join(root, "node_modules", "electron", "dist", "electron.exe")));
			for (const file of runtime) assert.ok(fs.existsSync(path.join(root, STANDALONE, file)), file);
			assert.ok(fs.existsSync(path.join(root, STANDALONE, ".next", "static", "runtime.js")));
			assert.ok(fs.existsSync(path.join(root, STANDALONE, "public", "asset.txt")));
			for (const asset of ["scripts/plugin-loader.cjs", "public/plugin-loader.js", "plugin-authoring/docs/plugin-authoring.md", "plugin-authoring/docs/plugin-question-contract.md", "plugin-authoring/docs/plugin-session-extension-contract.md", "plugin-authoring/docs/plugin-tree-contract.md", "plugin-authoring/types/index.d.ts", "plugin-authoring/examples/plugins/hello-plugin/dist/manifest.json", "plugin-authoring/examples/plugins/hello-plugin/dist/main.js", "plugin-authoring/SKILL.md", "plugin-authoring/README.md", "plugin-authoring/bundle.json", "plugin-authoring/tools/install-plugin-local.mjs", "plugin-authoring/docs/plugin-api/README.md", "plugin-authoring/plugins/flashcards/src/backend.cjs", "plugin-authoring/plugins/ui-showcase/src/gallery.ts", "public/plugin-authoring/learnharness-plugins.zip"]) {
				assert.ok(fs.existsSync(path.join(root, STANDALONE, asset)), asset);
			}
		});
	});

	it("ships complete authoring docs with self-contained relative links and heading anchors", () => {
		withPayload(({ root, run }) => {
			const result = run();
			assert.equal(result.status, 0, String(result.stderr));
			const authoring = path.join(root, STANDALONE, "plugin-authoring");
			assert.equal(fs.existsSync(path.join(authoring, "docs/archive")), false);
			const files = [...AUTHORING_DOCS.map(file => `docs/${file}`), ...fs.readdirSync(path.join(authoring, "docs/plugin-api")).map(file => `docs/plugin-api/${file}`), "SKILL.md", "README.md"];
			const headings = (text: string) => {
				const seen = new Map<string, number>();
				return [...text.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => {
					assert.ok(heading);
					const slug = heading.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "").replace(/ /g, "-");
					const count = seen.get(slug) ?? 0;
					seen.set(slug, count + 1);
					return count ? `${slug}-${count}` : slug;
				});
			};
			for (const file of files) {
				const from = path.join(authoring, file);
				assert.ok(fs.existsSync(from), `missing authoring document: ${file}`);
				const text = fs.readFileSync(from, "utf8");
				for (const [, href] of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
					assert.ok(href);
					if (/^[a-z][a-z\d+.-]*:/i.test(href)) continue;
					const [relative, fragment] = href.split("#");
					const target = relative ? path.resolve(path.dirname(from), relative) : from;
					assert.ok(!path.relative(authoring, target).startsWith(".."), `${file}: link escapes authoring bundle: ${href}`);
					assert.ok(fs.existsSync(target), `${file}: missing link target: ${href}`);
					if (fragment) assert.ok(headings(fs.readFileSync(target, "utf8")).includes(decodeURIComponent(fragment)), `${file}: missing heading: ${href}`);
				}
			}
		});
	});

	it("removes only the known traced test files without touching the repository or requiring the full subset", () => {
		const files = ["gemini-thought-signature.test.ts", ...["README.md", "test_data_helpers.py", "test_graph.py", "test_sessions.py", "test_skill.py"].map(file => `skills/${file}`)];
		for (const traced of [files, files.slice(1, 2)]) {
			withPayload(({ root, write, run }) => {
				for (const file of traced) {
					write(path.join("tests", file), "repository copy");
					write(path.join(STANDALONE, "tests", file));
				}
				const result = run();
				assert.equal(result.status, 0, String(result.stderr));
				assert.equal(fs.existsSync(path.join(root, STANDALONE, "tests")), false);
				for (const file of traced) assert.equal(fs.readFileSync(path.join(root, "tests", file), "utf8"), "repository copy");
			});
		}
	});

	it("refuses unknown files or unexpected directories in the traced tests before removing anything", () => {
		for (const extra of ["extra.test.ts", "skills/private.txt", "skills/test_graph.py/nested"]) {
			withPayload(({ root, write, run }) => {
				const known = path.join(STANDALONE, "tests", "gemini-thought-signature.test.ts");
				write(known);
				write(path.join(STANDALONE, "tests", extra));
				const result = run();
				assert.equal(result.status, 1);
				assert.match(String(result.stderr), /REFUSING: standalone contains unexpected repository entry: tests/);
				assert.ok(fs.existsSync(path.join(root, known)), "validate the whole tree before deleting");
			});
		}
	});

	it("refuses junctions at the traced tests root or at skills without touching their targets", () => {
		for (const directory of ["tests", "tests/skills"]) {
			withPayload(({ root, write, run }) => {
				const target = path.join(root, "fixture-target");
				const link = path.join(root, STANDALONE, directory);
				write("fixture-target/test_skill.py");
				fs.mkdirSync(path.dirname(link), { recursive: true });
				fs.symlinkSync(target, link, "junction");
				const result = run();
				assert.equal(result.status, 1);
				assert.match(String(result.stderr), /REFUSING: standalone contains unexpected repository entry: tests/);
				assert.ok(fs.lstatSync(link).isSymbolicLink());
				assert.ok(fs.existsSync(path.join(target, "test_skill.py")));
			});
		}
	});

	it("refuses a linked test file even if its name is known", { skip: process.platform === "win32" && "File symlinks require Windows Developer Mode" }, () => {
		withPayload(({ root, write, run }) => {
			const link = path.join(root, STANDALONE, "tests", "gemini-thought-signature.test.ts");
			const target = path.join(root, "fixture-target.ts");
			write("fixture-target.ts");
			fs.mkdirSync(path.dirname(link), { recursive: true });
			fs.symlinkSync(target, link, "file");
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /REFUSING: standalone contains unexpected repository entry: tests/);
			assert.ok(fs.lstatSync(link).isSymbolicLink());
			assert.ok(fs.existsSync(target));
		});
	});

	it("refuses a repository-wide trace rather than shipping development files", () => {
		withPayload(({ write, run }) => {
			write(path.join(STANDALONE, "tests", "fixture.test.ts"));
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /REFUSING: standalone contains unexpected repository entry: tests/);
		});
	});

	it("accepts a clean payload and is idempotent", () => {
		withPayload(({ run }) => {
			for (let i = 0; i < 2; i++) {
				const result = run();
				assert.equal(result.status, 0, String(result.stderr));
				assert.match(String(result.stdout), /server payload ready/);
			}
		});
	});

	it("still refuses leaked developer data or keys", () => {
		for (const leaked of ["data/chat.json", "auth.json", ".env", ".env.local", "tests/skills/auth.json"]) {
			withPayload(({ write, run }) => {
				write(path.join(STANDALONE, leaked));
				const result = run();
				assert.equal(result.status, 1, leaked);
				assert.match(String(result.stderr), /REFUSING/);
			});
		}
	});

	it("accepts external-module links to top-level packages", () => {
		withPayload(({ root, write, run }) => {
			linkExternal(root, write, "pdfjs-dist-29912611d2e8a9df", "pdfjs-dist");
			linkExternal(root, write, path.join("@earendil-works", "pi-ai-5e96b54476ded9ea"), path.join("@earendil-works", "pi-ai"));
			const result = run();
			assert.equal(result.status, 0, String(result.stderr));
		});
	});

	it("refuses external-module links into a nested node_modules, which Windows installers break (#897)", () => {
		withPayload(({ root, write, run }) => {
			linkExternal(root, write, "shiki-6e88fe9ebf9cdd7c", path.join("@streamdown", "code", "node_modules", "shiki"));
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /REFUSING.*shiki-6e88fe9ebf9cdd7c.*is not a top-level package/);
		});
	});

	for (const [name, target] of [
		["shiki-6e88fe9ebf9cdd7c", "shiki"],
		[path.join("@earendil-works", "pi-ai-5e96b54476ded9ea"), path.join("@earendil-works", "pi-ai")],
	] as const) {
		it(`refuses an external-module link with a missing target (${name})`, () => {
			withPayload(({ root, write, run }) => {
				linkExternal(root, write, name, target);
				fs.rmSync(path.join(root, STANDALONE, "node_modules", target), { recursive: true });
				const result = run();
				assert.equal(result.status, 1, String(result.stderr));
				assert.match(String(result.stderr), /REFUSING: external module link .* has an unresolvable target/);
				assert.ok(String(result.stderr).includes(path.join(".next", "node_modules", name)));
			});
		});
	}

	it("refuses user data accidentally placed inside a Core plugin", () => {
		withPayload(({ write, run }) => {
			write(path.join("core-plugins", "flashcards", "data", "private.json"));
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /REFUSING.*Core plugin/);
		});
	});

	it("refuses missing or extra Core packages instead of shipping an incomplete/stale set", () => {
		for (const mode of ["missing", "extra"]) withPayload(({ root, write, run }) => {
			if (mode === "missing") fs.rmSync(path.join(root, "core-plugins", "flashcards"), { recursive: true });
			else write("core-plugins/ui-showcase/main.js");
			assert.equal(run().status, 1);
		});
	});

	it("refuses missing runtime assets, including files discovered from source and native manifests", () => {
		for (const asset of [
			PROMPT,
			"public/worklets/pcm-capture.js",
			"src/agent/prompts/side-chat/90-style.md",
			"src/agent/prompts/shared/10-voice.md",
			...["jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm"].map((file) => `node_modules/pdfjs-dist/wasm/${file}`),
			"node_modules/pdfjs-dist/standard_fonts/FoxitFixed.pfb",
			"src/agent/image-processing/learner-image-worker.mjs",
			"node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm",
			"node_modules/@earendil-works/pi-ai/dist/providers/data/google.json",
			CANVAS_BINARY,
		].map((file) => path.normalize(file))) withPayload(({ root, run }) => {
			// Public assets are copied from source; others came through Next's trace.
			fs.rmSync(path.join(root, asset.startsWith(`public${path.sep}`) ? asset : path.join(STANDALONE, asset)));
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /runtime asset missing/);
			assert.ok(String(result.stderr).includes(asset));
		});
	});
});
