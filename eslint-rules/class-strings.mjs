/**
 * Shared walker for the `lh/*` className rules: finds every place a class
 * list is written and yields the string pieces it is built from.
 *
 * A class context is:
 *   - a JSX `className` / `class` attribute;
 *   - an assignment to `<expr>.className` (plain-DOM plugin views);
 *   - `<expr>.classList.add|remove|toggle|replace(...)`;
 *   - a `className` / `class` property of an object literal
 *     (`backdropProps={{ className: "…" }}`);
 *   - a call to a class helper (cn, clsx, cx, cva, tv, twMerge, twJoin)
 *     that is not already inside one of the contexts above.
 */

export const CLASS_HELPERS = new Set(["cn", "clsx", "cx", "cva", "tv", "twMerge", "twJoin"]);
const CLASS_ATTRS = new Set(["className", "class"]);
const CLASSLIST_METHODS = new Set(["add", "remove", "toggle", "replace"]);

function calleeName(callee) {
	if (callee.type === "Identifier") return callee.name;
	if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
		return callee.property.name;
	}
	return null;
}

function isClassHelperCall(node) {
	return node.type === "CallExpression" && CLASS_HELPERS.has(calleeName(node.callee) ?? "");
}

function isClassNameProperty(node) {
	if (node.type !== "Property" || node.computed || node.parent?.type !== "ObjectExpression") return false;
	const { key } = node;
	const name = key.type === "Identifier" ? key.name : key.type === "Literal" ? key.value : null;
	return CLASS_ATTRS.has(name);
}

function isClassListCall(node) {
	const callee = node.callee;
	return (
		callee.type === "MemberExpression" &&
		!callee.computed &&
		callee.property.type === "Identifier" &&
		CLASSLIST_METHODS.has(callee.property.name) &&
		callee.object.type === "MemberExpression" &&
		!callee.object.computed &&
		callee.object.property.type === "Identifier" &&
		callee.object.property.name === "classList"
	);
}

function isClassNameAssignment(node) {
	const left = node.left;
	return (
		left.type === "MemberExpression" &&
		!left.computed &&
		left.property.type === "Identifier" &&
		left.property.name === "className"
	);
}

/**
 * Collects `{ node, value }` pieces for every string that can end up in the
 * class list. Template literal quasis are separate pieces, so an interpolated
 * fragment such as `bg-${tone}-500` never forms a whole utility.
 */
export function collectClassStrings(node, out = []) {
	if (!node) return out;
	switch (node.type) {
		case "Literal":
			if (typeof node.value === "string") out.push({ node, value: node.value });
			break;
		case "TemplateLiteral":
			for (const quasi of node.quasis) out.push({ node: quasi, value: quasi.value.cooked ?? quasi.value.raw });
			for (const expr of node.expressions) collectClassStrings(expr, out);
			break;
		case "JSXExpressionContainer":
		case "TSAsExpression":
		case "TSSatisfiesExpression":
		case "TSNonNullExpression":
		case "ChainExpression":
			collectClassStrings(node.expression, out);
			break;
		case "ConditionalExpression":
			collectClassStrings(node.consequent, out);
			collectClassStrings(node.alternate, out);
			break;
		case "LogicalExpression":
		case "BinaryExpression":
			collectClassStrings(node.left, out);
			collectClassStrings(node.right, out);
			break;
		case "ArrayExpression":
			for (const el of node.elements) collectClassStrings(el, out);
			break;
		case "ObjectExpression":
			// clsx({ "rounded-full px-2": on }) keys, cva({ variants: { size: { sm: "px-2" } } }) values.
			for (const prop of node.properties) {
				if (prop.type !== "Property") continue;
				if (prop.key.type === "Literal" && typeof prop.key.value === "string") collectClassStrings(prop.key, out);
				collectClassStrings(prop.value, out);
			}
			break;
		case "CallExpression":
			if (isClassHelperCall(node)) for (const arg of node.arguments) collectClassStrings(arg, out);
			break;
		default:
			break;
	}
	return out;
}

/** Splits a class string into tokens. */
export function splitClasses(value) {
	return value.split(/\s+/).filter(Boolean);
}

/**
 * Splits a token into its variant prefix (`hover:`, `sm:`, `[&>svg]:`) and
 * the bare utility, dropping the important marker and a leading minus.
 */
export function splitVariant(token) {
	let depth = 0;
	let start = 0;
	for (let i = 0; i < token.length; i++) {
		const ch = token[i];
		if (ch === "[" || ch === "(") depth++;
		else if (ch === "]" || ch === ")") depth--;
		else if (ch === ":" && depth === 0) start = i + 1;
	}
	return {
		variants: token.slice(0, start),
		utility: token.slice(start).replace(/^!/, "").replace(/!$/, "").replace(/^-/, ""),
	};
}

/**
 * True when a variant prefix styles another element or a pseudo-element
 * (`*:`, `[&>span]:`, `[&_svg]:`, `[&::-webkit-slider-thumb]:`), not the element itself.
 */
export function targetsOtherElement(variants) {
	return /(^|:)\*{1,2}:/.test(variants) || /\[&[^\]]*?(>|_|::|~|\+)/.test(variants);
}

const FUNCTION_TYPES = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);

function isInsideClassContext(node) {
	for (let p = node.parent; p; p = p.parent) {
		// The collector does not descend into callbacks, so a context inside one is its own.
		if (FUNCTION_TYPES.has(p.type)) return false;
		if (p.type === "JSXAttribute" && p.name.type === "JSXIdentifier" && CLASS_ATTRS.has(p.name.name)) return true;
		if (p.type === "AssignmentExpression" && isClassNameAssignment(p)) return true;
		if (isClassNameProperty(p)) return true;
		if (p.type === "CallExpression" && (isClassHelperCall(p) || isClassListCall(p))) return true;
	}
	return false;
}

/**
 * Builds a visitor that calls `onContext(reportNode, pieces)` once per
 * outermost class context.
 */
export function classContextVisitor(onContext) {
	return {
		JSXAttribute(node) {
			if (node.name.type !== "JSXIdentifier" || !CLASS_ATTRS.has(node.name.name) || !node.value) return;
			if (isInsideClassContext(node)) return;
			onContext(node, collectClassStrings(node.value));
		},
		AssignmentExpression(node) {
			if (!isClassNameAssignment(node) || isInsideClassContext(node)) return;
			onContext(node, collectClassStrings(node.right));
		},
		Property(node) {
			if (!isClassNameProperty(node) || isInsideClassContext(node)) return;
			onContext(node, collectClassStrings(node.value));
		},
		CallExpression(node) {
			if (isInsideClassContext(node)) return;
			if (isClassHelperCall(node)) {
				onContext(node, collectClassStrings(node));
			} else if (isClassListCall(node)) {
				const pieces = [];
				for (const arg of node.arguments) collectClassStrings(arg, pieces);
				onContext(node, pieces);
			}
		},
	};
}
