import { classContextVisitor, splitClasses, splitVariant, targetsOtherElement } from "./class-strings.mjs";

/**
 * lh/pill-class — docs/pill-buttons.md.
 *
 * A class list that makes its own element fully rounded (`rounded-full`,
 * `rounded-[9999px]`) and gives it horizontal padding (`px-*`, `pl-*`,
 * `pr-*`, `ps-*`, `pe-*`, except `-0`) is a text pill with hand-picked
 * padding: it must use `.lh-pill` instead. Equal padding (`p-*`, `py-*`,
 * `pt-*`, `pb-*`) counts only when the element holds static text, a JSX text
 * child: a segmented-control track (`p-0.5`) holds buttons, not text, and an
 * icon-only circle holds an icon.
 *
 * Out of scope, per the doc: icon circles, dots, spinners, sliders and
 * toggles. They carry no horizontal padding, or they are sized as a square
 * (`size-*`, `aspect-square`), so they never match.
 *
 * A class list that already uses `lh-pill` must not add `h-*`, `p-*`,
 * `px-*`, `py-*`, `pl-*`, `pr-*`, `ps-*`, `pe-*` or `rounded-*` (the doc's
 * Usage section). The one exception is a trailing end padding with a `calc()`
 * arbitrary value (`pr-[calc(…)]`, `pe-[calc(…)]`): the doc's concentric
 * remove-button padding, `pr-[calc((--pill - button size) / 2 - --bw)]`
 * written with the --pill and --bw variables, without a variant prefix.
 *
 * Variants that style another element (`*:`, `[&>span]:`,
 * `[&::-webkit-slider-thumb]:`) are ignored; `hover:`, `sm:` and the like
 * style the element itself and count.
 */

const FULLY_ROUNDED = /^rounded-(full|\[(9{3,}|\d{4,})px\])$/;
const HORIZONTAL_PADDING = /^(px|pl|pr|ps|pe)-(?!0$)/;
const EQUAL_PADDING = /^(p|py|pt|pb)-(?!0$)/;
const SQUARE = /^(size-|aspect-square$)/;
const FORBIDDEN_WITH_PILL = /^(h|p|px|py|pt|pb|pl|pr|ps|pe|rounded)-|^rounded$/;
// `_` is Tailwind's escaped space: calc((var(--pill)_-_1rem)_/_2_-_var(--bw)) is the same formula.
const TRAILING_BUTTON_PADDING = /^(pr|pe)-\[calc\(\(var\(--pill\)_*-_*[^)]+\)_*\/_*2_*-_*var\(--bw\)\)\]$/;

function isPillOverride({ utility, bare }) {
	if (!FORBIDDEN_WITH_PILL.test(utility)) return false;
	return !(bare && TRAILING_BUTTON_PADDING.test(utility));
}

/** The JSX element a `className` attribute belongs to, when it holds static text. */
function holdsText(node) {
	if (node.type !== "JSXAttribute") return false;
	const element = node.parent?.parent;
	return element?.type === "JSXElement" && element.children.some((c) => c.type === "JSXText" && c.value.trim() !== "");
}

function selfUtilities(pieces) {
	const utilities = [];
	for (const piece of pieces) {
		for (const token of splitClasses(piece.value)) {
			const { variants, utility } = splitVariant(token);
			if (!targetsOtherElement(variants)) utilities.push({ utility, bare: variants === "" });
		}
	}
	return utilities;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		docs: {
			description: "Fully rounded elements that hold text use the .lh-pill class (docs/pill-buttons.md).",
		},
		schema: [],
		messages: {
			useLhPill:
				"Fully rounded element with hand-picked horizontal padding ({{padding}}): use the `lh-pill` class instead of `rounded-full` + padding. See docs/pill-buttons.md.",
			pillOverride:
				"`lh-pill` sets height, padding and radius itself: remove `{{utility}}` (set the height with `[--pill:…]`). See docs/pill-buttons.md.",
		},
	},
	create(context) {
		return classContextVisitor((node, pieces) => {
			const tokens = selfUtilities(pieces);
			const utilities = tokens.map((t) => t.utility);
			if (utilities.includes("lh-pill")) {
				const override = tokens.find(isPillOverride);
				if (override) context.report({ node, messageId: "pillOverride", data: { utility: override.utility } });
				return;
			}
			if (!utilities.some((u) => FULLY_ROUNDED.test(u))) return;
			if (utilities.some((u) => SQUARE.test(u))) return;
			const padding =
				utilities.find((u) => HORIZONTAL_PADDING.test(u)) ??
				(holdsText(node) ? utilities.find((u) => EQUAL_PADDING.test(u)) : undefined);
			if (padding) context.report({ node, messageId: "useLhPill", data: { padding } });
		});
	},
};
