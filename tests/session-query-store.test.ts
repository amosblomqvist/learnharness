import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { cuedCheck, legacyRecall } from "./helpers/session-query-fixtures.ts";

const data = await mkdtemp(path.join(tmpdir(), "lh-session-evidence-"));
process.env.LH_DATA_DIR = data;
const { readSavedChatsForEvidence } = await import("../src/store/chats.ts");
test.after(() => rm(data, { recursive: true, force: true }));

async function collect(limit = 32 * 1024, signal = new AbortController().signal) {
	const records = [];
	for await (const record of readSavedChatsForEvidence(limit, signal)) records.push(record);
	return records;
}

test("enumerates fresh native saves without creating data or reading outside the chat directory", async () => {
	assert.deepEqual(await collect(), []);
	assert.deepEqual(await readdir(data), []);
	const chats = path.join(data, "chats");
	await mkdir(chats);
	const legacy = path.join(chats, `${legacyRecall.id}.json`);
	const legacyBytes = JSON.stringify(legacyRecall);
	await writeFile(legacy, legacyBytes);
	assert.deepEqual((await collect()).map(r => r?.id), [legacyRecall.id]);
	await writeFile(path.join(chats, `${cuedCheck.id}.json`), JSON.stringify(cuedCheck));
	await writeFile(path.join(chats, "future.json"), JSON.stringify({ ...cuedCheck, id: "future", version: 12345 }));
	await writeFile(path.join(chats, "broken.json"), "not JSON");
	await writeFile(path.join(chats, "large.json"), "x".repeat(32 * 1024 + 1));
	await writeFile(path.join(data, "outside.json"), JSON.stringify({ ...legacyRecall, id: "outside" }));
	if (process.platform !== "win32") await symlink(path.join(data, "outside.json"), path.join(chats, "outside.json"));
	const observations = await collect();
	assert.deepEqual(observations.flatMap(record => record ? [record.id] : []).sort(), [cuedCheck.id, legacyRecall.id].sort());
	assert.equal(observations.filter(record => record === null).length, process.platform === "win32" ? 3 : 4);
	assert.equal(await readFile(legacy, "utf8"), legacyBytes);
	assert.equal(await readFile(path.join(chats, "broken.json"), "utf8"), "not JSON");
});

test("an already cancelled read does not enumerate records", async () => {
	const signal = AbortSignal.abort(new Error("cancelled"));
	await assert.rejects(collect(undefined, signal), /cancelled/);
});
