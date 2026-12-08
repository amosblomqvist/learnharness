import { getAntigravityLaunch } from "../agent/antigravity-cli/binary.ts";
import { settingsStore } from "../store/settings.ts";

export function antigravityCliEnabled(): boolean {
	return settingsStore.readSettings()?.antigravityCli?.enabled === true;
}

export function antigravityCliAvailable(): boolean {
	return antigravityCliEnabled() && getAntigravityLaunch() !== null;
}
