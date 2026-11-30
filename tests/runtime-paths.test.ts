import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import {
	mainCheckoutRoot,
	runtimeEnv,
	runtimePaths,
	runtimeRoot,
	runtimeSupported,
} from "../src/server/runtime/paths.ts";

test("runtimeSupported is true only on Apple silicon macOS", () => {
	assert.equal(runtimeSupported("darwin", "arm64"), true);
	assert.equal(runtimeSupported("darwin", "x64"), false);
	assert.equal(runtimeSupported("linux", "arm64"), false);
	assert.equal(runtimeSupported("win32", "x64"), false);
});

test("runtimeRoot prefers LH_RUNTIME_DIR and never lives under LH_DATA_DIR", () => {
	assert.equal(runtimeRoot({ NODE_ENV: "test", LH_RUNTIME_DIR: "/u/runtime" }, "/repo"), "/u/runtime");
	const repo = fs.mkdtempSync(path.join(os.tmpdir(), "lh-repo-"));
	fs.mkdirSync(path.join(repo, ".git"));
	assert.equal(runtimeRoot({ NODE_ENV: "test", LH_DATA_DIR: "/d" }, repo), path.join(repo, "runtime"));
});

test("mainCheckoutRoot resolves a worktree to its main checkout", () => {
	const main = fs.mkdtempSync(path.join(os.tmpdir(), "lh-main-"));
	fs.mkdirSync(path.join(main, ".git"));
	assert.equal(mainCheckoutRoot(main), main);
	const wt = fs.mkdtempSync(path.join(os.tmpdir(), "lh-wt-"));
	fs.writeFileSync(path.join(wt, ".git"), "gitdir: /main/.git/worktrees/wt\n");
	assert.equal(mainCheckoutRoot(wt), "/main");
});

test("mainCheckoutRoot resolves a relative gitdir (worktree.useRelativePaths) against the worktree", () => {
	const parent = fs.mkdtempSync(path.join(os.tmpdir(), "lh-rel-"));
	const main = path.join(parent, "main");
	const wt = path.join(parent, "wt");
	fs.mkdirSync(path.join(main, ".git", "worktrees", "wt"), { recursive: true });
	fs.mkdirSync(wt);
	fs.writeFileSync(path.join(wt, ".git"), "gitdir: ../main/.git/worktrees/wt\n");
	assert.equal(mainCheckoutRoot(wt), main);
	assert.equal(runtimeRoot({ NODE_ENV: "test" }, wt), path.join(main, "runtime"));
});

test("runtimePaths lays everything out under the root", () => {
	const p = runtimePaths("/r");
	assert.equal(p.videoPython, "/r/envs/video/bin/python");
	assert.equal(p.texBin, "/r/tex/bin/universal-darwin");
	assert.equal(p.hfHome, "/r/hf");
	assert.equal(p.cache, "/r/cache");
	assert.equal(p.uv, "/r/bin/uv");
	assert.equal(p.state, "/r/state.json");
	assert.equal(p.lock, "/r/setup.lock");
});

test("runtimeEnv confines tools to the runtime folder", () => {
	const env = runtimeEnv({ NODE_ENV: "test", PATH: "/usr/bin", HF_TOKEN: "x", HUGGING_FACE_HUB_TOKEN: "y" }, runtimePaths("/r"));
	assert.ok(env.PATH?.startsWith("/r/bin:/r/tex/bin/universal-darwin:"));
	assert.ok(env.PATH?.endsWith(":/usr/bin"));
	assert.equal(env.HF_HOME, "/r/hf");
	assert.equal(env.UV_CACHE_DIR, "/r/uv-cache");
	assert.equal(env.XDG_CACHE_HOME, "/r/cache");
	assert.equal(env.UV_PYTHON_INSTALL_DIR, "/r/python");
	assert.equal(env.HF_HUB_DISABLE_TELEMETRY, "1");
	assert.ok(env.TEXMFVAR?.startsWith("/r/tex/"));
	assert.ok(env.TEXMFCONFIG?.startsWith("/r/tex/"));
	assert.equal(env.HF_TOKEN, undefined);
	assert.equal(env.HUGGING_FACE_HUB_TOKEN, undefined);
});

test("runtimeEnv replaces cache overrides that point outside the runtime folder", () => {
	const env = runtimeEnv({ NODE_ENV: "test", HF_HUB_CACHE: "/c/hub", HUGGINGFACE_HUB_CACHE: "/c/hf", XDG_CACHE_HOME: "/c" }, runtimePaths("/r"));
	assert.equal(env.HF_HUB_CACHE, undefined);
	assert.equal(env.HUGGINGFACE_HUB_CACHE, undefined);
	assert.equal(env.XDG_CACHE_HOME, "/r/cache"); // dvisvgm's font cache and the like
});
