import { localCliOptions } from "../local-cli-options.ts";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

type BinaryLookup = {
	env: Record<string, string | undefined>;
	platform: NodeJS.Platform;
	homeDir: string;
	cwd?: string;
	isExecutable: (path: string) => boolean;
};

type SearchSpec = {
	paths: path.PlatformPath;
	names: string[];
	knownDirs: string[];
};

function windowsInstallRoot(root: string | undefined, fallback: string): string {
	// Unlike explicit PATH entries, install roots must not depend on the server cwd or drive.
	return root && path.win32.isAbsolute(root) && path.win32.parse(root).root.length > 1 ? root : fallback;
}

function getWindowsSearchSpec(env: BinaryLookup["env"], homeDir: string): SearchSpec {
	const paths = path.win32;
	const localAppData = windowsInstallRoot(env.LOCALAPPDATA, paths.join(homeDir, "AppData", "Local"));
	const scoop = windowsInstallRoot(env.SCOOP, paths.join(homeDir, "scoop"));
	const appData = env.APPDATA ?? paths.join(homeDir, "AppData", "Roaming");
	const npmPrefix = env.npm_config_prefix ?? paths.join(appData, "npm");

	return {
		paths,
		// Direct spawn deliberately uses no shell. A .cmd-only npm install
		// is not runnable and must not count as an available provider.
		names: ["claude.exe"],
		knownDirs: [
			paths.join(homeDir, ".local", "bin"),
			paths.join(homeDir, ".claude", "local"),
			paths.join(localAppData, "Microsoft", "WinGet", "Links"),
			paths.join(scoop, "shims"),
			npmPrefix,
			// `npm install -g @anthropic-ai/claude-code` puts only claude.cmd /
			// claude.ps1 shims in the prefix; the native claude.exe they launch
			// lives inside the package.
			paths.join(npmPrefix, "node_modules", "@anthropic-ai", "claude-code", "bin"),
		],
	};
}

function getPosixSearchSpec(env: BinaryLookup["env"], homeDir: string): SearchSpec {
	const paths = path.posix;
	const npmBin = env.npm_config_prefix
		? paths.join(env.npm_config_prefix, "bin")
		: paths.join(homeDir, ".npm-global", "bin");

	return {
		paths,
		names: ["claude"],
		knownDirs: [
			paths.join(homeDir, ".local", "bin"),
			paths.join(homeDir, ".claude", "local"),
			npmBin,
			"/opt/homebrew/bin",
			"/usr/local/bin",
			// Nix (home-manager with useUserPackages, standalone home-manager /
			// nix profile, NixOS/nix-darwin system packages). These are only on
			// PATH after shell init, so desktop launches never see them.
			...(env.USER ? [paths.join("/etc/profiles/per-user", env.USER, "bin")] : []),
			paths.join(homeDir, ".nix-profile", "bin"),
			"/run/current-system/sw/bin",
		],
	};
}

function* iterateClaudeBinaries({ env, platform, homeDir, cwd = process.cwd(), isExecutable }: BinaryLookup): IterableIterator<string> {
	const { paths, names, knownDirs } = platform === "win32"
		? getWindowsSearchSpec(env, homeDir)
		: getPosixSearchSpec(env, homeDir);

	const searchPath = env.PATH ?? (platform === "win32" ? env.Path : undefined) ?? "";
	const pathDirs = searchPath.split(paths.delimiter).filter(Boolean);
	const seen = new Set<string>();

	for (const name of names) {
		for (const dir of [...pathDirs, ...knownDirs]) {
			// Discovery is relative to the server cwd; probes/model work use
			// different directories and must receive the same absolute identity.
			const candidate = paths.resolve(cwd, dir, name);
			const key = platform === "win32" ? candidate.toLowerCase() : candidate;
			if (seen.has(key) || !isExecutable(candidate)) continue;
			seen.add(key);
			yield candidate;
		}
	}
}

export function resolveClaudeBinaries(lookup: BinaryLookup): string[] {
	return [...iterateClaudeBinaries(lookup)];
}

export function resolveClaudeBinary(lookup: BinaryLookup): string | null {
	for (const candidate of iterateClaudeBinaries(lookup)) return candidate;
	return null;
}

function isExecutableFile(filePath: string): boolean {
	try {
		fs.accessSync(filePath, fs.constants.X_OK);
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function getClaudeLookup(): BinaryLookup {
	return {
		env: process.env,
		platform: process.platform,
		homeDir: os.homedir(),
		isExecutable: isExecutableFile,
	};
}

export function getClaudeBinaryCandidates(): IterableIterator<string> {
	const explicit = localCliOptions("claude-code").executable;
	if (explicit) return (isExecutableFile(explicit) ? [explicit] : [])[Symbol.iterator]();
	return iterateClaudeBinaries(getClaudeLookup());
}

export function getClaudeBinary(): string | null {
	return getClaudeBinaryCandidates().next().value ?? null;
}
