import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT } from "../../../config.ts";

export function runtimeSupported(): boolean {
	return process.platform === "darwin" && process.arch === "arm64";
}

// Worktrees share the main checkout's runtime folder. A worktree's `.git` is a file pointing there
// (absolute, or relative with `worktree.useRelativePaths`).
export function mainCheckoutRoot(repoRoot: string): string {
	try {
		const text = fs.readFileSync(path.join(/* turbopackIgnore: true */ repoRoot, ".git"), "utf8");
		const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1];
		const match = gitdir ? /^(.+?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(path.resolve(repoRoot, gitdir)) : null;
		if (match?.[1]) return match[1];
	} catch {
		// `.git` is a directory (EISDIR) or missing: this is the main checkout.
	}
	return repoRoot;
}

export function runtimeRoot(): string {
	if (process.env.LH_RUNTIME_DIR) return process.env.LH_RUNTIME_DIR;
	return path.join(/* turbopackIgnore: true */ mainCheckoutRoot(ROOT), "runtime");
}

export type RuntimePaths = {
	root: string;
	staging: string;
	state: string;
	lock: string;
	bin: string;
	texRoot: string;
	texBin: string;
	pythonInstalls: string;
	videoEnv: string;
	videoPython: string;
	whisperEnv: string;
	whisperPython: string;
	zonosEnv: string;
	zonosPython: string;
	// A folder with backbone-ptq.gguf, spk-encoder.gguf and zac-keep2.gguf.
	zonosModel: string;
	hfHome: string;
	cache: string;
	uvCache: string;
	uv: string;
	ffmpeg: string;
	ffprobe: string;
};

export function runtimePaths(root = runtimeRoot()): RuntimePaths {
	const bin = path.join(root, "bin");
	const texRoot = path.join(root, "tex");
	const videoEnv = path.join(root, "envs", "video");
	const whisperEnv = path.join(root, "envs", "whisper");
	const zonosEnv = path.join(root, "envs", "zonos");
	return {
		root,
		staging: path.join(root, "staging"),
		state: path.join(root, "state.json"),
		lock: path.join(root, "setup.lock"),
		bin,
		texRoot,
		texBin: path.join(texRoot, "bin", "universal-darwin"),
		pythonInstalls: path.join(root, "python"),
		videoEnv,
		videoPython: path.join(videoEnv, "bin", "python"),
		whisperEnv,
		whisperPython: path.join(whisperEnv, "bin", "python"),
		zonosEnv,
		zonosPython: path.join(zonosEnv, "bin", "python"),
		zonosModel: path.join(root, "zonos"),
		hfHome: path.join(root, "hf"),
		cache: path.join(root, "cache"),
		uvCache: path.join(root, "uv-cache"),
		uv: path.join(bin, "uv"),
		ffmpeg: path.join(bin, "ffmpeg"),
		ffprobe: path.join(bin, "ffprobe"),
	};
}

export function runtimeEnv(base: NodeJS.ProcessEnv, p = runtimePaths()): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...base,
		PATH: [p.bin, p.texBin, base.PATH].filter(Boolean).join(path.delimiter),
		HF_HOME: p.hfHome,
		HF_HUB_DISABLE_TELEMETRY: "1",
		UV_CACHE_DIR: p.uvCache,
		XDG_CACHE_HOME: p.cache,
		UV_PYTHON_INSTALL_DIR: p.pythonInstalls,
		TEXMFVAR: path.join(p.texRoot, "texmf-var"),
		TEXMFCONFIG: path.join(p.texRoot, "texmf-config"),
	};
	delete env.HF_TOKEN;
	delete env.HUGGING_FACE_HUB_TOKEN;
	// These would send downloads outside the runtime folder.
	delete env.HF_HUB_CACHE;
	delete env.HUGGINGFACE_HUB_CACHE;
	return env;
}
