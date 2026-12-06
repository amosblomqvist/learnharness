import { getAntigravityBinary } from "../agent/antigravity/provider.ts";
import { settingsStore } from "../store/settings.ts";

export function antigravityAvailable(): boolean {
	return settingsStore.readSettings()?.antigravity?.enabled === true && getAntigravityBinary() !== null;
}
