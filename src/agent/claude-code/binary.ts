import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { knownToolchainDirs } from "../../core/toolchain-path.ts";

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

function getWindowsSearchSpec(env: BinaryLookup["env"], homeDir: string): SearchSpec {
	const paths = path.win32;
	return {
		paths,
		// Direct spawn deliberately uses no shell. A .cmd-only npm install
		// is not runnable and must not count as an available provider.
		names: ["claude.exe"],
		knownDirs: knownToolchainDirs({ env, platform: "win32", homeDir }),
	};
}

function getPosixSearchSpec(env: BinaryLookup["env"], homeDir: string, platform: NodeJS.Platform): SearchSpec {
	const paths = path.posix;
	return {
		paths,
		names: ["claude"],
		knownDirs: knownToolchainDirs({ env, platform, homeDir }),
	};
}

function* iterateClaudeBinaries({ env, platform, homeDir, cwd = process.cwd(), isExecutable }: BinaryLookup): IterableIterator<string> {
	const { paths, names, knownDirs } = platform === "win32"
		? getWindowsSearchSpec(env, homeDir)
		: getPosixSearchSpec(env, homeDir, platform);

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
	return iterateClaudeBinaries(getClaudeLookup());
}

export function getClaudeBinary(): string | null {
	return resolveClaudeBinary(getClaudeLookup());
}
