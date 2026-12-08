import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ANTIGRAVITY_CLI_MINIMUM_VERSION } from "./constants.ts";

export type AntigravityLaunchSpec = {
	command: string;
	prefixArgs: string[];
	displayPath: string;
};

type BinaryLookup = {
	env: Record<string, string | undefined>;
	platform: NodeJS.Platform;
	homeDir: string;
	cwd?: string;
	isExecutable?: (filePath: string) => boolean;
};

function isExecutableFile(filePath: string): boolean {
	try {
		fs.accessSync(filePath, fs.constants.X_OK);
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

export function resolveAntigravityLaunch({
	env,
	platform,
	homeDir,
	cwd = process.cwd(),
	isExecutable = isExecutableFile,
}: BinaryLookup): AntigravityLaunchSpec | null {
	if (platform === "win32") {
		const paths = path.win32;
		const appData = env.APPDATA ?? paths.join(homeDir, "AppData", "Roaming");
		const localAppData = env.LOCALAPPDATA ?? paths.join(homeDir, "AppData", "Local");
		const npmPrefix = env.npm_config_prefix ?? paths.join(appData, "npm");
		const pathDirs = (env.PATH ?? env.Path ?? "").split(paths.delimiter).filter(Boolean);
		const knownDirs = [
			paths.join(homeDir, ".local", "bin"),
			paths.join(localAppData, "Programs", "antigravity-cli"),
			npmPrefix,
		];
		for (const name of ["agy.exe", "antigravity.exe"]) {
			for (const dir of [...pathDirs, ...knownDirs]) {
				const candidate = paths.resolve(/* turbopackIgnore: true */ cwd, dir, name);
				if (isExecutable(candidate)) {
					return { command: candidate, prefixArgs: [], displayPath: candidate };
				}
			}
		}
		return null;
	}

	const paths = path.posix;
	const pathDirs = (env.PATH ?? "").split(paths.delimiter).filter(Boolean);
	const knownDirs = [
		paths.join(homeDir, ".local", "bin"),
		"/opt/homebrew/bin",
		"/usr/local/bin",
	];
	for (const name of ["agy", "antigravity"]) {
		for (const dir of [...pathDirs, ...knownDirs]) {
			const candidate = paths.resolve(/* turbopackIgnore: true */ cwd, dir, name);
			if (isExecutable(candidate)) {
				return { command: candidate, prefixArgs: [], displayPath: candidate };
			}
		}
	}
	return null;
}

export function getAntigravityLaunch(): AntigravityLaunchSpec | null {
	return resolveAntigravityLaunch({
		env: process.env,
		platform: process.platform,
		homeDir: os.homedir(),
		isExecutable: isExecutableFile,
	});
}

export function parseAntigravityVersion(output: string): string | null {
	const match = /\b(\d+\.\d+\.\d+)\b/.exec(output.trim());
	return match?.[1] ?? null;
}

export function meetsAntigravityMinimum(
	version: string,
	minimumVersion: string = ANTIGRAVITY_CLI_MINIMUM_VERSION,
): boolean {
	const parts = version.split(".").map(Number);
	const minParts = minimumVersion.split(".").map(Number);
	if (parts.length !== 3 || minParts.length !== 3 || !parts.every(Number.isSafeInteger)) return false;
	const differing = parts.findIndex((part, index) => part !== minParts[index]);
	return differing === -1 || parts[differing]! > minParts[differing]!;
}
