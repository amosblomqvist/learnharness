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
 * Shadow colour modifiers (`shadow-black/20`, `shadow-primary`,
 * `shadow-[#000]`) are reported too: `--shadow-*` is bound to the style's
 * `--lh-shadow-*` values, which carry their own colour, so the modifier is
 * ignored. Size utilities (`shadow-md`) and arbitrary shadow values
 * (`shadow-[0_1px_2px_#0003]`) stay allowed.
 * JSX `style={{ backdropFilter }}` (and `WebkitBackdropFilter`) is reported
 * too. Opaque fills (`bg-card`) and tints of other tokens (`bg-muted/40`)
 * stay allowed.
 */

const BACKDROP = /^(backdrop-|\[(-webkit-)?backdrop-filter:)/;
const TRANSLUCENT_SURFACE = /^bg-(card|popover|background|black)\//;
const BACKDROP_STYLE_KEYS = new Set(["backdropFilter", "WebkitBackdropFilter"]);

const SHADOW_SIZES = new Set(["xs", "sm", "md", "lg", "xl", "2xs", "2xl", "none", "inner"]);
const SHADOW_COLOR_ARBITRARY = /^\[(#|color:|(rgb|hsl|oklch|oklab|lab|lch|hwb)a?\(|color-mix\()/i;

function isShadowColor(utility) {
	const m = /^shadow(?:-(.+))?$/.exec(utility);
	if (!m?.[1]) return false;
	const rest = m[1];
	if (rest.startsWith("[")) return SHADOW_COLOR_ARBITRARY.test(rest);
	return !SHADOW_SIZES.has(rest);
}

function findForbidden(token) {
	const { utility } = splitVariant(token);
	if (BACKDROP.test(utility) || TRANSLUCENT_SURFACE.test(utility)) return { messageId: "surfaceClass", utility };
	return isShadowColor(utility) ? { messageId: "shadowColor", utility } : null;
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
			shadowColor:
				"`{{utility}}` sets a shadow colour, which is ignored: `--shadow-*` carries its own colour from the style (`--lh-shadow-*`). Use a surface role (lh-surface-floating, lh-surface-raised) or a shadow size utility. See docs/themes.md.",
			backdropStyle:
				"`{{key}}` in a style object hand-rolls a surface: use a role class from app/globals.css. See docs/themes.md.",
		},
	},
	create(context) {
		const visitor = classContextVisitor((_node, pieces) => {
			for (const piece of pieces) {
				for (const token of splitClasses(piece.value)) {
					const found = findForbidden(token);
					if (found) context.report({ node: piece.node, messageId: found.messageId, data: { utility: found.utility } });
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
