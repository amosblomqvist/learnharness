// Standalone output leaves out public/ and .next/static, so copy them, then
// refuse any payload that carries data, secrets or .git.
import * as fs from "node:fs";
import * as path from "node:path";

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

const leakedData = path.join(STANDALONE, "data");
if (exists(leakedData)) {
	console.error("[build-server] REFUSING: standalone contains a data/ directory — repo session data would ship in the app.");
	console.error("             Check outputFileTracingExcludes in next.config.ts.");
	process.exit(1);
}

// next.config.ts excludes these too; this makes a regression loud.
const subscriptionSecrets = fs.readdirSync(STANDALONE).filter((name) => /^(chatgpt|github-copilot|xai)-credentials\.json/.test(name));
for (const secret of ["auth.json", ...subscriptionSecrets, ".env", ".env.local"]) {
	if (exists(path.join(STANDALONE, secret))) {
		console.error(`[build-server] REFUSING: standalone contains ${secret} — dev secrets would ship in the app.`);
		console.error("             Check outputFileTracingExcludes in next.config.ts.");
		process.exit(1);
	}
}

// .git also breaks codesign on read-only pack files.
const findGit = (dir) => {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.name === ".git") return full;
		if (entry.isDirectory() && !entry.isSymbolicLink()) {
			const found = findGit(full);
			if (found) return found;
		}
	}
	return null;
};
const leakedGit = findGit(STANDALONE);
if (leakedGit) {
	console.error(`[build-server] REFUSING: standalone contains a .git entry (${path.relative(STANDALONE, leakedGit)}) — git history would ship in the app.`);
	console.error("             Mark the path with /* turbopackIgnore: true */ and check outputFileTracingExcludes in next.config.ts.");
	process.exit(1);
}

// The tracer sweeps in old installers (dist/) and the dev Electron runtime;
// packaged helpers use the app's own binary. Removed here, after tracing,
// because a dist/** trace exclude also strips dependencies' dist/.
for (const extra of ["dist", path.join("node_modules", "electron")]) {
	const target = path.join(STANDALONE, extra);
	if (exists(target)) {
		fs.rmSync(target, { recursive: true, force: true });
		console.log(`[build-server] removed build-only payload: ${extra}`);
	}
}

// Prompts and Python assets are read from disk at run time, not imported.
for (const asset of [
	path.join("src", "agent", "system-prompt.md"),
	path.join("src", "agent", "prompts", "teacher", "20-teaching.md"),
	path.join("src", "agent", "prompts", "side-chat", "00-base.md"),
	path.join("src", "agent", "prompts", "side-chat", "90-style.md"),
]) {
	if (!exists(path.join(STANDALONE, asset))) {
		console.error(`[build-server] prompt asset missing from the trace: ${asset}`);
		process.exit(1);
	}
}

for (const asset of [
	path.join("python", "video_utils", "manim_helpers.py"),
	path.join("python", "video-requirements.lock"),
	path.join("python", "whisper-requirements.lock"),
	path.join("python", "zonos-requirements.lock"),
]) {
	if (!exists(path.join(STANDALONE, asset))) {
		console.error(`[build-server] runtime asset missing from the trace: ${asset}`);
		console.error("             Check outputFileTracingIncludes in next.config.ts.");
		process.exit(1);
	}
}

console.log("[build-server] server payload ready:", STANDALONE);