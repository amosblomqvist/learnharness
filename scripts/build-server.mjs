/**
 * build-server.mjs — build and curate the Electron shell's server payload.
 *
 * Output: dist-server/standalone/, a self-contained directory the shell spawns
 * as `server.mjs` (electron-builder ships it as Resources/server/standalone).
 * Its layout mirrors the repository root, because the server anchors runtime
 * files at config.ts's ROOT and at the working directory:
 *
 *   server.mjs, server-chunk-*.mjs   Rolldown bundle of src/http/server.ts (lazy routes split)
 *   dist-client/                     the Vite build (run `npm run build` first)
 *   src/agent/prompts/**, system-prompt.md      read from disk per turn
 *   src/agent/image-processing/*.mjs, LICENSE   unbundled worker threads
 *   scripts/plugin-loader.cjs        plugins load in native Node, not the bundle
 *   core-plugins/, plugin-authoring/ app-owned plugin packages and the authoring kit
 *   node_modules/                    the dependency closure of every package the
 *                                    bundle leaves external (see server-bundle.mjs)
 *
 * The payload is ASSEMBLED from this allow-list, never swept from the
 * checkout, so the repo's data/, auth.json, credentials and .env* cannot ride
 * along; the guard at the end still refuses them if a copied tree carries one.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { validateCorePackages } from "./build-core-plugins.mjs";
import { buildPluginAuthoring } from "./build-plugin-authoring.mjs";
import { bundleServer, copyRuntimeModules } from "./server-bundle.mjs";

const exists = (p) => fs.existsSync(p);

export class PayloadRefusal extends Error {}
const refuse = (message) => {
	throw new PayloadRefusal(`REFUSING: ${message}`);
};

/** Source files the server reads from disk at run time (relative to the repo root). */
export const RUNTIME_TREES = [
	{ from: path.join("src", "agent", "prompts"), filter: (name) => name.endsWith(".md") },
	{ from: path.join("src", "agent", "image-processing"), filter: (name) => /\.mjs$|^LICENSE$/.test(name) && !name.endsWith(".d.mts") },
];
export const RUNTIME_FILES = [path.join("src", "agent", "system-prompt.md"), path.join("scripts", "plugin-loader.cjs")];

/** Required in the payload; the teacher agent reads the prompts at request time. */
export const REQUIRED_ASSETS = [
	"server.mjs",
	"shell.mjs",
	path.join("scripts", "plugin-loader.cjs"),
	path.join("dist-client", "index.html"),
	path.join("dist-client", "plugin-loader.js"),
	path.join("src", "agent", "system-prompt.md"),
	path.join("src", "agent", "prompts", "teacher", "20-teaching.md"),
	path.join("src", "agent", "prompts", "side-chat", "00-base.md"),
	path.join("src", "agent", "prompts", "side-chat", "90-style.md"),
	path.join("src", "agent", "image-processing", "resize-worker.mjs"),
	path.join("src", "agent", "image-processing", "learner-image-worker.mjs"),
];

const SECRET_NAME = /^(\.env($|\.)|auth\.json($|\.)|(chatgpt|github-copilot|xai)-credentials\.json)/;

/** Copy the regular files and directories of a tree; symlinks and other entries are skipped. */
function copyTree(from, to, accept = () => true) {
	fs.cpSync(from, to, {
		recursive: true,
		filter: (source) => {
			const stat = fs.lstatSync(source);
			return stat.isDirectory() || (stat.isFile() && accept(path.basename(source)));
		},
	});
}

/** Refuse developer data, secrets and symlinks anywhere in the application part of the payload. */
export function assertSafePayload(standalone) {
	const walk = (dir, relative) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const rel = path.join(relative, entry.name),
				full = path.join(dir, entry.name);
			if (entry.isSymbolicLink()) refuse(`${rel} is a symlink; installers that copy links as directories break it.`);
			const vendored = relative === "node_modules" || relative.startsWith("node_modules" + path.sep);
			if (!vendored && SECRET_NAME.test(entry.name)) refuse(`standalone contains ${rel} — dev secrets would ship in the app.`);
			if (entry.isDirectory()) {
				if (entry.name === "data" && !vendored) refuse(`standalone contains ${rel}/ — repo session data would ship in the app.`);
				walk(full, rel);
			}
		}
	};
	walk(standalone, "");
}

/**
 * @param {{ root?: string, bundle?: (standalone: string) => Promise<{ externals: string[] }> | { externals: string[] } }} [options]
 *   `bundle` is the seam tests replace: it must write server.mjs (and its chunks) and report the
 *   packages whose dependency closure the payload carries (the real bundler
 *   always includes the EXTERNAL_PACKAGES list).
 */
export async function buildServer({
	root = path.resolve(import.meta.dirname, ".."),
	bundle = (standalone) => bundleServer({ root, outdir: standalone }),
} = {}) {
	const standalone = path.join(root, "dist-server", "standalone");
	if (!exists(path.join(root, "dist-client", "index.html")))
		refuse("dist-client/index.html missing — run `npm run build` first (the Vite client build).");

	fs.rmSync(path.join(root, "dist-server"), { recursive: true, force: true });
	fs.mkdirSync(standalone, { recursive: true });

	// 1) The server bundle.
	const { externals } = await bundle(standalone);

	// 2) The built client. Plugins' UI bundles and the shell's fonts/logos live in it.
	copyTree(path.join(root, "dist-client"), path.join(standalone, "dist-client"));
	assertSafePayload(standalone); // fail fast on a client build that swept up secrets or data

	// 3) Files the server reads from disk.
	for (const source of [...RUNTIME_TREES.map((tree) => tree.from), ...RUNTIME_FILES]) {
		if (!exists(path.join(root, source))) refuse(`runtime asset missing from the payload: ${source}`);
	}
	for (const { from, filter } of RUNTIME_TREES) copyTree(path.join(root, from), path.join(standalone, from), filter);
	for (const file of RUNTIME_FILES) {
		fs.mkdirSync(path.dirname(path.join(standalone, file)), { recursive: true });
		fs.copyFileSync(path.join(root, file), path.join(standalone, file));
	}

	// 4) Core plugin packages: exactly the catalog, validated before and after the copy.
	try {
		const core = path.join(root, "core-plugins"),
			packagedCore = path.join(standalone, "core-plugins");
		validateCorePackages(root, core);
		copyTree(core, packagedCore);
		validateCorePackages(root, packagedCore);
	} catch (error) {
		throw new PayloadRefusal(`REFUSING: Core plugin payload is missing or unsafe. Run npm run plugins:build-core. ${error.message}`, {
			cause: error,
		});
	}

	// 5) The authoring kit and its download, regenerated from current source.
	buildPluginAuthoring({ root, standalone: true });

	// 6) The runtime dependency closure of the bundle's external imports.
	const packages = [...new Set(externals)].sort();
	let copied;
	try {
		copied = copyRuntimeModules({ root, standalone, packages });
	} catch (error) {
		throw new PayloadRefusal(`REFUSING: ${error.message}`, { cause: error });
	}

	// 7) Safety and completeness.
	assertSafePayload(standalone);
	for (const asset of REQUIRED_ASSETS)
		if (!exists(path.join(standalone, asset))) refuse(`runtime asset missing from the payload: ${asset}`);
	console.log(`[build-server] ${copied.length} packages in the runtime closure of ${packages.length} externals`);
	console.log("[build-server] server payload ready:", standalone);
	return { standalone, packages, copied };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	buildServer().catch((error) => {
		console.error(`[build-server] ${error instanceof PayloadRefusal ? error.message : (error.stack ?? error)}`);
		process.exit(1);
	});
}
