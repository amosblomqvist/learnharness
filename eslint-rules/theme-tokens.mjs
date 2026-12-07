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
 * literal color (#hex, rgb(a), hsl(a), oklch, oklab, lab, lch, hwb) in any
 * property, or a CSS named color (`red`, `white`) as a word of the value of a
 * color-bearing property (see `isColorProperty`), so `fontFamily: "Gold"` and
 * `gridArea: "red"` stay valid.
 * Forbidden in SVG paint attributes (`fill`, `stroke`, `stopColor`): the same
 * literal and named colors, as a string or in an expression.
 *
 * Allowed: white, black, transparent, current, inherit, every theme token,
 * `var(--…)` (including inside rgb()/color-mix()), and Tailwind's
 * `bg-(--token)` shorthand. In style objects and SVG paint, `white` and
 * `black` are named colors and are reported; `transparent`, `currentColor`,
 * `inherit` and `none` are allowed.
 */

const NAMED_COLORS = new Set(
	(
		"aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood " +
		"cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod " +
		"darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon " +
		"darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray " +
		"dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green " +
		"greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon " +
		"lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon " +
		"lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen " +
		"magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue " +
		"mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy " +
		"oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip " +
		"peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
		"seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal " +
		"thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
	).split(" "),
);
const PAINT_ATTRIBUTES = new Set(["fill", "stroke", "stopColor"]);
const COLOR_SHORTHANDS = new Set([
	"background",
	"backgroundImage",
	"fill",
	"stroke",
	"boxShadow",
	"textShadow",
	"textDecoration",
	"columnRule",
	"filter",
	"mask",
	"WebkitTextStroke",
]);

/** Style properties whose value can hold a named color: `*Color`, `border*`, `outline*` and color shorthands. */
function isColorProperty(key) {
	return /color$/i.test(key) || /^(border|outline)/.test(key) || COLOR_SHORTHANDS.has(key);
}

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

/** A CSS named color as a word of the value (`red`, `1px solid red`), or null. */
export function findNamedColor(value) {
	return value.toLowerCase().split(/[\s,]+/).find((word) => NAMED_COLORS.has(word)) ?? null;
}

/** A literal color in a style or paint value (hex, color function or named color), or null. */
function findColor(value) {
	return findLiteralColor(value) ?? findNamedColor(value);
}

function findForbiddenUtility(token) {
	const { utility } = splitVariant(token);
	if (PALETTE_UTILITY.test(utility)) return utility;
	const arbitrary = ARBITRARY_UTILITY.exec(utility);
	// Tailwind writes spaces as `_` inside arbitrary values.
	if (arbitrary && findLiteralColor(arbitrary[2].replace(/_/g, " "))) return utility;
	return null;
}

function styleKey(prop) {
	if (!prop.computed && prop.key.type === "Identifier") return prop.key.name;
	if (prop.key.type === "Literal" && typeof prop.key.value === "string") return prop.key.value;
	return null;
}

/** String pieces of a style object, each with the style property it belongs to. */
function styleValues(node, key = null, out = []) {
	if (!node) return out;
	switch (node.type) {
		case "ObjectExpression":
			for (const prop of node.properties) {
				if (prop.type === "Property") styleValues(prop.value, styleKey(prop), out);
			}
			break;
		case "Literal":
		case "TemplateLiteral":
		case "ConditionalExpression":
		case "LogicalExpression":
		case "BinaryExpression":
		case "TSAsExpression":
		case "TSSatisfiesExpression":
			for (const piece of collectClassStrings(node)) out.push({ ...piece, key });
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
			paintColor:
				"Literal color `{{color}}` in an SVG paint attribute: use a theme token via var(--…), currentColor or none. See docs/themes.md.",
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
			if (node.name.type !== "JSXIdentifier" || !node.value) return;
			const name = node.name.name;
			if (name === "style" && node.value.type === "JSXExpressionContainer") {
				for (const piece of styleValues(node.value.expression)) {
					const color =
						findLiteralColor(piece.value) ??
						(piece.key !== null && isColorProperty(piece.key) ? findNamedColor(piece.value) : null);
					if (color) context.report({ node: piece.node, messageId: "styleColor", data: { color } });
				}
			} else if (PAINT_ATTRIBUTES.has(name)) {
				for (const piece of collectClassStrings(node.value)) {
					const color = findColor(piece.value);
					if (color) context.report({ node: piece.node, messageId: "paintColor", data: { color } });
				}
			}
		};
		return visitor;
	},
};
