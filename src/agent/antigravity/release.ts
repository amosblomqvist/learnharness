import * as os from "node:os";
import * as path from "node:path";

/** Google's published installers for native 64-bit Antigravity CLI builds. */
export function getOfficialAntigravityInstallerUrl(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): string | null {
	if (arch !== "x64" && arch !== "arm64") return null;
	if (platform === "win32") return "https://antigravity.google/cli/install.ps1";
	if (platform === "darwin" || platform === "linux") return "https://antigravity.google/cli/install.sh";
	return null;
}

function getEnvValue(
	env: Record<string, string | undefined>,
	key: string,
	platform: NodeJS.Platform,
): string | undefined {
	if (platform !== "win32") return env[key];
	const upper = key.toUpperCase();
	for (const [existingKey, val] of Object.entries(env)) {
		if (existingKey.toUpperCase() === upper) return val;
	}
	return undefined;
}

export function officialAntigravityCliPath(
	platform: NodeJS.Platform = process.platform,
	homeDir: string = os.homedir(),
	env: Record<string, string | undefined> = process.env,
): string | null {
	if (platform === "win32") {
		const localAppData = getEnvValue(env, "LOCALAPPDATA", platform) || path.win32.join(homeDir, "AppData", "Local");
		return path.win32.join(localAppData, "agy", "bin", "agy.exe");
	}
	if (platform === "darwin" || platform === "linux") {
		return path.posix.join(homeDir, ".local", "bin", "agy");
	}
	return null;
}
