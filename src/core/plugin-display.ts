/** User-facing plugin display-name/description resolution (i18n wave,
 *  plugin-manifest increment). A SEPARATE module from plugins.ts on
 *  purpose: the plain-Node build paths (scripts/build-core-plugins.mjs —
 *  run by the payload fixtures — and the website sync artifact) consume
 *  plugins.ts directly, and its runtime import graph must stay minimal.
 *  The display helpers are the only part of the plugin surface that needs
 *  the EN catalog, so they live here and plugins.ts keeps no runtime
 *  i18n.ts edge. The barrel (@/src/core) re-exports this module, so the
 *  render sites keep importing through the public seam. */
import { translateEn, type Translate } from "./i18n.ts";
import type { PluginInfo } from "./plugins.ts";

/** User-facing display name. Core plugins consult the host catalog (translated
 * in the active locale) and fall back to the manifest literal on a catalog miss;
 * community plugins always render the manifest literal (or the raw id when no
 * manifest name exists). The optional translate parameter widens the function
 * for the i18n wave; the bare call keeps the EN default. */
export function pluginDisplayName(info: PluginInfo, translate: Translate = translateEn): string {
	const literal = info.manifest?.name ?? info.id;
	if (info.origin !== "core") return literal;
	const key = `pluginManifests.${info.id}.name`;
	const localized = translate(key);
	return localized === key ? literal : localized;
}
/** User-facing description. Core plugins consult the host catalog (translated
 * in the active locale) and fall back to the manifest literal on a catalog
 * miss; community plugins always render the manifest literal. Returns
 * undefined only when neither the catalog nor the manifest carries a
 * description. The optional translate parameter widens the function for the
 * i18n wave; the bare call keeps the EN default. */
export function pluginDescription(info: PluginInfo, translate: Translate = translateEn): string | undefined {
	const literal = info.manifest?.description;
	if (info.origin !== "core") return literal;
	const key = `pluginManifests.${info.id}.description`;
	const localized = translate(key);
	if (localized !== key) return localized;
	return literal;
}