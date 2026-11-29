import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanName, countEntries, parseOutline } from "../scripts/lib/wiki-outline.ts";

const fixture = `{{Short description|x}}
<!-- a comment
spanning lines -->
Intro text.
== Humanities ==
{{Main|Humanities}}
=== Performing arts ===
* [[Music]] ([[Outline of music|outline]])
** [[Accompaniment|Accompanying]]
** [[Orchestra]]l conducting<ref>{{cite web|url=x}}</ref>
*** [[Choir|Choral conducting]]
** [[Video game|Outline of video games]]
* [[Dance]]
== Formal science ==
=== Mathematics ===
==== Pure mathematics ====
* [[Algebra]]
** [[Linear algebra]]
* [[algebra]]
== See also ==
* [[Something]]
`;

test("headings and bullets nest into one tree", () => {
	const tree = parseOutline(fixture);
	assert.deepEqual(tree, [
		{ name: "Humanities", children: [
			{ name: "Performing arts", children: [
				{ name: "Music", children: [
					{ name: "Accompanying" },
					{ name: "Orchestral conducting", children: [{ name: "Choral conducting" }] },
				] },
				{ name: "Dance" },
			] },
		] },
		{ name: "Formal science", children: [
			{ name: "Mathematics", children: [
				{ name: "Pure mathematics", children: [
					{ name: "Algebra", children: [{ name: "Linear algebra" }] },
				] },
			] },
		] },
	]);
	assert.equal(countEntries(tree), 12);
});

test("names lose markup, outline links and trailing punctuation", () => {
	assert.equal(cleanName("[[String instrument|Strings]], [[harp]], and [[guitar]] ([[Outline of guitars|outline]])"), "Strings, harp, and guitar");
	assert.equal(cleanName("'''[[Jazz]] studies''' {{citation needed}}:"), "Jazz studies");
	assert.equal(cleanName("[[algebra]]"), "Algebra");
	assert.equal(cleanName("[[Linear algebra]] ([[Vector space]])"), "Linear algebra");
});
