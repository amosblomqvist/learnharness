import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, it } from "node:test";
import { folderDeletionScope } from "../src/core/index.ts";

// A folder holding a Language Learning session can be deleted with "also remove their traces". The
// plugin's real backend source runs as a community plugin under its own id (the core id is reserved), in the app's
// own plugin host, behind the folder Delete route. Synthetic data only; no network, no model calls.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-language-learning-purge-"));
process.env.LH_DATA_DIR = root; process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error("Unexpected external network"); };
const ID = "language-learning-fixture";
const source = path.resolve("plugins/language-learning");
const dist = path.join(root, "plugins", ID, "dist");
fs.mkdirSync(dist, { recursive: true });
const manifest = { ...JSON.parse(fs.readFileSync(path.join(source, "manifest.json"), "utf8")), id: ID };
fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(manifest));
fs.writeFileSync(path.join(dist, "backend.cjs"), `exports.activate = async ctx => (await import(${JSON.stringify(pathToFileURL(path.join(source, "src/backend.ts")).href)})).activate(ctx);`);
fs.writeFileSync(path.join(dist, "main.js"), "export function activate() {}");
fs.writeFileSync(path.join(dist, "styles.css"), "");
const { DELETE } = await import("../app/api/graph/sources/folders/[id]/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { Store } = await import("../plugins/language-learning/src/repository/db/store.ts");
await (await getPluginHost()).setCommunityEnabled(true);
after(async () => { await (await getPluginHost()).dispose(); globalThis.fetch = realFetch; fs.rmSync(root, { recursive: true, force: true }); });

const remove = (id: string, mode: string) => DELETE(
	new Request(`http://localhost/api/graph/sources/folders/${id}?mode=${mode}`, {
		method: "DELETE", body: JSON.stringify(folderDeletionScope(sourceDirectory.read(), id)), headers: { "Content-Type": "application/json" },
	}),
	{ params: Promise.resolve({ id }) },
);

it("deletes a folder with a language lesson and removes its traces from the repository, keeping other chats' traces", async () => {
	const host = await getPluginHost();
	await host.setEnabled(ID, true);
	await host.call(ID, "save-repository-settings", { languages: ["es"] });
	const inside = stores.chatStore.createChat("Spanish lesson", `${ID}:es-lesson`);
	const outside = stores.chatStore.createChat("Other Spanish lesson", `${ID}:es-lesson`);
	stores.sourceOrganizationStore.write({ version: 1, folders: [{ id: "langs", name: "Languages", parentId: null, createdAt: "now" }],
		placements: { [inside.id]: { folderId: "langs" } } });
	const db = new Store(path.join(root, "plugins", ID, "data", "language-repository.sqlite"));
	try {
		const o = (chat: string, id: string) => ({ modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: "casa", quote: "casa", fix: null,
			chat_id: chat, message_id: id, occurred_at: "2026-11-15T00:00:00.000Z" });
		const { itemIds: [casa] } = db.saveBatch(inside.id, "b1", [
			{ ref: "casa", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" },
			{ ref: "perro", language: "es", kind: "word", form: "perro", form_key: "perro", meaning: "dog" },
		], [{ ...o(inside.id, "m1"), item_ref: "casa" }, { ...o(inside.id, "m2"), used_form: "perro", quote: "perro", item_ref: "perro" }]);
		db.saveBatch(outside.id, "b2", [], [{ ...o(outside.id, "m3"), item_id: casa! }]);

		const response = await remove("langs", "purge");
		assert.equal(response.status, 200, await response.clone().text());
		assert.deepEqual((await response.json() as { deletedChatIds: string[] }).deletedChatIds, [inside.id]);
		assert.equal(stores.chatStore.getChat(inside.id), null);
		assert.deepEqual(db.allObservations(casa!).map(row => row.chat_id), [outside.id], "the other chat's observation stays");
		assert.deepEqual(db.itemSummaries("es").map(item => item.form), ["casa"], "an item left with no observation goes");
	} finally { db.close(); }
});

it("purging a folder removes the traces of language chats in its subfolders too, lesson and practice alike", async () => {
	const host = await getPluginHost();
	await host.setEnabled(ID, true);
	await host.call(ID, "save-repository-settings", { languages: ["es"] });
	const top = stores.chatStore.createChat("Spanish lesson", `${ID}:es-lesson`);
	const nested = stores.chatStore.createChat("Spanish practice", `${ID}:es-practice`);
	const deeper = stores.chatStore.createChat("Another Spanish lesson", `${ID}:es-lesson`);
	const elsewhere = stores.chatStore.createChat("Spanish lesson elsewhere", `${ID}:es-lesson`);
	stores.sourceOrganizationStore.write({ version: 1, folders: [
		{ id: "outer", name: "Spanish", parentId: null, createdAt: "now" },
		{ id: "middle", name: "Practice", parentId: "outer", createdAt: "now" },
		{ id: "inner", name: "More", parentId: "middle", createdAt: "now" },
	], placements: { [top.id]: { folderId: "outer" }, [nested.id]: { folderId: "middle" }, [deeper.id]: { folderId: "inner" } } });
	const db = new Store(path.join(root, "plugins", ID, "data", "language-repository.sqlite"));
	try {
		const o = (chat: string, id: string, form: string) => ({ modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: form, quote: form, fix: null,
			chat_id: chat, message_id: id, occurred_at: "2026-11-16T00:00:00.000Z" });
		const word = (form: string, meaning: string) => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning });
		db.saveBatch(top.id, "n1", [word("mesa", "table")], [{ ...o(top.id, "n-m1", "mesa"), item_ref: "mesa" }]);
		db.saveBatch(nested.id, "n2", [word("silla", "chair")], [{ ...o(nested.id, "n-m2", "silla"), item_ref: "silla" }]);
		const { itemIds: [gato] } = db.saveBatch(deeper.id, "n3", [word("gato", "cat")], [{ ...o(deeper.id, "n-m3", "gato"), item_ref: "gato" }]);
		db.saveBatch(elsewhere.id, "n4", [], [{ ...o(elsewhere.id, "n-m4", "gato"), item_id: gato! }]);

		const response = await remove("outer", "purge");
		assert.equal(response.status, 200, await response.clone().text());
		assert.deepEqual(new Set((await response.json() as { deletedChatIds: string[] }).deletedChatIds), new Set([top.id, nested.id, deeper.id]));
		for (const chat of [top, nested, deeper]) assert.equal(stores.chatStore.getChat(chat.id), null);
		assert.ok(stores.chatStore.getChat(elsewhere.id));
		assert.deepEqual(db.allObservations(gato!).map(row => row.chat_id), [elsewhere.id], "the chat outside the folder keeps its observation");
		const forms = db.itemSummaries("es").map(item => item.form);
		assert.ok(forms.includes("gato") && !forms.includes("mesa") && !forms.includes("silla"), forms.join(", "));
	} finally { db.close(); }
});
