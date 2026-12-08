import type { PluginModeMetadata } from "./plugins.ts";

/** A plugin listed by a configured plugin repository (registry.json). */
export type StorePluginMode = Omit<PluginModeMetadata, "pluginId"> & { pluginId?: string };

export interface StoreRegistryPlugin {
	id: string;
	name: string;
	version: string;
	minAppVersion: string;
	description?: string;
	author?: string;
	path: string;
	readmePath?: string;
	tarballUrl?: string;
	image?: string;
	tags?: string[];
	capabilities?: string[];
	modes?: StorePluginMode[];
}

export interface StoreCatalogPlugin extends StoreRegistryPlugin {
	sourceId: string;
	sourceUrl: string;
	sourceLabel?: string;
	resolvedBranch?: string;
	compatible: boolean;
	installable: boolean;
	isCoreConflict: boolean;
	installedVersion: string | null;
	installedEnabled: boolean;
	installedSourceUrl: string | null;
	updateAvailable: boolean;
	restartRequired: boolean;
}

export interface StoreCatalogRepository {
	id: string;
	url: string;
	label?: string;
	resolvedBranch?: string;
	error?: string;
	plugins: StoreCatalogPlugin[];
}

export interface StoreCatalogResult {
	repositories: StoreCatalogRepository[];
	plugins: StoreCatalogPlugin[];
}
