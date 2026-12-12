import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The desktop app's default data folder (userData/data), used when it exists and no override is set. */
export function desktopDefaultDataDir(): string {
	const home = os.homedir();
	if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "LearnHarness", "data");
	if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "LearnHarness", "data");
	return path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "LearnHarness", "data");
}

function checkDirectory(dir: string): string {
	const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
	if (!stat) return path.resolve(dir);
	if (!stat.isDirectory() || stat.isSymbolicLink()) {
		throw new Error("Data folder is unavailable or unsafe");
	}
	return fs.realpathSync(dir);
}

/** No initialization, migration, or writes. */
export function resolveMcpDataDir(repo: string, explicit?: string): { dataDir: string } {
	const override = explicit ?? process.env.LH_DATA_DIR;
	if (override) {
		return { dataDir: checkDirectory(path.resolve(override)) };
	}
	const appDefault = desktopDefaultDataDir();
	const appStat = fs.lstatSync(appDefault, { throwIfNoEntry: false });
	if (appStat) {
		if (!appStat.isDirectory() || appStat.isSymbolicLink()) {
			throw new Error("Desktop data folder is unavailable or unsafe");
		}
		return { dataDir: fs.realpathSync(appDefault) };
	}
	return { dataDir: checkDirectory(path.join(repo, "data")) };
}
