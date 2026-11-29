import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-fields-"));
process.env.LH_DATA_DIR = root; process.env.LH_AUTH_FILE = path.join(root, "auth.json"); fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const { stores, tagClaims, fieldsView, setFieldList, resetFieldList, fieldPathForId, runFieldBackfill, kickFieldBackfill, fieldBackfillDeps, DEFAULT_TAXONOMY } = await import("../src/server/index.ts");
const { GET } = await import("../app/api/graph/fields/route.ts");
const { PUT } = await import("../app/api/graph/fields/list/route.ts");
const { flattenFields } = await import("../src/core/fields.ts");

const node = (id: string) => stores.graphStore.appendNode({ id, name: id, statement: `Statement ${id}`, aliases: [], createdAt: "", provenance: [{ chatId: "c", messageId: "" }] });
for (const id of ["n_a", "n_b", "n_c"]) node(id);
const entries = flattenFields(DEFAULT_TAXONOMY.tree);
const math = entries.find((e) => e.path.at(-1) === "Linear algebra")!.path;
const music = entries.find((e) => e.path.at(-1) === "Music")!.path;
const original = fieldBackfillDeps.classify;
after(() => { fieldBackfillDeps.classify = original; });
// Never reach a real model from these tests.
fieldBackfillDeps.classify = async () => ({});

it("the first tag wins, unknown paths and deleted claims are ignored", () => {
	assert.equal(tagClaims({ n_a: math, n_gone: math, n_b: ["Not", "A", "Field"] }), 1);
	assert.equal(tagClaims({ n_a: music }), 0, "an existing tag stays");
	assert.deepEqual(fieldsView().tags, { n_a: math });
	assert.equal(tagClaims({ n_a: music }, { overwrite: true }), 1);
	assert.deepEqual(fieldsView().tags.n_a, music);
	assert.equal(fieldsView().untagged, 2);
});

it("list numbers resolve to paths", () => {
	const id = entries.find((e) => e.path.at(-1) === "Linear algebra")!.id;
	assert.deepEqual(fieldPathForId(String(id)), math);
	assert.equal(fieldPathForId("0"), null);
	assert.equal(fieldPathForId("abc"), null);
	assert.equal(fieldPathForId(String(entries.length + 1)), null);
});

it("editing the list drops only tags whose entry is gone; reset restores Wikipedia's list", async () => {
	tagClaims({ n_b: math });
	const res = await PUT(new Request("http://x", { method: "PUT", body: JSON.stringify({ text: "Formal science\n  Mathematics\n    Pure mathematics\n      Algebra\n        Linear algebra" }) }));
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { ok: true, dropped: 1 });
	assert.deepEqual(fieldsView().tags, { n_b: math }, "music is gone, linear algebra stays");
	assert.equal(fieldsView().attribution.edited, true);
	const bad = await PUT(new Request("http://x", { method: "PUT", body: JSON.stringify({ text: "A\n      B" }) }));
	assert.equal(bad.status, 400);
	assert.deepEqual(await bad.json(), { error: "This line is indented more than one level below the line above.", line: 2 });
	assert.equal(setFieldList("").ok, false);
	resetFieldList();
	assert.equal(fieldsView().attribution.edited, false);
});

it("backfill classifies untagged claims in batches and skips unusable answers", async () => {
	const seen: string[][] = [];
	const linearId = String(entries.find((e) => e.path.at(-1) === "Linear algebra")!.id);
	fieldBackfillDeps.classify = async (claims) => {
		seen.push(claims.map((c) => c.id));
		return Object.fromEntries(claims.map((c) => [c.id, c.id === "n_c" ? "99999" : linearId]));
	};
	const tagged = await runFieldBackfill();
	assert.equal(tagged, 1, "n_a was untagged after the reset; n_c's answer is not on the list");
	assert.deepEqual(seen, [["n_a", "n_c"]]);
	assert.deepEqual(fieldsView().tags.n_a, math);
	assert.equal(fieldsView().untagged, 1);
});

it("GET kicks the backfill once when claims are untagged", async () => {
	let calls = 0;
	fieldBackfillDeps.classify = async () => { calls++; return {}; };
	const res = await GET();
	assert.equal((await res.json()).untagged, 1);
	await kickFieldBackfill();
	assert.ok(calls >= 1);
});

it("merged propositions with a field number are tagged; numbers off the list are not", async () => {
	const { fieldTagging } = await import("../src/agent/subagents/extraction.ts");
	const { mergeFindings } = await import("../src/core/graph.ts");
	fieldBackfillDeps.classify = async () => ({});
	const linearId = String(entries.find((e) => e.path.at(-1) === "Linear algebra")!.id);
	assert.match(fieldTagging.list() ?? "", /Linear algebra/, "the server installs the list");
	const seen: ReadonlyMap<string, string>[] = [];
	mergeFindings("chat_x", {
		propositions: [
			{ id: "p1", name: "Rank", statement: "Rank is the dimension of the column space", aliases: [], field: linearId },
			{ id: "p2", name: "Odd", statement: "An odd one", aliases: [], field: "99999" },
		],
		chains: [],
	}, { links: [] }, { chatStore: stores.chatStore, graphStore: stores.graphStore }, {
		foldedAt: new Date().toISOString(),
		onResolved: (mapping) => {
			seen.push(mapping);
			const byNode: Record<string, string> = {};
			byNode[mapping.get("p1")!] = linearId;
			byNode[mapping.get("p2")!] = "99999";
			fieldTagging.tag(byNode);
		},
	});
	assert.equal(seen.length, 1);
	const tags = fieldsView().tags;
	assert.deepEqual(tags[seen[0]!.get("p1")!], math);
	assert.equal(tags[seen[0]!.get("p2")!], undefined);
	await kickFieldBackfill();
});
