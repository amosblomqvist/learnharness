import pillClass from "./pill-class.mjs";
import themeTokens from "./theme-tokens.mjs";

/** Local ESLint plugin `lh`: the written UI rules from docs/, enforced. */
export default {
	meta: { name: "lh" },
	rules: {
		"pill-class": pillClass,
		"theme-tokens": themeTokens,
	},
};
