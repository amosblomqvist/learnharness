/** The server bundle's runtime-file policy. Replaces the Next output-tracing regressions: instead of
 * include/exclude globs, the payload is the dependency closure of the bundle's externals. These tests
 * prove the closure reaches every file the old `outputFileTracingIncludes` had to list by hand. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { bundleServer, EXTERNAL_PACKAGES, packageName, runtimeClosure, stagedFileFilter } from "../scripts/server-bundle.mjs";

const root = path.resolve(import.meta.dirname, "..");
const closure = runtimeClosure(root, EXTERNAL_PACKAGES);
const dirs = new Map(closure.map((entry) => [entry.name, entry.dir]));
const file = (name: string, relative: string) =>
	path.join(dirs.get(name) ?? path.join(root, "node_modules", "__missing__", name), relative);

describe("server runtime closure", () => {
	it("reaches the SDK data and variable-import files the Next tracer needed explicit includes for", () => {
		for (const [name, relative] of [
			["@earendil-works/pi-ai", "dist/providers/data"],
			["@earendil-works/pi-ai", "dist/auth/oauth/load.js"],
			["@earendil-works/pi-ai", "dist/auth/oauth/github-copilot.js"],
			["@earendil-works/pi-ai", "dist/auth/oauth/xai.js"],
			["@earendil-works/pi-ai", "dist/auth/oauth/device-code.js"],
			["@earendil-works/pi-ai", "dist/auth/oauth/trusted-url.js"],
			["@earendil-works/pi-ai", "dist/utils/sleep.js"],
			["@earendil-works/pi-agent-core", "dist"],
			["pdfjs-dist", "legacy/build/pdf.mjs"],
			["pdfjs-dist", "legacy/build/pdf.worker.mjs"],
			["pdfjs-dist", "standard_fonts"],
			["@puppeteer/browsers", "lib/browser-data/browser-data.js"],
			["@silvia-odwyer/photon-node", "package.json"],
		] as const)
			assert.ok(fs.existsSync(file(name, relative)), `${name}/${relative}`);
		assert.ok(
			fs.readdirSync(file("@earendil-works/pi-ai", "dist/providers/data")).some((name) => name.endsWith(".json")),
			"provider catalogs are JSON",
		);
	});

	it("includes the Google auth chain that a data/ exclude once pruned", () => {
		for (const name of ["gcp-metadata", "json-bigint", "bignumber.js", "google-auth-library", "@google/genai"])
			assert.ok(dirs.has(name), name);
	});

	it("includes exactly this platform's native binaries, never another's", () => {
		const natives = closure.filter((entry) => /^@(napi-rs\/canvas|resvg\/resvg-js)-/.test(entry.name));
		assert.deepEqual(natives.map((entry) => entry.name.split("/")[0]).sort(), ["@napi-rs", "@resvg"]);
		const suffix = `${process.platform}-${process.arch}`;
		for (const entry of natives) {
			assert.ok(entry.name.includes(suffix.replace("win32", "win32")), `${entry.name} is not for ${suffix}`);
			assert.ok(
				fs.readdirSync(entry.dir).some((name) => name.endsWith(".node")),
				`${entry.name} carries its .node binary`,
			);
		}
	});

	it("never pulls development tools, the Electron runtime or the client framework into the payload", () => {
		for (const name of ["electron", "electron-builder", "esbuild", "vite", "tsx", "typescript", "react", "react-dom", "next"])
			assert.equal(dirs.has(name), false, name);
	});

	it("drops only declarations and source maps from copied packages", () => {
		for (const name of ["index.d.ts", "types.d.mts", "x.d.cts", "bundle.js.map", ".bin"]) assert.equal(stagedFileFilter(name), false, name);
		for (const name of [
			"index.js",
			"index.mjs",
			"index.cjs",
			"models.json",
			"skia.linux-x64-gnu.node",
			"pdf.worker.mjs",
			"LiberationSans-Regular.ttf",
			"photon_rs_bg.wasm",
		])
			assert.equal(stagedFileFilter(name), true, name);
	});
});

describe("server bundle", () => {
	it("leaves only declared externals as imports, and every one is in the closure", async () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-bundle-test-"));
		try {
			const { externals } = await bundleServer({ root, outdir: directory });
			assert.ok(externals.length > 0);
			for (const name of externals) {
				assert.ok(EXTERNAL_PACKAGES.includes(name), `undeclared external import: ${name} (add it to EXTERNAL_PACKAGES or bundle it)`);
				assert.ok(dirs.has(packageName(name)), `${name} missing from the closure`);
			}
			// The data-bearing SDKs and native bindings must be reached through the closure, not inlined.
			for (const name of [
				"@earendil-works/pi-ai",
				"pdfjs-dist",
				"@napi-rs/canvas",
				"@silvia-odwyer/photon-node",
				"@resvg/resvg-js",
				"puppeteer-core",
				"undici",
				"linkedom",
			]) {
				assert.ok(externals.includes(name), `${name} is expected to stay external`);
			}
			const outputs = fs.readdirSync(directory).filter((name) => name.endsWith(".mjs"));
			assert.ok(outputs.includes("server.mjs"));
			assert.ok(outputs.includes("shell.mjs"), "the desktop shell's SPA front is bundled beside the server");
			assert.ok(outputs.length > 1, "lazy routes are split out of the entry");
			const text = outputs.map((name) => fs.readFileSync(path.join(directory, name), "utf8")).join("\n");
			assert.ok(!/from "next[/"]/.test(text), "no Next.js module in the bundle");
			// electron/main.cjs spawns the server without a macOS title-guard preload: that is only
			// safe while nothing in the payload assigns process.title (Next did; its native setter
			// registered the Node-mode backend as a foreground app).
			assert.equal(/process\.title\s*=[^=]/.test(text), false, "the server bundle assigns process.title");
			const walk = (dir: string): string[] =>
				fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
					const full = path.join(dir, entry.name);
					return entry.isDirectory() ? walk(full) : /\.(c|m)?js$/.test(entry.name) ? [full] : [];
				});
			for (const entry of closure) {
				for (const source of walk(entry.dir)) {
					assert.equal(/process\.title\s*=[^=]/.test(fs.readFileSync(source, "utf8")), false, `${source} assigns process.title`);
				}
			}
		} finally {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});
});
