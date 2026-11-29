/**
 * Fetch Wikipedia's "Outline of academic disciplines" and write the field
 * taxonomy the graph tags claims with (src/core/fields/disciplines.json).
 *
 *   npx tsx scripts/fetch-disciplines.ts
 *
 * Content: Wikipedia contributors, CC BY-SA 4.0. The revision id is kept
 * in the file so the snapshot can be traced and refreshed.
 */
import fs from "node:fs";
import path from "node:path";
import { countEntries, parseOutline } from "./lib/wiki-outline.ts";

const PAGE = "Outline_of_academic_disciplines";
const API = `https://en.wikipedia.org/w/api.php?action=parse&page=${PAGE}&prop=wikitext|revid&format=json&formatversion=2`;
const OUT = path.join(import.meta.dirname, "..", "src", "core", "fields", "disciplines.json");

/** Layers that group disciplines without being one; the graph skips them
 *  when it names a claim's discipline and subdiscipline. Hand-kept. */
const GROUPING_LAYERS = [
	"Physical Science",
	"Life science",
	"Space sciences",
	"Pure mathematics",
	"Applied mathematics",
	"Interdisciplinary studies",
];

const response = await fetch(API, { headers: { "User-Agent": "justlearnthings-taxonomy-script/1.0" } });
if (!response.ok) throw new Error(`Wikipedia returned HTTP ${response.status}`);
const body = await response.json() as { parse: { wikitext: string; revid: number } };
const tree = parseOutline(body.parse.wikitext);
const data = {
	source: `https://en.wikipedia.org/wiki/${PAGE}`,
	license: "CC BY-SA 4.0",
	attribution: "Outline of academic disciplines, Wikipedia contributors",
	revision: body.parse.revid,
	fetchedAt: new Date().toISOString().slice(0, 10),
	groupingLayers: GROUPING_LAYERS,
	tree,
};
fs.writeFileSync(OUT, `${JSON.stringify(data, null, "\t")}\n`);
console.log(`Wrote ${countEntries(tree)} entries in ${tree.length} branches (revision ${data.revision}) to ${path.relative(process.cwd(), OUT)}`);
