/** Run the real payload builder (scripts/build-server.mjs) in throwaway repository fixtures. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { createPluginHost } from "../src/server/plugin-host.ts";
import { buildServer, PayloadRefusal } from "../scripts/build-server.mjs";
import { createPluginSmokeFixture } from "../scripts/smoke-plugin-runtime.mjs";
import { seedAuthoringReferenceFixture } from "./helpers/plugin-authoring-fixture.ts";

const STANDALONE = path.join("dist-server", "standalone");
const PROMPT = path.join("src", "agent", "system-prompt.md");
const AUTHORING_DOCS = [
	"plugin-authoring.md",
	"plugin-architecture.md",
	"plugin-question-contract.md",
	"plugin-problem-contract.md",
	"plugin-session-extension-contract.md",
	"plugin-tree-contract.md",
	"plugin-view-context.md",
	"dialog-overlay-contract.md",
	"plugin-examples.md",
];

interface Fixture {
	root: string;
	write: (relative: string, content?: string) => void;
	/** A package in the fixture's node_modules. */
	pkg: (name: string, manifest?: Record<string, unknown>, files?: string[]) => void;
	run: (options?: { externals?: string[] }) => Promise<{ status: number; stdout: string; stderr: string }>;
}

async function withPayload(test: (fixture: Fixture) => Promise<void> | void) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-payload-test-"));
	const write = (relative: string, content = "fixture") => {
		const target = path.join(root, relative);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, content);
	};
	const pkg: Fixture["pkg"] = (name, manifest = {}, files = ["index.js"]) => {
		write(path.join("node_modules", name, "package.json"), JSON.stringify({ name, version: "1.0.0", ...manifest }));
		for (const file of files) write(path.join("node_modules", name, file));
	};
	try {
		seedAuthoringReferenceFixture(root);
		write("package.json", JSON.stringify({ version: "0.4.1" }));
		write("LICENSE", "AGPL-3.0-only fixture");
		write("core-plugins.json", fs.readFileSync(new URL("../core-plugins.json", import.meta.url), "utf8"));
		write("scripts/install-plugin-local.mjs", fs.readFileSync(new URL("../scripts/install-plugin-local.mjs", import.meta.url), "utf8"));
		write("src/core/plugins.ts", fs.readFileSync(new URL("../src/core/plugins.ts", import.meta.url), "utf8"));
		for (const id of JSON.parse(fs.readFileSync(new URL("../core-plugins.json", import.meta.url), "utf8")) as string[]) {
			write(
				`core-plugins/${id}/manifest.json`,
				JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", main: "main.js" }),
			);
			write(`core-plugins/${id}/main.js`, "export function activate() {};");
			write(`core-plugins/${id}/assets/font.woff`, "bundled-font");
			write(`core-plugins/${id}/LICENSE`, "bundled-license");
		}
		write(path.join("scripts", "plugin-loader.cjs"), "exports.load = () => {};\n");
		// Declaration generation is tested separately. This fixture tests payload
		// assembly, not the TypeScript compiler or the full application sources.
		write(
			path.join("scripts", "build-plugin-types.mjs"),
			`import fs from 'node:fs'; import path from 'node:path'; fs.mkdirSync(process.argv[2], {recursive:true}); fs.writeFileSync(path.join(process.argv[2], 'index.d.ts'), 'export interface Example {}'); fs.writeFileSync(path.join(process.argv[2], 'package.json'), JSON.stringify({version:'1.0.0'}));`,
		);
		write(path.join("dist-client", "index.html"), "<!doctype html><html><head></head></html>");
		write(path.join("dist-client", "plugin-loader.js"), "export {};\n");
		write(path.join("dist-client", "asset.txt"));
		for (const file of AUTHORING_DOCS) {
			write(path.join("docs", file), fs.readFileSync(new URL(`../docs/${file}`, import.meta.url), "utf8"));
		}
		for (const id of ["hello-plugin", "managed-agent", "teaching-extension"]) {
			write(`examples/plugins/${id}/README.md`, fs.readFileSync(new URL(`../examples/plugins/${id}/README.md`, import.meta.url), "utf8"));
			write(
				`examples/plugins/${id}/dist/manifest.json`,
				JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.3.7", main: "main.js" }),
			);
			write(`examples/plugins/${id}/dist/main.js`, "export function activate() {};");
		}
		for (const file of ["SKILL.md", "README.md"])
			write(
				`skills/learnharness-plugins/${file}`,
				fs.readFileSync(new URL(`../skills/learnharness-plugins/${file}`, import.meta.url), "utf8"),
			);
		write(PROMPT);
		for (const prompt of ["teacher/20-teaching.md", "teacher/05-method.md", "side-chat/00-base.md", "side-chat/90-style.md"])
			write(path.join("src", "agent", "prompts", ...prompt.split("/")));
		write(path.join("src", "agent", "prompts", "teacher", "notes.txt"), "not a prompt");
		for (const worker of ["resize-worker.mjs", "learner-image-worker.mjs", "photon.mjs", "LICENSE"])
			write(path.join("src", "agent", "image-processing", worker));
		write(path.join("src", "agent", "image-processing", "mime.d.mts"), "declaration");
		await test({
			root,
			write,
			pkg,
			run: async ({ externals = [] } = {}) => {
				const logs: string[] = [];
				const log = console.log;
				console.log = (...args: unknown[]) => {
					logs.push(args.join(" "));
				};
				try {
					await buildServer({
						root,
						bundle: (standalone: string) => {
							for (const entry of ["server.mjs", "shell.mjs"]) fs.writeFileSync(path.join(standalone, entry), "// fixture");
							return { externals };
						},
					});
					return { status: 0, stdout: logs.join("\n"), stderr: "" };
				} catch (error) {
					if (!(error instanceof PayloadRefusal)) throw error;
					return { status: 1, stdout: logs.join("\n"), stderr: error.message };
				} finally {
					console.log = log;
				}
			},
		});
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

describe("desktop standalone payload", () => {
	it("ships no-build examples that the fixed-dist host discovers without evaluating code", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-example-layout-"));
		const directory = path.join(root, "plugins");
		fs.cpSync(path.resolve("examples/plugins"), directory, { recursive: true });
		const host = createPluginHost({
			directory,
			appVersion: "0.4.1",
			createServices() {
				throw Error("disabled examples must not create services");
			},
		});
		try {
			await host.initialize();
			assert.deepEqual(
				host.list().map((plugin) => [plugin.id, plugin.status]),
				[
					["hello-plugin", "disabled"],
					["managed-agent", "disabled"],
					["teaching-extension", "disabled"],
				],
			);
			for (const plugin of host.list()) {
				assert.ok(fs.existsSync(path.join(directory, plugin.id, "dist", "manifest.json")));
				assert.equal(fs.existsSync(path.join(directory, plugin.id, "manifest.json")), false);
			}
		} finally {
			await host.dispose();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("seeds packaged smoke fixtures with code in dist and persistent data beside it", async () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-smoke-layout-"));
		const pluginRoot = createPluginSmokeFixture(home);
		const directory = path.join(home, "data", "plugins");
		const host = createPluginHost({
			directory,
			appVersion: "0.4.1",
			createServices() {
				throw Error("disabled smoke fixtures must not activate");
			},
		});
		try {
			await host.initialize();
			assert.deepEqual(
				host.list().map((plugin) => [plugin.id, plugin.status]),
				[
					["native-smoke", "disabled"],
					["native-smoke-picker-settings", "disabled"],
				],
			);
			assert.equal(fs.readFileSync(path.join(pluginRoot, "data", "private.json"), "utf8"), '{"private":true}\n');
			assert.equal(fs.existsSync(path.join(pluginRoot, "dist", "data")), false);
			assert.equal(fs.existsSync(path.join(pluginRoot, "data", "activated.txt")), false);
		} finally {
			await host.dispose();
			fs.rmSync(home, { recursive: true, force: true });
		}
	});

	it("assembles only the allow-list: repo plugins, installers, dev Electron and data never ride along", () =>
		withPayload(async ({ root, write, run }) => {
			for (const extra of [
				path.join("dist", "old.app", "nested.dmg"),
				path.join("node_modules", "electron", "dist", "electron.exe"),
				path.join("plugins", "rich-code-blocks", "tests", "browser.mjs"),
				path.join("data", "chats", "private.json"),
				"auth.json",
				".env.local",
			])
				write(extra);
			const result = await run();
			assert.equal(result.status, 0, result.stderr);
			const out = path.join(root, STANDALONE);
			assert.deepEqual(
				fs.readdirSync(out).sort(),
				["core-plugins", "dist-client", "node_modules", "plugin-authoring", "scripts", "server.mjs", "shell.mjs", "src"].filter(
					(name) => name !== "node_modules" || fs.existsSync(path.join(out, name)),
				),
			);
			assert.deepEqual(fs.readdirSync(path.join(out, "core-plugins")).sort(), [
				"coding-questions",
				"drawing-pad",
				"flashcards",
				"rich-code-blocks",
			]);
			assert.equal(fs.readFileSync(path.join(out, "core-plugins", "flashcards", "assets", "font.woff"), "utf8"), "bundled-font");
			assert.equal(fs.readFileSync(path.join(out, "dist-client", "asset.txt"), "utf8"), "fixture");
			// Only prompt Markdown and the unbundled worker modules under src/agent.
			assert.deepEqual(fs.readdirSync(path.join(out, "src", "agent", "prompts", "teacher")).sort(), ["05-method.md", "20-teaching.md"]);
			assert.deepEqual(fs.readdirSync(path.join(out, "src", "agent", "image-processing")).sort(), [
				"LICENSE",
				"learner-image-worker.mjs",
				"photon.mjs",
				"resize-worker.mjs",
			]);
			for (const asset of [
				"scripts/plugin-loader.cjs",
				"dist-client/plugin-loader.js",
				"plugin-authoring/docs/plugin-authoring.md",
				"plugin-authoring/docs/plugin-question-contract.md",
				"plugin-authoring/docs/plugin-session-extension-contract.md",
				"plugin-authoring/docs/plugin-tree-contract.md",
				"plugin-authoring/types/index.d.ts",
				"plugin-authoring/examples/plugins/hello-plugin/dist/manifest.json",
				"plugin-authoring/examples/plugins/hello-plugin/dist/main.js",
				"plugin-authoring/SKILL.md",
				"plugin-authoring/README.md",
				"plugin-authoring/bundle.json",
				"plugin-authoring/tools/install-plugin-local.mjs",
				"plugin-authoring/docs/plugin-api/README.md",
				"plugin-authoring/plugins/flashcards/src/backend.cjs",
				"plugin-authoring/plugins/ui-showcase/src/gallery.ts",
				"dist-client/plugin-authoring/learnharness-plugins.zip",
			]) {
				assert.ok(fs.existsSync(path.join(out, asset)), asset);
			}
			for (const kept of [
				path.join("dist", "old.app", "nested.dmg"),
				path.join("node_modules", "electron", "dist", "electron.exe"),
				path.join("plugins", "rich-code-blocks", "tests", "browser.mjs"),
				path.join("data", "chats", "private.json"),
				"auth.json",
			])
				assert.ok(fs.existsSync(path.join(root, kept)), `${kept}: the source tree is never modified`);
		}));

	it("copies the dependency closure of the bundle's externals: nested packages, current-platform optional binaries, no declarations or maps", () =>
		withPayload(async ({ root, pkg, write, run }) => {
			pkg(
				"@scope/engine",
				{ dependencies: { shared: "1" }, optionalDependencies: { "@scope/engine-here": "1", "@scope/engine-elsewhere": "1" } },
				["dist/index.js", "dist/index.d.ts", "dist/index.js.map", "dist/providers/data/models.json"],
			);
			pkg("@scope/engine-here", {}, ["engine.node"]);
			pkg("shared", { dependencies: { "only-nested": "1" } }, ["lib.js"]);
			// A different major of a transitive dependency, nested under the package that needs it.
			write(
				path.join("node_modules", "shared", "node_modules", "only-nested", "package.json"),
				JSON.stringify({ name: "only-nested", version: "2.0.0" }),
			);
			write(path.join("node_modules", "shared", "node_modules", "only-nested", "index.js"));
			pkg("not-a-dependency");
			const result = await run({ externals: ["@scope/engine"] });
			assert.equal(result.status, 0, result.stderr);
			const modules = path.join(root, STANDALONE, "node_modules");
			for (const file of [
				"@scope/engine/dist/index.js",
				"@scope/engine/dist/providers/data/models.json",
				"@scope/engine-here/engine.node",
				"shared/lib.js",
				"shared/node_modules/only-nested/index.js",
			])
				assert.ok(fs.existsSync(path.join(modules, file)), file);
			for (const file of [
				"@scope/engine/dist/index.d.ts",
				"@scope/engine/dist/index.js.map",
				"@scope/engine-elsewhere",
				"not-a-dependency",
				"only-nested",
			])
				assert.equal(fs.existsSync(path.join(modules, file)), false, file);
		}));

	it("refuses a missing required dependency of an external, naming who needs it", () =>
		withPayload(async ({ pkg, run }) => {
			pkg("engine", { dependencies: { "absent-dependency": "1" } });
			const result = await run({ externals: ["engine"] });
			assert.equal(result.status, 1);
			assert.match(result.stderr, /absent-dependency.*required by engine.*not installed/);
		}));

	it("refuses a symlink inside a runtime package, which Windows installers copy as a directory", () =>
		withPayload(async ({ root, pkg, run }) => {
			pkg("engine");
			fs.symlinkSync(path.join(root, "node_modules", "engine", "index.js"), path.join(root, "node_modules", "engine", "linked.js"));
			const result = await run({ externals: ["engine"] });
			assert.equal(result.status, 1);
			assert.match(result.stderr, /Refusing non-file in a runtime package.*linked\.js/);
		}));

	it("ships complete authoring docs with self-contained relative links and heading anchors", () =>
		withPayload(async ({ root, run }) => {
			const result = await run();
			assert.equal(result.status, 0, String(result.stderr));
			const authoring = path.join(root, STANDALONE, "plugin-authoring");
			assert.equal(fs.existsSync(path.join(authoring, "docs/archive")), false);
			const files = [
				...AUTHORING_DOCS.map((file) => `docs/${file}`),
				...fs.readdirSync(path.join(authoring, "docs/plugin-api")).map((file) => `docs/plugin-api/${file}`),
				"SKILL.md",
				"README.md",
			];
			const headings = (text: string) => {
				const seen = new Map<string, number>();
				return [...text.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => {
					assert.ok(heading);
					const slug = heading
						.toLowerCase()
						.replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
						.replace(/ /g, "-");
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
					if (fragment)
						assert.ok(
							headings(fs.readFileSync(target, "utf8")).includes(decodeURIComponent(fragment)),
							`${file}: missing heading: ${href}`,
						);
				}
			}
		}));

	it("accepts a clean payload and is idempotent", () =>
		withPayload(async ({ run }) => {
			for (let i = 0; i < 2; i++) {
				const result = await run();
				assert.equal(result.status, 0, String(result.stderr));
				assert.match(String(result.stdout), /server payload ready/);
			}
		}));

	it("still refuses leaked developer data or keys in any copied tree", async () => {
		for (const leaked of [
			"data/chat.json",
			"auth.json",
			".env",
			".env.local",
			"chatgpt-credentials.json",
			"github-copilot-credentials.json.fixture.tmp",
			"xai-credentials.json",
		]) {
			await withPayload(async ({ write, run }) => {
				write(path.join("dist-client", leaked));
				const result = await run();
				assert.equal(result.status, 1, leaked);
				assert.match(String(result.stderr), /REFUSING/);
			});
		}
	});

	it("allows vendor packages their own data/ and .env.example files", () =>
		withPayload(async ({ root, pkg, write, run }) => {
			pkg("engine", {}, ["dist/providers/data/models.json", ".env.example"]);
			const result = await run({ externals: ["engine"] });
			assert.equal(result.status, 0, result.stderr);
			assert.ok(fs.existsSync(path.join(root, STANDALONE, "node_modules", "engine", "dist", "providers", "data", "models.json")));
			void write;
		}));

	it("refuses user data accidentally placed inside a Core plugin", () =>
		withPayload(async ({ write, run }) => {
			write(path.join("core-plugins", "flashcards", "data", "private.json"));
			const result = await run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /REFUSING.*Core plugin/);
		}));

	it("refuses missing or extra Core packages instead of shipping an incomplete/stale set", async () => {
		for (const mode of ["missing", "extra"])
			await withPayload(async ({ root, write, run }) => {
				if (mode === "missing") fs.rmSync(path.join(root, "core-plugins", "flashcards"), { recursive: true });
				else write("core-plugins/ui-showcase/main.js");
				assert.equal((await run()).status, 1);
			});
	});

	it("refuses a missing client build", () =>
		withPayload(async ({ root, run }) => {
			fs.rmSync(path.join(root, "dist-client"), { recursive: true });
			const result = await run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /dist-client\/index\.html missing/);
		}));

	it("refuses missing runtime prompt assets, including the side brevity fragment", async () => {
		for (const asset of [PROMPT, path.join("src", "agent", "prompts", "side-chat", "90-style.md")])
			await withPayload(async ({ root, run }) => {
				fs.rmSync(path.join(root, asset));
				const result = await run();
				assert.equal(result.status, 1);
				assert.match(String(result.stderr), /runtime asset missing from the payload/);
			});
	});
});
