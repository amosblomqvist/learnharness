import { translateEn, type Translate } from "./i18n.ts";

/** Internal Settings transport, not part of the plugin API or PluginInfo. */
export type PluginUpdateSettings = { version: string | null; failure?: string } & (
	| { source: "core" | "manual" | "modified" | "unverified" }
	| {
		source: "catalog";
		repository: string;
		automaticUpdates?: boolean;
		suppressedVersion?: string;
		pending?: { version: string; sha256: string; waiting?: string };
		checking?: boolean;
		staging?: boolean;
		catalog?: "unavailable" | "up-to-date" | "no-compatible-release";
		offer?: { version: string; sha256: string };
	}
);

export const pluginVersionLabel = (version: string | null | undefined, translate: Translate = translateEn) => version ? translate("settings.plugins.versionLabel", { version }) : translate("settings.plugins.versionUnknown");
