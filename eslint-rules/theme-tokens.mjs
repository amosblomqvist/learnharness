import { classContextVisitor, collectClassStrings, splitClasses, splitVariant } from "./class-strings.mjs";

/**
 * lh/theme-tokens — docs/themes.md.
 *
 * UI colors come from the theme tokens (app/globals.css `@theme inline`:
 * background, foreground, card, popover, primary, secondary, muted, accent,
 * destructive, border, input, ring, line-strong, error, success, warning,
 * sidebar, …) so every preset and user override applies.
 *
 * Forbidden in class lists:
 *   - Tailwind palette colors: `<color utility>-<palette>-<shade>`, e.g.
 *     `bg-zinc-800`, `hover:text-red-500/80`.
 *   - Arbitrary values holding a literal color: `bg-[#fff]`,
 *     `shadow-[0_0_0_1px_rgba(0,0,0,.2)]`, `text-[color:oklch(…)]`.
 * Forbidden in JSX `style={{ … }}` object literals: string values holding a
 * literal color (#hex, rgb(a), hsl(a), oklch, oklab, lab, lch, hwb).
 *
 * Allowed: white, black, transparent, current, inherit, every theme token,
 * `var(--…)` (including inside rgb()/color-mix()), and Tailwind's
 * `bg-(--token)` shorthand.
 */

const COLOR_PREFIX =
	"bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|inset-ring|fill|stroke|from|via|to|outline|decoration|divide|placeholder|caret|accent|shadow|inset-shadow|drop-shadow|text-shadow";
const PALETTE =
	"red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|taupe|mauve|mist|olive";
const PALETTE_UTILITY = new RegExp(`^(${COLOR_PREFIX})-(${PALETTE})-(50|[1-9]00|950)(/.*)?$`);
const ARBITRARY_UTILITY = new RegExp(`^(${COLOR_PREFIX})-\\[(.+)\\](/.*)?$`);

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/;
const COLOR_FUNCTION = /\b(rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;

/** The literal color inside a CSS value, or null when it only uses tokens/keywords. */
export function findLiteralColor(value) {
	const hex = HEX.exec(value);
	if (hex) return hex[0];
	for (const match of value.matchAll(COLOR_FUNCTION)) {
		if (!match[2].includes("var(")) return match[0];
	}
	return null;
}

function findForbiddenUtility(token) {
	const { utility } = splitVariant(token);
	if (PALETTE_UTILITY.test(utility)) return utility;
	const arbitrary = ARBITRARY_UTILITY.exec(utility);
	// Tailwind writes spaces as `_` inside arbitrary values.
	if (arbitrary && findLiteralColor(arbitrary[2].replace(/_/g, " "))) return utility;
	return null;
}

function styleValues(node, out = []) {
	if (!node) return out;
	switch (node.type) {
		case "ObjectExpression":
			for (const prop of node.properties) {
				if (prop.type === "Property") styleValues(prop.value, out);
			}
			break;
		case "Literal":
		case "TemplateLiteral":
		case "ConditionalExpression":
		case "LogicalExpression":
		case "BinaryExpression":
		case "TSAsExpression":
		case "TSSatisfiesExpression":
			collectClassStrings(node, out);
			break;
		default:
			break;
	}
	return out;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		docs: {
			description: "UI colors use theme tokens, not Tailwind palette colors or literal colors (docs/themes.md).",
		},
		schema: [],
		messages: {
			paletteClass:
				"`{{utility}}` hardcodes a color outside the theme: use a theme token (bg-card, text-muted-foreground, border-border, text-destructive, …) or var(--…). See docs/themes.md.",
			styleColor:
				"Literal color `{{color}}` in a style object: use a theme token via var(--…). See docs/themes.md.",
		},
	},
	create(context) {
		const visitor = classContextVisitor((_node, pieces) => {
			for (const piece of pieces) {
				for (const token of splitClasses(piece.value)) {
					const utility = findForbiddenUtility(token);
					if (utility) context.report({ node: piece.node, messageId: "paletteClass", data: { utility } });
				}
			}
		});
		const onAttribute = visitor.JSXAttribute;
		visitor.JSXAttribute = (node) => {
			onAttribute(node);
			if (node.name.type !== "JSXIdentifier" || node.name.name !== "style") return;
			if (node.value?.type !== "JSXExpressionContainer") return;
			for (const piece of styleValues(node.value.expression)) {
				const color = findLiteralColor(piece.value);
				if (color) context.report({ node: piece.node, messageId: "styleColor", data: { color } });
			}
		};
		return visitor;
	},
};
