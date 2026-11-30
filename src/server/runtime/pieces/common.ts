import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT } from "../../../../config.ts";
import { withoutSecrets } from "../../video-sandbox.ts";
import type { InstallCtx } from "../manifest.ts";
import { runtimeEnv, type RuntimePaths } from "../paths.ts";

/** What the pieces share: pinned file shapes, the repo's python/ folder,
 *  moving a finished build into place, Python envs and Hugging Face snapshots. */

export type Download = { url: string; sha256: string; bytes: number };
export type HfModel = { repo: string; revision: string; bytes: number };

/** The repo's python/ folder: the hash-locked env requirements and the wheels PyPI lacks. */
export const PYTHON_DIR = path.join(/* turbopackIgnore: true */ ROOT, "python");

/** The first 12 hex digits of a file's or a string's SHA-256, for piece versions. */
export function shortDigest(text: string | Buffer): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** The environment for installers and their checks: no secrets, none of the user's
 *  uv, pip or Python settings (an index URL or PYTHONPATH would change what gets
 *  installed), the runtime's own paths, and uv cloning files into envs. */
export function installerEnv(base: NodeJS.ProcessEnv, p: RuntimePaths): NodeJS.ProcessEnv {
	const env = withoutSecrets(base);
	for (const k of Object.keys(env)) if (/^(UV_|PIP_|PYTHON)/.test(k)) delete env[k];
	return { ...runtimeEnv(env as NodeJS.ProcessEnv, p), UV_LINK_MODE: "clone" };
}

/** Runs a program with the installer environment and returns its stdout, or null when it fails. */
export function output(cmd: string, args: string[], p: RuntimePaths, timeoutMs = 120_000): Promise<string | null> {
	return new Promise((resolve) => {
		execFile(/* turbopackIgnore: true */ cmd, args, { cwd: p.root, env: installerEnv(process.env, p), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
			resolve(error ? null : stdout);
		});
	});
}

/** Replaces `to` with `from`: a piece's last step. */
export function moveIntoPlace(from: string, to: string): void {
	fs.rmSync(to, { recursive: true, force: true });
	fs.mkdirSync(path.dirname(to), { recursive: true });
	fs.renameSync(from, to);
}

/** A uv-managed CPython's interpreter inside `python/`. */
export function managedPython(p: RuntimePaths, version: string): string {
	const [major, minor] = version.split(".");
	return path.join(p.pythonInstalls, `cpython-${version}-macos-aarch64-none`, "bin", `python${major}.${minor}`);
}

/** Builds a relocatable venv at `target` (inside the stage) from a hash-locked
 *  requirements file. `--no-build`: nothing is ever compiled on the learner's Mac.
 *  Then empties uv's cache: the env holds its own copies (clones or hard links), and
 *  the unpacked wheels would otherwise keep about 1.7 GB in the runtime folder. */
export async function buildEnv(ctx: InstallCtx, o: { python: string; lock: string; target: string; findLinks?: string }): Promise<void> {
	const uv = ctx.paths.uv;
	await ctx.run(uv, ["venv", o.target, "--python", o.python, "--relocatable", "--no-config", "--no-python-downloads", "--quiet"]);
	await ctx.run(uv, [
		"pip", "sync", "--require-hashes", "--no-build", "--no-config", "--quiet",
		"--python", path.join(o.target, "bin", "python"),
		...(o.findLinks ? ["--find-links", o.findLinks] : []),
		o.lock,
	]);
	fs.rmSync(ctx.paths.uvCache, { recursive: true, force: true });
}

/** `<hub>/models--<org>--<name>`: a model's folder in a Hugging Face cache. */
export function hfModelDir(hub: string, repo: string): string {
	return path.join(hub, `models--${repo.replaceAll("/", "--")}`);
}

/** The snapshot folder of a pinned model inside the runtime's Hugging Face cache. */
export function hfSnapshot(p: RuntimePaths, model: HfModel): string {
	return path.join(hfModelDir(path.join(p.hfHome, "hub"), model.repo), "snapshots", model.revision);
}

// Anonymous (runtimeEnv drops tokens); no xet chunk cache, so the weights exist
// once; no cache-wide blob store, so the model's folder holds its own files.
const SNAPSHOT_PY = `
import os, sys
os.environ["HF_XET_CHUNK_CACHE_SIZE_BYTES"] = "0"
os.environ["HF_HUB_DISABLE_SHARED_BLOBS"] = "1"
os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"
from huggingface_hub import snapshot_download
snapshot_download(repo_id=sys.argv[1], revision=sys.argv[2], cache_dir=sys.argv[3])
`;

/** Downloads a model at its pinned commit with `python`'s huggingface_hub into
 *  `<stage>/hub` and moves its folder into the runtime's Hugging Face cache.
 *  Shared blobs are off, so the folder is self-contained (its snapshot links
 *  point into its own blobs/) and can move. huggingface_hub downloads each file
 *  to a uniquely named ".incomplete" file it never reuses; those stay in the
 *  stage, which the next try empties, so a killed download leaves nothing in
 *  the cache. `refs/main` names the pinned commit, so loading the model by name
 *  offline finds this snapshot. */
export async function installSnapshot(ctx: InstallCtx, python: string, model: HfModel, doneBefore = 0): Promise<void> {
	const hub = path.join(ctx.stage, "hub");
	const dir = hfModelDir(hub, model.repo);
	const timer = setInterval(() => ctx.progress(doneBefore + Math.min(folderBytes(dir), model.bytes)), 1000);
	try {
		await ctx.run(python, ["-I", "-c", SNAPSHOT_PY, model.repo, model.revision, hub]);
	} finally {
		clearInterval(timer);
	}
	fs.mkdirSync(path.join(dir, "refs"), { recursive: true });
	fs.writeFileSync(path.join(dir, "refs", "main"), model.revision);
	ctx.progress(doneBefore + model.bytes);
	moveIntoPlace(dir, hfModelDir(path.join(ctx.paths.hfHome, "hub"), model.repo));
}

/** Bytes of the regular files under `dir` (0 when it does not exist yet). */
function folderBytes(dir: string): number {
	let total = 0;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return 0;
	}
	for (const e of entries) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) total += folderBytes(p);
		else if (e.isFile()) total += fs.statSync(p, { throwIfNoEntry: false })?.size ?? 0;
	}
	return total;
}
