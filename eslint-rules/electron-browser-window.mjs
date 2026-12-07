/**
 * lh/electron-browser-window — docs/electron-security.md.
 *
 * Every `new BrowserWindow(options)` must pass its security preferences
 * inline: `webPreferences: { contextIsolation: true, sandbox: true,
 * nodeIntegration: false }`. Electron's defaults are not relied on, so a
 * window that omits them, spreads them in, or passes an opaque options object
 * is reported.
 */

const REQUIRED = [
	["contextIsolation", true],
	["sandbox", true],
	["nodeIntegration", false],
];

function keyName(prop) {
	if (!prop.computed && prop.key.type === "Identifier") return prop.key.name;
	if (prop.key.type === "Literal" && typeof prop.key.value === "string") return prop.key.value;
	return null;
}

function propertyValue(object, name) {
	for (const prop of object.properties) {
		if (prop.type === "Property" && keyName(prop) === name) return prop.value;
	}
	return null;
}

function isBrowserWindow(callee) {
	if (callee.type === "Identifier") return callee.name === "BrowserWindow";
	return (
		callee.type === "MemberExpression" &&
		!callee.computed &&
		callee.property.type === "Identifier" &&
		callee.property.name === "BrowserWindow"
	);
}

/** @returns {string | null} why the window is not explicitly secure, or null when it is. */
function insecureReason(options) {
	if (options?.type !== "ObjectExpression") return "options are not an inline object";
	const prefs = propertyValue(options, "webPreferences");
	if (prefs?.type !== "ObjectExpression") return "webPreferences is not an inline object";
	for (const [name, expected] of REQUIRED) {
		const value = propertyValue(prefs, name);
		if (value?.type !== "Literal" || value.value !== expected) return `${name} must be ${expected}`;
	}
	return null;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		docs: {
			description: "BrowserWindow sets its security webPreferences inline (docs/electron-security.md).",
		},
		schema: [],
		messages: {
			insecureWindow:
				"BrowserWindow must pass webPreferences { contextIsolation: true, sandbox: true, nodeIntegration: false } inline ({{reason}}). See docs/electron-security.md.",
		},
	},
	create(context) {
		return {
			NewExpression(node) {
				if (!isBrowserWindow(node.callee)) return;
				const reason = insecureReason(node.arguments[0]);
				if (reason) context.report({ node, messageId: "insecureWindow", data: { reason } });
			},
		};
	},
};
