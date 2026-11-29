import assert from "node:assert/strict";
import { test } from "node:test";
import { displayFieldPath, fieldPromptList, flattenFields, hasFieldPath, outlineText, parseOutlineText } from "../src/core/fields.ts";

const tree = [
	{ name: "Formal science", children: [
		{ name: "Mathematics", children: [
			{ name: "Pure mathematics", children: [{ name: "Algebra", children: [{ name: "Linear algebra" }] }] },
		] },
		{ name: "Logic" },
	] },
];
const grouping = ["Pure mathematics"];

test("flatten numbers entries depth-first from 1", () => {
	assert.deepEqual(flattenFields(tree).map((e) => [e.id, e.path.at(-1)]), [[1, "Formal science"], [2, "Mathematics"], [3, "Pure mathematics"], [4, "Algebra"], [5, "Linear algebra"], [6, "Logic"]]);
});

test("display skips grouping layers", () => {
	assert.deepEqual(displayFieldPath(["Formal science", "Mathematics", "Pure mathematics", "Algebra", "Linear algebra"], grouping), { branch: "Formal science", discipline: "Mathematics", subdiscipline: "Algebra" });
	assert.deepEqual(displayFieldPath(["Formal science", "Logic"], grouping), { branch: "Formal science", discipline: "Logic", subdiscipline: null });
	assert.deepEqual(displayFieldPath(["Formal science"], grouping), { branch: "Formal science", discipline: "Formal science", subdiscipline: null });
});

test("prompt list and outline text indent two spaces per level", () => {
	assert.equal(fieldPromptList(tree).split("\n")[4], "        5 Linear algebra");
	assert.equal(outlineText(tree).split("\n")[2], "    Pure mathematics");
});

test("outline text round-trips", () => {
	const parsed = parseOutlineText(outlineText(tree));
	assert.ok("tree" in parsed);
	assert.deepEqual(parsed.tree, tree);
});

test("malformed outlines are refused with a line", () => {
	assert.deepEqual(parseOutlineText(""), { error: "The list is empty.", line: 1 });
	assert.deepEqual(parseOutlineText("A\n      B"), { error: "This line is indented more than one level below the line above.", line: 2 });
	assert.deepEqual(parseOutlineText("A\n\tB"), { error: "Use spaces, not tabs, to indent.", line: 2 });
	assert.deepEqual(parseOutlineText("A\n B"), { error: "Indent with two spaces per level.", line: 2 });
	assert.deepEqual(parseOutlineText("A\n  B\n  b"), { error: '"b" appears twice under the same parent.', line: 3 });
});

test("hasFieldPath", () => {
	assert.equal(hasFieldPath(tree, ["Formal science", "Mathematics"]), true);
	assert.equal(hasFieldPath(tree, ["Formal science", "Physics"]), false);
	assert.equal(hasFieldPath(tree, []), false);
});
