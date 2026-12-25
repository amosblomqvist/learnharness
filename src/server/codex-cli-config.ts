import { hasLocalCodexOAuthFile } from "../agent/codex-cli/auth.ts";
import { settingsStore } from "../store/settings.ts";

export function codexCliEnabled(): boolean {
	return settingsStore.readSettings()?.codexCli?.enabled === true;
}

export function codexCliAvailable(): boolean {
	return codexCliEnabled() && hasLocalCodexOAuthFile();
}
