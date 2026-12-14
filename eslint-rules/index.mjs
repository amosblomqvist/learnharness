import electronBrowserWindow from "./electron-browser-window.mjs";
import electronOpenExternal from "./electron-open-external.mjs";
import pillClass from "./pill-class.mjs";
import surfaceRoles from "./surface-roles.mjs";
import themeTokens from "./theme-tokens.mjs";

/** Local ESLint plugin `lh`: the written UI rules from docs/, enforced. */
export default {
	meta: { name: "lh" },
	rules: {
		"electron-browser-window": electronBrowserWindow,
		"electron-open-external": electronOpenExternal,
		"pill-class": pillClass,
		"surface-roles": surfaceRoles,
		"theme-tokens": themeTokens,
	},
};
