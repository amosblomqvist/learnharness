export type PluginEntryPoint = "sidebar" | "activities";

export interface EntryPointPluginInput {
	info: { id: string; origin: "core" | "community"; status: "disabled" | "active" | "error" };
	placements: readonly { location: string }[];
}

export interface PluginEntryPointSettings {
	activitiesEnabled: boolean;
	sidebarPlugins: readonly string[];
}

/** Only active community plugins with a sidebar placement can move to Activities. */
export function isActivitiesEligible(plugin: EntryPointPluginInput): boolean {
	return plugin.info.origin === "community"
		&& plugin.info.status === "active"
		&& plugin.placements.some((placement) => placement.location === "sidebar");
}

export function pluginEntryPoint(pluginId: string, settings: PluginEntryPointSettings): PluginEntryPoint {
	return !settings.activitiesEnabled || settings.sidebarPlugins.includes(pluginId) ? "sidebar" : "activities";
}

/** True when the plugin's sidebar placements belong in the Activities catalog instead. */
export function hidesSidebarPlacements(plugin: EntryPointPluginInput, settings: PluginEntryPointSettings): boolean {
	return isActivitiesEligible(plugin) && pluginEntryPoint(plugin.info.id, settings) === "activities";
}
