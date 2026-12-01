/**
 * One-time cleanup of data left by the removed plugin system: installed
 * packages, their enable state and core-plugin data. Runs at server start;
 * a failure is logged and never stops the app.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

const OLD_PLUGIN_PATHS = ["plugins", "plugins-state.json", "core-plugin-data"] as const;

export function removeOldPluginData(dataDir: string = PATHS.data): void {
	for (const name of OLD_PLUGIN_PATHS) {
		const target = path.join(/* turbopackIgnore: true */ dataDir, name);
		try {
			fs.rmSync(target, { recursive: true, force: true });
		} catch (error) {
			console.error(`[startup] Could not remove old plugin data at ${target}:`, error);
		}
	}
}
