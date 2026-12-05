import type { NextConfig } from "next";
import { MAX_IMPORT_BODY_BYTES } from "./lib/notes-import-limits.ts";

const nextConfig: NextConfig = {
	// The proxy limit is a buffer, not the real gate: the import route bounds its
	// own reads. Without turbopackGc the Turbopack cache in .next only grows.
	// Preloading every route at start holds up the desktop window's first page by
	// ~0.5 s and loads routes a session may never use; each route loads on first use instead.
	experimental: { proxyClientMaxBodySize: MAX_IMPORT_BODY_BYTES, turbopackGc: true, preloadEntriesOnStart: false },
	// The Electron shell spawns .next/standalone/server.js; scripts/build-server.mjs
	// copies public/ and .next/static, which standalone output leaves out.
	output: "standalone",
	// Without these, tracing sweeps the repo's data/ (the developer's chats and
	// graph), the dev auth.json and credential files into the desktop bundle.
	// Next also copies a loaded .env after tracing, so build-server.mjs still
	// refuses any standalone that contains them.
	//
	// Excludes match more than the docs say: a "dist/**/*" exclude also stripped
	// the dist/ of server-external packages and broke the packaged server, so the
	// repo's dist/ is removed in build-server.mjs instead. "**/data/**/*" also
	// drops real SDK data/ dirs and, in Turbopack, gcp-metadata; both are
	// re-included below.
	outputFileTracingExcludes: {
		"*": [
			"**/data/**/*",
			"auth.json",
			"chatgpt-credentials.json*",
			"github-copilot-credentials.json*",
			"xai-credentials.json*",
			".env*",
			".git/**",
			"**/.git/**",
		],
	},
	// The tracer can't see runtime-resolved paths, dynamic requires of
	// per-platform binaries, or JSON loaded with `with { type: "json" }`, so
	// those are included by hand.
	outputFileTracingIncludes: {
		"*": [
			// Runtime-imported; without it puppeteer-core fails to import.
			"node_modules/@puppeteer/browsers/lib/browser-data/**/*.js",
			"node_modules/pdfjs-dist/legacy/**/*",
			"node_modules/pdfjs-dist/standard_fonts/**/*",
			// npm installs only the current platform's binary, so this matches one per build.
			"node_modules/@napi-rs/canvas-*/**/*",
			// Read from disk per side question; no traced read names this directory.
			"src/agent/prompts/side-chat/*.md",
			// Image resizing runs in an unbundled worker; Photon loads its WASM from disk.
			"src/agent/image-processing/*.mjs",
			"src/agent/image-processing/LICENSE",
			"node_modules/@silvia-odwyer/photon-node/**/*",
			// Per-platform binary, like the canvas above.
			"node_modules/@resvg/resvg-js-*/**/*",
			"node_modules/@earendil-works/pi-ai/dist/providers/data/**/*",
			// The OAuth factories load these through variable imports.
			"node_modules/@earendil-works/pi-ai/dist/auth/oauth/{load,github-copilot,xai,device-code,trusted-url}.js",
			"node_modules/@earendil-works/pi-ai/dist/utils/sleep.js",
			"node_modules/@earendil-works/pi-agent-core/dist/**/*.json",
			// Python files and wheels are read from disk at run time, never imported.
			"python/video_utils/**/*.py",
			"python/*.lock",
			"python/wheels/*.whl",
			"python/wheels/LICENSES/**/*",
			// Turbopack applies the **/data/**/* exclude while traversing, which prunes
			// GoogleAuth's dependency chain; includes apply after traversal.
			"node_modules/gcp-metadata/**/*",
			"node_modules/json-bigint/**/*",
			"node_modules/bignumber.js/**/*",
		],
	},
	// Pi's providers are runtime-loaded Node code that breaks when bundled.
	serverExternalPackages: [
		"@earendil-works/pi-ai",
		"@earendil-works/pi-agent-core",
		"pdfjs-dist", // bundling breaks its fake-worker path
		"@napi-rs/canvas", // bundling breaks the .node require
		"@silvia-odwyer/photon-node", // loads its adjacent WASM from disk
		"@resvg/resvg-js", // bundling breaks the .node require
	],
};

export default nextConfig;