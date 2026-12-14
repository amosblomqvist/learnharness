/**
 * The server bundle and its runtime dependencies. This file replaces the
 * Next.js `serverExternalPackages` + `outputFileTracingIncludes/Excludes`
 * configuration: instead of a tracer guessing which files matter, Rolldown
 * bundles what is pure JavaScript and everything else stays an explicit
 * external whose WHOLE dependency closure is copied (package.json
 * `dependencies` + installed `optionalDependencies`, recursively).
 *
 * Copying packages whole is what covers the files a tracer could not see:
 * pi-ai's provider catalog and OAuth flows (JSON data and variable imports),
 * pdfjs-dist's legacy build, fake worker and standard_fonts, @puppeteer/browsers'
 * browser-data modules, the per-platform @napi-rs/canvas and @resvg/resvg-js
 * binaries (optional dependencies; npm installs only the current platform's),
 * photon's colocated WASM, and gcp-metadata/json-bigint/bignumber.js behind
 * google-auth-library. smoke-provider-runtime.mjs, smoke-image-runtime.mjs and
 * smoke-server.mjs prove it against the staged payload.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** Left unbundled. Each entry's reason is a runtime fact, not a preference. */
export const EXTERNAL_PACKAGES = [
	"@earendil-works/pi-ai", // runtime-loaded provider code and catalog data; lazy OAuth flows
	"@earendil-works/pi-agent-core",
	"pdfjs-dist", // loads its fake worker and standard_fonts by runtime-resolved paths
	"@napi-rs/canvas", // native binding
	"@silvia-odwyer/photon-node", // CJS loads its adjacent WASM from disk; also imported by the unbundled image workers
	"@resvg/resvg-js", // native binding
	"puppeteer-core", // dynamic import; loads @puppeteer/browsers browser-data modules by variable path
	"undici", // safe-fetch uses its connector internals
	"linkedom",
];

/** The package name a bare import specifier belongs to. */
export function packageName(specifier) {
	const parts = specifier.split("/");
	return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Bundle src/http/server.ts into `outdir`: the entry `server.mjs` plus the
 * chunks of its lazily imported routes, so boot parses only the core. Chunks
 * sit flat beside server.mjs because config.ts derives ROOT from its own
 * module URL, wherever it lands. Returns the packages the payload must carry:
 * every entry of EXTERNAL_PACKAGES (some are loaded only by unbundled workers
 * or by runtime-resolved paths, so the bundle need not import them by name)
 * plus any other bare package it imports. */
export async function bundleServer({ root, outdir }) {
	const { rolldown } = await import("rolldown");
	const declared = (id) => EXTERNAL_PACKAGES.some((name) => id === name || id.startsWith(`${name}/`));
	const write = async (name, chunkFileNames) => {
		const bundle = await rolldown({
			input: { [name]: path.join(root, "src", "http", `${name}.ts`) },
			platform: "node",
			external: declared,
			tsconfig: path.join(root, "tsconfig.json"),
			logLevel: "warn",
		});
		try {
			return (
				await bundle.write({
					dir: outdir,
					format: "esm",
					entryFileNames: "[name].mjs",
					chunkFileNames,
					// Bundled CommonJS dependencies still call require() / read __dirname.
					banner: [
						'import { createRequire as __lhCreateRequire } from "node:module";',
						'import { fileURLToPath as __lhFileURLToPath } from "node:url";',
						'import { dirname as __lhDirname } from "node:path";',
						"const require = __lhCreateRequire(import.meta.url);",
						"const __filename = __lhFileURLToPath(import.meta.url);",
						"const __dirname = __lhDirname(__filename);",
					].join("\n"),
				})
			).output;
		} finally {
			await bundle.close();
		}
	};
	const output = await write("server", "server-chunk-[name]-[hash].mjs");
	// shell.mjs: the SPA half alone, which electron/main.cjs serves while the server boots.
	await write("shell", "shell-chunk-[name]-[hash].mjs");
	const chunks = new Set(output.map((file) => file.fileName));
	const externals = new Set(EXTERNAL_PACKAGES);
	for (const file of output) {
		if (file.type !== "chunk") continue;
		for (const imported of [...file.imports, ...file.dynamicImports]) {
			if (!chunks.has(imported) && !imported.startsWith("node:")) externals.add(packageName(imported));
		}
	}
	return { externals: [...externals].sort() };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** Node's lookup: the nearest node_modules/<name> walking up from `fromDir`. */
function locate(name, fromDir) {
	for (let dir = fromDir; ; dir = path.dirname(dir)) {
		const candidate = path.join(dir, "node_modules", name);
		if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
		if (path.dirname(dir) === dir) return undefined;
	}
}

/**
 * The installed dependency closure of `names`, resolved from `root`.
 * `dependencies` must resolve (a missing one is a broken install);
 * `optionalDependencies` are followed only when installed (other platforms'
 * native binaries are not).
 * @returns {{ name: string, version: string, dir: string }[]}
 */
export function runtimeClosure(root, names) {
	const seen = new Map();
	const visit = (name, fromDir, optional, via) => {
		const dir = locate(name, fromDir);
		if (!dir) {
			if (optional) return;
			throw new Error(`Runtime dependency ${name} (required by ${via}) is not installed. Run npm ci.`);
		}
		if (seen.has(dir)) return;
		const pkg = readJson(path.join(dir, "package.json"));
		seen.set(dir, { name: pkg.name ?? name, version: pkg.version, dir });
		for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir, false, name);
		for (const dep of Object.keys(pkg.optionalDependencies ?? {})) visit(dep, dir, true, name);
	};
	for (const name of names) visit(name, root, false, "the server bundle");
	return [...seen.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Files that never matter at run time. */
export function stagedFileFilter(name) {
	return !/\.(map|d\.ts|d\.mts|d\.cts)$/.test(name) && name !== ".bin";
}

/** Copy the closure into standalone/node_modules, keeping each package's own nested node_modules. */
export function copyRuntimeModules({ root, standalone, packages }) {
	const closure = runtimeClosure(root, packages);
	if (closure.length === 0) return closure;
	const modules = fs.realpathSync(path.join(root, "node_modules"));
	const roots = closure.filter((entry) => {
		const relative = path.relative(modules, entry.dir).split(path.sep);
		return relative[0] !== ".." && relative.length === (relative[0].startsWith("@") ? 2 : 1);
	});
	for (const entry of closure) {
		if (roots.includes(entry)) continue;
		// Nested packages ride along with the package whose node_modules holds them.
		if (!roots.some((top) => entry.dir.startsWith(top.dir + path.sep)))
			throw new Error(`Cannot place ${entry.name}@${entry.version} (${entry.dir}) under a top-level package.`);
	}
	const accept = (source) => {
		if (!stagedFileFilter(path.basename(source))) return false;
		const stat = fs.lstatSync(source);
		if (!stat.isDirectory() && !stat.isFile()) throw new Error(`Refusing non-file in a runtime package: ${source}`);
		return true;
	};
	for (const entry of roots)
		fs.cpSync(entry.dir, path.join(standalone, "node_modules", path.relative(modules, entry.dir)), { recursive: true, filter: accept });
	return closure;
}
