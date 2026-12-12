import { classContextVisitor, splitClasses, splitVariant } from "./class-strings.mjs";

/**
 * lh/surface-roles — the surface roles in app/globals.css (docs/themes.md).
 *
 * A theme style restyles surfaces by role (.lh-surface-floating,
 * .lh-surface-raised, .lh-surface-subtle, .lh-field, .lh-scrim), so a class
 * list must not hand-roll what a role owns:
 *   - backdrop filters: `backdrop-blur*` and every other `backdrop-*`
 *     utility, and `[backdrop-filter:…]` arbitrary properties;
 *   - translucent surface fills: `bg-card/NN`, `bg-popover/NN`,
 *     `bg-background/NN` and `bg-black/NN`, with any variant.
 * JSX `style={{ backdropFilter }}` (and `WebkitBackdropFilter`) is reported
 * too. Opaque fills (`bg-card`) and tints of other tokens (`bg-muted/40`)
 * stay allowed.
 */

const BACKDROP = /^(backdrop-|\[(-webkit-)?backdrop-filter:)/;
const TRANSLUCENT_SURFACE = /^bg-(card|popover|background|black)\//;
const BACKDROP_STYLE_KEYS = new Set(["backdropFilter", "WebkitBackdropFilter"]);

function findForbidden(token) {
	const { utility } = splitVariant(token);
	return BACKDROP.test(utility) || TRANSLUCENT_SURFACE.test(utility) ? utility : null;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		docs: {
			description: "Translucent surfaces and backdrop filters come from the surface roles (docs/themes.md).",
		},
		schema: [],
		messages: {
			surfaceClass:
				"`{{utility}}` hand-rolls a surface: use a role class (lh-surface-floating, lh-surface-raised, lh-surface-subtle, lh-field, lh-scrim) from app/globals.css. See docs/themes.md.",
			backdropStyle:
				"`{{key}}` in a style object hand-rolls a surface: use a role class from app/globals.css. See docs/themes.md.",
		},
	},
	create(context) {
		const visitor = classContextVisitor((_node, pieces) => {
			for (const piece of pieces) {
				for (const token of splitClasses(piece.value)) {
					const utility = findForbidden(token);
					if (utility) context.report({ node: piece.node, messageId: "surfaceClass", data: { utility } });
				}
			}
		});
		const onAttribute = visitor.JSXAttribute;
		visitor.JSXAttribute = (node) => {
			onAttribute(node);
			if (node.name.type !== "JSXIdentifier" || node.name.name !== "style") return;
			const expression = node.value?.type === "JSXExpressionContainer" ? node.value.expression : null;
			if (expression?.type !== "ObjectExpression") return;
			for (const prop of expression.properties) {
				if (prop.type !== "Property" || prop.computed) continue;
				const key = prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "Literal" ? prop.key.value : null;
				if (BACKDROP_STYLE_KEYS.has(key)) context.report({ node: prop, messageId: "backdropStyle", data: { key } });
			}
		};
		return visitor;
	},
};
