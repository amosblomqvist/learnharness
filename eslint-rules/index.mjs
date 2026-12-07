import electronOpenExternal from "./electron-open-external.mjs";
import pillClass from "./pill-class.mjs";
import themeTokens from "./theme-tokens.mjs";

/** Local ESLint plugin `lh`: the written UI rules from docs/, enforced. */
export default {
	meta: { name: "lh" },
	rules: {
		"electron-open-external": electronOpenExternal,
		"pill-class": pillClass,
		"theme-tokens": themeTokens,
	},
};
